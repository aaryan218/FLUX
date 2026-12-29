'use strict';

const db = require('../../shared/db');
const { emitToTeam } = require('../../shared/socket');
const { BadRequestError, ConflictError, ForbiddenError, NotFoundError } = require('../../shared/errors');

async function generateSingleElimBracket(eventId, userId) {
  return db.withTransaction(async (client) => {
    const evRes = await client.query(
      `SELECT e.*, o.user_id AS organizer_user_id
       FROM tournaments.events e
       JOIN tournaments.organizers o ON o.id = e.organizer_id
       WHERE e.id = $1 FOR UPDATE OF e`,
      [eventId]
    );
    const event = evRes.rows[0];
    if (!event) throw new NotFoundError('Tournament not found');
    if (event.organizer_user_id !== userId) {
      throw new ForbiddenError('Only the tournament organizer can generate brackets');
    }

    const regRes = await client.query(
      `SELECT team_id FROM tournaments.registrations
       WHERE tournament_id = $1 AND status = 'approved'
       ORDER BY created_at ASC`,
      [eventId]
    );
    const teams = regRes.rows.map((r) => r.team_id);
    if (teams.length < 2) {
      throw new BadRequestError('Need at least 2 approved teams to generate a bracket');
    }

    const existing = await client.query(
      `SELECT COUNT(*)::int AS count FROM tournaments.matches WHERE tournament_id = $1`,
      [eventId]
    );
    if (existing.rows[0].count > 0) {
      throw new ConflictError('Brackets have already been generated for this tournament');
    }

    // Pad to next power of 2 for clean single-elimination Round 1 (null = bye)
    const bracketSize = Math.pow(2, Math.ceil(Math.log2(teams.length)));
    const seeded = [...teams];
    while (seeded.length < bracketSize) seeded.push(null);

    const createdMatches = [];
    for (let i = 0; i < bracketSize; i += 2) {
      const teamA = seeded[i];
      const teamB = seeded[i + 1];
      const isBye = teamA && !teamB;
      const matchNumber = i / 2 + 1;

      const { rows } = await client.query(
        `INSERT INTO tournaments.matches (
          tournament_id, round_number, match_number, team_a_id, team_b_id, winner_team_id, status
        ) VALUES ($1, 1, $2, $3, $4, $5, $6)
        RETURNING *`,
        [eventId, matchNumber, teamA, teamB, isBye ? teamA : null, isBye ? 'bye' : 'scheduled']
      );
      createdMatches.push(rows[0]);
    }

    await client.query(`UPDATE tournaments.events SET status = 'ongoing', updated_at = NOW() WHERE id = $1`, [eventId]);

    return {
      tournamentId: eventId,
      format: 'single_elim',
      bracketSize,
      matches: createdMatches,
    };
  });
}

async function getBracketMatches(eventId) {
  const { rows } = await db.query(
    `SELECT * FROM tournaments.matches
     WHERE tournament_id = $1
     ORDER BY round_number ASC, match_number ASC`,
    [eventId]
  );
  return rows;
}

async function updateMatchResult(eventId, matchId, userId, { scoreA, scoreB, winnerTeamId }) {
  return db.withTransaction(async (client) => {
    const evRes = await client.query(
      `SELECT e.id, o.user_id AS organizer_user_id
       FROM tournaments.events e
       JOIN tournaments.organizers o ON o.id = e.organizer_id
       WHERE e.id = $1`,
      [eventId]
    );
    if (!evRes.rows[0]) throw new NotFoundError('Tournament not found');
    if (evRes.rows[0].organizer_user_id !== userId) {
      throw new ForbiddenError('Only the tournament organizer can update match scores');
    }

    const { rows } = await client.query(
      `UPDATE tournaments.matches
       SET score_a = $3, score_b = $4, winner_team_id = $5, status = 'completed', updated_at = NOW()
       WHERE id = $1 AND tournament_id = $2
       RETURNING *`,
      [matchId, eventId, scoreA, scoreB, winnerTeamId]
    );
    if (!rows[0]) throw new NotFoundError('Match not found');
    return rows[0];
  });
}

async function broadcastToRegisteredTeams(eventId, userId, { message }) {
  const evRes = await db.query(
    `SELECT e.id, e.title, o.user_id AS organizer_user_id
     FROM tournaments.events e
     JOIN tournaments.organizers o ON o.id = e.organizer_id
     WHERE e.id = $1`,
    [eventId]
  );
  const event = evRes.rows[0];
  if (!event) throw new NotFoundError('Tournament not found');
  if (event.organizer_user_id !== userId) {
    throw new ForbiddenError('Only the tournament organizer can broadcast messages');
  }

  const regRes = await db.query(
    `SELECT team_id FROM tournaments.registrations WHERE tournament_id = $1 AND status = 'approved'`,
    [eventId]
  );

  for (const reg of regRes.rows) {
    emitToTeam(reg.team_id, 'tournament:broadcast', {
      tournamentId: eventId,
      title: event.title,
      message,
      sentAt: new Date().toISOString(),
    });
  }

  return { broadcastSentToTeams: regRes.rows.length };
}

module.exports = {
  generateSingleElimBracket,
  getBracketMatches,
  updateMatchResult,
  broadcastToRegisteredTeams,
};
