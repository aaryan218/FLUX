'use strict';

const express = require('express');
const { z } = require('zod');
const db = require('../../shared/db');
const redis = require('../../shared/redis');
const { validate } = require('../../shared/validation');
const { requireAuth, requireRole } = require('../../shared/auth/middleware');
const { NotFoundError } = require('../../shared/errors');

const CACHE_KEY = 'games:active:v1';

const createGameSchema = z.object({
  slug: z.string().trim().min(2).max(50).regex(/^[a-z0-9-]+$/),
  name: z.string().trim().min(2).max(100),
  shortName: z.string().trim().min(1).max(32),
  minRosterSize: z.number().int().min(1).max(20).default(4),
  maxRosterSize: z.number().int().min(1).max(20).default(6),
  roles: z.array(z.string().trim().min(1)).min(1),
  rankTiers: z.array(z.string().trim().min(1)).min(1),
  isPriority: z.boolean().default(false),
});

const updateGameSchema = createGameSchema.partial().extend({
  isActive: z.boolean().optional(),
});

const router = express.Router();

router.get('/', async (req, res, next) => {
  try {
    const cached = await redis.getJson(CACHE_KEY);
    if (cached) {
      return res.status(200).json({ success: true, data: { games: cached }, cached: true, correlationId: req.correlationId });
    }

    const { rows } = await db.query(
      `SELECT id, slug, name, short_name, min_roster_size, max_roster_size, roles, rank_tiers, is_priority
       FROM profiles.games
       WHERE is_active = TRUE
       ORDER BY is_priority DESC, name ASC`
    );

    await redis.setJson(CACHE_KEY, rows, 600);
    return res.status(200).json({ success: true, data: { games: rows }, cached: false, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

router.post(
  '/',
  requireAuth,
  requireRole('super_admin', 'trust_safety'),
  validate({ body: createGameSchema }),
  async (req, res, next) => {
    try {
      const b = req.body;
      const { rows } = await db.query(
        `INSERT INTO profiles.games (slug, name, short_name, min_roster_size, max_roster_size, roles, rank_tiers, is_priority)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING *`,
        [b.slug, b.name, b.shortName, b.minRosterSize, b.maxRosterSize, b.roles, b.rankTiers, b.isPriority]
      );
      await redis.delKey(CACHE_KEY);
      return res.status(201).json({ success: true, data: { game: rows[0] }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.patch(
  '/:id',
  requireAuth,
  requireRole('super_admin'),
  validate({ params: z.object({ id: z.string().uuid() }), body: updateGameSchema }),
  async (req, res, next) => {
    try {
      const b = req.body;
      const { rows } = await db.query(
        `UPDATE profiles.games
         SET name = COALESCE($2, name),
             short_name = COALESCE($3, short_name),
             min_roster_size = COALESCE($4, min_roster_size),
             max_roster_size = COALESCE($5, max_roster_size),
             roles = COALESCE($6, roles),
             rank_tiers = COALESCE($7, rank_tiers),
             is_priority = COALESCE($8, is_priority),
             is_active = COALESCE($9, is_active),
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [req.params.id, b.name, b.shortName, b.minRosterSize, b.maxRosterSize, b.roles, b.rankTiers, b.isPriority, b.isActive]
      );
      if (!rows[0]) {
        return next(new NotFoundError('Game not found'));
      }
      await redis.delKey(CACHE_KEY);
      return res.status(200).json({ success: true, data: { game: rows[0] }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

module.exports = router;
