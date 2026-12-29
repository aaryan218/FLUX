'use strict';

const { UnauthorizedError, ForbiddenError } = require('../errors');
const { verifyAccessToken } = require('./jwt');
const db = require('../db');

/**
 * Extracts and verifies the Bearer JWT, then validates against the user's
 * current status and token_version so revoked sessions fail immediately.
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

    const { rows } = await db.query(
      `SELECT id, username, display_name, email, role, status, is_verified, token_version
       FROM identity.users
       WHERE id = $1 AND deleted_at IS NULL`,
      [decoded.sub]
    );

    const user = rows[0];
    if (!user) {
      return next(new UnauthorizedError('Account no longer exists'));
    }
    if (user.status !== 'active') {
      return next(new ForbiddenError(`Account is ${user.status}`, 'ACCOUNT_RESTRICTED'));
    }
    if (user.token_version !== decoded.tv) {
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
};
