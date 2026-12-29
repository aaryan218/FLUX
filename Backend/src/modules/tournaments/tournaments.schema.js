'use strict';

const { z } = require('zod');

const applyOrganizerSchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: z.string().trim().min(2).max(120).regex(/^[a-z0-9-]+$/),
  contactEmail: z.string().trim().email(),
  bio: z.string().trim().max(1000).optional(),
  socialProof: z.record(z.string().trim().max(300)).optional(),
  priorEventsProof: z.string().trim().max(1000).optional(),
});

const createTournamentSchema = z.object({
  gameId: z.string().uuid(),
  title: z.string().trim().min(3).max(160),
  description: z.string().trim().max(2000).optional(),
  format: z.enum(['single_elim', 'double_elim', 'round_robin', 'points_lobby']).default('single_elim'),
  isScrim: z.boolean().default(false),
  rules: z.string().trim().max(4000).optional(),
  region: z.string().trim().min(2).max(80).default('India'),
  state: z.string().trim().max(80).optional(),
  entryFeeInr: z.number().int().min(0).max(50000).default(0),
  prizePoolInr: z.number().int().min(0).max(10000000).default(0),
  maxTeams: z.number().int().min(2).max(256).default(16),
  rosterSizeRequired: z.number().int().min(1).max(10).default(4),
  startsAt: z.string().datetime(),
});

const registerTeamSchema = z.object({
  teamId: z.string().uuid(),
  idempotencyKey: z.string().trim().min(8).max(120).optional(),
});

const submitResultsSchema = z.object({
  results: z
    .array(
      z.object({
        teamId: z.string().uuid(),
        placement: z.number().int().min(1),
        pointsAwarded: z.number().min(0).optional(),
        prizeWonInr: z.number().int().min(0).default(0),
      })
    )
    .min(1),
});

module.exports = {
  applyOrganizerSchema,
  createTournamentSchema,
  registerTeamSchema,
  submitResultsSchema,
};
