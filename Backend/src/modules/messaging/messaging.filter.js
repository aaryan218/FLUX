'use strict';

const { getRedisClient, isRedisReady } = require('../../shared/redis');

// Matches Indian (+91 / 10-digit starting 6-9) and generic international phone numbers
const PHONE_REGEX = /(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{3,5}\)?[\s.-]?)?\d{3,5}[\s.-]?\d{4,5}/g;

const localColdCount = new Map();

function containsPhoneNumber(text) {
  if (!text) return false;
  const matches = text.match(PHONE_REGEX);
  if (!matches) return false;
  return matches.some((m) => {
    const digits = m.replace(/\D/g, '');
    return digits.length >= 10 && digits.length <= 15;
  });
}

async function checkAndIncrementColdMessageQuota(userId, isVerified) {
  const dailyLimit = isVerified ? 25 : 5;
  const today = new Date().toISOString().slice(0, 10);
  const key = `cold_dm:${userId}:${today}`;

  const redis = getRedisClient();
  if (redis && isRedisReady()) {
    const count = await redis.incr(key);
    if (count === 1) {
      await redis.expire(key, 86400);
    }
    return { allowed: count <= dailyLimit, remaining: Math.max(0, dailyLimit - count) };
  }

  const current = (localColdCount.get(key) || 0) + 1;
  localColdCount.set(key, current);
  return { allowed: current <= dailyLimit, remaining: Math.max(0, dailyLimit - current) };
}

module.exports = {
  containsPhoneNumber,
  checkAndIncrementColdMessageQuota,
};
