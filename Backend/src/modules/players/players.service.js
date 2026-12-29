'use strict';

const db = require('../../shared/db');
const { publishEvent } = require('../../shared/kafka/outbox');
const { NotFoundError } = require('../../shared/errors');
const repo = require('./players.repository');

function toPlayerDto(profile, gameProfiles = [], { isOwner = false } = {}) {
  return {
    userId: profile.user_id,
    username: profile.username,
    displayName: profile.display_name,
    realName: isOwner || profile.is_real_name_public ? profile.real_name : null,
    isRealNamePublic: profile.is_real_name_public,
    avatarUrl: profile.avatar_url,
    region: profile.region,
    state: profile.state,
    city: profile.city,
    languages: profile.languages,
    availability: profile.availability,
    bio: profile.bio,
    socialLinks: profile.social_links,
    isVerified: profile.is_verified,
    profileViews: profile.profile_views,
    gameProfiles: gameProfiles.map((gp) => ({
      id: gp.id,
      gameId: gp.game_id,
      gameSlug: gp.game_slug,
      gameName: gp.game_name,
      gameShortName: gp.game_short_name,
      ign: gp.ign,
      inGameId: gp.in_game_id,
      role: gp.role,
      secondaryRole: gp.secondary_role,
      experienceLevel: gp.experience_level,
      rankTier: gp.rank_tier,
      kdRatio: gp.kd_ratio ? Number(gp.kd_ratio) : null,
      lookingForTeam: gp.looking_for_team,
      bio: gp.bio,
      stats: gp.stats_json,
      isPrimary: gp.is_primary,
    })),
    createdAt: profile.created_at,
    updatedAt: profile.updated_at,
  };
}

async function getMyProfile(user) {
  return db.withTransaction(async (client) => {
    const profile = await repo.ensurePlayerProfile(client, user);
    const gameProfiles = await repo.getGameProfilesByUserId(user.id, client);
    return toPlayerDto(profile, gameProfiles, { isOwner: true });
  });
}

async function updateMyProfile(user, fields, correlationId) {
  return db.withTransaction(async (client) => {
    await repo.ensurePlayerProfile(client, user);
    const updated = await repo.updateBaseProfile(client, user.id, fields);

    await publishEvent(client, {
      schema: 'profiles',
      aggregateType: 'player_profile',
      aggregateId: user.id,
      eventType: 'profile.updated',
      correlationId,
      payload: { userId: user.id, region: updated.region, state: updated.state },
    });

    const gameProfiles = await repo.getGameProfilesByUserId(user.id, client);
    return toPlayerDto(updated, gameProfiles, { isOwner: true });
  });
}

async function getPublicProfile(identifier, viewerUserId = null) {
  const profile = await repo.findPlayerByIdOrUsername(identifier);
  if (!profile) {
    throw new NotFoundError('Player profile not found');
  }

  const isOwner = viewerUserId === profile.user_id;
  if (!isOwner) {
    repo.incrementProfileViews(profile.user_id).catch(() => {});
  }

  const gameProfiles = await repo.getGameProfilesByUserId(profile.user_id);
  return toPlayerDto(profile, gameProfiles, { isOwner });
}

async function upsertMyGameProfile(user, data, correlationId) {
  return db.withTransaction(async (client) => {
    await repo.ensurePlayerProfile(client, user);
    const game = await repo.findGameById(data.gameId, client);
    if (!game) {
      throw new NotFoundError('Selected game is not supported or inactive');
    }

    await repo.upsertGameProfile(client, user.id, data);

    await publishEvent(client, {
      schema: 'profiles',
      aggregateType: 'player_profile',
      aggregateId: user.id,
      eventType: 'profile.game_updated',
      correlationId,
      payload: { userId: user.id, gameId: game.id, role: data.role, lookingForTeam: data.lookingForTeam },
    });

    const gameProfiles = await repo.getGameProfilesByUserId(user.id, client);
    const profile = await repo.findPlayerByIdOrUsername(user.id, client);
    return toPlayerDto(profile, gameProfiles, { isOwner: true });
  });
}

async function removeMyGameProfile(userId, gameId) {
  return db.withTransaction(async (client) => {
    const deleted = await repo.deleteGameProfile(client, userId, gameId);
    if (!deleted) {
      throw new NotFoundError('Game profile not found');
    }
  });
}

module.exports = {
  getMyProfile,
  updateMyProfile,
  getPublicProfile,
  upsertMyGameProfile,
  removeMyGameProfile,
};
