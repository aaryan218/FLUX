'use strict';

const db = require('../../shared/db');
const { publishEvent } = require('../../shared/kafka/outbox');
const { ConflictError, ForbiddenError, NotFoundError } = require('../../shared/errors');
const repo = require('./teams.repository');

function toTeamDto(team, roster = []) {
  return {
    id: team.id,
    organizationId: team.organization_id,
    ownerId: team.owner_id,
    gameId: team.game_id,
    gameSlug: team.game_slug,
    gameName: team.game_name,
    gameShortName: team.game_short_name,
    name: team.name,
    formerNames: team.former_names || [],
    tag: team.tag,
    logoUrl: team.logo_url,
    description: team.description,
    region: team.region,
    state: team.state,
    division: team.division,
    lookingForPlayers: team.looking_for_players,
    requiredRoles: team.required_roles || [],
    availability: team.availability,
    isVerified: team.is_verified,
    status: team.status,
    maxRosterSize: team.max_roster_size,
    roster: roster.map((m) => ({
      userId: m.user_id,
      username: m.username,
      displayName: m.display_name,
      ign: m.ign,
      rankTier: m.rank_tier,
      avatarUrl: m.avatar_url,
      role: m.role,
      isCaptain: m.is_captain,
      status: m.status,
      isVerified: m.is_verified,
      joinedAt: m.joined_at,
    })),
    createdAt: team.created_at,
    updatedAt: team.updated_at,
  };
}

async function createTeam(userId, data, correlationId) {
  return db.withTransaction(async (client) => {
    const game = await repo.findGameById(data.gameId, client);
    if (!game) throw new NotFoundError('Selected game not found');

    if (data.organizationId) {
      const org = await repo.findOrgById(data.organizationId, client);
      if (!org) throw new NotFoundError('Organization not found');
      if (org.owner_id !== userId) {
        throw new ForbiddenError('Only the organization owner can create teams under this organization');
      }
    }

    const created = await repo.createTeam(client, { ownerId: userId, data });
    await repo.addTeamMember(client, {
      teamId: created.id,
      userId,
      role: data.captainRole,
      isCaptain: true,
      status: 'active',
    });

    await publishEvent(client, {
      schema: 'profiles',
      aggregateType: 'team',
      aggregateId: created.id,
      eventType: 'team.created',
      correlationId,
      payload: { teamId: created.id, gameId: game.id, ownerId: userId },
    });

    const fullTeam = await repo.findTeamById(created.id, client);
    const roster = await repo.getActiveRoster(created.id, client);
    return toTeamDto(fullTeam, roster);
  });
}

async function getTeamById(teamId) {
  const team = await repo.findTeamById(teamId);
  if (!team) throw new NotFoundError('Team not found');
  const roster = await repo.getActiveRoster(teamId);
  return toTeamDto(team, roster);
}

async function updateTeam(teamId, userId, fields, correlationId) {
  return db.withTransaction(async (client) => {
    const team = await repo.findTeamForUpdate(client, teamId);
    if (!team) throw new NotFoundError('Team not found');
    if (team.owner_id !== userId) {
      throw new ForbiddenError('Only the team owner can update team details');
    }

    const oldNameToAppend = fields.name && fields.name !== team.name ? team.name : null;
    await repo.updateTeam(client, teamId, fields, oldNameToAppend);

    if (oldNameToAppend) {
      await publishEvent(client, {
        schema: 'profiles',
        aggregateType: 'team',
        aggregateId: teamId,
        eventType: 'team.renamed',
        correlationId,
        payload: { teamId, oldName: oldNameToAppend, newName: fields.name },
      });
    }

    const updated = await repo.findTeamById(teamId, client);
    const roster = await repo.getActiveRoster(teamId, client);
    return toTeamDto(updated, roster);
  });
}

async function archiveTeam(teamId, userId, correlationId) {
  return db.withTransaction(async (client) => {
    const team = await repo.findTeamForUpdate(client, teamId);
    if (!team) throw new NotFoundError('Team not found');
    if (team.owner_id !== userId) {
      throw new ForbiddenError('Only the team owner can archive this team');
    }

    await repo.archiveTeam(client, teamId);
    await publishEvent(client, {
      schema: 'profiles',
      aggregateType: 'team',
      aggregateId: teamId,
      eventType: 'team.archived',
      correlationId,
      payload: { teamId },
    });
  });
}

async function addRosterMember(teamId, actorUserId, data, correlationId) {
  return db.withTransaction(async (client) => {
    const team = await repo.findTeamForUpdate(client, teamId);
    if (!team) throw new NotFoundError('Team not found');
    if (team.owner_id !== actorUserId) {
      throw new ForbiddenError('Only the team owner can manage the roster');
    }
    if (team.status !== 'active') {
      throw new ConflictError('Cannot modify roster of an archived or suspended team');
    }

    const currentCount = await repo.countActiveRoster(client, teamId);
    if (currentCount >= team.max_roster_size) {
      throw new ConflictError(`Roster limit reached (max ${team.max_roster_size} players for this game)`);
    }

    await repo.addTeamMember(client, {
      teamId,
      userId: data.userId,
      role: data.role,
      isCaptain: data.isCaptain,
      status: data.status,
    });

    await publishEvent(client, {
      schema: 'profiles',
      aggregateType: 'team',
      aggregateId: teamId,
      eventType: 'roster.changed',
      correlationId,
      payload: { teamId, userId: data.userId, action: 'added', role: data.role },
    });

    const fullTeam = await repo.findTeamById(teamId, client);
    const roster = await repo.getActiveRoster(teamId, client);
    return toTeamDto(fullTeam, roster);
  });
}

async function removeRosterMember(teamId, actorUserId, targetUserId, correlationId) {
  return db.withTransaction(async (client) => {
    const team = await repo.findTeamForUpdate(client, teamId);
    if (!team) throw new NotFoundError('Team not found');
    if (team.owner_id !== actorUserId && actorUserId !== targetUserId) {
      throw new ForbiddenError('Not authorized to remove this roster member');
    }

    const reason = actorUserId === targetUserId ? 'left' : 'removed';
    const updated = await repo.markMemberLeft(client, teamId, targetUserId, reason);
    if (!updated) {
      throw new NotFoundError('Active roster member not found');
    }

    await publishEvent(client, {
      schema: 'profiles',
      aggregateType: 'team',
      aggregateId: teamId,
      eventType: 'roster.changed',
      correlationId,
      payload: { teamId, userId: targetUserId, action: reason },
    });
  });
}

module.exports = {
  createTeam,
  getTeamById,
  updateTeam,
  archiveTeam,
  addRosterMember,
  removeRosterMember,
};
