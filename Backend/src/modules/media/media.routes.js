'use strict';

const express = require('express');
const { z } = require('zod');
const { validate } = require('../../shared/validation');
const { requireAuth } = require('../../shared/auth/middleware');
const service = require('./media.service');
const feedService = require('./feed.service');
const db = require('../../shared/db');
const { NotFoundError } = require('../../shared/errors');

const router = express.Router();
const uuidParam = z.object({ id: z.string().uuid() });

router.post(
  '/upload-url',
  requireAuth,
  validate({
    body: z.object({
      mediaType: z.enum(['photo', 'video']),
      mimeType: z.string().trim(),
      sizeBytes: z.number().int().positive(),
      durationSec: z.number().int().positive().max(60).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      const result = await service.requestUploadUrl(req.user.id, req.body);
      return res.status(200).json({ success: true, data: result, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/',
  requireAuth,
  validate({
    body: z.object({
      title: z.string().trim().min(2).max(140),
      caption: z.string().trim().max(1000).optional(),
      visibility: z.enum(['public', 'unlisted']).default('public'),
      teamId: z.string().uuid().optional(),
      gameId: z.string().uuid().optional(),
      media: z.object({
        mediaType: z.enum(['photo', 'video']),
        objectKey: z.string().min(5),
        cdnUrl: z.string().url(),
        mimeType: z.string(),
        durationSec: z.number().int().positive().max(60).optional(),
        sizeBytes: z.number().int().positive(),
      }),
    }),
  }),
  async (req, res, next) => {
    try {
      const result = await service.createPost(req.user.id, req.body, req.correlationId);
      return res.status(201).json({ success: true, data: result, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.get('/feed', requireAuth, async (req, res, next) => {
  try {
    const feed = await feedService.getHybridFeed(req.user.id, { limit: req.query.limit });
    return res.status(200).json({ success: true, data: feed, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

router.get('/', async (req, res, next) => {
  try {
    const posts = await service.listPublicPosts(req.query);
    return res.status(200).json({ success: true, data: { posts }, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

router.get('/:id', validate({ params: uuidParam }), async (req, res, next) => {
  try {
    const post = await service.getPostById(req.params.id, req.user?.id || null);
    return res.status(200).json({ success: true, data: { post }, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

router.patch(
  '/:id/visibility',
  requireAuth,
  validate({
    params: uuidParam,
    body: z.object({ visibility: z.enum(['public', 'unlisted']) }),
  }),
  async (req, res, next) => {
    try {
      const post = await service.updatePostVisibility(req.params.id, req.user.id, req.body.visibility);
      return res.status(200).json({ success: true, data: { post }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.delete('/:id', requireAuth, validate({ params: uuidParam }), async (req, res, next) => {
  try {
    await service.deletePost(req.params.id, req.user.id);
    return res.status(200).json({ success: true, message: 'Post removed', correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

// Post Likes & Comments
router.post('/:id/like', requireAuth, validate({ params: uuidParam }), async (req, res, next) => {
  try {
    const result = await db.withTransaction(async (client) => {
      const existing = await client.query(
        `SELECT id FROM media.post_likes WHERE post_id = $1 AND user_id = $2`,
        [req.params.id, req.user.id]
      );
      if (existing.rows[0]) {
        await client.query(`DELETE FROM media.post_likes WHERE id = $1`, [existing.rows[0].id]);
        const upd = await client.query(
          `UPDATE media.posts SET likes_count = GREATEST(0, likes_count - 1) WHERE id = $1 RETURNING likes_count`,
          [req.params.id]
        );
        return { liked: false, likesCount: upd.rows[0]?.likes_count ?? 0 };
      }

      await client.query(
        `INSERT INTO media.post_likes (post_id, user_id) VALUES ($1, $2)`,
        [req.params.id, req.user.id]
      );
      const upd = await client.query(
        `UPDATE media.posts SET likes_count = likes_count + 1 WHERE id = $1 RETURNING likes_count`,
        [req.params.id]
      );
      return { liked: true, likesCount: upd.rows[0]?.likes_count ?? 1 };
    });
    return res.status(200).json({ success: true, data: result, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

router.post(
  '/:id/comments',
  requireAuth,
  validate({ params: uuidParam, body: z.object({ content: z.string().trim().min(1).max(600) }) }),
  async (req, res, next) => {
    try {
      const post = await db.query(
        `SELECT id FROM media.posts WHERE id = $1 AND moderation_status = 'published'`,
        [req.params.id]
      );
      if (!post.rows[0]) return next(new NotFoundError('Published post not found'));

      const { rows } = await db.query(
        `INSERT INTO media.post_comments (post_id, author_id, content) VALUES ($1, $2, $3) RETURNING *`,
        [req.params.id, req.user.id, req.body.content]
      );
      return res.status(201).json({ success: true, data: { comment: rows[0] }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.get('/:id/comments', validate({ params: uuidParam }), async (req, res, next) => {
  try {
    const { rows } = await db.query(
      `SELECT * FROM media.post_comments WHERE post_id = $1 ORDER BY created_at ASC LIMIT 100`,
      [req.params.id]
    );
    return res.status(200).json({ success: true, data: { comments: rows }, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
