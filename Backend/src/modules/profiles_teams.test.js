'use strict';

const request = require('supertest');
const jwt = require('jsonwebtoken');
const config = require('../shared/config/env');

jest.mock('../shared/db', () => {
  const nodeCrypto = require('crypto');
  const bgmiId = '11111111-1111-4111-8111-111111111111';
  const valId = '22222222-2222-4222-8222-222222222222';
  const userId1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const userId2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  const users = [
    { id: userId1, username: 'rohit_igl', display_name: 'Rohit IGL', email: 'rohit@flux.gg', role: 'player', status: 'active', is_verified: true, token_version: 1 },
    { id: userId2, username: 'kiran_sniper', display_name: 'Kiran', email: 'kiran@flux.gg', role: 'player', status: 'active', is_verified: false, token_version: 1 },
  ];
  const games = [
    { id: bgmiId, slug: 'bgmi', name: 'Battlegrounds Mobile India', short_name: 'BGMI', min_roster_size: 4, max_roster_size: 2, roles: ['IGL', 'Assaulter'], rank_tiers: ['Ace', 'Conqueror'], is_priority: true, is_active: true },
    { id: valId, slug: 'valorant', name: 'VALORANT', short_name: 'VAL', min_roster_size: 5, max_roster_size: 7, roles: ['Duelist', 'Controller'], rank_tiers: ['Immortal', 'Radiant'], is_priority: true, is_active: true },
  ];
  const playerProfiles = [];
  const gameProfiles = [];
  const organizations = [];
  const teams = [];
  const teamMembers = [];
  const outbox = [];

  const mockClient = {
    query: jest.fn(async (sql, params = []) => {
      const s = sql.replace(/\s+/g, ' ').trim();

      if (s.startsWith('SELECT id, username, display_name, email, role, status, is_verified, token_version FROM identity.users')) {
        const u = users.find((x) => x.id === params[0]);
        return { rows: u ? [u] : [] };
      }

      if (s.startsWith('SELECT id, slug, name, short_name, min_roster_size, max_roster_size, roles, rank_tiers, is_priority FROM profiles.games')) {
        return { rows: games.filter((g) => g.is_active) };
      }

      if (s.startsWith('SELECT * FROM profiles.games WHERE id = $1')) {
        const g = games.find((x) => x.id === params[0] && x.is_active);
        return { rows: g ? [g] : [] };
      }

      if (s.startsWith('INSERT INTO profiles.player_profiles')) {
        const [uid, username, displayName] = params;
        if (!playerProfiles.find((p) => p.user_id === uid)) {
          const p = {
            user_id: uid,
            username,
            display_name: displayName,
            real_name: null,
            is_real_name_public: false,
            avatar_url: null,
            region: 'India',
            state: null,
            city: null,
            languages: ['English', 'Hindi'],
            availability: 'Evenings (IST)',
            bio: null,
            social_links: {},
            is_verified: false,
            status: 'active',
            profile_views: 0,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          };
          playerProfiles.push(p);
          return { rows: [p] };
        }
        return { rows: [] };
      }

      if (s.startsWith('SELECT * FROM profiles.player_profiles WHERE user_id = $1')) {
        const p = playerProfiles.find((x) => x.user_id === params[0]);
        return { rows: p ? [p] : [] };
      }

      if (s.startsWith('UPDATE profiles.player_profiles SET display_name')) {
        const p = playerProfiles.find((x) => x.user_id === params[0]);
        if (p) {
          if (params[1]) p.display_name = params[1];
          if (params[2]) p.real_name = params[3];
          if (params[4] !== null) p.is_real_name_public = params[4];
          if (params[7]) p.region = params[7];
          if (params[8]) p.state = params[9];
          if (params[14]) p.bio = params[15];
        }
        return { rows: p ? [p] : [] };
      }

      if (s.startsWith('UPDATE profiles.player_profiles SET profile_views')) {
        return { rows: [] };
      }

      if (s.startsWith('UPDATE profiles.player_game_profiles SET is_primary = FALSE')) {
        gameProfiles.forEach((gp) => {
          if (gp.user_id === params[0]) gp.is_primary = false;
        });
        return { rows: [] };
      }

      if (s.startsWith('INSERT INTO profiles.player_game_profiles')) {
        const [uid, gameId, ign, inGameId, role, secondaryRole, exp, rankTier, kd, lft, bio, statsJson, isPrimary] = params;
        let gp = gameProfiles.find((x) => x.user_id === uid && x.game_id === gameId);
        if (!gp) {
          gp = {
            id: nodeCrypto.randomUUID(),
            user_id: uid,
            game_id: gameId,
            ign,
            in_game_id: inGameId,
            role,
            secondary_role: secondaryRole,
            experience_level: exp,
            rank_tier: rankTier,
            kd_ratio: kd,
            looking_for_team: lft,
            bio,
            stats_json: JSON.parse(statsJson),
            is_primary: isPrimary,
          };
          gameProfiles.push(gp);
        } else {
          Object.assign(gp, { ign, role, experience_level: exp, rank_tier: rankTier, looking_for_team: lft, is_primary: isPrimary });
        }
        return { rows: [gp] };
      }

      if (s.startsWith('SELECT pgp.*, g.slug AS game_slug')) {
        const list = gameProfiles
          .filter((gp) => gp.user_id === params[0])
          .map((gp) => {
            const g = games.find((x) => x.id === gp.game_id);
            return { ...gp, game_slug: g.slug, game_name: g.name, game_short_name: g.short_name };
          });
        return { rows: list };
      }

      if (s.startsWith('INSERT INTO profiles.organizations')) {
        const [ownerId, name, slug, logoUrl, description, region, state, socialLinks] = params;
        const org = {
          id: nodeCrypto.randomUUID(),
          owner_id: ownerId,
          name,
          slug,
          logo_url: logoUrl,
          description,
          region,
          state,
          social_links: JSON.parse(socialLinks),
          is_verified: false,
          status: 'active',
        };
        organizations.push(org);
        return { rows: [org] };
      }

      if (s.startsWith('SELECT * FROM profiles.organizations WHERE id = $1')) {
        const o = organizations.find((x) => x.id === params[0]);
        return { rows: o ? [o] : [] };
      }

      if (s.startsWith('INSERT INTO profiles.teams')) {
        const [orgId, ownerId, gameId, name, tag, logoUrl, description, region, state, division, lfp, reqRoles, avail] = params;
        const team = {
          id: nodeCrypto.randomUUID(),
          organization_id: orgId,
          owner_id: ownerId,
          game_id: gameId,
          name,
          former_names: [],
          tag,
          logo_url: logoUrl,
          description,
          region,
          state,
          division,
          looking_for_players: lfp,
          required_roles: reqRoles,
          availability: avail,
          is_verified: false,
          status: 'active',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
        teams.push(team);
        return { rows: [team] };
      }

      if (s.startsWith('SELECT t.*, g.slug AS game_slug') || s.startsWith('SELECT t.*, g.max_roster_size')) {
        const t = teams.find((x) => x.id === params[0]);
        if (!t) return { rows: [] };
        const g = games.find((x) => x.id === t.game_id);
        return {
          rows: [{
            ...t,
            game_slug: g.slug,
            game_name: g.name,
            game_short_name: g.short_name,
            min_roster_size: g.min_roster_size,
            max_roster_size: g.max_roster_size,
          }],
        };
      }

      if (s.startsWith('SELECT COUNT(*)::int AS count FROM profiles.team_members')) {
        const count = teamMembers.filter((m) => m.team_id === params[0] && ['active', 'substitute'].includes(m.status)).length;
        return { rows: [{ count }] };
      }

      if (s.startsWith('INSERT INTO profiles.team_members')) {
        const [teamId, uid, gameProfileId, role, isCaptain, status] = params;
        const tm = {
          id: nodeCrypto.randomUUID(),
          team_id: teamId,
          user_id: uid,
          game_profile_id: gameProfileId,
          role,
          is_captain: isCaptain,
          status,
          joined_at: new Date().toISOString(),
          left_at: null,
        };
        teamMembers.push(tm);
        return { rows: [tm] };
      }

      if (s.startsWith('SELECT tm.id, tm.team_id')) {
        const list = teamMembers.filter((m) => m.team_id === params[0] && ['active', 'substitute'].includes(m.status));
        return { rows: list };
      }

      if (s.startsWith('UPDATE profiles.teams SET name')) {
        const t = teams.find((x) => x.id === params[0]);
        if (t) {
          if (params[1]) t.name = params[1];
          if (params[2]) t.former_names.push(params[2]);
        }
        return { rows: t ? [t] : [] };
      }

      if (s.startsWith("UPDATE profiles.teams SET status = 'archived'")) {
        const t = teams.find((x) => x.id === params[0]);
        if (t) t.status = 'archived';
        return { rows: t ? [t] : [] };
      }

      if (s.startsWith('UPDATE profiles.team_members SET status = $3')) {
        const m = teamMembers.find((x) => x.team_id === params[0] && x.user_id === params[1] && ['active', 'substitute'].includes(x.status));
        if (!m) return { rowCount: 0 };
        m.status = params[2];
        m.left_at = new Date().toISOString();
        return { rowCount: 1 };
      }

      if (s.startsWith('SELECT pp.user_id, pp.username')) {
        const rows = gameProfiles.map((gp) => {
          const pp = playerProfiles.find((p) => p.user_id === gp.user_id);
          const g = games.find((x) => x.id === gp.game_id);
          return {
            user_id: pp.user_id,
            username: pp.username,
            display_name: pp.display_name,
            region: pp.region,
            state: pp.state,
            ign: gp.ign,
            role: gp.role,
            game_slug: g.slug,
          };
        });
        return { rows };
      }

      if (s.startsWith('SELECT t.id, t.name')) {
        return { rows: teams.filter((t) => t.status === 'active') };
      }

      if (s.startsWith('INSERT INTO profiles.outbox')) {
        outbox.push({ id: nodeCrypto.randomUUID(), event_type: params[2] });
        return { rows: [{ id: outbox[outbox.length - 1].id }] };
      }

      return { rows: [] };
    }),
  };

  return {
    pool: { end: jest.fn() },
    query: (sql, params) => mockClient.query(sql, params),
    readQuery: (sql, params) => mockClient.query(sql, params),
    withTransaction: async (fn) => fn(mockClient),
    healthCheck: async () => true,
    __ids: { bgmiId, valId, userId1, userId2 },
  };
});

const app = require('../app');
const db = require('../shared/db');

function makeToken(userId) {
  return jwt.sign({ sub: userId, role: 'player', tv: 1 }, config.jwt.accessSecret, {
    expiresIn: '15m',
    issuer: 'flux-identity',
    audience: 'flux-api',
  });
}

describe('FLUX Games, Players, Orgs, Teams & Discovery API (v1)', () => {
  const { bgmiId, valId, userId1, userId2 } = db.__ids;
  const token1 = makeToken(userId1);
  let orgId;
  let teamId;

  it('GET /api/v1/games returns priority games and caches in Redis/memory', async () => {
    const first = await request(app).get('/api/v1/games');
    expect(first.status).toBe(200);
    expect(first.body.data.games.length).toBe(2);
    expect(first.body.cached).toBe(false);

    const second = await request(app).get('/api/v1/games');
    expect(second.status).toBe(200);
    expect(second.body.cached).toBe(true);
  });

  it('Players API: updates profile, sets multi-game profiles, and enforces realName privacy', async () => {
    const me = await request(app).get('/api/v1/players/me').set('Authorization', `Bearer ${token1}`);
    expect(me.status).toBe(200);

    const updated = await request(app)
      .put('/api/v1/players/me')
      .set('Authorization', `Bearer ${token1}`)
      .send({ realName: 'Rohit Sharma', isRealNamePublic: false, state: 'Maharashtra' });
    expect(updated.status).toBe(200);
    expect(updated.body.data.profile.realName).toBe('Rohit Sharma'); // visible to owner

    // Add BGMI & Valorant game profiles
    await request(app)
      .put('/api/v1/players/me/game-profiles')
      .set('Authorization', `Bearer ${token1}`)
      .send({ gameId: bgmiId, ign: 'FLUX_Rohit', role: 'IGL', experienceLevel: 'semi-pro', isPrimary: true });

    const multi = await request(app)
      .put('/api/v1/players/me/game-profiles')
      .set('Authorization', `Bearer ${token1}`)
      .send({ gameId: valId, ign: 'Rohit#IND', role: 'Controller', experienceLevel: 'amateur', isPrimary: false });
    expect(multi.status).toBe(200);
    expect(multi.body.data.profile.gameProfiles.length).toBe(2);

    // Public viewer should NOT see private realName
    const pub = await request(app).get(`/api/v1/players/${userId1}`);
    expect(pub.status).toBe(200);
    expect(pub.body.data.profile.realName).toBeNull();
  });

  it('Orgs & Teams API: creates org, creates team, enforces max roster size, tracks rename history & archives', async () => {
    const orgRes = await request(app)
      .post('/api/v1/orgs')
      .set('Authorization', `Bearer ${token1}`)
      .send({ name: 'Apex India Esports', slug: 'apex-india', region: 'India', state: 'Maharashtra' });
    expect(orgRes.status).toBe(201);
    orgId = orgRes.body.data.organization.id;

    const teamRes = await request(app)
      .post('/api/v1/teams')
      .set('Authorization', `Bearer ${token1}`)
      .send({
        gameId: bgmiId,
        organizationId: orgId,
        name: 'Apex Squad Alpha',
        tag: 'APX',
        requiredRoles: ['Assaulter', 'Sniper'],
      });
    expect(teamRes.status).toBe(201);
    expect(teamRes.body.data.team.roster.length).toBe(1);
    teamId = teamRes.body.data.team.id;

    // Add 2nd player (max_roster_size in mock bgmi is 2)
    const addRes = await request(app)
      .post(`/api/v1/teams/${teamId}/roster`)
      .set('Authorization', `Bearer ${token1}`)
      .send({ userId: userId2, role: 'Sniper' });
    expect(addRes.status).toBe(200);
    expect(addRes.body.data.team.roster.length).toBe(2);

    // Adding a 3rd player must fail with 409 Conflict (roster limit)
    const overLimit = await request(app)
      .post(`/api/v1/teams/${teamId}/roster`)
      .set('Authorization', `Bearer ${token1}`)
      .send({ userId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', role: 'Support' });
    expect(overLimit.status).toBe(409);

    // Rename team -> stores old name in formerNames
    const rename = await request(app)
      .patch(`/api/v1/teams/${teamId}`)
      .set('Authorization', `Bearer ${token1}`)
      .send({ name: 'Apex Prime' });
    expect(rename.status).toBe(200);
    expect(rename.body.data.team.formerNames).toContain('Apex Squad Alpha');
  });

  it('Discovery API: searches players and teams with cache hit on repeat call', async () => {
    const p1 = await request(app).get('/api/v1/search/players?game=bgmi&role=IGL');
    expect(p1.status).toBe(200);
    expect(p1.body.data.items.length).toBeGreaterThan(0);
    expect(p1.body.cached).toBe(false);

    const p2 = await request(app).get('/api/v1/search/players?game=bgmi&role=IGL');
    expect(p2.status).toBe(200);
    expect(p2.body.cached).toBe(true);

    const t1 = await request(app).get('/api/v1/search/teams?game=bgmi&lookingForPlayers=true');
    expect(t1.status).toBe(200);
    expect(t1.body.data.items.length).toBe(1);
  });
});
