'use strict';

const rateLimit = require('express-rate-limit');
const { RedisStore } = require('rate-limit-redis');
const config = require('../config/env');
const { getRedisClient, isRedisReady } = require('../redis');

function buildStore(prefix) {
  const redis = getRedisClient();
  if (!redis || !isRedisReady()) {
    return undefined; // Falls back to express-rate-limit MemoryStore cleanly
  }
  return new RedisStore({
    prefix,
    sendCommand: (...args) => redis.call(...args),
  });
}

function createLimiter({ windowMs, max, prefix, message }) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    skip: () => process.env.NODE_ENV === 'test',
    store: buildStore(prefix),
    handler: (req, res) => {
      res.status(429).json({
        success: false,
        error: {
          code: 'RATE_LIMITED',
          message: message || 'Too many requests, please try again later',
        },
        correlationId: req.correlationId || null,
      });
    },
  });
}

const apiLimiter = createLimiter({
  windowMs: config.rateLimit.windowMs,
  max: config.rateLimit.max,
  prefix: 'rl:api:',
});

const authStrictLimiter = createLimiter({
  windowMs: config.rateLimit.strictWindowMs,
  max: config.rateLimit.strictMax,
  prefix: 'rl:auth:',
  message: 'Too many authentication attempts, please wait before retrying',
});

module.exports = {
  apiLimiter,
  authStrictLimiter,
};
