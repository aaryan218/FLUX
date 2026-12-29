'use strict';

const express = require('express');
const { z } = require('zod');
const { validate } = require('../../shared/validation');
const { requireAuth } = require('../../shared/auth/middleware');
const service = require('./relationships.service');

const router = express.Router();
const userIdParam = z.object({ targetUserId: z.string().uuid() });

router.get('/blocks', requireAuth, async (req, res, next) => {
  try {
    const blocks = await service.listBlockedUsers(req.user.id);
    return res.status(200).json({ success: true, data: { blocks }, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

router.post('/blocks/:targetUserId', requireAuth, validate({ params: userIdParam }), async (req, res, next) => {
  try {
    await service.blockUser(req.user.id, req.params.targetUserId, req.correlationId);
    return res.status(200).json({ success: true, message: 'User blocked', correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

router.delete('/blocks/:targetUserId', requireAuth, validate({ params: userIdParam }), async (req, res, next) => {
  try {
    await service.unblockUser(req.user.id, req.params.targetUserId);
    return res.status(200).json({ success: true, message: 'User unblocked', correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

router.get('/connections', requireAuth, async (req, res, next) => {
  try {
    const connections = await service.listConnections(req.user.id);
    return res.status(200).json({ success: true, data: { connections }, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

router.post('/connections/:targetUserId', requireAuth, validate({ params: userIdParam }), async (req, res, next) => {
  try {
    const connection = await service.sendConnectionRequest(req.user.id, req.params.targetUserId, req.correlationId);
    return res.status(201).json({ success: true, data: { connection }, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

router.patch(
  '/connections/:id',
  requireAuth,
  validate({
    params: z.object({ id: z.string().uuid() }),
    body: z.object({ action: z.enum(['accept', 'decline']) }),
  }),
  async (req, res, next) => {
    try {
      const connection = await service.respondConnectionRequest(
        req.params.id,
        req.user.id,
        req.body.action,
        req.correlationId
      );
      return res.status(200).json({ success: true, data: { connection }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

module.exports = router;
