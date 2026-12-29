'use strict';

const db = require('../../shared/db');

async function ensurePlayerProfile(client, user) {
  const { rows } = await client.query(
    `INSERT INTO profiles.player_profiles (user_id, username, display_name)
     VALUES ($1, $2, $3)
     ON CONFLICT (user_id) DO NOTHING
     RETURNING *`,
    [user.id, user.username, user.display_name]
  );
  if (rows[0]) return rows[0];

  const existing = await client.query(
    `SELECT * FROM profiles.player_profiles WHERE user_id = $1`,
    [user.id]
  );
  return existing.rows[0];
}

async function findPlayerByIdOrUsername(identifier, client = db) {
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(identifier);
  const { rows } = await client.query(
    isUuid
      ? `SELECT * FROM profiles.player_profiles WHERE user_id = $1 AND status = 'active' LIMIT 1`
      : `SELECT * FROM profiles.player_profiles WHERE LOWER(username) = LOWER($1) AND status = 'active' LIMIT 1`,
    [identifier]
  );
  return rows[0] || null;
}

async function getGameProfilesByUserId(userId, client = db) {
  const { rows } = await client.query(
    `SELECT pgp.*, g.slug AS game_slug, g.name AS game_name, g.short_name AS game_short_name
     FROM profiles.player_game_profiles pgp
     JOIN profiles.games g ON g.id = pgp.game_id
     WHERE pgp.user_id = $1
     ORDER BY pgp.is_primary DESC, pgp.updated_at DESC`,
    [userId]
  );
  return rows;
}

async function updateBaseProfile(client, userId, fields) {
  const { rows } = await client.query(
    `UPDATE profiles.player_profiles
     SET display_name = COALESCE($2, display_name),
         real_name = CASE WHEN $3::boolean THEN $4 ELSE real_name END,
         is_real_name_public = COALESCE($5, is_real_name_public),
         avatar_url = CASE WHEN $6::boolean THEN $7 ELSE avatar_url END,
         region = COALESCE($8, region),
         state = CASE WHEN $9::boolean THEN $10 ELSE state END,
         city = CASE WHEN $11::boolean THEN $12 ELSE city END,
         languages = COALESCE($13, languages),
         availability = COALESCE($14, availability),
         bio = CASE WHEN $15::boolean THEN $16 ELSE bio END,
         social_links = COALESCE($17, social_links),
         updated_at = NOW()
     WHERE user_id = $1
     RETURNING *`,
    [
      userId,
      fields.displayName ?? null,
      fields.realName !== undefined,
      fields.realName ?? null,
      fields.isRealNamePublic ?? null,
      fields.avatarUrl !== undefined,
      fields.avatarUrl ?? null,
      fields.region ?? null,
      fields.state !== undefined,
      fields.state ?? null,
      fields.city !== undefined,
      fields.city ?? null,
      fields.languages ?? null,
      fields.availability ?? null,
      fields.bio !== undefined,
      fields.bio ?? null,
      fields.socialLinks ? JSON.stringify(fields.socialLinks) : null,
    ]
  );
  return rows[0];
}

async function findGameById(gameId, client = db) {
  const { rows } = await client.query(
    `SELECT * FROM profiles.games WHERE id = $1 AND is_active = TRUE LIMIT 1`,
    [gameId]
  );
  return rows[0] || null;
}

async function upsertGameProfile(client, userId, data) {
  if (data.isPrimary) {
    await client.query(
      `UPDATE profiles.player_game_profiles SET is_primary = FALSE WHERE user_id = $1`,
      [userId]
    );
  }

  const { rows } = await client.query(
    `INSERT INTO profiles.player_game_profiles (
      user_id, game_id, ign, in_game_id, role, secondary_role,
      experience_level, rank_tier, kd_ratio, looking_for_team, bio, stats_json, is_primary
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
    ON CONFLICT (user_id, game_id) DO UPDATE SET
      ign = EXCLUDED.ign,
      in_game_id = EXCLUDED.in_game_id,
      role = EXCLUDED.role,
      secondary_role = EXCLUDED.secondary_role,
      experience_level = EXCLUDED.experience_level,
      rank_tier = EXCLUDED.rank_tier,
      kd_ratio = EXCLUDED.kd_ratio,
      looking_for_team = EXCLUDED.looking_for_team,
      bio = EXCLUDED.bio,
      stats_json = EXCLUDED.stats_json,
      is_primary = EXCLUDED.is_primary,
      updated_at = NOW()
    RETURNING *`,
    [
      userId,
      data.gameId,
      data.ign,
      data.inGameId ?? null,
      data.role,
      data.secondaryRole ?? null,
      data.experienceLevel,
      data.rankTier ?? null,
      data.kdRatio ?? null,
      data.lookingForTeam,
      data.bio ?? null,
      JSON.stringify(data.statsJson || {}),
      data.isPrimary,
    ]
  );
  return rows[0];
}

async function deleteGameProfile(client, userId, gameId) {
  const { rowCount } = await client.query(
    `DELETE FROM profiles.player_game_profiles WHERE user_id = $1 AND game_id = $2`,
    [userId, gameId]
  );
  return rowCount > 0;
}

async function incrementProfileViews(userId) {
  await db.query(
    `UPDATE profiles.player_profiles SET profile_views = profile_views + 1 WHERE user_id = $1`,
    [userId]
  );
}

module.exports = {
  ensurePlayerProfile,
  findPlayerByIdOrUsername,
  getGameProfilesByUserId,
  updateBaseProfile,
  findGameById,
  upsertGameProfile,
  deleteGameProfile,
  incrementProfileViews,
};
