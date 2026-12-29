'use strict';

const db = require('../../shared/db');
const { publishEvent } = require('../../shared/kafka/outbox');
const {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} = require('../../shared/errors');
const teamsRepo = require('../teams/teams.repository');

const UNVERIFIED_ENTRY_FEE_CAP_INR = 500;
const DISPUTE_WINDOW_HOURS = 48;

function computePlacementPoints(placement, verifiedTeamsCount, isVerifiedOrganizer) {
  const base = Math.max(10, 120 - (placement - 1) * 20);
  const strengthMultiplier = Math.min(2.0, 1 + verifiedTeamsCount * 0.05);
  const orgWeight = isVerifiedOrganizer ? 1.2 : 1.0;
  return Number((base * strengthMultiplier * orgWeight).toFixed(2));
}

async function applyOrganizer(userId, data, correlationId) {
  return db.withTransaction(async (client) => {
    const existing = await client.query(
      `SELECT * FROM tournaments.organizers WHERE user_id = $1`,
      [userId]
    );
    if (existing.rows[0]) {
      throw new ConflictError('You already have an organizer profile');
    }

    const { rows } = await client.query(
      `INSERT INTO tournaments.organizers (
        user_id, name, slug, contact_email, bio, social_proof, prior_events_proof, verification_status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')
      RETURNING *`,
      [
        userId,
        data.name,
        data.slug,
        data.contactEmail,
        data.bio ?? null,
        JSON.stringify(data.socialProof || {}),
        data.priorEventsProof ?? null,
      ]
    );
    const organizer = rows[0];

    await client.query(
      `INSERT INTO trust.verifications (entity_type, entity_id, submitted_by, payload, status)
       VALUES ('organizer', $1, $2, $3, 'pending')`,
      [organizer.id, userId, JSON.stringify({ name: data.name, priorEventsProof: data.priorEventsProof || null })]
    );

    await publishEvent(client, {
      schema: 'tournaments',
      aggregateType: 'organizer',
      aggregateId: organizer.id,
      eventType: 'organizer.applied',
      correlationId,
      payload: { organizerId: organizer.id, userId },
    });

    return organizer;
  });
}

async function createEvent(userId, data) {
  const orgRes = await db.query(`SELECT * FROM tournaments.organizers WHERE user_id = $1`, [userId]);
  const organizer = orgRes.rows[0];
  if (!organizer) {
    throw new ForbiddenError('Create an organizer profile before hosting tournaments or scrims');
  }

  if (organizer.verification_status !== 'verified' && data.entryFeeInr > UNVERIFIED_ENTRY_FEE_CAP_INR) {
    throw new ForbiddenError(
      `Unverified organizers are capped at ₹${UNVERIFIED_ENTRY_FEE_CAP_INR} entry fee until verified`
    );
  }

  const { rows } = await db.query(
    `INSERT INTO tournaments.events (
      organizer_id, game_id, title, description, format, is_scrim, rules,
      region, state, entry_fee_inr, prize_pool_inr, max_teams, roster_size_required, starts_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
    RETURNING *`,
    [
      organizer.id,
      data.gameId,
      data.title,
      data.description ?? null,
      data.format,
      data.isScrim,
      data.rules ?? null,
      data.region,
      data.state ?? null,
      data.entryFeeInr,
      data.prizePoolInr,
      data.maxTeams,
      data.rosterSizeRequired,
      data.startsAt,
    ]
  );

  return {
    ...rows[0],
    organizerVerificationStatus: organizer.verification_status,
  };
}

async function listEvents({ gameId, region, isScrim, status = 'open', limit = 20, page = 1 }) {
  const conds = [];
  const params = [];

  if (status) {
    params.push(status);
    conds.push(`e.status = $${params.length}`);
  }
  if (gameId) {
    params.push(gameId);
    conds.push(`e.game_id = $${params.length}`);
  }
  if (region) {
    params.push(region);
    conds.push(`LOWER(e.region) = LOWER($${params.length})`);
  }
  if (isScrim === 'true' || isScrim === 'false') {
    params.push(isScrim === 'true');
    conds.push(`e.is_scrim = $${params.length}`);
  }

  const whereClause = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const offset = (page - 1) * limit;
  params.push(limit, offset);

  // Verified organizers rank higher in discovery (PRD Sec 14.9)
  const { rows } = await db.query(
    `SELECT e.*, o.name AS organizer_name, o.verification_status AS organizer_verification_status,
            o.reputation_score AS organizer_reputation
     FROM tournaments.events e
     JOIN tournaments.organizers o ON o.id = e.organizer_id
     ${whereClause}
     ORDER BY (o.verification_status = 'verified') DESC, e.starts_at ASC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return rows;
}

async function getEventById(eventId) {
  const { rows } = await db.query(
    `SELECT e.*, o.name AS organizer_name, o.verification_status AS organizer_verification_status,
            o.reputation_score AS organizer_reputation
     FROM tournaments.events e
     JOIN tournaments.organizers o ON o.id = e.organizer_id
     WHERE e.id = $1`,
    [eventId]
  );
  if (!rows[0]) throw new NotFoundError('Tournament or scrim not found');

  const regs = await db.query(
    `SELECT id, team_id, status, checked_in, roster_snapshot, created_at
     FROM tournaments.registrations WHERE tournament_id = $1 ORDER BY created_at ASC`,
    [eventId]
  );

  return { event: rows[0], registrations: regs.rows };
}

async function registerTeamForEvent(eventId, userId, { teamId, idempotencyKey }) {
  return db.withTransaction(async (client) => {
    if (idempotencyKey) {
      const idem = await client.query(
        `SELECT * FROM tournaments.registrations WHERE idempotency_key = $1`,
        [idempotencyKey]
      );
      if (idem.rows[0]) {
        return { registration: idem.rows[0], idempotentReplay: true };
      }
    }

    const evRes = await client.query(
      `SELECT * FROM tournaments.events WHERE id = $1 FOR UPDATE`,
      [eventId]
    );
    const event = evRes.rows[0];
    if (!event) throw new NotFoundError('Tournament not found');
    if (event.status !== 'open') {
      throw new ConflictError(`Registration is closed (status: ${event.status})`);
    }

    const team = await teamsRepo.findTeamById(teamId, client);
    if (!team || team.status !== 'active') throw new NotFoundError('Team not found or inactive');
    if (team.owner_id !== userId) {
      throw new ForbiddenError('Only the team owner can register the team');
    }
    if (team.game_id !== event.game_id) {
      throw new BadRequestError('Team game does not match tournament game');
    }

    const roster = await teamsRepo.getActiveRoster(teamId, client);
    if (roster.length < event.roster_size_required) {
      throw new BadRequestError(`Team needs at least ${event.roster_size_required} active roster members`);
    }

    const countRes = await client.query(
      `SELECT COUNT(*)::int AS count FROM tournaments.registrations
       WHERE tournament_id = $1 AND status = 'approved'`,
      [eventId]
    );
    const regStatus = countRes.rows[0].count >= event.max_teams ? 'waitlisted' : 'approved';

    const snapshot = roster.map((m) => ({
      userId: m.user_id,
      username: m.username,
      ign: m.ign,
      role: m.role,
      isCaptain: m.is_captain,
    }));

    const { rows } = await client.query(
      `INSERT INTO tournaments.registrations (
        tournament_id, team_id, registered_by, roster_snapshot, status, idempotency_key
      ) VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING *`,
      [eventId, teamId, userId, JSON.stringify(snapshot), regStatus, idempotencyKey ?? null]
    );

    return { registration: rows[0], idempotentReplay: false };
  });
}

async function submitEventResults(eventId, userId, results, correlationId) {
  return db.withTransaction(async (client) => {
    const evRes = await client.query(
      `SELECT e.*, o.user_id AS organizer_user_id, o.verification_status AS org_verif_status
       FROM tournaments.events e
       JOIN tournaments.organizers o ON o.id = e.organizer_id
       WHERE e.id = $1 FOR UPDATE OF e`,
      [eventId]
    );
    const event = evRes.rows[0];
    if (!event) throw new NotFoundError('Tournament not found');
    if (event.organizer_user_id !== userId) {
      throw new ForbiddenError('Only the event organizer can submit results');
    }

    const disputeWindowEndsAt = new Date(Date.now() + DISPUTE_WINDOW_HOURS * 60 * 60 * 1000);
    await client.query(
      `UPDATE tournaments.events
       SET status = 'dispute_window', dispute_window_ends_at = $2, updated_at = NOW()
       WHERE id = $1`,
      [eventId, disputeWindowEndsAt]
    );

    const isVerifiedOrg = event.org_verif_status === 'verified';
    const createdResults = [];

    for (const r of results) {
      const pts = r.pointsAwarded ?? computePlacementPoints(r.placement, results.length, isVerifiedOrg);
      const mrRes = await client.query(
        `INSERT INTO tournaments.match_results (
          tournament_id, team_id, placement, points_awarded, prize_won_inr, submitted_by, verification_status
        ) VALUES ($1, $2, $3, $4, $5, $6, 'pending_window')
        ON CONFLICT (tournament_id, team_id) DO UPDATE SET
          placement = EXCLUDED.placement,
          points_awarded = EXCLUDED.points_awarded,
          prize_won_inr = EXCLUDED.prize_won_inr
        RETURNING *`,
        [eventId, r.teamId, r.placement, pts, r.prizeWonInr || 0, userId]
      );
      const matchResult = mrRes.rows[0];
      createdResults.push(matchResult);

      // Create draft achievement for team & every player in the locked roster_snapshot
      const regRes = await client.query(
        `SELECT roster_snapshot FROM tournaments.registrations WHERE tournament_id = $1 AND team_id = $2`,
        [eventId, r.teamId]
      );
      const snapshot = regRes.rows[0]?.roster_snapshot || [];
      const title = `#${r.placement} Place — ${event.title}`;

      await client.query(
        `INSERT INTO tournaments.achievements (
          team_id, tournament_id, match_result_id, title, placement, event_name, event_date, source, verification_status
        ) VALUES ($1, $2, $3, $4, $5, $6, CURRENT_DATE, 'system_verified', 'under_review')`,
        [r.teamId, eventId, matchResult.id, title, r.placement, event.title]
      );

      for (const member of snapshot) {
        if (member.userId) {
          await client.query(
            `INSERT INTO tournaments.achievements (
              user_id, team_id, tournament_id, match_result_id, title, placement, event_name, event_date, source, verification_status
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, CURRENT_DATE, 'system_verified', 'under_review')`,
            [member.userId, r.teamId, eventId, matchResult.id, title, r.placement, event.title]
          );
        }
      }
    }

    await publishEvent(client, {
      schema: 'tournaments',
      aggregateType: 'tournament',
      aggregateId: eventId,
      eventType: 'result.submitted',
      correlationId,
      payload: {
        tournamentId: eventId,
        disputeWindowEndsAt: disputeWindowEndsAt.toISOString(),
        resultsCount: createdResults.length,
      },
    });

    return {
      tournamentId: eventId,
      status: 'dispute_window',
      disputeWindowEndsAt,
      results: createdResults,
    };
  });
}

async function finalizeVerifiedResults(eventId, correlationId) {
  return db.withTransaction(async (client) => {
    const evRes = await client.query(
      `SELECT * FROM tournaments.events WHERE id = $1 FOR UPDATE`,
      [eventId]
    );
    const event = evRes.rows[0];
    if (!event) throw new NotFoundError('Tournament not found');
    if (event.status !== 'dispute_window') {
      throw new ConflictError(`Cannot finalize results from status ${event.status}`);
    }

    // Prevent race condition: ensure zero open/under_review disputes exist
    const disputeCheck = await client.query(
      `SELECT COUNT(*)::int AS count FROM trust.disputes
       WHERE tournament_id = $1 AND status IN ('open', 'under_review')`,
      [eventId]
    );
    if (disputeCheck.rows[0].count > 0) {
      throw new ConflictError('Cannot finalize results while open disputes are under review');
    }

    await client.query(
      `UPDATE tournaments.match_results
       SET verification_status = 'verified', verified_at = NOW()
       WHERE tournament_id = $1 AND verification_status = 'pending_window'`,
      [eventId]
    );

    await client.query(
      `UPDATE tournaments.achievements
       SET verification_status = 'verified'
       WHERE tournament_id = $1 AND verification_status = 'under_review'`,
      [eventId]
    );

    await client.query(
      `UPDATE tournaments.events SET status = 'completed', updated_at = NOW() WHERE id = $1`,
      [eventId]
    );

    // Update Beta Rankings for participating teams
    const mrRows = await client.query(
      `SELECT team_id, points_awarded FROM tournaments.match_results
       WHERE tournament_id = $1 AND verification_status = 'verified'`,
      [eventId]
    );

    for (const row of mrRows.rows) {
      await client.query(
        `INSERT INTO tournaments.rankings (game_id, region, entity_type, entity_id, score, verified_events_count)
         VALUES ($1, $2, 'team', $3, $4, 1)
         ON CONFLICT (game_id, region, entity_type, entity_id) DO UPDATE SET
           score = tournaments.rankings.score + EXCLUDED.score,
           verified_events_count = tournaments.rankings.verified_events_count + 1,
           computed_at = NOW()`,
        [event.game_id, event.region, row.team_id, row.points_awarded]
      );
    }

    await publishEvent(client, {
      schema: 'tournaments',
      aggregateType: 'tournament',
      aggregateId: eventId,
      eventType: 'result.verified',
      correlationId,
      payload: { tournamentId: eventId, verifiedTeams: mrRows.rows.length },
    });

    return { tournamentId: eventId, status: 'completed', verifiedTeams: mrRows.rows.length };
  });
}

async function getBetaRankings(gameId, { region = 'India', entityType = 'team', limit = 50 }) {
  const { rows } = await db.query(
    `SELECT *, ROW_NUMBER() OVER (ORDER BY score DESC) AS computed_rank
     FROM tournaments.rankings
     WHERE game_id = $1 AND LOWER(region) = LOWER($2) AND entity_type = $3
     ORDER BY score DESC
     LIMIT $4`,
    [gameId, region, entityType, Math.min(Number(limit) || 50, 100)]
  );

  return {
    label: 'Proposed Ranking — Beta',
    methodologyVersion: 'beta-v1',
    methodologySummary: 'Points = placement base × tournament strength × organizer verification weight.',
    items: rows,
  };
}

module.exports = {
  applyOrganizer,
  createEvent,
  listEvents,
  getEventById,
  registerTeamForEvent,
  submitEventResults,
  finalizeVerifiedResults,
  getBetaRankings,
};
