'use strict';

const db = require('../../shared/db');
const { publishEvent } = require('../../shared/kafka/outbox');
const { emitToUser, emitToTeam } = require('../../shared/socket');
const {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  TooManyRequestsError,
} = require('../../shared/errors');
const { isBlockedBetween, areConnected } = require('../relationships/relationships.service');
const { containsPhoneNumber, checkAndIncrementColdMessageQuota } = require('./messaging.filter');

function orderParticipants(u1, u2) {
  return u1 < u2 ? [u1, u2] : [u2, u1];
}

async function areTeammates(userA, userB, client = db) {
  const { rows } = await client.query(
    `SELECT 1 FROM profiles.team_members a
     JOIN profiles.team_members b ON a.team_id = b.team_id
     WHERE a.user_id = $1 AND b.user_id = $2
       AND a.status IN ('active', 'substitute')
       AND b.status IN ('active', 'substitute')
     LIMIT 1`,
    [userA, userB]
  );
  return rows.length > 0;
}

async function updateMessagePreferences(userId, dmPolicy) {
  const { rows } = await db.query(
    `INSERT INTO messaging.message_preferences (user_id, dm_policy)
     VALUES ($1, $2)
     ON CONFLICT (user_id) DO UPDATE SET dm_policy = EXCLUDED.dm_policy, updated_at = NOW()
     RETURNING *`,
    [userId, dmPolicy]
  );
  return rows[0];
}

async function sendDirectMessage(sender, { recipientId, content }, correlationId) {
  if (sender.id === recipientId) {
    throw new BadRequestError('Cannot send a direct message to yourself');
  }
  if (containsPhoneNumber(content)) {
    throw new BadRequestError('Sharing phone numbers is not permitted on FLUX', null, 'PHONE_NUMBER_BLOCKED');
  }

  return db.withTransaction(async (client) => {
    if (await isBlockedBetween(sender.id, recipientId, client)) {
      throw new ForbiddenError('Cannot message this user');
    }

    const [pA, pB] = orderParticipants(sender.id, recipientId);
    const convRes = await client.query(
      `SELECT * FROM messaging.conversations WHERE participant_a = $1 AND participant_b = $2 FOR UPDATE`,
      [pA, pB]
    );
    let conversation = convRes.rows[0];

    if (!conversation) {
      const prefRes = await client.query(
        `SELECT dm_policy FROM messaging.message_preferences WHERE user_id = $1`,
        [recipientId]
      );
      const dmPolicy = prefRes.rows[0]?.dm_policy || 'anyone';
      const connected = await areConnected(sender.id, recipientId, client);
      const teammates = connected ? true : await areTeammates(sender.id, recipientId, client);
      const isWarm = connected || teammates;

      if (dmPolicy === 'nobody') {
        throw new ForbiddenError('This player is not accepting direct messages');
      }
      if (dmPolicy === 'connections_and_team' && !isWarm) {
        throw new ForbiddenError('This player only accepts messages from connections or teammates');
      }

      if (!isWarm) {
        const quota = await checkAndIncrementColdMessageQuota(sender.id, sender.is_verified);
        if (!quota.allowed) {
          throw new TooManyRequestsError('Daily cold-message limit reached');
        }
      }

      const initialStatus = isWarm ? 'accepted' : 'pending_request';
      const insertConv = await client.query(
        `INSERT INTO messaging.conversations (participant_a, participant_b, initiated_by, request_status)
         VALUES ($1, $2, $3, $4)
         RETURNING *`,
        [pA, pB, sender.id, initialStatus]
      );
      conversation = insertConv.rows[0];
    } else if (conversation.request_status === 'declined') {
      throw new ForbiddenError('Message request was declined');
    }

    const nextSeq = conversation.last_message_seq + 1;
    const msgRes = await client.query(
      `INSERT INTO messaging.messages (conversation_id, seq_number, sender_id, receiver_id, content)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [conversation.id, nextSeq, sender.id, recipientId, content]
    );
    const message = msgRes.rows[0];

    await client.query(
      `UPDATE messaging.conversations
       SET last_message_seq = $2, last_message_at = NOW()
       WHERE id = $1`,
      [conversation.id, nextSeq]
    );

    await publishEvent(client, {
      schema: 'messaging',
      aggregateType: 'conversation',
      aggregateId: conversation.id,
      eventType: 'message.sent',
      correlationId,
      payload: {
        messageId: message.id,
        conversationId: conversation.id,
        senderId: sender.id,
        receiverId: recipientId,
        requestStatus: conversation.request_status,
      },
    });

    emitToUser(recipientId, 'dm:message', {
      message,
      requestStatus: conversation.request_status,
    });

    return { conversation, message };
  });
}

async function listConversations(userId, requestStatus = 'accepted') {
  const { rows } = await db.query(
    `SELECT * FROM messaging.conversations
     WHERE (participant_a = $1 OR participant_b = $1) AND request_status = $2
     ORDER BY last_message_at DESC`,
    [userId, requestStatus]
  );
  return rows;
}

async function respondToMessageRequest(conversationId, userId, action) {
  return db.withTransaction(async (client) => {
    const { rows } = await client.query(
      `SELECT * FROM messaging.conversations WHERE id = $1 FOR UPDATE`,
      [conversationId]
    );
    const conv = rows[0];
    if (!conv) throw new NotFoundError('Conversation not found');
    if (conv.participant_a !== userId && conv.participant_b !== userId) {
      throw new ForbiddenError('Not a participant in this conversation');
    }
    if (conv.initiated_by === userId) {
      throw new ForbiddenError('Initiator cannot accept their own message request');
    }

    const nextStatus = action === 'accept' ? 'accepted' : 'declined';
    const updated = await client.query(
      `UPDATE messaging.conversations SET request_status = $2 WHERE id = $1 RETURNING *`,
      [conversationId, nextStatus]
    );
    return updated.rows[0];
  });
}

async function getConversationMessages(conversationId, userId, { beforeSeq, limit = 50 }) {
  const convRes = await db.query(`SELECT * FROM messaging.conversations WHERE id = $1`, [conversationId]);
  const conv = convRes.rows[0];
  if (!conv) throw new NotFoundError('Conversation not found');
  if (conv.participant_a !== userId && conv.participant_b !== userId) {
    throw new ForbiddenError('Not authorized to view this conversation');
  }

  const params = [conversationId];
  let seqFilter = '';
  if (beforeSeq) {
    params.push(Number(beforeSeq));
    seqFilter = `AND seq_number < $${params.length}`;
  }
  params.push(Math.min(Number(limit) || 50, 100));

  const { rows } = await db.query(
    `SELECT * FROM messaging.messages
     WHERE conversation_id = $1 ${seqFilter}
     ORDER BY seq_number DESC
     LIMIT $${params.length}`,
    params
  );
  return rows.reverse();
}

// ----------------------------------------------------------------------------
// TEAM CHATROOMS
// ----------------------------------------------------------------------------
async function ensureTeamChannelAndMembership(client, teamId, userId) {
  const memberRes = await client.query(
    `SELECT role, is_captain, joined_at FROM profiles.team_members
     WHERE team_id = $1 AND user_id = $2 AND status IN ('active', 'substitute')
     LIMIT 1`,
    [teamId, userId]
  );
  const teamMember = memberRes.rows[0];
  if (!teamMember) {
    throw new ForbiddenError('You must be an active member of this team to access team chat');
  }

  let chRes = await client.query(`SELECT * FROM messaging.team_channels WHERE team_id = $1`, [teamId]);
  let channel = chRes.rows[0];
  if (!channel) {
    const created = await client.query(
      `INSERT INTO messaging.team_channels (team_id, name) VALUES ($1, 'Team Comms')
       ON CONFLICT (team_id) DO NOTHING RETURNING *`,
      [teamId]
    );
    channel = created.rows[0] || (await client.query(`SELECT * FROM messaging.team_channels WHERE team_id = $1`, [teamId])).rows[0];
  }

  const channelRole = teamMember.is_captain ? 'captain' : 'member';
  const cmRes = await client.query(
    `SELECT * FROM messaging.team_channel_members
     WHERE channel_id = $1 AND user_id = $2 AND removed_at IS NULL
     LIMIT 1`,
    [channel.id, userId]
  );
  let channelMember = cmRes.rows[0];
  if (!channelMember) {
    const inserted = await client.query(
      `INSERT INTO messaging.team_channel_members (channel_id, user_id, role, joined_at)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [channel.id, userId, channelRole, teamMember.joined_at || new Date()]
    );
    channelMember = inserted.rows[0];
  }

  return { channel, channelMember };
}

async function getTeamMessages(teamId, userId, { limit = 50 }) {
  return db.withTransaction(async (client) => {
    const { channel, channelMember } = await ensureTeamChannelAndMembership(client, teamId, userId);

    // PRD Sec 3.2: New members do not see pre-join history by default
    const { rows } = await client.query(
      `SELECT * FROM messaging.team_messages
       WHERE channel_id = $1
         AND deleted_at IS NULL
         AND created_at >= $2
       ORDER BY seq_number DESC
       LIMIT $3`,
      [channel.id, channelMember.joined_at, Math.min(Number(limit) || 50, 100)]
    );
    return { channel, messages: rows.reverse() };
  });
}

async function sendTeamMessage(teamId, userId, { content, replyToId = null, isPinned = false }, correlationId) {
  return db.withTransaction(async (client) => {
    const { channel, channelMember } = await ensureTeamChannelAndMembership(client, teamId, userId);
    if (channelMember.is_muted) {
      throw new ForbiddenError('You are muted in this team channel');
    }
    if (isPinned && !['captain', 'manager'].includes(channelMember.role)) {
      throw new ForbiddenError('Only captains or managers can pin messages');
    }

    const chLock = await client.query(
      `SELECT last_message_seq FROM messaging.team_channels WHERE id = $1 FOR UPDATE`,
      [channel.id]
    );
    const nextSeq = chLock.rows[0].last_message_seq + 1;

    const { rows } = await client.query(
      `INSERT INTO messaging.team_messages (
        channel_id, seq_number, sender_id, sender_role, content, reply_to_id, is_pinned
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING *`,
      [channel.id, nextSeq, userId, channelMember.role, content, replyToId, isPinned]
    );

    await client.query(
      `UPDATE messaging.team_channels SET last_message_seq = $2 WHERE id = $1`,
      [channel.id, nextSeq]
    );

    await publishEvent(client, {
      schema: 'messaging',
      aggregateType: 'team_channel',
      aggregateId: channel.id,
      eventType: 'team_message.sent',
      correlationId,
      payload: { teamId, channelId: channel.id, messageId: rows[0].id, senderId: userId },
    });

    emitToTeam(teamId, 'team:message', { teamId, message: rows[0] });
    return rows[0];
  });
}

async function deleteTeamMessage(teamId, userId, msgId) {
  return db.withTransaction(async (client) => {
    const { channel, channelMember } = await ensureTeamChannelAndMembership(client, teamId, userId);
    const msgRes = await client.query(
      `SELECT * FROM messaging.team_messages WHERE id = $1 AND channel_id = $2 AND deleted_at IS NULL`,
      [msgId, channel.id]
    );
    const msg = msgRes.rows[0];
    if (!msg) throw new NotFoundError('Message not found');

    const canModerate = ['captain', 'manager'].includes(channelMember.role);
    if (msg.sender_id !== userId && !canModerate) {
      throw new ForbiddenError('Not authorized to delete this message');
    }

    await client.query(`UPDATE messaging.team_messages SET deleted_at = NOW() WHERE id = $1`, [msgId]);
    emitToTeam(teamId, 'team:message_deleted', { teamId, messageId: msgId });
  });
}

module.exports = {
  updateMessagePreferences,
  sendDirectMessage,
  listConversations,
  respondToMessageRequest,
  getConversationMessages,
  getTeamMessages,
  sendTeamMessage,
  deleteTeamMessage,
};
