'use strict';

const express = require('express');
const { z } = require('zod');
const { validate } = require('../../shared/validation');
const { requireAuth } = require('../../shared/auth/middleware');
const service = require('./messaging.service');

const router = express.Router();

router.put(
  '/preferences',
  requireAuth,
  validate({ body: z.object({ dmPolicy: z.enum(['anyone', 'connections_and_team', 'nobody']) }) }),
  async (req, res, next) => {
    try {
      const prefs = await service.updateMessagePreferences(req.user.id, req.body.dmPolicy);
      return res.status(200).json({ success: true, data: { preferences: prefs }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/dm',
  requireAuth,
  validate({
    body: z.object({
      recipientId: z.string().uuid(),
      content: z.string().trim().min(1).max(2000),
    }),
  }),
  async (req, res, next) => {
    try {
      const result = await service.sendDirectMessage(req.user, req.body, req.correlationId);
      return res.status(201).json({ success: true, data: result, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.get('/conversations', requireAuth, async (req, res, next) => {
  try {
    const conversations = await service.listConversations(req.user.id, 'accepted');
    return res.status(200).json({ success: true, data: { conversations }, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

router.get('/requests', requireAuth, async (req, res, next) => {
  try {
    const requests = await service.listConversations(req.user.id, 'pending_request');
    return res.status(200).json({ success: true, data: { requests }, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

router.post(
  '/conversations/:id/respond',
  requireAuth,
  validate({
    params: z.object({ id: z.string().uuid() }),
    body: z.object({ action: z.enum(['accept', 'decline']) }),
  }),
  async (req, res, next) => {
    try {
      const conversation = await service.respondToMessageRequest(req.params.id, req.user.id, req.body.action);
      return res.status(200).json({ success: true, data: { conversation }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.get(
  '/conversations/:id/messages',
  requireAuth,
  validate({ params: z.object({ id: z.string().uuid() }) }),
  async (req, res, next) => {
    try {
      const messages = await service.getConversationMessages(req.params.id, req.user.id, req.query);
      return res.status(200).json({ success: true, data: { messages }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

// Team Chatroom Endpoints
router.get(
  '/teams/:teamId/messages',
  requireAuth,
  validate({ params: z.object({ teamId: z.string().uuid() }) }),
  async (req, res, next) => {
    try {
      const data = await service.getTeamMessages(req.params.teamId, req.user.id, req.query);
      return res.status(200).json({ success: true, data, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/teams/:teamId/messages',
  requireAuth,
  validate({
    params: z.object({ teamId: z.string().uuid() }),
    body: z.object({
      content: z.string().trim().min(1).max(2000),
      replyToId: z.string().uuid().optional(),
      isPinned: z.boolean().optional().default(false),
    }),
  }),
  async (req, res, next) => {
    try {
      const message = await service.sendTeamMessage(req.params.teamId, req.user.id, req.body, req.correlationId);
      return res.status(201).json({ success: true, data: { message }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.delete(
  '/teams/:teamId/messages/:msgId',
  requireAuth,
  validate({ params: z.object({ teamId: z.string().uuid(), msgId: z.string().uuid() }) }),
  async (req, res, next) => {
    try {
      await service.deleteTeamMessage(req.params.teamId, req.user.id, req.params.msgId);
      return res.status(200).json({ success: true, message: 'Message deleted', correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

module.exports = router;
