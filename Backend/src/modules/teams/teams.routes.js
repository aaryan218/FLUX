'use strict';

const express = require('express');
const { z } = require('zod');
const { validate } = require('../../shared/validation');
const { requireAuth } = require('../../shared/auth/middleware');
const schemas = require('./teams.schema');
const service = require('./teams.service');

const router = express.Router();
const uuidParam = z.object({ id: z.string().uuid() });

router.post('/', requireAuth, validate({ body: schemas.createTeamSchema }), async (req, res, next) => {
  try {
    const team = await service.createTeam(req.user.id, req.body, req.correlationId);
    return res.status(201).json({ success: true, data: { team }, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

router.get('/:id', validate({ params: uuidParam }), async (req, res, next) => {
  try {
    const team = await service.getTeamById(req.params.id);
    return res.status(200).json({ success: true, data: { team }, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

router.patch(
  '/:id',
  requireAuth,
  validate({ params: uuidParam, body: schemas.updateTeamSchema }),
  async (req, res, next) => {
    try {
      const team = await service.updateTeam(req.params.id, req.user.id, req.body, req.correlationId);
      return res.status(200).json({ success: true, data: { team }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.post('/:id/archive', requireAuth, validate({ params: uuidParam }), async (req, res, next) => {
  try {
    await service.archiveTeam(req.params.id, req.user.id, req.correlationId);
    return res.status(200).json({ success: true, message: 'Team archived', correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

router.post(
  '/:id/roster',
  requireAuth,
  validate({ params: uuidParam, body: schemas.addRosterMemberSchema }),
  async (req, res, next) => {
    try {
      const team = await service.addRosterMember(req.params.id, req.user.id, req.body, req.correlationId);
      return res.status(200).json({ success: true, data: { team }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.delete(
  '/:id/roster/:userId',
  requireAuth,
  validate({ params: z.object({ id: z.string().uuid(), userId: z.string().uuid() }) }),
  async (req, res, next) => {
    try {
      await service.removeRosterMember(req.params.id, req.user.id, req.params.userId, req.correlationId);
      return res.status(200).json({ success: true, message: 'Roster member updated', correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

module.exports = router;
