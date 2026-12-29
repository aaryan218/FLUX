'use strict';

const Redis = require('ioredis');
const config = require('../config/env');

let client = null;
let isReady = false;
const memoryFallback = new Map();

function getRedisClient() {
  if (client || process.env.NODE_ENV === 'test') {
    return client;
  }

  client = new Redis(config.redisUrl, {
    maxRetriesPerRequest: 2,
    enableOfflineQueue: false,
    lazyConnect: true,
    retryStrategy: (times) => Math.min(times * 200, 3000),
  });

  client.on('ready', () => {
    isReady = true;
  });

  client.on('error', () => {
    isReady = false;
  });

  client.connect().catch(() => {
    isReady = false;
  });

  return client;
}

async function setWithTTL(key, value, ttlSeconds) {
  const redis = getRedisClient();
  if (redis && isReady) {
    await redis.set(key, value, 'EX', ttlSeconds);
    return;
  }
  memoryFallback.set(key, {
    value,
    expiresAt: Date.now() + ttlSeconds * 1000,
  });
}

async function getAndDelete(key) {
  const redis = getRedisClient();
  if (redis && isReady) {
    const val = await redis.get(key);
    if (val !== null) {
      await redis.del(key);
    }
    return val;
  }
  const entry = memoryFallback.get(key);
  memoryFallback.delete(key);
  if (!entry || entry.expiresAt < Date.now()) {
    return null;
  }
  return entry.value;
}

async function getJson(key) {
  const redis = getRedisClient();
  if (redis && isReady) {
    const raw = await redis.get(key);
    return raw ? JSON.parse(raw) : null;
  }
  const entry = memoryFallback.get(key);
  if (!entry || entry.expiresAt < Date.now()) {
    memoryFallback.delete(key);
    return null;
  }
  return JSON.parse(entry.value);
}

async function setJson(key, obj, ttlSeconds) {
  await setWithTTL(key, JSON.stringify(obj), ttlSeconds);
}

async function delKey(key) {
  const redis = getRedisClient();
  if (redis && isReady) {
    await redis.del(key);
    return;
  }
  memoryFallback.delete(key);
}

async function healthCheck() {
  const redis = getRedisClient();
  if (!redis || !isReady) return false;
  try {
    const pong = await redis.ping();
    return pong === 'PONG';
  } catch {
    return false;
  }
}

module.exports = {
  getRedisClient,
  setWithTTL,
  getAndDelete,
  getJson,
  setJson,
  delKey,
  healthCheck,
  isRedisReady: () => isReady,
};
