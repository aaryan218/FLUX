'use strict';

const express = require('express');
const { z } = require('zod');
const { validate } = require('../../shared/validation');
const { requireAuth } = require('../../shared/auth/middleware');
const service = require('./notifications.service');

const router = express.Router();

router.get('/', requireAuth, async (req, res, next) => {
  try {
    const items = await service.listNotifications(req.user.id, {
      unreadOnly: req.query.unreadOnly === 'true',
      limit: req.query.limit,
    });
    return res.status(200).json({ success: true, data: { notifications: items }, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

router.patch(
  '/:id/read',
  requireAuth,
  validate({ params: z.object({ id: z.string().uuid() }) }),
  async (req, res, next) => {
    try {
      const notification = await service.markRead(req.user.id, req.params.id);
      return res.status(200).json({ success: true, data: { notification }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.post('/read-all', requireAuth, async (req, res, next) => {
  try {
    await service.markAllRead(req.user.id);
    return res.status(200).json({ success: true, message: 'All notifications marked read', correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

router.get('/preferences', requireAuth, async (req, res, next) => {
  try {
    const preferences = await service.getPreferences(req.user.id);
    return res.status(200).json({ success: true, data: { preferences }, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

router.put(
  '/preferences',
  requireAuth,
  validate({
    body: z.object({
      pushEnabled: z.boolean().optional(),
      emailEnabled: z.boolean().optional(),
      inappEnabled: z.boolean().optional(),
      quietHoursStart: z.number().int().min(0).max(23).nullable().optional(),
      quietHoursEnd: z.number().int().min(0).max(23).nullable().optional(),
      timezone: z.string().trim().max(64).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      const preferences = await service.updatePreferences(req.user.id, req.body);
      return res.status(200).json({ success: true, data: { preferences }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/push-tokens',
  requireAuth,
  validate({
    body: z.object({
      token: z.string().trim().min(10).max(500),
      platform: z.enum(['web', 'android', 'ios']),
    }),
  }),
  async (req, res, next) => {
    try {
      const record = await service.registerPushToken(req.user.id, req.body);
      return res.status(201).json({ success: true, data: { pushToken: record }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.delete(
  '/push-tokens',
  requireAuth,
  validate({ body: z.object({ token: z.string().min(10) }) }),
  async (req, res, next) => {
    try {
      await service.removePushToken(req.user.id, req.body.token);
      return res.status(200).json({ success: true, message: 'Push token removed', correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

module.exports = router;
