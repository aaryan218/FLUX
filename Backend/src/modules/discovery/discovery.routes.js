'use strict';

const express = require('express');
const crypto = require('crypto');
const { z } = require('zod');
const db = require('../../shared/db');
const { getOrLoadWithCoalescing } = require('../../shared/redis/cache');
const { validate } = require('../../shared/validation');

const playerSearchSchema = z.object({
  game: z.string().trim().optional(),
  role: z.string().trim().optional(),
  experience: z.enum(['amateur', 'semi-pro', 'pro']).optional(),
  region: z.string().trim().optional(),
  state: z.string().trim().optional(),
  lookingForTeam: z.enum(['true', 'false']).optional(),
  q: z.string().trim().max(80).optional(),
  cursor: z.string().datetime().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

const teamSearchSchema = z.object({
  game: z.string().trim().optional(),
  requiredRole: z.string().trim().optional(),
  region: z.string().trim().optional(),
  state: z.string().trim().optional(),
  lookingForPlayers: z.enum(['true', 'false']).optional(),
  q: z.string().trim().max(80).optional(),
  cursor: z.string().datetime().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

function hashQueryKey(prefix, params) {
  const hash = crypto.createHash('sha1').update(JSON.stringify(params)).digest('hex');
  return `${prefix}:${hash}`;
}

const router = express.Router();

router.get('/players', validate({ query: playerSearchSchema }), async (req, res, next) => {
  try {
    const q = req.query;
    const cacheKey = hashQueryKey('search:players:v2', q);

    const { value: payload, cached, coalesced } = await getOrLoadWithCoalescing(
      cacheKey,
      30,
      async () => {
        const conditions = [`pp.status = 'active'`];
        const params = [];

        if (q.game) {
          const isUuid = /^[0-9a-f-]{36}$/i.test(q.game);
          params.push(q.game);
          conditions.push(isUuid ? `g.id = $${params.length}` : `g.slug = $${params.length}`);
        }
        if (q.role) {
          params.push(q.role);
          conditions.push(`LOWER(pgp.role) = LOWER($${params.length})`);
        }
        if (q.experience) {
          params.push(q.experience);
          conditions.push(`pgp.experience_level = $${params.length}`);
        }
        if (q.region) {
          params.push(q.region);
          conditions.push(`LOWER(pp.region) = LOWER($${params.length})`);
        }
        if (q.state) {
          params.push(q.state);
          conditions.push(`LOWER(pp.state) = LOWER($${params.length})`);
        }
        if (q.lookingForTeam) {
          params.push(q.lookingForTeam === 'true');
          conditions.push(`pgp.looking_for_team = $${params.length}`);
        }
        if (q.q) {
          params.push(`%${q.q}%`);
          const p = `$${params.length}`;
          conditions.push(`(pgp.ign ILIKE ${p} OR pp.username ILIKE ${p} OR pp.display_name ILIKE ${p})`);
        }
        // Keyset/cursor pagination avoids OFFSET scan degradation on deep pages
        if (q.cursor) {
          params.push(q.cursor);
          conditions.push(`pgp.updated_at < $${params.length}`);
        }

        const fetchLimit = q.limit + 1;
        params.push(fetchLimit);
        const limitParam = `$${params.length}`;
        const offsetClause = q.cursor ? '' : `OFFSET ${(q.page - 1) * q.limit}`;

        const sql = `
          SELECT pp.user_id, pp.username, pp.display_name, pp.avatar_url, pp.region, pp.state,
                 pp.availability, pp.is_verified,
                 pgp.id AS game_profile_id, pgp.ign, pgp.role, pgp.experience_level,
                 pgp.rank_tier, pgp.kd_ratio, pgp.looking_for_team, pgp.updated_at,
                 g.id AS game_id, g.slug AS game_slug, g.short_name AS game_short_name
          FROM profiles.player_game_profiles pgp
          JOIN profiles.player_profiles pp ON pp.user_id = pgp.user_id
          JOIN profiles.games g ON g.id = pgp.game_id
          WHERE ${conditions.join(' AND ')}
          ORDER BY pp.is_verified DESC, pgp.updated_at DESC
          LIMIT ${limitParam} ${offsetClause}
        `;

        const { rows } = await db.readQuery(sql, params);
        const hasMore = rows.length > q.limit;
        const items = hasMore ? rows.slice(0, q.limit) : rows;
        const nextCursor = hasMore && items[items.length - 1]?.updated_at
          ? new Date(items[items.length - 1].updated_at).toISOString()
          : null;

        return { items, page: q.page, limit: q.limit, hasMore, nextCursor };
      }
    );

    return res.status(200).json({
      success: true,
      data: payload,
      cached,
      coalesced,
      correlationId: req.correlationId,
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/teams', validate({ query: teamSearchSchema }), async (req, res, next) => {
  try {
    const q = req.query;
    const cacheKey = hashQueryKey('search:teams:v2', q);

    const { value: payload, cached, coalesced } = await getOrLoadWithCoalescing(
      cacheKey,
      30,
      async () => {
        const conditions = [`t.status = 'active'`];
        const params = [];

        if (q.game) {
          const isUuid = /^[0-9a-f-]{36}$/i.test(q.game);
          params.push(q.game);
          conditions.push(isUuid ? `g.id = $${params.length}` : `g.slug = $${params.length}`);
        }
        if (q.requiredRole) {
          params.push(q.requiredRole);
          conditions.push(`$${params.length} = ANY(t.required_roles)`);
        }
        if (q.region) {
          params.push(q.region);
          conditions.push(`LOWER(t.region) = LOWER($${params.length})`);
        }
        if (q.state) {
          params.push(q.state);
          conditions.push(`LOWER(t.state) = LOWER($${params.length})`);
        }
        if (q.lookingForPlayers) {
          params.push(q.lookingForPlayers === 'true');
          conditions.push(`t.looking_for_players = $${params.length}`);
        }
        if (q.q) {
          params.push(`%${q.q}%`);
          const p = `$${params.length}`;
          conditions.push(`(t.name ILIKE ${p} OR t.tag ILIKE ${p})`);
        }
        if (q.cursor) {
          params.push(q.cursor);
          conditions.push(`t.updated_at < $${params.length}`);
        }

        const fetchLimit = q.limit + 1;
        params.push(fetchLimit);
        const limitParam = `$${params.length}`;
        const offsetClause = q.cursor ? '' : `OFFSET ${(q.page - 1) * q.limit}`;

        const sql = `
          SELECT t.id, t.name, t.tag, t.logo_url, t.region, t.state, t.division,
                 t.looking_for_players, t.required_roles, t.availability, t.is_verified, t.updated_at,
                 g.id AS game_id, g.slug AS game_slug, g.short_name AS game_short_name,
                 (SELECT COUNT(*)::int FROM profiles.team_members tm
                  WHERE tm.team_id = t.id AND tm.status IN ('active', 'substitute')) AS active_members_count
          FROM profiles.teams t
          JOIN profiles.games g ON g.id = t.game_id
          WHERE ${conditions.join(' AND ')}
          ORDER BY t.is_verified DESC, t.updated_at DESC
          LIMIT ${limitParam} ${offsetClause}
        `;

        const { rows } = await db.readQuery(sql, params);
        const hasMore = rows.length > q.limit;
        const items = hasMore ? rows.slice(0, q.limit) : rows;
        const nextCursor = hasMore && items[items.length - 1]?.updated_at
          ? new Date(items[items.length - 1].updated_at).toISOString()
          : null;

        return { items, page: q.page, limit: q.limit, hasMore, nextCursor };
      }
    );

    return res.status(200).json({
      success: true,
      data: payload,
      cached,
      coalesced,
      correlationId: req.correlationId,
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
