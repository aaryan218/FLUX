'use strict';

const express = require('express');
const { z } = require('zod');
const { validate } = require('../../shared/validation');
const { requireAuth } = require('../../shared/auth/middleware');
const service = require('./media.service');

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

module.exports = router;
