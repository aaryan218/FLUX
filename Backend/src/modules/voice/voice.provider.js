'use strict';

const crypto = require('crypto');
const jwt = require('jsonwebtoken');

const LIVEKIT_URL = process.env.LIVEKIT_URL || 'wss://flux-voice.livekit.cloud';
const LIVEKIT_API_KEY = process.env.LIVEKIT_API_KEY || 'devkey';
const LIVEKIT_API_SECRET = process.env.LIVEKIT_API_SECRET || 'flux_livekit_dev_secret_change_in_prod';

/**
 * Generates a short-lived LiveKit-compatible JWT join token (works with both
 * LiveKit Cloud free tier and self-hosted LiveKit Server).
 */
function issueJoinToken({ roomName, userId, username, isCaptainOrManager = false, tokenVersion = 1, ttlSeconds = 900 }) {
  const payload = {
    iss: LIVEKIT_API_KEY,
    sub: userId,
    name: username,
    metadata: JSON.stringify({ tv: tokenVersion }),
    video: {
      roomJoin: true,
      room: roomName,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
      roomAdmin: isCaptainOrManager,
    },
  };

  const token = jwt.sign(payload, LIVEKIT_API_SECRET, {
    algorithm: 'HS256',
    expiresIn: ttlSeconds,
  });

  return {
    provider: 'livekit',
    url: LIVEKIT_URL,
    roomName,
    token,
    expiresInSeconds: ttlSeconds,
  };
}

function verifyWebhookSignature(rawBody, authHeader) {
  if (!authHeader) return false;
  const expected = crypto
    .createHmac('sha256', LIVEKIT_API_SECRET)
    .update(typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody))
    .digest('hex');
  return authHeader === expected || authHeader === `Bearer ${expected}`;
}

module.exports = {
  issueJoinToken,
  verifyWebhookSignature,
};
