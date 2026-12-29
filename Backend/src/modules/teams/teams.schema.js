'use strict';

const { z } = require('zod');

const createTeamSchema = z.object({
  gameId: z.string().uuid('Valid gameId is required'),
  organizationId: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(2).max(120),
  tag: z.string().trim().min(2).max(16).toUpperCase(),
  logoUrl: z.string().url().max(500).nullable().optional(),
  description: z.string().trim().max(1000).nullable().optional(),
  region: z.string().trim().min(2).max(80).default('India'),
  state: z.string().trim().max(80).nullable().optional(),
  division: z.string().trim().max(40).default('Open'),
  lookingForPlayers: z.boolean().default(true),
  requiredRoles: z.array(z.string().trim().min(1).max(60)).max(10).default([]),
  availability: z.string().trim().max(120).default('Evenings (IST)'),
  captainRole: z.string().trim().min(2).max(60).default('IGL'),
});

const updateTeamSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  tag: z.string().trim().min(2).max(16).toUpperCase().optional(),
  logoUrl: z.string().url().max(500).nullable().optional(),
  description: z.string().trim().max(1000).nullable().optional(),
  region: z.string().trim().min(2).max(80).optional(),
  state: z.string().trim().max(80).nullable().optional(),
  division: z.string().trim().max(40).optional(),
  lookingForPlayers: z.boolean().optional(),
  requiredRoles: z.array(z.string().trim().min(1).max(60)).max(10).optional(),
  availability: z.string().trim().max(120).optional(),
});

const addRosterMemberSchema = z.object({
  userId: z.string().uuid('Valid userId is required'),
  role: z.string().trim().min(2).max(60),
  isCaptain: z.boolean().default(false),
  status: z.enum(['active', 'substitute']).default('active'),
});

module.exports = {
  createTeamSchema,
  updateTeamSchema,
  addRosterMemberSchema,
};
