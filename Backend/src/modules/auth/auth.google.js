'use strict';

const crypto = require('crypto');
const config = require('../../shared/config/env');
const { setWithTTL, getAndDelete } = require('../../shared/redis');
const { resilientFetch } = require('../../shared/http/resilientFetch');
const { BadRequestError, ServiceUnavailableError, UnauthorizedError } = require('../../shared/errors');

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
const GOOGLE_TOKENINFO_URL = 'https://oauth2.googleapis.com/tokeninfo';

function ensureGoogleConfigured() {
  if (!config.google.clientId || !config.google.clientSecret) {
    throw new ServiceUnavailableError(
      'Google OAuth is not configured on this server',
      'GOOGLE_OAUTH_UNCONFIGURED'
    );
  }
}

/**
 * Generates Google OAuth 2.0 consent URL with a single-use CSRF state token stored in Redis.
 */
async function buildGoogleConsentUrl({ role = 'player' } = {}) {
  ensureGoogleConfigured();

  const state = crypto.randomBytes(24).toString('hex');
  await setWithTTL(`oauth:google:state:${state}`, JSON.stringify({ role }), 600);

  const params = new URLSearchParams({
    client_id: config.google.clientId,
    redirect_uri: config.google.redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    access_type: 'offline',
    prompt: 'select_account',
    state,
  });

  return `${GOOGLE_AUTH_URL}?${params.toString()}`;
}

/**
 * Validates CSRF state, exchanges authorization code for tokens, and retrieves verified Google profile.
 */
async function exchangeGoogleCode(code, state) {
  ensureGoogleConfigured();

  const rawState = await getAndDelete(`oauth:google:state:${state}`);
  if (!rawState) {
    throw new UnauthorizedError('Invalid or expired OAuth state parameter', 'INVALID_OAUTH_STATE');
  }
  const stateData = JSON.parse(rawState);

  const tokenRes = await resilientFetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: config.google.clientId,
      client_secret: config.google.clientSecret,
      redirect_uri: config.google.redirectUri,
      grant_type: 'authorization_code',
    }),
  });

  if (!tokenRes.ok) {
    throw new UnauthorizedError('Failed to exchange Google authorization code', 'GOOGLE_CODE_EXCHANGE_FAILED');
  }

  const tokens = await tokenRes.json();
  if (!tokens.access_token) {
    throw new UnauthorizedError('Google did not return an access token', 'GOOGLE_TOKEN_MISSING');
  }

  const userRes = await resilientFetch(GOOGLE_USERINFO_URL, {
    headers: { Authorization: `Bearer ${tokens.access_token}` },
  });

  if (!userRes.ok) {
    throw new UnauthorizedError('Failed to fetch Google user profile', 'GOOGLE_PROFILE_FETCH_FAILED');
  }

  const profile = await userRes.json();
  if (!profile.sub || !profile.email || !profile.email_verified) {
    throw new BadRequestError('Google account must have a verified email address');
  }

  return {
    googleId: profile.sub,
    email: profile.email.toLowerCase(),
    displayName: profile.name || profile.email.split('@')[0],
    avatarUrl: profile.picture || null,
    role: stateData.role || 'player',
  };
}

/**
 * Verifies a Google ID Token directly (for SPA One-Tap or mobile Google Sign-In).
 */
async function verifyGoogleIdToken(idToken) {
  if (!config.google.clientId) {
    throw new ServiceUnavailableError('Google OAuth client ID is not configured', 'GOOGLE_OAUTH_UNCONFIGURED');
  }

  const res = await resilientFetch(`${GOOGLE_TOKENINFO_URL}?id_token=${encodeURIComponent(idToken)}`);
  if (!res.ok) {
    throw new UnauthorizedError('Invalid Google ID token', 'GOOGLE_ID_TOKEN_INVALID');
  }

  const payload = await res.json();
  if (payload.aud !== config.google.clientId) {
    throw new UnauthorizedError('Google ID token audience mismatch', 'GOOGLE_AUDIENCE_MISMATCH');
  }
  if (payload.email_verified !== 'true' && payload.email_verified !== true) {
    throw new BadRequestError('Google account email is not verified');
  }

  return {
    googleId: payload.sub,
    email: payload.email.toLowerCase(),
    displayName: payload.name || payload.email.split('@')[0],
    avatarUrl: payload.picture || null,
  };
}

module.exports = {
  buildGoogleConsentUrl,
  exchangeGoogleCode,
  verifyGoogleIdToken,
};
