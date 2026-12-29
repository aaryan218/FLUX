'use strict';

const express = require('express');
const { z } = require('zod');
const { validate } = require('../../shared/validation');
const { requireAuth, requireRole } = require('../../shared/auth/middleware');
const schemas = require('./tournaments.schema');
const service = require('./tournaments.service');
const bracketsService = require('./brackets.service');

const router = express.Router();
const uuidParam = z.object({ id: z.string().uuid() });

router.post(
  '/organizers/apply',
  requireAuth,
  validate({ body: schemas.applyOrganizerSchema }),
  async (req, res, next) => {
    try {
      const organizer = await service.applyOrganizer(req.user.id, req.body, req.correlationId);
      return res.status(201).json({ success: true, data: { organizer }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/',
  requireAuth,
  validate({ body: schemas.createTournamentSchema }),
  async (req, res, next) => {
    try {
      const event = await service.createEvent(req.user.id, req.body);
      return res.status(201).json({ success: true, data: { event }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.get('/', async (req, res, next) => {
  try {
    const events = await service.listEvents(req.query);
    return res.status(200).json({ success: true, data: { events }, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

router.get(
  '/rankings/:gameId',
  validate({ params: z.object({ gameId: z.string().uuid() }) }),
  async (req, res, next) => {
    try {
      const rankings = await service.getBetaRankings(req.params.gameId, req.query);
      return res.status(200).json({ success: true, data: rankings, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.get('/:id', validate({ params: uuidParam }), async (req, res, next) => {
  try {
    const data = await service.getEventById(req.params.id);
    return res.status(200).json({ success: true, data, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

router.post(
  '/:id/register',
  requireAuth,
  validate({ params: uuidParam, body: schemas.registerTeamSchema }),
  async (req, res, next) => {
    try {
      const idempotencyKey = req.get('idempotency-key') || req.body.idempotencyKey;
      const result = await service.registerTeamForEvent(req.params.id, req.user.id, {
        teamId: req.body.teamId,
        idempotencyKey,
      });
      return res.status(result.idempotentReplay ? 200 : 201).json({
        success: true,
        data: result,
        correlationId: req.correlationId,
      });
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/:id/results',
  requireAuth,
  validate({ params: uuidParam, body: schemas.submitResultsSchema }),
  async (req, res, next) => {
    try {
      const result = await service.submitEventResults(req.params.id, req.user.id, req.body.results, req.correlationId);
      return res.status(200).json({ success: true, data: result, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/:id/results/finalize',
  requireAuth,
  requireRole('trust_safety', 'super_admin', 'organizer'),
  validate({ params: uuidParam }),
  async (req, res, next) => {
    try {
      const result = await service.finalizeVerifiedResults(req.params.id, req.correlationId);
      return res.status(200).json({ success: true, data: result, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

// Single-Elimination Brackets & Organizer Broadcasts
router.post('/:id/brackets/generate', requireAuth, validate({ params: uuidParam }), async (req, res, next) => {
  try {
    const bracket = await bracketsService.generateSingleElimBracket(req.params.id, req.user.id);
    return res.status(201).json({ success: true, data: bracket, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

router.get('/:id/brackets', validate({ params: uuidParam }), async (req, res, next) => {
  try {
    const matches = await bracketsService.getBracketMatches(req.params.id);
    return res.status(200).json({ success: true, data: { matches }, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
});

router.patch(
  '/:id/matches/:matchId',
  requireAuth,
  validate({
    params: z.object({ id: z.string().uuid(), matchId: z.string().uuid() }),
    body: z.object({
      scoreA: z.number().int().min(0),
      scoreB: z.number().int().min(0),
      winnerTeamId: z.string().uuid(),
    }),
  }),
  async (req, res, next) => {
    try {
      const match = await bracketsService.updateMatchResult(req.params.id, req.params.matchId, req.user.id, req.body);
      return res.status(200).json({ success: true, data: { match }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/:id/broadcast',
  requireAuth,
  validate({
    params: uuidParam,
    body: z.object({ message: z.string().trim().min(2).max(1000) }),
  }),
  async (req, res, next) => {
    try {
      const result = await bracketsService.broadcastToRegisteredTeams(req.params.id, req.user.id, req.body);
      return res.status(200).json({ success: true, data: result, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

module.exports = router;
