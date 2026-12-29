'use strict';

const db = require('../../shared/db');
const { getRedisClient, isRedisReady } = require('../../shared/redis');

const FEED_MAX_ITEMS = 500;
const FANOUT_ON_WRITE_THRESHOLD = 10000;
const localFeeds = new Map();

function feedKey(userId) {
  return `feed:user:${userId}`;
}

/**
 * Hybrid fan-out: pushes item IDs into followers' capped Redis sorted sets
 * when the author is below the celebrity threshold (10,000 followers).
 * High-follower accounts are merged at read time instead.
 */
async function fanOutPostToFollowers({ authorId, postId, followerIds = [], timestampMs = Date.now() }) {
  if (followerIds.length > FANOUT_ON_WRITE_THRESHOLD) {
    return { strategy: 'fanout_on_read', pushed: 0 };
  }

  const redis = getRedisClient();
  for (const followerId of followerIds) {
    const key = feedKey(followerId);
    if (redis && isRedisReady()) {
      await redis.zadd(key, timestampMs, postId);
      await redis.zremrangebyrank(key, 0, -(FEED_MAX_ITEMS + 1));
    } else {
      const list = localFeeds.get(key) || [];
      const filtered = list.filter((item) => item.postId !== postId);
      filtered.push({ postId, score: timestampMs });
      filtered.sort((a, b) => b.score - a.score);
      localFeeds.set(key, filtered.slice(0, FEED_MAX_ITEMS));
    }
  }

  return { strategy: 'fanout_on_write', pushed: followerIds.length };
}

async function getHybridFeed(userId, { limit = 20 } = {}) {
  const maxItems = Math.min(Number(limit) || 20, 50);
  const key = feedKey(userId);
  const redis = getRedisClient();

  let postIds = [];
  if (redis && isRedisReady()) {
    postIds = await redis.zrevrange(key, 0, maxItems - 1);
  } else {
    postIds = (localFeeds.get(key) || []).slice(0, maxItems).map((i) => i.postId);
  }

  if (postIds.length > 0) {
    const { rows } = await db.query(
      `SELECT p.*, pm.media_type, pm.cdn_url, pm.duration_sec
       FROM media.posts p
       JOIN media.post_media pm ON pm.post_id = p.id
       WHERE p.id = ANY($1::uuid[])
         AND p.moderation_status = 'published'
         AND p.visibility = 'public'
       ORDER BY p.created_at DESC`,
      [postIds]
    );
    if (rows.length > 0) {
      return { source: 'hybrid_cache', items: rows };
    }
  }

  // Cold-start / cache-loss fallback: latest published public posts
  const { rows } = await db.query(
    `SELECT p.*, pm.media_type, pm.cdn_url, pm.duration_sec
     FROM media.posts p
     JOIN media.post_media pm ON pm.post_id = p.id
     WHERE p.moderation_status = 'published'
       AND p.visibility = 'public'
     ORDER BY p.created_at DESC
     LIMIT $1`,
    [maxItems]
  );

  return { source: 'cold_start_fallback', items: rows };
}

module.exports = {
  FANOUT_ON_WRITE_THRESHOLD,
  fanOutPostToFollowers,
  getHybridFeed,
};
