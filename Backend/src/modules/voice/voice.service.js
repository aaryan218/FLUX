'use strict';

const db = require('../../shared/db');
const { emitToTeam } = require('../../shared/socket');
const { ForbiddenError, NotFoundError, UnauthorizedError } = require('../../shared/errors');
const voiceProvider = require('./voice.provider');

async function getActiveTeamMembership(client, teamId, userId) {
  const { rows } = await client.query(
    `SELECT role, is_captain FROM profiles.team_members
     WHERE team_id = $1 AND user_id = $2 AND status IN ('active', 'substitute')
     LIMIT 1`,
    [teamId, userId]
  );
  return rows[0] || null;
}

async function ensureVoiceRoom(client, teamId) {
  const { rows } = await client.query(
    `INSERT INTO messaging.voice_rooms (team_id, room_name, provider)
     VALUES ($1, $2, 'livekit')
     ON CONFLICT (team_id) DO NOTHING
     RETURNING *`,
    [teamId, `team_${teamId}`]
  );
  if (rows[0]) return rows[0];

  const existing = await client.query(`SELECT * FROM messaging.voice_rooms WHERE team_id = $1`, [teamId]);
  return existing.rows[0];
}

async function requestJoinToken(teamId, user) {
  return db.withTransaction(async (client) => {
    const membership = await getActiveTeamMembership(client, teamId, user.id);
    if (!membership) {
      throw new ForbiddenError('Only active team members can join this voice room');
    }

    const room = await ensureVoiceRoom(client, teamId);
    if (room.is_locked && !membership.is_captain) {
      throw new ForbiddenError('Voice room is currently locked by the team captain');
    }

    const credentials = voiceProvider.issueJoinToken({
      roomName: room.room_name,
      userId: user.id,
      username: user.username,
      isCaptainOrManager: Boolean(membership.is_captain),
      tokenVersion: room.token_version,
    });

    emitToTeam(teamId, 'voice:call_started', {
      teamId,
      roomName: room.room_name,
      startedBy: user.id,
    });

    return { room, ...credentials };
  });
}

async function setRoomLock(teamId, actorUserId, locked) {
  return db.withTransaction(async (client) => {
    const membership = await getActiveTeamMembership(client, teamId, actorUserId);
    if (!membership || !membership.is_captain) {
      throw new ForbiddenError('Only the team captain can lock or unlock the voice room');
    }

    const room = await ensureVoiceRoom(client, teamId);
    const { rows } = await client.query(
      `UPDATE messaging.voice_rooms
       SET is_locked = $2, token_version = token_version + 1, updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [room.id, locked]
    );

    emitToTeam(teamId, 'voice:room_lock_changed', { teamId, isLocked: locked });
    return rows[0];
  });
}

async function kickParticipant(teamId, actorUserId, targetUserId) {
  return db.withTransaction(async (client) => {
    const membership = await getActiveTeamMembership(client, teamId, actorUserId);
    if (!membership || !membership.is_captain) {
      throw new ForbiddenError('Only the team captain can kick participants');
    }

    const roomRes = await client.query(`SELECT * FROM messaging.voice_rooms WHERE team_id = $1`, [teamId]);
    const room = roomRes.rows[0];
    if (!room) throw new NotFoundError('Voice room not found');

    await client.query(
      `UPDATE messaging.voice_rooms SET token_version = token_version + 1, updated_at = NOW() WHERE id = $1`,
      [room.id]
    );

    await client.query(
      `UPDATE messaging.call_sessions
       SET left_at = NOW(),
           duration_sec = GREATEST(0, EXTRACT(EPOCH FROM (NOW() - joined_at))::int),
           kicked_by = $3
       WHERE room_id = $1 AND user_id = $2 AND left_at IS NULL`,
      [room.id, targetUserId, actorUserId]
    );

    emitToTeam(teamId, 'voice:participant_kicked', { teamId, userId: targetUserId, kickedBy: actorUserId });
  });
}

async function getRoomPresence(teamId, userId) {
  const membership = await getActiveTeamMembership(db, teamId, userId);
  if (!membership) throw new ForbiddenError('Not a member of this team');

  const roomRes = await db.query(`SELECT * FROM messaging.voice_rooms WHERE team_id = $1`, [teamId]);
  const room = roomRes.rows[0];
  if (!room) return { room: null, participants: [] };

  const { rows } = await db.query(
    `SELECT user_id, participant_sid, is_muted, joined_at
     FROM messaging.call_sessions
     WHERE room_id = $1 AND left_at IS NULL
     ORDER BY joined_at ASC`,
    [room.id]
  );
  return { room, participants: rows };
}

async function handleProviderWebhook(payload, signatureHeader, rawBody = null) {
  if (!voiceProvider.verifyWebhookSignature(rawBody || payload, signatureHeader)) {
    throw new UnauthorizedError('Invalid voice provider webhook signature');
  }

  const { event, roomName, userId, participantSid } = payload;
  const roomRes = await db.query(`SELECT * FROM messaging.voice_rooms WHERE room_name = $1`, [roomName]);
  const room = roomRes.rows[0];
  if (!room) return { ignored: true };

  if (event === 'participant_joined') {
    await db.query(
      `INSERT INTO messaging.call_sessions (room_id, user_id, participant_sid)
       VALUES ($1, $2, $3)`,
      [room.id, userId, participantSid || null]
    );
  } else if (event === 'participant_left') {
    await db.query(
      `UPDATE messaging.call_sessions
       SET left_at = NOW(),
           duration_sec = GREATEST(0, EXTRACT(EPOCH FROM (NOW() - joined_at))::int)
       WHERE room_id = $1 AND user_id = $2 AND left_at IS NULL`,
      [room.id, userId]
    );
  }

  emitToTeam(room.team_id, 'voice:presence_updated', { teamId: room.team_id, event, userId });
  return { processed: true };
}

module.exports = {
  requestJoinToken,
  setRoomLock,
  kickParticipant,
  getRoomPresence,
  handleProviderWebhook,
};
