'use strict';

const { UnauthorizedError, ForbiddenError } = require('../errors');
const { verifyAccessToken } = require('./jwt');
const db = require('../db');
const redis = require('../redis');

const AUTH_CACHE_TTL_SEC = 60;

function authCacheKey(userId) {
  return `auth:user:${userId}`;
}

async function invalidateAuthCache(userId) {
  if (!userId) return;
  await redis.delKey(authCacheKey(userId));
}

/**
 * Extracts and verifies the Bearer JWT, then checks cached user auth state
 * in Redis (60s TTL, invalidated immediately on logout/password/delete/reuse)
 * to eliminate per-request PostgreSQL hits.
 */
async function requireAuth(req, _res, next) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return next(new UnauthorizedError('Missing or malformed Authorization header'));
    }

    const token = authHeader.slice(7).trim();
    let decoded;
    try {
      decoded = verifyAccessToken(token);
    } catch {
      return next(new UnauthorizedError('Invalid or expired access token', 'TOKEN_INVALID'));
    }

    const cacheKey = authCacheKey(decoded.sub);
    let user = await redis.getJson(cacheKey);

    if (!user) {
      const { rows } = await db.query(
        `SELECT id, username, display_name, email, role, status, is_verified, token_version
         FROM identity.users
         WHERE id = $1 AND deleted_at IS NULL`,
        [decoded.sub]
      );
      user = rows[0] || null;
      if (user) {
        await redis.setJson(cacheKey, user, AUTH_CACHE_TTL_SEC);
      }
    }

    if (!user) {
      return next(new UnauthorizedError('Account no longer exists'));
    }
    if (user.status !== 'active') {
      return next(new ForbiddenError(`Account is ${user.status}`, 'ACCOUNT_RESTRICTED'));
    }
    if (user.token_version !== decoded.tv) {
      await invalidateAuthCache(decoded.sub);
      return next(new UnauthorizedError('Session has been revoked', 'SESSION_REVOKED'));
    }

    req.user = user;
    return next();
  } catch (err) {
    return next(err);
  }
}

function requireRole(...allowedRoles) {
  return (req, _res, next) => {
    if (!req.user) {
      return next(new UnauthorizedError());
    }
    if (!allowedRoles.includes(req.user.role)) {
      return next(new ForbiddenError('Insufficient permissions for this action'));
    }
    return next();
  };
}

module.exports = {
  requireAuth,
  requireRole,
  invalidateAuthCache,
};
