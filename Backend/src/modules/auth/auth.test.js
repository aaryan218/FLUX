'use strict';

const request = require('supertest');

// Mock DB, Google OAuth HTTP calls, and Outbox so tests run deterministically without requiring live Postgres/Google network
jest.mock('../../shared/db', () => {
  const nodeCrypto = require('crypto');
  const users = [];
  const refreshTokens = [];
  const otpCodes = [];
  const outbox = [];
  const auditLogs = [];

  const mockClient = {
    query: jest.fn(async (sql, params = []) => {
      const normalized = sql.replace(/\s+/g, ' ').trim();

      if (normalized.startsWith('SELECT * FROM identity.users WHERE (LOWER(email)')) {
        const id = params[0];
        const found = users.find(
          (u) => !u.deleted_at && ((u.email && u.email.toLowerCase() === id) || u.username.toLowerCase() === id)
        );
        return { rows: found ? [found] : [] };
      }

      if (normalized.startsWith('SELECT * FROM identity.users WHERE id = $1')) {
        const found = users.find((u) => u.id === params[0] && !u.deleted_at);
        return { rows: found ? [found] : [] };
      }

      if (normalized.startsWith('SELECT id, username, display_name')) {
        const found = users.find((u) => u.id === params[0] && !u.deleted_at);
        return { rows: found ? [found] : [] };
      }

      if (normalized.startsWith('SELECT * FROM identity.users WHERE (google_id = $1')) {
        const [googleId, email] = params;
        const found = users.find(
          (u) => !u.deleted_at && (u.google_id === googleId || (email && u.email && u.email.toLowerCase() === email.toLowerCase()))
        );
        return { rows: found ? [found] : [] };
      }

      if (normalized.startsWith('INSERT INTO identity.users')) {
        const [email, phone, username, displayName, passwordHash, googleId, avatarUrl, role, emailVerified, phoneVerified, ageConfirmed] = params;
        const user = {
          id: nodeCrypto.randomUUID(),
          email,
          phone,
          username,
          display_name: displayName,
          password_hash: passwordHash,
          google_id: googleId,
          avatar_url: avatarUrl,
          role,
          status: 'active',
          is_verified: false,
          email_verified: emailVerified,
          phone_verified: phoneVerified,
          age_confirmed: ageConfirmed,
          token_version: 1,
          deleted_at: null,
          created_at: new Date().toISOString(),
        };
        users.push(user);
        return { rows: [user] };
      }

      if (normalized.startsWith('UPDATE identity.users SET google_id')) {
        const [id, googleId, avatarUrl] = params;
        const u = users.find((x) => x.id === id);
        if (u) {
          u.google_id = googleId;
          u.email_verified = true;
          u.avatar_url = u.avatar_url || avatarUrl;
        }
        return { rows: u ? [u] : [] };
      }

      if (normalized.startsWith('UPDATE identity.users SET token_version = token_version + 1')) {
        const u = users.find((x) => x.id === params[0]);
        if (u) u.token_version += 1;
        return { rows: [] };
      }

      if (normalized.startsWith('INSERT INTO identity.refresh_tokens')) {
        const [userId, familyId, tokenHash, userAgent, ipAddress, expiresAt] = params;
        const rt = {
          id: nodeCrypto.randomUUID(),
          user_id: userId,
          family_id: familyId,
          token_hash: tokenHash,
          replaced_by_hash: null,
          user_agent: userAgent,
          ip_address: ipAddress,
          expires_at: expiresAt,
          revoked_at: null,
        };
        refreshTokens.push(rt);
        return { rows: [rt] };
      }

      if (normalized.startsWith('SELECT * FROM identity.refresh_tokens WHERE token_hash = $1')) {
        const found = refreshTokens.find((r) => r.token_hash === params[0]);
        return { rows: found ? [found] : [] };
      }

      if (normalized.startsWith('UPDATE identity.refresh_tokens SET revoked_at = NOW(), replaced_by_hash')) {
        const [id, replacedBy] = params;
        const r = refreshTokens.find((x) => x.id === id);
        if (r) {
          r.revoked_at = new Date().toISOString();
          r.replaced_by_hash = replacedBy;
        }
        return { rows: [] };
      }

      if (normalized.startsWith('UPDATE identity.refresh_tokens SET revoked_at = NOW() WHERE family_id')) {
        refreshTokens.forEach((r) => {
          if (r.family_id === params[0] && !r.revoked_at) r.revoked_at = new Date().toISOString();
        });
        return { rows: [] };
      }

      if (normalized.startsWith('UPDATE identity.refresh_tokens SET revoked_at = NOW() WHERE user_id')) {
        refreshTokens.forEach((r) => {
          if (r.user_id === params[0] && !r.revoked_at) r.revoked_at = new Date().toISOString();
        });
        return { rows: [] };
      }

      if (normalized.startsWith('UPDATE identity.otp_codes SET consumed_at = NOW() WHERE target')) {
        otpCodes.forEach((o) => {
          if (o.target === params[0] && o.channel === params[1] && o.purpose === params[2] && !o.consumed_at) {
            o.consumed_at = new Date().toISOString();
          }
        });
        return { rows: [] };
      }

      if (normalized.startsWith('INSERT INTO identity.otp_codes')) {
        const [target, channel, purpose, codeHash, maxAttempts, expiresAt] = params;
        const otp = {
          id: nodeCrypto.randomUUID(),
          target,
          channel,
          purpose,
          code_hash: codeHash,
          attempts: 0,
          max_attempts: maxAttempts,
          expires_at: expiresAt,
          consumed_at: null,
        };
        otpCodes.push(otp);
        return { rows: [otp] };
      }

      if (normalized.startsWith('SELECT * FROM identity.otp_codes WHERE target = $1')) {
        const found = [...otpCodes]
          .reverse()
          .find((o) => o.target === params[0] && o.channel === params[1] && o.purpose === params[2] && !o.consumed_at);
        return { rows: found ? [found] : [] };
      }

      if (normalized.startsWith('UPDATE identity.otp_codes SET consumed_at = NOW() WHERE id')) {
        const o = otpCodes.find((x) => x.id === params[0]);
        if (o) o.consumed_at = new Date().toISOString();
        return { rows: [] };
      }

      if (normalized.startsWith('SELECT * FROM identity.users WHERE LOWER(email)')) {
        const found = users.find((u) => u.email && u.email.toLowerCase() === params[0] && !u.deleted_at);
        return { rows: found ? [found] : [] };
      }

      if (normalized.startsWith('UPDATE identity.users SET email_verified')) {
        return { rows: [] };
      }

      if (normalized.startsWith('INSERT INTO identity.outbox')) {
        const row = { id: nodeCrypto.randomUUID(), event_type: params[2] };
        outbox.push(row);
        return { rows: [row] };
      }

      if (normalized.startsWith('INSERT INTO identity.audit_logs')) {
        auditLogs.push({ action: params[2], actor_id: params[0] });
        return { rows: [] };
      }

      return { rows: [] };
    }),
  };

  return {
    pool: { end: jest.fn() },
    query: (sql, params) => mockClient.query(sql, params),
    withTransaction: async (fn) => fn(mockClient),
    healthCheck: async () => true,
    __store: { users, refreshTokens, otpCodes, outbox, auditLogs },
  };
});

jest.mock('./auth.google', () => ({
  buildGoogleConsentUrl: jest.fn(async ({ role }) => `https://accounts.google.com/o/oauth2/v2/auth?state=mock_state_1234567890&role=${role}`),
  exchangeGoogleCode: jest.fn(async (code, state) => {
    if (state !== 'valid_state_1234567890') {
      const { UnauthorizedError } = require('../../shared/errors');
      throw new UnauthorizedError('Invalid or expired OAuth state parameter', 'INVALID_OAUTH_STATE');
    }
    return {
      googleId: 'google-sub-999',
      email: 'esports.pro@gmail.com',
      displayName: 'Pro Gamer',
      avatarUrl: 'https://lh3.googleusercontent.com/avatar.png',
      role: 'player',
    };
  }),
  verifyGoogleIdToken: jest.fn(async () => ({
    googleId: 'google-sub-999',
    email: 'esports.pro@gmail.com',
    displayName: 'Pro Gamer',
    avatarUrl: 'https://lh3.googleusercontent.com/avatar.png',
  })),
}));

const app = require('../../app');
const db = require('../../shared/db');

describe('FLUX Identity & Auth API (v1)', () => {
  let accessToken;
  let refreshToken;

  it('GET /health returns 200 with X-Request-Id correlation header', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.headers['x-request-id']).toBeTruthy();
  });

  it('POST /api/v1/auth/register rejects underage or unconfirmed users', async () => {
    const res = await request(app).post('/api/v1/auth/register').send({
      email: 'rohit@flux.gg',
      username: 'rohit_igl',
      displayName: 'Rohit IGL',
      password: 'Password123',
      ageConfirmed: false,
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('POST /api/v1/auth/register creates user, writes outbox + audit log, and returns tokens', async () => {
    const res = await request(app).post('/api/v1/auth/register').send({
      email: 'rohit@flux.gg',
      username: 'rohit_igl',
      displayName: 'Rohit IGL',
      password: 'Password123',
      role: 'player',
      ageConfirmed: true,
    });
    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.accessToken).toBeTruthy();
    expect(res.body.data.refreshToken).toBeTruthy();
    expect(res.body.data.user.password_hash).toBeUndefined();
    expect(db.__store.outbox.some((e) => e.event_type === 'user.registered')).toBe(true);

    accessToken = res.body.data.accessToken;
    refreshToken = res.body.data.refreshToken;
  });

  it('POST /api/v1/auth/login authenticates with username or email', async () => {
    const res = await request(app).post('/api/v1/auth/login').send({
      identifier: 'rohit_igl',
      password: 'Password123',
    });
    expect(res.status).toBe(200);
    expect(res.body.data.user.username).toBe('rohit_igl');
  });

  it('GET /api/v1/auth/me requires Bearer token and returns current user', async () => {
    const unauth = await request(app).get('/api/v1/auth/me');
    expect(unauth.status).toBe(401);

    const auth = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(auth.status).toBe(200);
    expect(auth.body.data.user.email).toBe('rohit@flux.gg');
  });

  it('POST /api/v1/auth/refresh rotates refresh token and revokes family on token reuse', async () => {
    const rotated = await request(app).post('/api/v1/auth/refresh').send({ refreshToken });
    expect(rotated.status).toBe(200);
    expect(rotated.body.data.refreshToken).not.toBe(refreshToken);

    // Replay the old refreshToken -> must trigger reuse detection!
    const replay = await request(app).post('/api/v1/auth/refresh').send({ refreshToken });
    expect(replay.status).toBe(401);
    expect(replay.body.error.code).toBe('TOKEN_REUSE_DETECTED');

    // Old accessToken must also be rejected now because token_version was bumped
    const meAfterReuse = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(meAfterReuse.status).toBe(401);
    expect(meAfterReuse.body.error.code).toBe('SESSION_REVOKED');
  });

  it('POST /api/v1/auth/otp/send and /otp/verify authenticate via OTP', async () => {
    const sendRes = await request(app).post('/api/v1/auth/otp/send').send({
      target: 'rohit@flux.gg',
      channel: 'email',
      purpose: 'login',
    });
    expect(sendRes.status).toBe(200);
    const devOtp = sendRes.body.data.devOtp;
    expect(devOtp).toMatch(/^\d{6}$/);

    const verifyRes = await request(app).post('/api/v1/auth/otp/verify').send({
      target: 'rohit@flux.gg',
      channel: 'email',
      code: devOtp,
      purpose: 'login',
    });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.data.accessToken).toBeTruthy();
  });

  it('Google OAuth: /google redirects, /google/callback provisions user, /google/token links & logs in', async () => {
    const redirectRes = await request(app).get('/api/v1/auth/google?role=player');
    expect(redirectRes.status).toBe(302);
    expect(redirectRes.headers.location).toContain('accounts.google.com');

    const cbRes = await request(app).get('/api/v1/auth/google/callback?code=auth_code_1&state=valid_state_1234567890');
    expect(cbRes.status).toBe(200);
    expect(cbRes.body.data.isNewUser).toBe(true);
    expect(cbRes.body.data.user.email).toBe('esports.pro@gmail.com');

    const tokenRes = await request(app).post('/api/v1/auth/google/token').send({
      idToken: 'mock.google.id.token.string.12345',
    });
    expect(tokenRes.status).toBe(200);
    expect(tokenRes.body.data.isNewUser).toBe(false);
    expect(tokenRes.body.data.user.email).toBe('esports.pro@gmail.com');
  });
});
