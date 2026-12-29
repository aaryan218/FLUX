'use strict';

const jwt = require('jsonwebtoken');
const config = require('./config/env');
const { getOrLoadWithCoalescing, applyJitter } = require('./redis/cache');
const { resilientFetch } = require('./http/resilientFetch');

jest.mock('./db', () => {
  const user = {
    id: '11111111-1111-4111-8111-111111111111',
    username: 'perf_user',
    display_name: 'Perf',
    email: 'perf@flux.gg',
    role: 'player',
    status: 'active',
    is_verified: true,
    token_version: 1,
  };
  return {
    query: jest.fn(async () => ({ rows: [user] })),
    readQuery: jest.fn(async () => ({ rows: [user] })),
    __user: user,
  };
});

const db = require('./db');
const { requireAuth, invalidateAuthCache } = require('./auth/middleware');

describe('FLUX Performance Hardening Pack', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('Singleflight coalesces 20 concurrent cache misses into exactly 1 loader execution', async () => {
    const loader = jest.fn(async () => {
      await new Promise((r) => setTimeout(r, 30));
      return { hot: 'leaderboard' };
    });

    const results = await Promise.all(
      Array.from({ length: 20 }, () => getOrLoadWithCoalescing('sf:test:key', 30, loader))
    );

    expect(loader).toHaveBeenCalledTimes(1);
    expect(results.every((r) => r.value.hot === 'leaderboard')).toBe(true);
    expect(results.some((r) => r.coalesced === true)).toBe(true);

    // Subsequent call hits cache directly
    const cached = await getOrLoadWithCoalescing('sf:test:key', 30, loader);
    expect(cached.cached).toBe(true);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('applyJitter varies TTL within expected bounds', () => {
    for (let i = 0; i < 20; i++) {
      const ttl = applyJitter(100, 0.2);
      expect(ttl).toBeGreaterThanOrEqual(80);
      expect(ttl).toBeLessThanOrEqual(120);
    }
  });

  it('requireAuth caches user auth state in Redis and invalidates cleanly', async () => {
    const token = jwt.sign(
      { sub: db.__user.id, role: 'player', tv: 1 },
      config.jwt.accessSecret,
      { expiresIn: '15m', issuer: 'flux-identity', audience: 'flux-api' }
    );
    const makeReq = () => ({ headers: { authorization: `Bearer ${token}` } });

    await new Promise((resolve) => requireAuth(makeReq(), {}, resolve));
    expect(db.query).toHaveBeenCalledTimes(1);

    // 2nd call hits Redis/memory cache -> 0 additional DB queries!
    await new Promise((resolve) => requireAuth(makeReq(), {}, resolve));
    expect(db.query).toHaveBeenCalledTimes(1);

    // After invalidation -> queries DB again
    await invalidateAuthCache(db.__user.id);
    await new Promise((resolve) => requireAuth(makeReq(), {}, resolve));
    expect(db.query).toHaveBeenCalledTimes(2);
  });

  it('resilientFetch retries transient 503 responses and succeeds', async () => {
    const originalFetch = global.fetch;
    const mockFetch = jest
      .fn()
      .mockResolvedValueOnce({ status: 503, ok: false })
      .mockResolvedValueOnce({ status: 200, ok: true, json: async () => ({ ok: true }) });
    global.fetch = mockFetch;

    try {
      const res = await resilientFetch('https://example.com/api', {}, { retries: 2, baseDelayMs: 10 });
      expect(res.ok).toBe(true);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    } finally {
      global.fetch = originalFetch;
    }
  });
});
