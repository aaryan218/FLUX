'use strict';

const express = require('express');
const { z } = require('zod');
const { validate } = require('../../shared/validation');
const { requireAuth } = require('../../shared/auth/middleware');
const service = require('./voice.service');

const router = express.Router();
const teamParam = z.object({ teamId: z.string().uuid() });

router.post('/teams/:teamId/token', requireAuth, validate({ params: teamParam }), async (req, res, next) => {
  try {
    const data = await service.requestJoinToken(req.params.teamId, req.user);
    return res.status(200).json({ success: true, data, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

router.post(
  '/teams/:teamId/lock',
  requireAuth,
  validate({ params: teamParam, body: z.object({ locked: z.boolean() }) }),
  async (req, res, next) => {
    try {
      const room = await service.setRoomLock(req.params.teamId, req.user.id, req.body.locked);
      return res.status(200).json({ success: true, data: { room }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/teams/:teamId/kick/:userId',
  requireAuth,
  validate({ params: z.object({ teamId: z.string().uuid(), userId: z.string().uuid() }) }),
  async (req, res, next) => {
    try {
      await service.kickParticipant(req.params.teamId, req.user.id, req.params.userId);
      return res.status(200).json({ success: true, message: 'Participant kicked', correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.get('/teams/:teamId/presence', requireAuth, validate({ params: teamParam }), async (req, res, next) => {
  try {
    const presence = await service.getRoomPresence(req.params.teamId, req.user.id);
    return res.status(200).json({ success: true, data: presence, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

router.post(
  '/webhooks/provider',
  validate({
    body: z.object({
      event: z.enum(['participant_joined', 'participant_left']),
      roomName: z.string().min(3),
      userId: z.string().uuid(),
      participantSid: z.string().optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      const result = await service.handleProviderWebhook(
        req.body,
        req.headers['x-voice-signature'] || req.headers.authorization,
        req.rawBody
      );
      return res.status(200).json({ success: true, data: result, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

module.exports = router;
