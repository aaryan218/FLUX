'use strict';

const express = require('express');
const { z } = require('zod');
const { validate } = require('../../shared/validation');
const { requireAuth } = require('../../shared/auth/middleware');
const service = require('./messaging.service');
const db = require('../../shared/db');
const { emitToTeam } = require('../../shared/socket');
const { ForbiddenError, NotFoundError } = require('../../shared/errors');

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

// Edit / Pin team message
router.patch(
  '/teams/:teamId/messages/:msgId',
  requireAuth,
  validate({
    params: z.object({ teamId: z.string().uuid(), msgId: z.string().uuid() }),
    body: z.object({
      content: z.string().trim().min(1).max(2000).optional(),
      isPinned: z.boolean().optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      const { teamId, msgId } = req.params;
      const memberRes = await db.query(
        `SELECT role, is_captain FROM profiles.team_members
         WHERE team_id = $1 AND user_id = $2 AND status IN ('active', 'substitute') LIMIT 1`,
        [teamId, req.user.id]
      );
      if (!memberRes.rows[0]) return next(new ForbiddenError('Not an active team member'));

      const isCaptain = Boolean(memberRes.rows[0].is_captain);
      const chRes = await db.query(`SELECT id FROM messaging.team_channels WHERE team_id = $1`, [teamId]);
      if (!chRes.rows[0]) return next(new NotFoundError('Team channel not found'));

      const msgRes = await db.query(
        `SELECT * FROM messaging.team_messages WHERE id = $1 AND channel_id = $2 AND deleted_at IS NULL`,
        [msgId, chRes.rows[0].id]
      );
      const msg = msgRes.rows[0];
      if (!msg) return next(new NotFoundError('Message not found'));

      if (req.body.content !== undefined && msg.sender_id !== req.user.id) {
        return next(new ForbiddenError('Only the author can edit message text'));
      }
      if (req.body.isPinned !== undefined && !isCaptain) {
        return next(new ForbiddenError('Only the team captain can pin or unpin messages'));
      }

      const updated = await db.query(
        `UPDATE messaging.team_messages
         SET content = COALESCE($2, content),
             is_pinned = COALESCE($3, is_pinned),
             edited_at = CASE WHEN $2 IS NOT NULL THEN NOW() ELSE edited_at END
         WHERE id = $1
         RETURNING *`,
        [msgId, req.body.content ?? null, req.body.isPinned ?? null]
      );
      emitToTeam(teamId, 'team:message_updated', { teamId, message: updated.rows[0] });
      return res.status(200).json({ success: true, data: { message: updated.rows[0] }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

// Update last_read_seq marker & return unread count
router.post(
  '/teams/:teamId/read',
  requireAuth,
  validate({
    params: z.object({ teamId: z.string().uuid() }),
    body: z.object({ lastReadSeq: z.number().int().min(0) }),
  }),
  async (req, res, next) => {
    try {
      const chRes = await db.query(`SELECT id, last_message_seq FROM messaging.team_channels WHERE team_id = $1`, [req.params.teamId]);
      if (!chRes.rows[0]) return next(new NotFoundError('Team channel not found'));

      await db.query(
        `UPDATE messaging.team_channel_members
         SET last_read_seq = GREATEST(last_read_seq, $3)
         WHERE channel_id = $1 AND user_id = $2 AND removed_at IS NULL`,
        [chRes.rows[0].id, req.user.id, req.body.lastReadSeq]
      );

      const unreadCount = Math.max(0, chRes.rows[0].last_message_seq - req.body.lastReadSeq);
      return res.status(200).json({ success: true, data: { lastReadSeq: req.body.lastReadSeq, unreadCount }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

// Toggle emoji reaction on DM or team message
router.post(
  '/messages/:msgId/reactions',
  requireAuth,
  validate({
    params: z.object({ msgId: z.string().uuid() }),
    body: z.object({
      scope: z.enum(['dm', 'team']).default('team'),
      emoji: z.string().trim().min(1).max(32),
    }),
  }),
  async (req, res, next) => {
    try {
      const existing = await db.query(
        `SELECT id FROM messaging.message_reactions
         WHERE message_id = $1 AND message_scope = $2 AND user_id = $3 AND emoji = $4`,
        [req.params.msgId, req.body.scope, req.user.id, req.body.emoji]
      );
      if (existing.rows[0]) {
        await db.query(`DELETE FROM messaging.message_reactions WHERE id = $1`, [existing.rows[0].id]);
        return res.status(200).json({ success: true, data: { reacted: false, emoji: req.body.emoji }, correlationId: req.correlationId });
      }
      await db.query(
        `INSERT INTO messaging.message_reactions (message_id, message_scope, user_id, emoji) VALUES ($1, $2, $3, $4)`,
        [req.params.msgId, req.body.scope, req.user.id, req.body.emoji]
      );
      return res.status(201).json({ success: true, data: { reacted: true, emoji: req.body.emoji }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

module.exports = router;
