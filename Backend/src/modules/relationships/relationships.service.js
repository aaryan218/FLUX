'use strict';

const db = require('../../shared/db');
const { publishEvent } = require('../../shared/kafka/outbox');
const { BadRequestError, ConflictError, ForbiddenError, NotFoundError } = require('../../shared/errors');

async function isBlockedBetween(userA, userB, client = db) {
  const { rows } = await client.query(
    `SELECT 1 FROM relationships.user_blocks
     WHERE (blocker_id = $1 AND blocked_id = $2)
        OR (blocker_id = $2 AND blocked_id = $1)
     LIMIT 1`,
    [userA, userB]
  );
  return rows.length > 0;
}

async function areConnected(userA, userB, client = db) {
  const { rows } = await client.query(
    `SELECT 1 FROM relationships.user_connections
     WHERE status = 'accepted'
       AND ((requester_id = $1 AND receiver_id = $2) OR (requester_id = $2 AND receiver_id = $1))
     LIMIT 1`,
    [userA, userB]
  );
  return rows.length > 0;
}

async function blockUser(blockerId, blockedId, correlationId) {
  if (blockerId === blockedId) {
    throw new BadRequestError('Cannot block yourself');
  }

  return db.withTransaction(async (client) => {
    await client.query(
      `INSERT INTO relationships.user_blocks (blocker_id, blocked_id)
       VALUES ($1, $2) ON CONFLICT (blocker_id, blocked_id) DO NOTHING`,
      [blockerId, blockedId]
    );

    // Decline/remove any connection between the two users
    await client.query(
      `UPDATE relationships.user_connections
       SET status = 'declined', updated_at = NOW()
       WHERE (requester_id = $1 AND receiver_id = $2) OR (requester_id = $2 AND receiver_id = $1)`,
      [blockerId, blockedId]
    );

    await publishEvent(client, {
      schema: 'relationships',
      aggregateType: 'user_block',
      aggregateId: blockerId,
      eventType: 'user.blocked',
      correlationId,
      payload: { blockerId, blockedId },
    });
  });
}

async function unblockUser(blockerId, blockedId) {
  const { rowCount } = await db.query(
    `DELETE FROM relationships.user_blocks WHERE blocker_id = $1 AND blocked_id = $2`,
    [blockerId, blockedId]
  );
  if (rowCount === 0) throw new NotFoundError('Block record not found');
}

async function listBlockedUsers(blockerId) {
  const { rows } = await db.query(
    `SELECT blocked_id, created_at FROM relationships.user_blocks WHERE blocker_id = $1 ORDER BY created_at DESC`,
    [blockerId]
  );
  return rows;
}

async function sendConnectionRequest(requesterId, receiverId, correlationId) {
  if (requesterId === receiverId) {
    throw new BadRequestError('Cannot connect with yourself');
  }

  return db.withTransaction(async (client) => {
    if (await isBlockedBetween(requesterId, receiverId, client)) {
      throw new ForbiddenError('Cannot send connection request to this user');
    }

    const existing = await client.query(
      `SELECT * FROM relationships.user_connections
       WHERE (requester_id = $1 AND receiver_id = $2) OR (requester_id = $2 AND receiver_id = $1)
       LIMIT 1`,
      [requesterId, receiverId]
    );
    if (existing.rows[0] && existing.rows[0].status !== 'declined') {
      throw new ConflictError('Connection or pending request already exists');
    }

    const { rows } = await client.query(
      `INSERT INTO relationships.user_connections (requester_id, receiver_id, status)
       VALUES ($1, $2, 'pending')
       ON CONFLICT (requester_id, receiver_id) DO UPDATE SET status = 'pending', updated_at = NOW()
       RETURNING *`,
      [requesterId, receiverId]
    );

    await publishEvent(client, {
      schema: 'relationships',
      aggregateType: 'user_connection',
      aggregateId: rows[0].id,
      eventType: 'connection.requested',
      correlationId,
      payload: { requesterId, receiverId },
    });

    return rows[0];
  });
}

async function respondConnectionRequest(connectionId, userId, action, correlationId) {
  return db.withTransaction(async (client) => {
    const { rows } = await client.query(
      `SELECT * FROM relationships.user_connections WHERE id = $1 FOR UPDATE`,
      [connectionId]
    );
    const conn = rows[0];
    if (!conn) throw new NotFoundError('Connection request not found');
    if (conn.receiver_id !== userId) {
      throw new ForbiddenError('Only the recipient can respond to this request');
    }
    if (conn.status !== 'pending') {
      throw new ConflictError(`Connection request is already ${conn.status}`);
    }

    const nextStatus = action === 'accept' ? 'accepted' : 'declined';
    const updated = await client.query(
      `UPDATE relationships.user_connections SET status = $2, updated_at = NOW() WHERE id = $1 RETURNING *`,
      [connectionId, nextStatus]
    );

    if (nextStatus === 'accepted') {
      await publishEvent(client, {
        schema: 'relationships',
        aggregateType: 'user_connection',
        aggregateId: connectionId,
        eventType: 'relationship.created',
        correlationId,
        payload: { requesterId: conn.requester_id, receiverId: conn.receiver_id },
      });
    }

    return updated.rows[0];
  });
}

async function listConnections(userId) {
  const { rows } = await db.query(
    `SELECT * FROM relationships.user_connections
     WHERE (requester_id = $1 OR receiver_id = $1) AND status = 'accepted'
     ORDER BY updated_at DESC`,
    [userId]
  );
  return rows;
}

module.exports = {
  isBlockedBetween,
  areConnected,
  blockUser,
  unblockUser,
  listBlockedUsers,
  sendConnectionRequest,
  respondConnectionRequest,
  listConnections,
};
