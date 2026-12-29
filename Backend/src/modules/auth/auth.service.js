'use strict';

const crypto = require('crypto');
const bcrypt = require('bcrypt');
const { v4: uuidv4 } = require('uuid');
const db = require('../../shared/db');
const config = require('../../shared/config/env');
const { publishEvent } = require('../../shared/kafka/outbox');
const { signAccessToken, generateOpaqueToken, hashToken } = require('../../shared/auth/jwt');
const { invalidateAuthCache } = require('../../shared/auth/middleware');
const {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  UnauthorizedError,
} = require('../../shared/errors');
const repo = require('./auth.repository');
const googleAuth = require('./auth.google');

const BCRYPT_ROUNDS = 12;

function toUserDto(user) {
  return {
    id: user.id,
    email: user.email,
    phone: user.phone,
    username: user.username,
    displayName: user.display_name,
    avatarUrl: user.avatar_url,
    role: user.role,
    status: user.status,
    isVerified: user.is_verified,
    emailVerified: user.email_verified,
    phoneVerified: user.phone_verified,
    ageConfirmed: user.age_confirmed,
    createdAt: user.created_at,
  };
}

function getRefreshExpiryDate() {
  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + config.jwt.refreshExpiresDays);
  return expiresAt;
}

async function issueSessionTokens(client, user, { familyId = uuidv4(), userAgent = null, ipAddress = null } = {}) {
  const accessToken = signAccessToken(user);
  const rawRefreshToken = generateOpaqueToken(48);
  const tokenHash = hashToken(rawRefreshToken);

  await repo.insertRefreshToken(client, {
    userId: user.id,
    familyId,
    tokenHash,
    userAgent,
    ipAddress,
    expiresAt: getRefreshExpiryDate(),
  });

  return { accessToken, refreshToken: rawRefreshToken };
}

function sanitizeUsernameBase(input) {
  const cleaned = (input || 'player')
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 20);
  return cleaned.length >= 3 ? cleaned : 'flux_player';
}

async function register({ email, username, displayName, password, role, ageConfirmed, meta = {} }) {
  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

  return db.withTransaction(async (client) => {
    const existing = await repo.findUserByEmailOrUsername(email, client)
      || await repo.findUserByEmailOrUsername(username, client);
    if (existing) {
      throw new ConflictError('An account with this email or username already exists');
    }

    const user = await repo.createUser(client, {
      email,
      username,
      displayName,
      passwordHash,
      role,
      ageConfirmed,
    });

    const tokens = await issueSessionTokens(client, user, meta);

    await publishEvent(client, {
      schema: 'identity',
      aggregateType: 'user',
      aggregateId: user.id,
      eventType: 'user.registered',
      correlationId: meta.correlationId,
      payload: {
        userId: user.id,
        role: user.role,
        provider: 'password',
      },
    });

    await repo.writeAuditLog(client, {
      actorId: user.id,
      actorRole: user.role,
      action: 'AUTH_REGISTER',
      targetId: user.id,
      ipAddress: meta.ipAddress,
      correlationId: meta.correlationId,
      metadata: { provider: 'password' },
    });

    return { user: toUserDto(user), ...tokens };
  });
}

async function login({ identifier, password, meta = {} }) {
  const user = await repo.findUserByEmailOrUsername(identifier);
  if (!user || !user.password_hash) {
    throw new UnauthorizedError('Invalid credentials', 'INVALID_CREDENTIALS');
  }

  if (user.status !== 'active') {
    throw new ForbiddenError(`Account is ${user.status}`, 'ACCOUNT_RESTRICTED');
  }

  const valid = await bcrypt.compare(password, user.password_hash);
  if (!valid) {
    throw new UnauthorizedError('Invalid credentials', 'INVALID_CREDENTIALS');
  }

  return db.withTransaction(async (client) => {
    const tokens = await issueSessionTokens(client, user, meta);
    await repo.writeAuditLog(client, {
      actorId: user.id,
      actorRole: user.role,
      action: 'AUTH_LOGIN',
      targetId: user.id,
      ipAddress: meta.ipAddress,
      correlationId: meta.correlationId,
      metadata: { provider: 'password' },
    });
    return { user: toUserDto(user), ...tokens };
  });
}

async function refreshSession({ refreshToken, meta = {} }) {
  const tokenHash = hashToken(refreshToken);

  return db.withTransaction(async (client) => {
    const record = await repo.findRefreshTokenForUpdate(client, tokenHash);
    if (!record) {
      throw new UnauthorizedError('Invalid refresh token', 'INVALID_REFRESH_TOKEN');
    }

    // Refresh token reuse detection: revoke entire token family + bump token_version
    if (record.revoked_at) {
      await repo.revokeTokenFamily(client, record.family_id);
      await repo.bumpTokenVersion(client, record.user_id);
      await invalidateAuthCache(record.user_id);
      await repo.writeAuditLog(client, {
        actorId: record.user_id,
        actorRole: 'user',
        action: 'AUTH_REFRESH_REUSE_DETECTED',
        targetId: record.user_id,
        reasonCode: 'SECURITY_TOKEN_REPLAY',
        ipAddress: meta.ipAddress,
        correlationId: meta.correlationId,
        metadata: { familyId: record.family_id },
      });
      throw new UnauthorizedError('Refresh token reuse detected; session revoked', 'TOKEN_REUSE_DETECTED');
    }

    if (new Date(record.expires_at) < new Date()) {
      throw new UnauthorizedError('Refresh token expired', 'REFRESH_TOKEN_EXPIRED');
    }

    const user = await repo.findUserById(record.user_id, client);
    if (!user || user.status !== 'active') {
      throw new ForbiddenError('Account is not active', 'ACCOUNT_RESTRICTED');
    }

    const newRawRefreshToken = generateOpaqueToken(48);
    const newTokenHash = hashToken(newRawRefreshToken);
    await repo.markRefreshTokenRotated(client, record.id, newTokenHash);

    await repo.insertRefreshToken(client, {
      userId: user.id,
      familyId: record.family_id,
      tokenHash: newTokenHash,
      userAgent: meta.userAgent,
      ipAddress: meta.ipAddress,
      expiresAt: getRefreshExpiryDate(),
    });

    const accessToken = signAccessToken(user);
    return {
      user: toUserDto(user),
      accessToken,
      refreshToken: newRawRefreshToken,
    };
  });
}

async function logout({ userId, userRole, refreshToken, allSessions = false, meta = {} }) {
  return db.withTransaction(async (client) => {
    if (allSessions) {
      await repo.revokeAllUserRefreshTokens(client, userId);
      await repo.bumpTokenVersion(client, userId);
      await invalidateAuthCache(userId);
    } else if (refreshToken) {
      const record = await repo.findRefreshTokenForUpdate(client, hashToken(refreshToken));
      if (record && record.user_id === userId && !record.revoked_at) {
        await repo.revokeTokenFamily(client, record.family_id);
      }
    }

    await repo.writeAuditLog(client, {
      actorId: userId,
      actorRole: userRole,
      action: allSessions ? 'AUTH_LOGOUT_ALL' : 'AUTH_LOGOUT',
      targetId: userId,
      ipAddress: meta.ipAddress,
      correlationId: meta.correlationId,
    });
  });
}

async function changePassword({ userId, currentPassword, newPassword, meta = {} }) {
  return db.withTransaction(async (client) => {
    const user = await repo.findUserById(userId, client);
    if (!user || !user.password_hash) {
      throw new BadRequestError('Password change is not available for OAuth-only accounts without a password');
    }

    const valid = await bcrypt.compare(currentPassword, user.password_hash);
    if (!valid) {
      throw new UnauthorizedError('Current password is incorrect', 'INVALID_CREDENTIALS');
    }

    const newHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
    await repo.updatePasswordAndBumpVersion(client, userId, newHash);
    await repo.revokeAllUserRefreshTokens(client, userId);
    await invalidateAuthCache(userId);

    await publishEvent(client, {
      schema: 'identity',
      aggregateType: 'user',
      aggregateId: userId,
      eventType: 'user.password_changed',
      correlationId: meta.correlationId,
      payload: { userId },
    });

    await repo.writeAuditLog(client, {
      actorId: userId,
      actorRole: user.role,
      action: 'AUTH_PASSWORD_CHANGED',
      targetId: userId,
      ipAddress: meta.ipAddress,
      correlationId: meta.correlationId,
    });
  });
}

async function sendOtp({ target, channel, purpose }) {
  const code = String(crypto.randomInt(100000, 999999));
  const codeHash = hashToken(code);
  const expiresAt = new Date(Date.now() + config.otp.ttlMinutes * 60 * 1000);

  await db.withTransaction(async (client) => {
    await repo.createOtpCode(client, {
      target: channel === 'email' ? target.toLowerCase() : target,
      channel,
      purpose,
      codeHash,
      maxAttempts: config.otp.maxAttempts,
      expiresAt,
    });
  });

  // In production, enqueue RabbitMQ notification job (SMS/Email) here.
  return {
    message: `OTP sent to ${channel}`,
    expiresInSeconds: config.otp.ttlMinutes * 60,
    ...(config.isProd ? {} : { devOtp: code }),
  };
}

async function verifyOtp({ target, channel, code, purpose, username, displayName, ageConfirmed = false, meta = {} }) {
  const normalizedTarget = channel === 'email' ? target.toLowerCase() : target;

  return db.withTransaction(async (client) => {
    const otpRecord = await repo.findLatestActiveOtpForUpdate(client, {
      target: normalizedTarget,
      channel,
      purpose,
    });

    if (!otpRecord) {
      throw new UnauthorizedError('OTP not found or already used', 'OTP_INVALID');
    }
    if (new Date(otpRecord.expires_at) < new Date()) {
      throw new UnauthorizedError('OTP has expired', 'OTP_EXPIRED');
    }
    if (otpRecord.attempts >= otpRecord.max_attempts) {
      throw new UnauthorizedError('Maximum OTP attempts exceeded', 'OTP_LOCKED');
    }

    if (otpRecord.code_hash !== hashToken(code)) {
      await repo.incrementOtpAttempts(client, otpRecord.id);
      throw new UnauthorizedError('Invalid OTP code', 'OTP_INVALID');
    }

    await repo.consumeOtp(client, otpRecord.id);

    let user = await repo.findUserByContact(normalizedTarget, channel, client);
    let isNewUser = false;

    if (!user) {
      if (!ageConfirmed) {
        throw new BadRequestError('New accounts must confirm minimum age requirement');
      }
      isNewUser = true;
      const base = sanitizeUsernameBase(username || normalizedTarget.split('@')[0]);
      const finalUsername = username || `${base}_${crypto.randomBytes(3).toString('hex')}`;
      user = await repo.createUser(client, {
        email: channel === 'email' ? normalizedTarget : null,
        phone: channel === 'phone' ? normalizedTarget : null,
        username: finalUsername,
        displayName: displayName || finalUsername,
        emailVerified: channel === 'email',
        phoneVerified: channel === 'phone',
        ageConfirmed,
      });
    } else {
      if (user.status !== 'active') {
        throw new ForbiddenError(`Account is ${user.status}`, 'ACCOUNT_RESTRICTED');
      }
      const field = channel === 'email' ? 'email_verified' : 'phone_verified';
      await client.query(`UPDATE identity.users SET ${field} = TRUE, updated_at = NOW() WHERE id = $1`, [user.id]);
      user[field] = true;
    }

    const tokens = await issueSessionTokens(client, user, meta);

    if (isNewUser) {
      await publishEvent(client, {
        schema: 'identity',
        aggregateType: 'user',
        aggregateId: user.id,
        eventType: 'user.registered',
        correlationId: meta.correlationId,
        payload: { userId: user.id, role: user.role, provider: `otp_${channel}` },
      });
    }

    await repo.writeAuditLog(client, {
      actorId: user.id,
      actorRole: user.role,
      action: isNewUser ? 'AUTH_OTP_REGISTER' : 'AUTH_OTP_LOGIN',
      targetId: user.id,
      ipAddress: meta.ipAddress,
      correlationId: meta.correlationId,
      metadata: { channel },
    });

    return { user: toUserDto(user), isNewUser, ...tokens };
  });
}

async function upsertGoogleUser(googleProfile, meta = {}) {
  return db.withTransaction(async (client) => {
    let user = await repo.findUserByGoogleIdOrEmail(googleProfile.googleId, googleProfile.email, client);
    let isNewUser = false;

    if (!user) {
      isNewUser = true;
      const base = sanitizeUsernameBase(googleProfile.displayName || googleProfile.email.split('@')[0]);
      const username = `${base}_${crypto.randomBytes(3).toString('hex')}`;
      user = await repo.createUser(client, {
        email: googleProfile.email,
        username,
        displayName: googleProfile.displayName,
        googleId: googleProfile.googleId,
        avatarUrl: googleProfile.avatarUrl,
        role: googleProfile.role || 'player',
        emailVerified: true,
        ageConfirmed: true,
      });
    } else {
      if (user.status !== 'active') {
        throw new ForbiddenError(`Account is ${user.status}`, 'ACCOUNT_RESTRICTED');
      }
      if (!user.google_id) {
        user = await repo.linkGoogleAccount(client, user.id, googleProfile.googleId, googleProfile.avatarUrl);
      }
    }

    const tokens = await issueSessionTokens(client, user, meta);

    if (isNewUser) {
      await publishEvent(client, {
        schema: 'identity',
        aggregateType: 'user',
        aggregateId: user.id,
        eventType: 'user.registered',
        correlationId: meta.correlationId,
        payload: { userId: user.id, role: user.role, provider: 'google' },
      });
    }

    await repo.writeAuditLog(client, {
      actorId: user.id,
      actorRole: user.role,
      action: isNewUser ? 'AUTH_GOOGLE_REGISTER' : 'AUTH_GOOGLE_LOGIN',
      targetId: user.id,
      ipAddress: meta.ipAddress,
      correlationId: meta.correlationId,
    });

    return { user: toUserDto(user), isNewUser, ...tokens };
  });
}

async function getGoogleConsentUrl(role) {
  return googleAuth.buildGoogleConsentUrl({ role });
}

async function authenticateWithGoogleCode({ code, state, meta = {} }) {
  const googleProfile = await googleAuth.exchangeGoogleCode(code, state);
  return upsertGoogleUser(googleProfile, meta);
}

async function authenticateWithGoogleIdToken({ idToken, role, meta = {} }) {
  const googleProfile = await googleAuth.verifyGoogleIdToken(idToken);
  return upsertGoogleUser({ ...googleProfile, role }, meta);
}

async function getMe(userId) {
  const user = await repo.findUserById(userId);
  if (!user) {
    throw new UnauthorizedError('User not found');
  }
  return toUserDto(user);
}

async function exportMyData(userId) {
  const user = await repo.findUserById(userId);
  if (!user) throw new UnauthorizedError('User not found');

  const [profileRes, gameProfilesRes, notificationsRes] = await Promise.all([
    db.query(`SELECT * FROM profiles.player_profiles WHERE user_id = $1`, [userId]).catch(() => ({ rows: [] })),
    db.query(`SELECT * FROM profiles.player_game_profiles WHERE user_id = $1`, [userId]).catch(() => ({ rows: [] })),
    db.query(`SELECT id, type, title, body, is_read, created_at FROM notifications.items WHERE user_id = $1 ORDER BY created_at DESC LIMIT 200`, [userId]).catch(() => ({ rows: [] })),
  ]);

  return {
    exportedAt: new Date().toISOString(),
    account: toUserDto(user),
    profile: profileRes.rows[0] || null,
    gameProfiles: gameProfilesRes.rows,
    notifications: notificationsRes.rows,
  };
}

async function deleteAccount({ userId, userRole, meta = {} }) {
  return db.withTransaction(async (client) => {
    const user = await repo.findUserById(userId, client);
    if (!user) throw new UnauthorizedError('User not found');

    const anonymizedUsername = `deleted_${userId.slice(0, 8)}`;
    await client.query(
      `UPDATE identity.users
       SET email = NULL,
           phone = NULL,
           google_id = NULL,
           password_hash = NULL,
           username = $2,
           display_name = 'Deleted Player',
           avatar_url = NULL,
           status = 'deleted',
           token_version = token_version + 1,
           deleted_at = NOW(),
           updated_at = NOW()
       WHERE id = $1`,
      [userId, anonymizedUsername]
    );

    await repo.revokeAllUserRefreshTokens(client, userId);
    await invalidateAuthCache(userId);

    await publishEvent(client, {
      schema: 'identity',
      aggregateType: 'user',
      aggregateId: userId,
      eventType: 'user.deleted',
      correlationId: meta.correlationId,
      payload: { userId }, // PII-free reference ID per Section 13
    });

    await repo.writeAuditLog(client, {
      actorId: userId,
      actorRole: userRole,
      action: 'AUTH_ACCOUNT_DELETED',
      targetId: userId,
      reasonCode: 'USER_REQUESTED_DELETION',
      ipAddress: meta.ipAddress,
      correlationId: meta.correlationId,
    });

    return { deleted: true, userId };
  });
}

module.exports = {
  register,
  login,
  refreshSession,
  logout,
  changePassword,
  sendOtp,
  verifyOtp,
  getGoogleConsentUrl,
  authenticateWithGoogleCode,
  authenticateWithGoogleIdToken,
  getMe,
  exportMyData,
  deleteAccount,
  toUserDto,
};
