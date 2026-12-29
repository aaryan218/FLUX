'use strict';

const db = require('../../shared/db');

async function findUserByEmailOrUsername(identifier, client = db) {
  const normalized = identifier.toLowerCase();
  const { rows } = await client.query(
    `SELECT * FROM identity.users
     WHERE (LOWER(email) = $1 OR LOWER(username) = $1) AND deleted_at IS NULL
     LIMIT 1`,
    [normalized]
  );
  return rows[0] || null;
}

async function findUserById(id, client = db) {
  const { rows } = await client.query(
    `SELECT * FROM identity.users WHERE id = $1 AND deleted_at IS NULL LIMIT 1`,
    [id]
  );
  return rows[0] || null;
}

async function findUserByGoogleIdOrEmail(googleId, email, client = db) {
  const { rows } = await client.query(
    `SELECT * FROM identity.users
     WHERE (google_id = $1 OR (email IS NOT NULL AND LOWER(email) = LOWER($2)))
       AND deleted_at IS NULL
     LIMIT 1`,
    [googleId, email]
  );
  return rows[0] || null;
}

async function findUserByContact(target, channel, client = db) {
  const col = channel === 'email' ? 'LOWER(email)' : 'phone';
  const val = channel === 'email' ? target.toLowerCase() : target;
  const { rows } = await client.query(
    `SELECT * FROM identity.users WHERE ${col} = $1 AND deleted_at IS NULL LIMIT 1`,
    [val]
  );
  return rows[0] || null;
}

async function createUser(client, {
  email = null,
  phone = null,
  username,
  displayName,
  passwordHash = null,
  googleId = null,
  avatarUrl = null,
  role = 'player',
  emailVerified = false,
  phoneVerified = false,
  ageConfirmed = false,
}) {
  const { rows } = await client.query(
    `INSERT INTO identity.users (
      email, phone, username, display_name, password_hash, google_id,
      avatar_url, role, email_verified, phone_verified, age_confirmed
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
    RETURNING *`,
    [
      email ? email.toLowerCase() : null,
      phone,
      username,
      displayName,
      passwordHash,
      googleId,
      avatarUrl,
      role,
      emailVerified,
      phoneVerified,
      ageConfirmed,
    ]
  );
  return rows[0];
}

async function linkGoogleAccount(client, userId, googleId, avatarUrl) {
  const { rows } = await client.query(
    `UPDATE identity.users
     SET google_id = $2,
         email_verified = TRUE,
         avatar_url = COALESCE(avatar_url, $3),
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [userId, googleId, avatarUrl]
  );
  return rows[0];
}

async function updatePasswordAndBumpVersion(client, userId, newPasswordHash) {
  await client.query(
    `UPDATE identity.users
     SET password_hash = $2, token_version = token_version + 1, updated_at = NOW()
     WHERE id = $1`,
    [userId, newPasswordHash]
  );
}

async function bumpTokenVersion(client, userId) {
  await client.query(
    `UPDATE identity.users SET token_version = token_version + 1, updated_at = NOW() WHERE id = $1`,
    [userId]
  );
}

async function insertRefreshToken(client, { userId, familyId, tokenHash, userAgent, ipAddress, expiresAt }) {
  await client.query(
    `INSERT INTO identity.refresh_tokens (user_id, family_id, token_hash, user_agent, ip_address, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [userId, familyId, tokenHash, userAgent || null, ipAddress || null, expiresAt]
  );
}

async function findRefreshTokenForUpdate(client, tokenHash) {
  const { rows } = await client.query(
    `SELECT * FROM identity.refresh_tokens WHERE token_hash = $1 FOR UPDATE`,
    [tokenHash]
  );
  return rows[0] || null;
}

async function markRefreshTokenRotated(client, tokenId, replacedByHash) {
  await client.query(
    `UPDATE identity.refresh_tokens
     SET revoked_at = NOW(), replaced_by_hash = $2
     WHERE id = $1`,
    [tokenId, replacedByHash]
  );
}

async function revokeTokenFamily(client, familyId) {
  await client.query(
    `UPDATE identity.refresh_tokens SET revoked_at = NOW() WHERE family_id = $1 AND revoked_at IS NULL`,
    [familyId]
  );
}

async function revokeAllUserRefreshTokens(client, userId) {
  await client.query(
    `UPDATE identity.refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`,
    [userId]
  );
}

async function createOtpCode(client, { target, channel, purpose, codeHash, maxAttempts, expiresAt }) {
  // Invalidate previous unconsumed OTPs for same target+purpose
  await client.query(
    `UPDATE identity.otp_codes
     SET consumed_at = NOW()
     WHERE target = $1 AND channel = $2 AND purpose = $3 AND consumed_at IS NULL`,
    [target, channel, purpose]
  );

  const { rows } = await client.query(
    `INSERT INTO identity.otp_codes (target, channel, purpose, code_hash, max_attempts, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, expires_at`,
    [target, channel, purpose, codeHash, maxAttempts, expiresAt]
  );
  return rows[0];
}

async function findLatestActiveOtpForUpdate(client, { target, channel, purpose }) {
  const { rows } = await client.query(
    `SELECT * FROM identity.otp_codes
     WHERE target = $1 AND channel = $2 AND purpose = $3 AND consumed_at IS NULL
     ORDER BY created_at DESC
     LIMIT 1
     FOR UPDATE`,
    [target, channel, purpose]
  );
  return rows[0] || null;
}

async function incrementOtpAttempts(client, otpId) {
  await client.query(
    `UPDATE identity.otp_codes SET attempts = attempts + 1 WHERE id = $1`,
    [otpId]
  );
}

async function consumeOtp(client, otpId) {
  await client.query(
    `UPDATE identity.otp_codes SET consumed_at = NOW() WHERE id = $1`,
    [otpId]
  );
}

async function writeAuditLog(client, { actorId = null, actorRole = 'anonymous', action, targetId = null, reasonCode = null, metadata = {}, ipAddress = null, correlationId = null }) {
  await client.query(
    `INSERT INTO identity.audit_logs (
      actor_id, actor_role, action, target_id, reason_code, metadata, ip_address, correlation_id
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [actorId, actorRole, action, targetId, reasonCode, JSON.stringify(metadata), ipAddress, correlationId]
  );
}

module.exports = {
  findUserByEmailOrUsername,
  findUserById,
  findUserByGoogleIdOrEmail,
  findUserByContact,
  createUser,
  linkGoogleAccount,
  updatePasswordAndBumpVersion,
  bumpTokenVersion,
  insertRefreshToken,
  findRefreshTokenForUpdate,
  markRefreshTokenRotated,
  revokeTokenFamily,
  revokeAllUserRefreshTokens,
  createOtpCode,
  findLatestActiveOtpForUpdate,
  incrementOtpAttempts,
  consumeOtp,
  writeAuditLog,
};
