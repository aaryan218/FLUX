'use strict';

const express = require('express');
const { z } = require('zod');
const { validate } = require('../../shared/validation');
const { requireAuth } = require('../../shared/auth/middleware');
const schemas = require('./players.schema');
const service = require('./players.service');

const router = express.Router();

router.get('/me', requireAuth, async (req, res, next) => {
  try {
    const profile = await service.getMyProfile(req.user);
    return res.status(200).json({ success: true, data: { profile }, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

router.put('/me', requireAuth, validate({ body: schemas.updateProfileSchema }), async (req, res, next) => {
  try {
    const profile = await service.updateMyProfile(req.user, req.body, req.correlationId);
    return res.status(200).json({ success: true, data: { profile }, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

router.put(
  '/me/game-profiles',
  requireAuth,
  validate({ body: schemas.upsertGameProfileSchema }),
  async (req, res, next) => {
    try {
      const profile = await service.upsertMyGameProfile(req.user, req.body, req.correlationId);
      return res.status(200).json({ success: true, data: { profile }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.delete(
  '/me/game-profiles/:gameId',
  requireAuth,
  validate({ params: z.object({ gameId: z.string().uuid() }) }),
  async (req, res, next) => {
    try {
      await service.removeMyGameProfile(req.user.id, req.params.gameId);
      return res.status(200).json({ success: true, message: 'Game profile removed', correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.get('/:id', async (req, res, next) => {
  try {
    const profile = await service.getPublicProfile(req.params.id, req.user?.id || null);
    return res.status(200).json({ success: true, data: { profile }, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
