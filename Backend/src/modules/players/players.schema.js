'use strict';

const { z } = require('zod');

const updateProfileSchema = z.object({
  displayName: z.string().trim().min(2).max(100).optional(),
  realName: z.string().trim().max(120).nullable().optional(),
  isRealNamePublic: z.boolean().optional(),
  avatarUrl: z.string().url().max(500).nullable().optional(),
  region: z.string().trim().min(2).max(80).optional(),
  state: z.string().trim().max(80).nullable().optional(),
  city: z.string().trim().max(80).nullable().optional(),
  languages: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
  availability: z.string().trim().min(2).max(120).optional(),
  bio: z.string().trim().max(600).nullable().optional(),
  socialLinks: z.record(z.string().trim().max(300)).optional(),
});

const upsertGameProfileSchema = z.object({
  gameId: z.string().uuid('Valid gameId is required'),
  ign: z.string().trim().min(2).max(80),
  inGameId: z.string().trim().max(80).nullable().optional(),
  role: z.string().trim().min(2).max(60),
  secondaryRole: z.string().trim().max(60).nullable().optional(),
  experienceLevel: z.enum(['amateur', 'semi-pro', 'pro']).default('amateur'),
  rankTier: z.string().trim().max(60).nullable().optional(),
  kdRatio: z.number().min(0).max(99).nullable().optional(),
  lookingForTeam: z.boolean().default(true),
  bio: z.string().trim().max(500).nullable().optional(),
  statsJson: z.record(z.any()).optional(),
  isPrimary: z.boolean().default(false),
});

module.exports = {
  updateProfileSchema,
  upsertGameProfileSchema,
};
