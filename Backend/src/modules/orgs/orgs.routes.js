'use strict';

const express = require('express');
const { z } = require('zod');
const db = require('../../shared/db');
const { validate } = require('../../shared/validation');
const { requireAuth } = require('../../shared/auth/middleware');
const { ForbiddenError, NotFoundError } = require('../../shared/errors');

const createOrgSchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: z.string().trim().min(2).max(120).regex(/^[a-z0-9-]+$/),
  logoUrl: z.string().url().max(500).nullable().optional(),
  description: z.string().trim().max(1000).nullable().optional(),
  region: z.string().trim().min(2).max(80).default('India'),
  state: z.string().trim().max(80).nullable().optional(),
  socialLinks: z.record(z.string().trim().max(300)).optional(),
});

const updateOrgSchema = createOrgSchema.omit({ slug: true }).partial();

const router = express.Router();

router.post('/', requireAuth, validate({ body: createOrgSchema }), async (req, res, next) => {
  try {
    const b = req.body;
    const { rows } = await db.query(
      `INSERT INTO profiles.organizations (owner_id, name, slug, logo_url, description, region, state, social_links)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [req.user.id, b.name, b.slug, b.logoUrl ?? null, b.description ?? null, b.region, b.state ?? null, JSON.stringify(b.socialLinks || {})]
    );
    return res.status(201).json({ success: true, data: { organization: rows[0] }, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.params.id);
    const { rows } = await db.query(
      isUuid
        ? `SELECT * FROM profiles.organizations WHERE id = $1 AND status = 'active' LIMIT 1`
        : `SELECT * FROM profiles.organizations WHERE slug = $1 AND status = 'active' LIMIT 1`,
      [req.params.id]
    );
    if (!rows[0]) {
      return next(new NotFoundError('Organization not found'));
    }

    const org = rows[0];
    const teamsRes = await db.query(
      `SELECT t.*, g.slug AS game_slug, g.name AS game_name, g.short_name AS game_short_name
       FROM profiles.teams t
       JOIN profiles.games g ON g.id = t.game_id
       WHERE t.organization_id = $1 AND t.status = 'active'
       ORDER BY t.created_at DESC`,
      [org.id]
    );

    return res.status(200).json({
      success: true,
      data: { organization: org, teams: teamsRes.rows },
      correlationId: req.correlationId,
    });
  } catch (err) {
    return next(err);
  }
});

router.patch(
  '/:id',
  requireAuth,
  validate({ params: z.object({ id: z.string().uuid() }), body: updateOrgSchema }),
  async (req, res, next) => {
    try {
      const existing = await db.query(`SELECT * FROM profiles.organizations WHERE id = $1`, [req.params.id]);
      if (!existing.rows[0]) return next(new NotFoundError('Organization not found'));
      if (existing.rows[0].owner_id !== req.user.id) {
        return next(new ForbiddenError('Only the organization owner can update it'));
      }

      const b = req.body;
      const { rows } = await db.query(
        `UPDATE profiles.organizations
         SET name = COALESCE($2, name),
             logo_url = COALESCE($3, logo_url),
             description = COALESCE($4, description),
             region = COALESCE($5, region),
             state = COALESCE($6, state),
             social_links = COALESCE($7, social_links),
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [
          req.params.id,
          b.name ?? null,
          b.logoUrl ?? null,
          b.description ?? null,
          b.region ?? null,
          b.state ?? null,
          b.socialLinks ? JSON.stringify(b.socialLinks) : null,
        ]
      );
      return res.status(200).json({ success: true, data: { organization: rows[0] }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

module.exports = router;
