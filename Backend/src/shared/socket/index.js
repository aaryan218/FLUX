'use strict';

const { Server } = require('socket.io');
const { createAdapter } = require('@socket.io/redis-adapter');
const Redis = require('ioredis');
const config = require('../config/env');
const { verifyAccessToken } = require('../auth/jwt');
const db = require('../db');

let ioInstance = null;

function initSocket(httpServer) {
  ioInstance = new Server(httpServer, {
    cors: {
      origin: config.corsOrigins,
      credentials: true,
    },
    pingTimeout: 20000,
    pingInterval: 25000,
  });

  // Attach Redis Pub/Sub adapter for horizontal WebSocket scaling across nodes
  if (process.env.NODE_ENV !== 'test' && config.redisUrl) {
    try {
      const pubClient = new Redis(config.redisUrl, { lazyConnect: true, maxRetriesPerRequest: 2 });
      const subClient = pubClient.duplicate();
      Promise.all([pubClient.connect(), subClient.connect()])
        .then(() => {
          ioInstance.adapter(createAdapter(pubClient, subClient));
          console.log('[socket] Redis Pub/Sub adapter attached');
        })
        .catch(() => {
          console.warn('[socket] Redis unavailable; running with local in-memory adapter');
        });
    } catch {
      // Fallback to default adapter
    }
  }

  // Authenticate every WebSocket connection with short-lived JWT + active status check
  ioInstance.use(async (socket, next) => {
    try {
      const rawToken =
        socket.handshake.auth?.token ||
        (socket.handshake.headers?.authorization || '').replace(/^Bearer\s+/i, '');

      if (!rawToken) {
        return next(new Error('Authentication required'));
      }

      const decoded = verifyAccessToken(rawToken);
      const { rows } = await db.query(
        `SELECT id, username, role, status, token_version FROM identity.users
         WHERE id = $1 AND deleted_at IS NULL`,
        [decoded.sub]
      );
      const user = rows[0];
      if (!user || user.status !== 'active' || user.token_version !== decoded.tv) {
        return next(new Error('Session invalid or revoked'));
      }

      socket.user = user;
      return next();
    } catch {
      return next(new Error('Invalid token'));
    }
  });

  ioInstance.on('connection', async (socket) => {
    const userId = socket.user.id;
    socket.join(`user:${userId}`);

    // Auto-join active team chat rooms
    try {
      const { rows } = await db.query(
        `SELECT team_id FROM profiles.team_members
         WHERE user_id = $1 AND status IN ('active', 'substitute')`,
        [userId]
      );
      for (const row of rows) {
        socket.join(`team:${row.team_id}`);
      }
    } catch {
      // Non-fatal if profiles schema isn't migrated yet
    }

    // Ephemeral typing indicators (never persisted)
    socket.on('typing:start', ({ targetType, targetId }) => {
      if (targetType === 'user' && targetId) {
        ioInstance.to(`user:${targetId}`).emit('typing:start', { fromUserId: userId });
      } else if (targetType === 'team' && targetId) {
        socket.to(`team:${targetId}`).emit('typing:start', { fromUserId: userId, teamId: targetId });
      }
    });

    socket.on('typing:stop', ({ targetType, targetId }) => {
      if (targetType === 'user' && targetId) {
        ioInstance.to(`user:${targetId}`).emit('typing:stop', { fromUserId: userId });
      } else if (targetType === 'team' && targetId) {
        socket.to(`team:${targetId}`).emit('typing:stop', { fromUserId: userId, teamId: targetId });
      }
    });
  });

  return ioInstance;
}

function getIO() {
  return ioInstance;
}

function emitToUser(userId, event, payload) {
  if (ioInstance) {
    ioInstance.to(`user:${userId}`).emit(event, payload);
  }
}

function emitToTeam(teamId, event, payload) {
  if (ioInstance) {
    ioInstance.to(`team:${teamId}`).emit(event, payload);
  }
}

module.exports = {
  initSocket,
  getIO,
  emitToUser,
  emitToTeam,
};
