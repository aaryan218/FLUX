'use strict';

const request = require('supertest');
const jwt = require('jsonwebtoken');
const config = require('../shared/config/env');

jest.mock('../shared/db', () => {
  const nodeCrypto = require('crypto');
  const ownerId = '11111111-1111-4111-8111-111111111111';
  const playerId = '22222222-2222-4222-8222-222222222222';
  const blockedUserId = '33333333-3333-4333-8333-333333333333';
  const teamId = '44444444-4444-4444-8444-444444444444';
  const gameId = '55555555-5555-4555-8555-555555555555';

  const users = [
    { id: ownerId, username: 'owner', display_name: 'Owner', role: 'player', status: 'active', is_verified: true, token_version: 1 },
    { id: playerId, username: 'player2', display_name: 'Player 2', role: 'player', status: 'active', is_verified: false, token_version: 1 },
    { id: blockedUserId, username: 'blocked_u', display_name: 'Blocked', role: 'player', status: 'active', is_verified: false, token_version: 1 },
  ];

  const teams = [{ id: teamId, owner_id: ownerId, game_id: gameId, name: 'Team FLUX', status: 'active', region: 'India', max_roster_size: 5 }];
  const teamMembers = [{ id: nodeCrypto.randomUUID(), team_id: teamId, user_id: ownerId, role: 'IGL', is_captain: true, status: 'active', joined_at: new Date().toISOString() }];
  const blocks = [];
  const connections = [];
  const postings = [];
  const applications = [];
  const preferences = [];
  const conversations = [];
  const messages = [];
  const teamChannels = [];
  const teamChannelMembers = [];
  const teamMessages = [];
  const outbox = [];

  const mockClient = {
    query: jest.fn(async (sql, params = []) => {
      const s = sql.replace(/\s+/g, ' ').trim();

      if (s.startsWith('SELECT id, username, display_name, email, role, status, is_verified, token_version FROM identity.users')) {
        const u = users.find((x) => x.id === params[0]);
        return { rows: u ? [u] : [] };
      }

      if (s.startsWith('SELECT 1 FROM relationships.user_blocks')) {
        const [a, b] = params;
        const hit = blocks.some((x) => (x.blocker_id === a && x.blocked_id === b) || (x.blocker_id === b && x.blocked_id === a));
        return { rows: hit ? [{ '?column?': 1 }] : [] };
      }

      if (s.startsWith('INSERT INTO relationships.user_blocks')) {
        const [blockerId, blockedId] = params;
        if (!blocks.some((x) => x.blocker_id === blockerId && x.blocked_id === blockedId)) {
          blocks.push({ blocker_id: blockerId, blocked_id: blockedId });
        }
        return { rows: [] };
      }

      if (s.startsWith('UPDATE relationships.user_connections SET status = \'declined\'')) {
        return { rows: [] };
      }

      if (s.startsWith('SELECT 1 FROM relationships.user_connections')) {
        const [a, b] = params;
        const hit = connections.some((c) => c.status === 'accepted' && ((c.requester_id === a && c.receiver_id === b) || (c.requester_id === b && c.receiver_id === a)));
        return { rows: hit ? [{ '?column?': 1 }] : [] };
      }

      if (s.startsWith('SELECT 1 FROM profiles.team_members a JOIN profiles.team_members b')) {
        const [a, b] = params;
        const aTeams = teamMembers.filter((m) => m.user_id === a && ['active', 'substitute'].includes(m.status)).map((m) => m.team_id);
        const hit = teamMembers.some((m) => m.user_id === b && ['active', 'substitute'].includes(m.status) && aTeams.includes(m.team_id));
        return { rows: hit ? [{ '?column?': 1 }] : [] };
      }

      if (s.startsWith('SELECT t.*, g.slug AS game_slug') || s.startsWith('SELECT t.*, g.max_roster_size')) {
        const t = teams.find((x) => x.id === params[0]);
        return { rows: t ? [t] : [] };
      }

      if (s.startsWith('SELECT COUNT(*)::int AS count FROM profiles.team_members')) {
        const count = teamMembers.filter((m) => m.team_id === params[0] && ['active', 'substitute'].includes(m.status)).length;
        return { rows: [{ count }] };
      }

      if (s.startsWith('INSERT INTO profiles.team_members')) {
        const [tid, uid, gpId, role, isCap, status] = params;
        const tm = { id: nodeCrypto.randomUUID(), team_id: tid, user_id: uid, role, is_captain: isCap, status, joined_at: new Date().toISOString() };
        teamMembers.push(tm);
        return { rows: [tm] };
      }

      if (s.startsWith('INSERT INTO relationships.role_postings')) {
        const [tid, createdBy, gid, role, exp, region, desc] = params;
        const p = { id: nodeCrypto.randomUUID(), team_id: tid, created_by: createdBy, game_id: gid, role, experience_level: exp, region, description: desc, status: 'open' };
        postings.push(p);
        return { rows: [p] };
      }

      if (s.startsWith('SELECT * FROM relationships.role_postings WHERE id = $1')) {
        const p = postings.find((x) => x.id === params[0] && x.team_id === params[1]);
        return { rows: p ? [p] : [] };
      }

      if (s.startsWith('INSERT INTO relationships.applications')) {
        const [postingId, tid, appId, gpId, pitch, vod] = params;
        const a = { id: nodeCrypto.randomUUID(), posting_id: postingId, team_id: tid, applicant_id: appId, game_profile_id: gpId, pitch, vod_link: vod, status: 'pending' };
        applications.push(a);
        return { rows: [a] };
      }

      if (s.startsWith('SELECT * FROM relationships.applications WHERE id = $1')) {
        const a = applications.find((x) => x.id === params[0]);
        return { rows: a ? [a] : [] };
      }

      if (s.startsWith('UPDATE relationships.applications SET status')) {
        const a = applications.find((x) => x.id === params[0]);
        if (a) a.status = params[1];
        return { rows: a ? [a] : [] };
      }

      if (s.startsWith('SELECT * FROM messaging.conversations WHERE participant_a')) {
        const c = conversations.find((x) => x.participant_a === params[0] && x.participant_b === params[1]);
        return { rows: c ? [c] : [] };
      }

      if (s.startsWith('SELECT dm_policy FROM messaging.message_preferences')) {
        const p = preferences.find((x) => x.user_id === params[0]);
        return { rows: p ? [p] : [] };
      }

      if (s.startsWith('INSERT INTO messaging.conversations')) {
        const [pA, pB, initBy, reqStatus] = params;
        const c = { id: nodeCrypto.randomUUID(), participant_a: pA, participant_b: pB, initiated_by: initBy, request_status: reqStatus, last_message_seq: 0, last_message_at: new Date().toISOString() };
        conversations.push(c);
        return { rows: [c] };
      }

      if (s.startsWith('INSERT INTO messaging.messages')) {
        const [cid, seq, sid, rid, content] = params;
        const m = { id: nodeCrypto.randomUUID(), conversation_id: cid, seq_number: seq, sender_id: sid, receiver_id: rid, content, is_read: false, created_at: new Date().toISOString() };
        messages.push(m);
        return { rows: [m] };
      }

      if (s.startsWith('UPDATE messaging.conversations SET last_message_seq')) {
        const c = conversations.find((x) => x.id === params[0]);
        if (c) c.last_message_seq = params[1];
        return { rows: [] };
      }

      if (s.startsWith('SELECT * FROM messaging.conversations WHERE (participant_a')) {
        const list = conversations.filter((x) => (x.participant_a === params[0] || x.participant_b === params[0]) && x.request_status === params[1]);
        return { rows: list };
      }

      if (s.startsWith('SELECT * FROM messaging.conversations WHERE id = $1')) {
        const c = conversations.find((x) => x.id === params[0]);
        return { rows: c ? [c] : [] };
      }

      if (s.startsWith('UPDATE messaging.conversations SET request_status')) {
        const c = conversations.find((x) => x.id === params[0]);
        if (c) c.request_status = params[1];
        return { rows: c ? [c] : [] };
      }

      if (s.startsWith('SELECT * FROM messaging.messages WHERE conversation_id')) {
        const list = messages.filter((m) => m.conversation_id === params[0]).reverse();
        return { rows: list };
      }

      if (s.startsWith('SELECT role, is_captain, joined_at FROM profiles.team_members')) {
        const tm = teamMembers.find((m) => m.team_id === params[0] && m.user_id === params[1] && ['active', 'substitute'].includes(m.status));
        return { rows: tm ? [tm] : [] };
      }

      if (s.startsWith('SELECT * FROM messaging.team_channels WHERE team_id')) {
        const ch = teamChannels.find((c) => c.team_id === params[0]);
        return { rows: ch ? [ch] : [] };
      }

      if (s.startsWith('INSERT INTO messaging.team_channels')) {
        const ch = { id: nodeCrypto.randomUUID(), team_id: params[0], name: 'Team Comms', last_message_seq: 0 };
        teamChannels.push(ch);
        return { rows: [ch] };
      }

      if (s.startsWith('SELECT * FROM messaging.team_channel_members')) {
        const cm = teamChannelMembers.find((x) => x.channel_id === params[0] && x.user_id === params[1]);
        return { rows: cm ? [cm] : [] };
      }

      if (s.startsWith('INSERT INTO messaging.team_channel_members')) {
        const [cid, uid, role, joinedAt] = params;
        const cm = { id: nodeCrypto.randomUUID(), channel_id: cid, user_id: uid, role, is_muted: false, joined_at: joinedAt };
        teamChannelMembers.push(cm);
        return { rows: [cm] };
      }

      if (s.startsWith('SELECT last_message_seq FROM messaging.team_channels')) {
        const ch = teamChannels.find((c) => c.id === params[0]);
        return { rows: ch ? [{ last_message_seq: ch.last_message_seq }] : [] };
      }

      if (s.startsWith('INSERT INTO messaging.team_messages')) {
        const [cid, seq, sid, srole, content, replyTo, isPinned] = params;
        const tm = { id: nodeCrypto.randomUUID(), channel_id: cid, seq_number: seq, sender_id: sid, sender_role: srole, content, reply_to_id: replyTo, is_pinned: isPinned, deleted_at: null, created_at: new Date().toISOString() };
        teamMessages.push(tm);
        return { rows: [tm] };
      }

      if (s.startsWith('UPDATE messaging.team_channels SET last_message_seq')) {
        const ch = teamChannels.find((c) => c.id === params[0]);
        if (ch) ch.last_message_seq = params[1];
        return { rows: [] };
      }

      if (s.startsWith('SELECT * FROM messaging.team_messages WHERE channel_id')) {
        const list = teamMessages.filter((m) => m.channel_id === params[0] && !m.deleted_at).reverse();
        return { rows: list };
      }

      if (s.startsWith('INSERT INTO relationships.outbox') || s.startsWith('INSERT INTO messaging.outbox')) {
        outbox.push({ id: nodeCrypto.randomUUID(), event_type: params[2] });
        return { rows: [{ id: outbox[outbox.length - 1].id }] };
      }

      return { rows: [] };
    }),
  };

  return {
    pool: { end: jest.fn() },
    query: (sql, params) => mockClient.query(sql, params),
    withTransaction: async (fn) => fn(mockClient),
    healthCheck: async () => true,
    __ids: { ownerId, playerId, blockedUserId, teamId },
    __outbox: outbox,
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

describe('FLUX Recruitment, Blocks & Messaging API (v1)', () => {
  const { ownerId, playerId, blockedUserId, teamId } = db.__ids;
  const ownerToken = makeToken(ownerId);
  const playerToken = makeToken(playerId);
  const blockedToken = makeToken(blockedUserId);
  let convId;
  let postingId;
  let applicationId;

  it('DM Filter: forbids sharing phone numbers in direct messages', async () => {
    const res = await request(app)
      .post('/api/v1/messaging/dm')
      .set('Authorization', `Bearer ${playerToken}`)
      .send({ recipientId: ownerId, content: 'Call me on +91 9876543210 for scrims' });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('PHONE_NUMBER_BLOCKED');
  });

  it('1:1 DMs: non-connected user creates pending message request, recipient accepts, messages ordered', async () => {
    const dmRes = await request(app)
      .post('/api/v1/messaging/dm')
      .set('Authorization', `Bearer ${playerToken}`)
      .send({ recipientId: ownerId, content: 'Hey, looking to try out for IGL/Assaulter!' });

    expect(dmRes.status).toBe(201);
    expect(dmRes.body.data.conversation.request_status).toBe('pending_request');
    expect(dmRes.body.data.message.seq_number).toBe(1);
    convId = dmRes.body.data.conversation.id;

    const reqList = await request(app)
      .get('/api/v1/messaging/requests')
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(reqList.status).toBe(200);
    expect(reqList.body.data.requests.length).toBe(1);

    const acceptRes = await request(app)
      .post(`/api/v1/messaging/conversations/${convId}/respond`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ action: 'accept' });
    expect(acceptRes.status).toBe(200);
    expect(acceptRes.body.data.conversation.request_status).toBe('accepted');
  });

  it('Universal Blocks: blocks user from sending DMs and applying to teams', async () => {
    const blk = await request(app)
      .post(`/api/v1/relationships/blocks/${blockedUserId}`)
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(blk.status).toBe(200);

    const dmBlocked = await request(app)
      .post('/api/v1/messaging/dm')
      .set('Authorization', `Bearer ${blockedToken}`)
      .send({ recipientId: ownerId, content: 'Hello' });
    expect(dmBlocked.status).toBe(403);

    const appBlocked = await request(app)
      .post('/api/v1/recruitment/apply')
      .set('Authorization', `Bearer ${blockedToken}`)
      .send({ teamId, pitch: 'Let me in' });
    expect(appBlocked.status).toBe(403);
  });

  it('Recruitment + Team Chat: non-member blocked from team chat until application accepted', async () => {
    // Non-member cannot access team chat
    const preJoin = await request(app)
      .get(`/api/v1/messaging/teams/${teamId}/messages`)
      .set('Authorization', `Bearer ${playerToken}`);
    expect(preJoin.status).toBe(403);

    // Owner creates posting, player applies, owner accepts
    const postRes = await request(app)
      .post('/api/v1/recruitment/postings')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ teamId, role: 'Assaulter', description: 'Looking for tier-2 assaulter in India' });
    expect(postRes.status).toBe(201);
    postingId = postRes.body.data.posting.id;

    const applyRes = await request(app)
      .post('/api/v1/recruitment/apply')
      .set('Authorization', `Bearer ${playerToken}`)
      .send({ teamId, postingId, pitch: 'Conqueror S14, 4.2 KD' });
    expect(applyRes.status).toBe(201);
    applicationId = applyRes.body.data.application.id;

    const acceptApp = await request(app)
      .patch(`/api/v1/recruitment/applications/${applicationId}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ status: 'accepted' });
    expect(acceptApp.status).toBe(200);
    expect(db.__outbox.some((e) => e.event_type === 'application.accepted')).toBe(true);

    // Now player IS a roster member and can send messages in team chat!
    const sendTeamMsg = await request(app)
      .post(`/api/v1/messaging/teams/${teamId}/messages`)
      .set('Authorization', `Bearer ${playerToken}`)
      .send({ content: 'Thanks for the invite! Ready for scrims at 8 PM IST.' });
    expect(sendTeamMsg.status).toBe(201);
    expect(sendTeamMsg.body.data.message.seq_number).toBe(1);

    const readTeamMsgs = await request(app)
      .get(`/api/v1/messaging/teams/${teamId}/messages`)
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(readTeamMsgs.status).toBe(200);
    expect(readTeamMsgs.body.data.messages.length).toBe(1);
  });
});
