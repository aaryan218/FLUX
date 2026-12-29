'use strict';

const db = require('../../shared/db');

async function findGameById(gameId, client = db) {
  const { rows } = await client.query(
    `SELECT * FROM profiles.games WHERE id = $1 AND is_active = TRUE LIMIT 1`,
    [gameId]
  );
  return rows[0] || null;
}

async function findOrgById(orgId, client = db) {
  const { rows } = await client.query(
    `SELECT * FROM profiles.organizations WHERE id = $1 AND status = 'active' LIMIT 1`,
    [orgId]
  );
  return rows[0] || null;
}

async function findTeamById(teamId, client = db) {
  const { rows } = await client.query(
    `SELECT t.*, g.slug AS game_slug, g.name AS game_name, g.short_name AS game_short_name,
            g.min_roster_size, g.max_roster_size
     FROM profiles.teams t
     JOIN profiles.games g ON g.id = t.game_id
     WHERE t.id = $1 LIMIT 1`,
    [teamId]
  );
  return rows[0] || null;
}

async function findTeamForUpdate(client, teamId) {
  const { rows } = await client.query(
    `SELECT t.*, g.max_roster_size
     FROM profiles.teams t
     JOIN profiles.games g ON g.id = t.game_id
     WHERE t.id = $1
     FOR UPDATE OF t`,
    [teamId]
  );
  return rows[0] || null;
}

async function createTeam(client, { ownerId, data }) {
  const { rows } = await client.query(
    `INSERT INTO profiles.teams (
      organization_id, owner_id, game_id, name, tag, logo_url, description,
      region, state, division, looking_for_players, required_roles, availability
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
    RETURNING *`,
    [
      data.organizationId ?? null,
      ownerId,
      data.gameId,
      data.name,
      data.tag,
      data.logoUrl ?? null,
      data.description ?? null,
      data.region,
      data.state ?? null,
      data.division,
      data.lookingForPlayers,
      data.requiredRoles,
      data.availability,
    ]
  );
  return rows[0];
}

async function getActiveRoster(teamId, client = db) {
  const { rows } = await client.query(
    `SELECT tm.id, tm.team_id, tm.user_id, tm.role, tm.is_captain, tm.status, tm.joined_at,
            pp.username, pp.display_name, pp.avatar_url, pp.is_verified,
            pgp.ign, pgp.rank_tier
     FROM profiles.team_members tm
     LEFT JOIN profiles.player_profiles pp ON pp.user_id = tm.user_id
     LEFT JOIN profiles.player_game_profiles pgp ON pgp.id = tm.game_profile_id
     WHERE tm.team_id = $1 AND tm.status IN ('active', 'substitute')
     ORDER BY tm.is_captain DESC, tm.joined_at ASC`,
    [teamId]
  );
  return rows;
}

async function countActiveRoster(client, teamId) {
  const { rows } = await client.query(
    `SELECT COUNT(*)::int AS count FROM profiles.team_members
     WHERE team_id = $1 AND status IN ('active', 'substitute')`,
    [teamId]
  );
  return rows[0].count;
}

async function addTeamMember(client, { teamId, userId, gameProfileId = null, role, isCaptain = false, status = 'active' }) {
  const { rows } = await client.query(
    `INSERT INTO profiles.team_members (team_id, user_id, game_profile_id, role, is_captain, status)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [teamId, userId, gameProfileId, role, isCaptain, status]
  );
  return rows[0];
}

async function markMemberLeft(client, teamId, userId, newStatus = 'removed') {
  const { rowCount } = await client.query(
    `UPDATE profiles.team_members
     SET status = $3, left_at = NOW(), is_captain = FALSE
     WHERE team_id = $1 AND user_id = $2 AND status IN ('active', 'substitute')`,
    [teamId, userId, newStatus]
  );
  return rowCount > 0;
}

async function updateTeam(client, teamId, fields, oldNameToAppend = null) {
  const { rows } = await client.query(
    `UPDATE profiles.teams
     SET name = COALESCE($2, name),
         former_names = CASE WHEN $3::text IS NOT NULL THEN array_append(former_names, $3::text) ELSE former_names END,
         tag = COALESCE($4, tag),
         logo_url = COALESCE($5, logo_url),
         description = COALESCE($6, description),
         region = COALESCE($7, region),
         state = COALESCE($8, state),
         division = COALESCE($9, division),
         looking_for_players = COALESCE($10, looking_for_players),
         required_roles = COALESCE($11, required_roles),
         availability = COALESCE($12, availability),
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [
      teamId,
      fields.name ?? null,
      oldNameToAppend,
      fields.tag ?? null,
      fields.logoUrl ?? null,
      fields.description ?? null,
      fields.region ?? null,
      fields.state ?? null,
      fields.division ?? null,
      fields.lookingForPlayers ?? null,
      fields.requiredRoles ?? null,
      fields.availability ?? null,
    ]
  );
  return rows[0];
}

async function archiveTeam(client, teamId) {
  const { rows } = await client.query(
    `UPDATE profiles.teams
     SET status = 'archived', looking_for_players = FALSE, updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [teamId]
  );
  return rows[0];
}

module.exports = {
  findGameById,
  findOrgById,
  findTeamById,
  findTeamForUpdate,
  createTeam,
  getActiveRoster,
  countActiveRoster,
  addTeamMember,
  markMemberLeft,
  updateTeam,
  archiveTeam,
};
