'use strict';

const redis = require('./index');

const inFlight = new Map();

function applyJitter(ttlSeconds, jitterPct = 0.2) {
  if (!ttlSeconds || ttlSeconds <= 0) return 1;
  const spread = ttlSeconds * jitterPct;
  const offset = (Math.random() * 2 - 1) * spread;
  return Math.max(1, Math.round(ttlSeconds + offset));
}

/**
 * Cache-aside with Singleflight (request coalescing) and jittered TTL.
 * Prevents thundering-herd DB stampedes during tournament-day traffic spikes.
 */
async function getOrLoadWithCoalescing(key, ttlSeconds, loaderFn, { jitterPct = 0.2 } = {}) {
  const cached = await redis.getJson(key);
  if (cached !== null) {
    return { value: cached, cached: true, coalesced: false };
  }

  if (inFlight.has(key)) {
    const value = await inFlight.get(key);
    return { value, cached: false, coalesced: true };
  }

  const promise = (async () => {
    try {
      const fresh = await loaderFn();
      const jitteredTtl = applyJitter(ttlSeconds, jitterPct);
      await redis.setJson(key, fresh, jitteredTtl);
      return fresh;
    } finally {
      inFlight.delete(key);
    }
  })();

  inFlight.set(key, promise);
  const value = await promise;
  return { value, cached: false, coalesced: false };
}

module.exports = {
  applyJitter,
  getOrLoadWithCoalescing,
};
