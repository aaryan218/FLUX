'use strict';

const db = require('../../shared/db');
const { publishEvent } = require('../../shared/kafka/outbox');
const { ConflictError, ForbiddenError, NotFoundError } = require('../../shared/errors');
const { isBlockedBetween } = require('../relationships/relationships.service');
const teamsRepo = require('../teams/teams.repository');

async function createPosting(userId, data) {
  const team = await teamsRepo.findTeamById(data.teamId);
  if (!team) throw new NotFoundError('Team not found');
  if (team.owner_id !== userId) {
    throw new ForbiddenError('Only the team owner can post recruitment openings');
  }

  const { rows } = await db.query(
    `INSERT INTO relationships.role_postings (team_id, created_by, game_id, role, experience_level, region, description)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [data.teamId, userId, team.game_id, data.role, data.experienceLevel, data.region || team.region, data.description]
  );
  return rows[0];
}

async function listOpenPostings({ gameId, role, region, experienceLevel, limit = 20, page = 1 }) {
  const conds = [`status = 'open'`];
  const params = [];

  if (gameId) {
    params.push(gameId);
    conds.push(`game_id = $${params.length}`);
  }
  if (role) {
    params.push(role);
    conds.push(`LOWER(role) = LOWER($${params.length})`);
  }
  if (region) {
    params.push(region);
    conds.push(`LOWER(region) = LOWER($${params.length})`);
  }
  if (experienceLevel) {
    params.push(experienceLevel);
    conds.push(`experience_level = $${params.length}`);
  }

  const offset = (page - 1) * limit;
  params.push(limit, offset);

  const { rows } = await db.query(
    `SELECT * FROM relationships.role_postings
     WHERE ${conds.join(' AND ')}
     ORDER BY created_at DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return rows;
}

async function submitApplication(applicantId, data, correlationId) {
  return db.withTransaction(async (client) => {
    const team = await teamsRepo.findTeamById(data.teamId, client);
    if (!team || team.status !== 'active') throw new NotFoundError('Team not found or inactive');

    if (await isBlockedBetween(applicantId, team.owner_id, client)) {
      throw new ForbiddenError('Cannot apply to this team');
    }

    if (data.postingId) {
      const postRes = await client.query(
        `SELECT * FROM relationships.role_postings WHERE id = $1 AND team_id = $2`,
        [data.postingId, data.teamId]
      );
      if (!postRes.rows[0] || postRes.rows[0].status !== 'open') {
        throw new ConflictError('Role posting is no longer open');
      }
    }

    const { rows } = await client.query(
      `INSERT INTO relationships.applications (posting_id, team_id, applicant_id, game_profile_id, pitch, vod_link)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [data.postingId ?? null, data.teamId, applicantId, data.gameProfileId ?? null, data.pitch ?? null, data.vodLink ?? null]
    );

    await publishEvent(client, {
      schema: 'relationships',
      aggregateType: 'application',
      aggregateId: rows[0].id,
      eventType: 'application.submitted',
      correlationId,
      payload: { applicationId: rows[0].id, teamId: data.teamId, applicantId },
    });

    return rows[0];
  });
}

async function listTeamApplications(teamId, actorUserId) {
  const team = await teamsRepo.findTeamById(teamId);
  if (!team) throw new NotFoundError('Team not found');
  if (team.owner_id !== actorUserId) {
    throw new ForbiddenError('Only the team owner can view team applications');
  }

  const { rows } = await db.query(
    `SELECT * FROM relationships.applications WHERE team_id = $1 ORDER BY created_at DESC`,
    [teamId]
  );
  return rows;
}

async function updateApplicationStatus(applicationId, actorUserId, { status, decisionReason }, correlationId) {
  return db.withTransaction(async (client) => {
    const appRes = await client.query(
      `SELECT * FROM relationships.applications WHERE id = $1 FOR UPDATE`,
      [applicationId]
    );
    const application = appRes.rows[0];
    if (!application) throw new NotFoundError('Application not found');

    if (status === 'withdrawn') {
      if (application.applicant_id !== actorUserId) {
        throw new ForbiddenError('Only the applicant can withdraw this application');
      }
    } else {
      const team = await teamsRepo.findTeamForUpdate(client, application.team_id);
      if (!team || team.owner_id !== actorUserId) {
        throw new ForbiddenError('Only the team owner can review applications');
      }

      if (status === 'accepted') {
        const currentCount = await teamsRepo.countActiveRoster(client, team.id);
        if (currentCount >= team.max_roster_size) {
          throw new ConflictError(`Team roster is full (max ${team.max_roster_size})`);
        }
        await teamsRepo.addTeamMember(client, {
          teamId: team.id,
          userId: application.applicant_id,
          gameProfileId: application.game_profile_id,
          role: 'Member',
          isCaptain: false,
          status: 'active',
        });
      }
    }

    const updatedRes = await client.query(
      `UPDATE relationships.applications
       SET status = $2, decision_reason = $3, reviewed_by = $4, updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [applicationId, status, decisionReason ?? null, actorUserId]
    );

    if (status === 'accepted') {
      await publishEvent(client, {
        schema: 'relationships',
        aggregateType: 'application',
        aggregateId: applicationId,
        eventType: 'application.accepted',
        correlationId,
        payload: {
          applicationId,
          teamId: application.team_id,
          applicantId: application.applicant_id,
        },
      });
    }

    return updatedRes.rows[0];
  });
}

async function createInvitation(inviterId, data, correlationId) {
  return db.withTransaction(async (client) => {
    const team = await teamsRepo.findTeamById(data.teamId, client);
    if (!team || team.status !== 'active') throw new NotFoundError('Team not found');
    if (team.owner_id !== inviterId) throw new ForbiddenError('Only the team owner can send invitations');

    if (await isBlockedBetween(inviterId, data.userId, client)) {
      throw new ForbiddenError('Cannot invite this user');
    }

    const { rows } = await client.query(
      `INSERT INTO relationships.team_invitations (team_id, user_id, invited_by, role, message)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [data.teamId, data.userId, inviterId, data.role, data.message ?? null]
    );

    await publishEvent(client, {
      schema: 'relationships',
      aggregateType: 'team_invitation',
      aggregateId: rows[0].id,
      eventType: 'invitation.sent',
      correlationId,
      payload: { invitationId: rows[0].id, teamId: data.teamId, userId: data.userId },
    });

    return rows[0];
  });
}

async function respondInvitation(invitationId, userId, action, correlationId) {
  return db.withTransaction(async (client) => {
    const invRes = await client.query(
      `SELECT * FROM relationships.team_invitations WHERE id = $1 FOR UPDATE`,
      [invitationId]
    );
    const inv = invRes.rows[0];
    if (!inv) throw new NotFoundError('Invitation not found');
    if (inv.user_id !== userId) throw new ForbiddenError('Only the invited player can respond');
    if (inv.status !== 'pending') throw new ConflictError(`Invitation is already ${inv.status}`);

    const nextStatus = action === 'accept' ? 'accepted' : 'declined';
    if (nextStatus === 'accepted') {
      const team = await teamsRepo.findTeamForUpdate(client, inv.team_id);
      if (!team || team.status !== 'active') throw new ConflictError('Team is no longer active');
      const count = await teamsRepo.countActiveRoster(client, team.id);
      if (count >= team.max_roster_size) {
        throw new ConflictError('Team roster is already full');
      }
      await teamsRepo.addTeamMember(client, {
        teamId: team.id,
        userId,
        role: inv.role,
        isCaptain: false,
        status: 'active',
      });
    }

    const updated = await client.query(
      `UPDATE relationships.team_invitations SET status = $2, responded_at = NOW() WHERE id = $1 RETURNING *`,
      [invitationId, nextStatus]
    );

    if (nextStatus === 'accepted') {
      await publishEvent(client, {
        schema: 'relationships',
        aggregateType: 'team_invitation',
        aggregateId: invitationId,
        eventType: 'roster.changed',
        correlationId,
        payload: { teamId: inv.team_id, userId, action: 'invitation_accepted' },
      });
    }

    return updated.rows[0];
  });
}

module.exports = {
  createPosting,
  listOpenPostings,
  submitApplication,
  listTeamApplications,
  updateApplicationStatus,
  createInvitation,
  respondInvitation,
};
