'use strict';

const express = require('express');
const { z } = require('zod');
const { validate } = require('../../shared/validation');
const { requireAuth } = require('../../shared/auth/middleware');
const service = require('./recruitment.service');

const router = express.Router();

router.post(
  '/postings',
  requireAuth,
  validate({
    body: z.object({
      teamId: z.string().uuid(),
      role: z.string().trim().min(2).max(60),
      experienceLevel: z.enum(['amateur', 'semi-pro', 'pro']).default('amateur'),
      region: z.string().trim().max(80).optional(),
      description: z.string().trim().min(10).max(1000),
    }),
  }),
  async (req, res, next) => {
    try {
      const posting = await service.createPosting(req.user.id, req.body);
      return res.status(201).json({ success: true, data: { posting }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.get('/postings', async (req, res, next) => {
  try {
    const postings = await service.listOpenPostings(req.query);
    return res.status(200).json({ success: true, data: { postings }, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

router.post(
  '/apply',
  requireAuth,
  validate({
    body: z.object({
      teamId: z.string().uuid(),
      postingId: z.string().uuid().optional(),
      gameProfileId: z.string().uuid().optional(),
      pitch: z.string().trim().max(1000).optional(),
      vodLink: z.string().url().max(500).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      const application = await service.submitApplication(req.user.id, req.body, req.correlationId);
      return res.status(201).json({ success: true, data: { application }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.get(
  '/teams/:teamId/applications',
  requireAuth,
  validate({ params: z.object({ teamId: z.string().uuid() }) }),
  async (req, res, next) => {
    try {
      const applications = await service.listTeamApplications(req.params.teamId, req.user.id);
      return res.status(200).json({ success: true, data: { applications }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.patch(
  '/applications/:id',
  requireAuth,
  validate({
    params: z.object({ id: z.string().uuid() }),
    body: z.object({
      status: z.enum(['shortlisted', 'accepted', 'rejected', 'withdrawn']),
      decisionReason: z.string().trim().max(500).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      const application = await service.updateApplicationStatus(
        req.params.id,
        req.user.id,
        req.body,
        req.correlationId
      );
      return res.status(200).json({ success: true, data: { application }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/invitations',
  requireAuth,
  validate({
    body: z.object({
      teamId: z.string().uuid(),
      userId: z.string().uuid(),
      role: z.string().trim().min(2).max(60),
      message: z.string().trim().max(500).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      const invitation = await service.createInvitation(req.user.id, req.body, req.correlationId);
      return res.status(201).json({ success: true, data: { invitation }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.patch(
  '/invitations/:id',
  requireAuth,
  validate({
    params: z.object({ id: z.string().uuid() }),
    body: z.object({ action: z.enum(['accept', 'decline']) }),
  }),
  async (req, res, next) => {
    try {
      const invitation = await service.respondInvitation(
        req.params.id,
        req.user.id,
        req.body.action,
        req.correlationId
      );
      return res.status(200).json({ success: true, data: { invitation }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

module.exports = router;
