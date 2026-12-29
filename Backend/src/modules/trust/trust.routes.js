'use strict';

const express = require('express');
const { z } = require('zod');
const { validate } = require('../../shared/validation');
const { requireAuth, requireRole } = require('../../shared/auth/middleware');
const service = require('./trust.service');

const router = express.Router();
const uuidParam = z.object({ id: z.string().uuid() });
const adminRoles = ['support_agent', 'trust_safety', 'super_admin'];

router.post(
  '/reports',
  requireAuth,
  validate({
    body: z.object({
      targetType: z.enum(['user', 'team', 'tournament', 'clip', 'message']),
      targetId: z.string().uuid(),
      reason: z.string().trim().min(3).max(120),
      details: z.string().trim().max(2000).optional(),
      evidenceUrls: z.array(z.string().url()).max(5).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      const report = await service.submitReport(req.user.id, req.body, req.correlationId);
      return res.status(201).json({ success: true, data: { report }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/disputes',
  requireAuth,
  validate({
    body: z.object({
      tournamentId: z.string().uuid(),
      matchResultId: z.string().uuid().optional(),
      reason: z.string().trim().min(10).max(2000),
      evidenceUrls: z.array(z.string().url()).max(5).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      const dispute = await service.raiseDispute(req.user.id, req.body, req.correlationId);
      return res.status(201).json({ success: true, data: { dispute }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

// Admin Moderation & Verification Queue
router.get('/admin/queue', requireAuth, requireRole(...adminRoles), async (req, res, next) => {
  try {
    const queue = await service.getAdminQueue();
    return res.status(200).json({ success: true, data: queue, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

router.post(
  '/admin/verifications/:id/decide',
  requireAuth,
  requireRole(...adminRoles),
  validate({
    params: uuidParam,
    body: z.object({
      decision: z.enum(['approved', 'rejected']),
      reviewNotes: z.string().trim().max(1000).optional(),
      reasonCode: z.string().trim().min(2).max(80),
    }),
  }),
  async (req, res, next) => {
    try {
      const verification = await service.decideVerification(req.params.id, req.user, req.body, {
        ipAddress: req.ip,
        correlationId: req.correlationId,
      });
      return res.status(200).json({ success: true, data: { verification }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/admin/disputes/:id/resolve',
  requireAuth,
  requireRole(...adminRoles),
  validate({
    params: uuidParam,
    body: z.object({
      decision: z.enum(['upheld', 'rejected']),
      resolutionNotes: z.string().trim().max(1000).optional(),
      reasonCode: z.string().trim().min(2).max(80),
    }),
  }),
  async (req, res, next) => {
    try {
      const dispute = await service.resolveDispute(req.params.id, req.user, req.body, {
        ipAddress: req.ip,
        correlationId: req.correlationId,
      });
      return res.status(200).json({ success: true, data: { dispute }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/admin/reports/:id/resolve',
  requireAuth,
  requireRole(...adminRoles),
  validate({
    params: uuidParam,
    body: z.object({
      status: z.enum(['resolved', 'dismissed']),
      resolutionNotes: z.string().trim().max(1000).optional(),
      reasonCode: z.string().trim().min(2).max(80),
    }),
  }),
  async (req, res, next) => {
    try {
      const report = await service.resolveReport(req.params.id, req.user, req.body, {
        ipAddress: req.ip,
        correlationId: req.correlationId,
      });
      return res.status(200).json({ success: true, data: { report }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

module.exports = router;
