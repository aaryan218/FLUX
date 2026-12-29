'use strict';

const request = require('supertest');
const jwt = require('jsonwebtoken');
const config = require('../shared/config/env');

jest.mock('../shared/db', () => {
  const nodeCrypto = require('crypto');
  const orgUserId = '11111111-1111-4111-8111-111111111111';
  const playerId = '22222222-2222-4222-8222-222222222222';
  const eventId = '33333333-3333-4333-8333-333333333333';
  const team1 = '44444444-4444-4444-8444-444444444444';
  const team2 = '55555555-5555-4555-8555-555555555555';
  const team3 = '66666666-6666-4666-8666-666666666666';
  const postId = '77777777-7777-4777-8777-777777777777';
  const channelId = '88888888-8888-4888-8888-888888888888';
  const teamMsgId = '99999999-9999-4999-8999-999999999999';

  const users = [
    { id: orgUserId, email: 'org@flux.gg', username: 'org_host', display_name: 'Org Host', role: 'organizer', status: 'active', is_verified: true, token_version: 1, deleted_at: null },
    { id: playerId, email: 'p@flux.gg', username: 'player_x', display_name: 'Player X', role: 'player', status: 'active', is_verified: true, token_version: 1, deleted_at: null },
  ];
  const matches = [];
  const posts = [{ id: postId, author_id: orgUserId, title: 'Highlight #1', moderation_status: 'published', visibility: 'public', likes_count: 0, media_type: 'video', cdn_url: 'https://cdn.flux.gg/1.mp4', duration_sec: 30 }];
  const postLikes = [];
  const postComments = [];
  const teamMessages = [{ id: teamMsgId, channel_id: channelId, sender_id: playerId, content: 'Old text', is_pinned: false, deleted_at: null }];
  const reactions = [];
  const outbox = [];
  const processed = new Set();

  const mockClient = {
    query: jest.fn(async (sql, params = []) => {
      const s = sql.replace(/\s+/g, ' ').trim();

      if (s.startsWith('SELECT id, username, display_name, email, role, status, is_verified, token_version FROM identity.users') || s.startsWith('SELECT * FROM identity.users WHERE id = $1')) {
        const u = users.find((x) => x.id === params[0] && !x.deleted_at);
        return { rows: u ? [u] : [] };
      }

      if (s.startsWith('UPDATE identity.users SET email = NULL')) {
        const u = users.find((x) => x.id === params[0]);
        if (u) {
          u.email = null;
          u.username = params[1];
          u.display_name = 'Deleted Player';
          u.status = 'deleted';
          u.token_version += 1;
          u.deleted_at = new Date().toISOString();
        }
        return { rows: [] };
      }

      if (s.startsWith('INSERT INTO identity.outbox')) {
        outbox.push({ event_type: params[2], payload: JSON.parse(params[5]) });
        return { rows: [{ id: nodeCrypto.randomUUID() }] };
      }

      if (s.startsWith('SELECT e.*, o.user_id AS organizer_user_id') || s.startsWith('SELECT e.id, o.user_id AS organizer_user_id') || s.startsWith('SELECT e.id, e.title, o.user_id AS organizer_user_id')) {
        return { rows: [{ id: eventId, title: 'FLUX Cup', organizer_user_id: orgUserId }] };
      }

      if (s.startsWith('SELECT team_id FROM tournaments.registrations')) {
        return { rows: [{ team_id: team1 }, { team_id: team2 }, { team_id: team3 }] };
      }

      if (s.startsWith('SELECT COUNT(*)::int AS count FROM tournaments.matches')) {
        return { rows: [{ count: matches.length }] };
      }

      if (s.startsWith('INSERT INTO tournaments.matches')) {
        const m = {
          id: nodeCrypto.randomUUID(),
          tournament_id: params[0],
          round_number: 1,
          match_number: params[1],
          team_a_id: params[2],
          team_b_id: params[3],
          winner_team_id: params[4],
          status: params[5],
        };
        matches.push(m);
        return { rows: [m] };
      }

      if (s.startsWith('SELECT * FROM tournaments.matches')) {
        return { rows: matches };
      }

      if (s.startsWith('UPDATE tournaments.matches SET score_a')) {
        const m = matches.find((x) => x.id === params[0]);
        if (m) {
          m.score_a = params[2];
          m.score_b = params[3];
          m.winner_team_id = params[4];
          m.status = 'completed';
        }
        return { rows: m ? [m] : [] };
      }

      if (s.startsWith('SELECT p.*, pm.media_type, pm.cdn_url, pm.duration_sec FROM media.posts')) {
        return { rows: posts };
      }

      if (s.startsWith('SELECT id FROM media.posts WHERE id = $1')) {
        return { rows: posts.filter((p) => p.id === params[0]) };
      }

      if (s.startsWith('SELECT id FROM media.post_likes')) {
        return { rows: postLikes.filter((l) => l.post_id === params[0] && l.user_id === params[1]) };
      }

      if (s.startsWith('INSERT INTO media.post_likes')) {
        postLikes.push({ id: nodeCrypto.randomUUID(), post_id: params[0], user_id: params[1] });
        return { rows: [] };
      }

      if (s.startsWith('UPDATE media.posts SET likes_count = likes_count + 1')) {
        posts[0].likes_count += 1;
        return { rows: [{ likes_count: posts[0].likes_count }] };
      }

      if (s.startsWith('INSERT INTO media.post_comments')) {
        const c = { id: nodeCrypto.randomUUID(), post_id: params[0], author_id: params[1], content: params[2] };
        postComments.push(c);
        return { rows: [c] };
      }

      if (s.startsWith('SELECT * FROM media.post_comments')) {
        return { rows: postComments };
      }

      if (s.startsWith('SELECT role, is_captain FROM profiles.team_members')) {
        return { rows: [{ role: 'IGL', is_captain: true }] };
      }

      if (s.startsWith('SELECT id FROM messaging.team_channels') || s.startsWith('SELECT id, last_message_seq FROM messaging.team_channels')) {
        return { rows: [{ id: channelId, last_message_seq: 5 }] };
      }

      if (s.startsWith('SELECT * FROM messaging.team_messages WHERE id = $1')) {
        return { rows: teamMessages.filter((m) => m.id === params[0]) };
      }

      if (s.startsWith('UPDATE messaging.team_messages SET content')) {
        const m = teamMessages[0];
        if (params[1]) m.content = params[1];
        if (params[2] !== null) m.is_pinned = params[2];
        return { rows: [m] };
      }

      if (s.startsWith('SELECT id FROM messaging.message_reactions')) {
        return { rows: reactions.filter((r) => r.message_id === params[0] && r.user_id === params[2] && r.emoji === params[3]) };
      }

      if (s.startsWith('INSERT INTO messaging.message_reactions')) {
        reactions.push({ id: nodeCrypto.randomUUID(), message_id: params[0], scope: params[1], user_id: params[2], emoji: params[3] });
        return { rows: [] };
      }

      if (s.startsWith('INSERT INTO public.processed_events')) {
        const k = `${params[0]}:${params[1]}`;
        if (processed.has(k)) return { rowCount: 0 };
        processed.add(k);
        return { rowCount: 1 };
      }

      return { rows: [] };
    }),
  };

  return {
    pool: { end: jest.fn() },
    query: (sql, params) => mockClient.query(sql, params),
    withTransaction: async (fn) => fn(mockClient),
    healthCheck: async () => true,
    __ids: { orgUserId, playerId, eventId, team1, team2, team3, postId, teamMsgId },
    __outbox: outbox,
  };
});

const app = require('../app');
const db = require('../shared/db');
const feedService = require('./media/feed.service');
const { handleUserDeletedEvent } = require('../workers/accountDeletionWorker');

function makeToken(userId, role = 'player') {
  return jwt.sign({ sub: userId, role, tv: 1 }, config.jwt.accessSecret, {
    expiresIn: '15m',
    issuer: 'flux-identity',
    audience: 'flux-api',
  });
}

describe('FLUX Feature Completion Pack', () => {
  const { orgUserId, playerId, eventId, team1, postId, teamMsgId } = db.__ids;
  const orgToken = makeToken(orgUserId, 'organizer');
  const playerToken = makeToken(playerId, 'player');

  it('Brackets & Broadcast: generates 4-slot single-elim bracket (with bye), updates match score, broadcasts', async () => {
    const gen = await request(app)
      .post(`/api/v1/tournaments/${eventId}/brackets/generate`)
      .set('Authorization', `Bearer ${orgToken}`);
    expect(gen.status).toBe(201);
    expect(gen.body.data.bracketSize).toBe(4);
    expect(gen.body.data.matches.length).toBe(2);
    expect(gen.body.data.matches[1].status).toBe('bye');

    const matchId = gen.body.data.matches[0].id;
    const upd = await request(app)
      .patch(`/api/v1/tournaments/${eventId}/matches/${matchId}`)
      .set('Authorization', `Bearer ${orgToken}`)
      .send({ scoreA: 13, scoreB: 8, winnerTeamId: team1 });
    expect(upd.status).toBe(200);
    expect(upd.body.data.match.status).toBe('completed');

    const bc = await request(app)
      .post(`/api/v1/tournaments/${eventId}/broadcast`)
      .set('Authorization', `Bearer ${orgToken}`)
      .send({ message: 'Lobby opens in 10 minutes!' });
    expect(bc.status).toBe(200);
    expect(bc.body.data.broadcastSentToTeams).toBe(3);
  });

  it('Hybrid Social Feed, Post Likes & Comments work end-to-end', async () => {
    await feedService.fanOutPostToFollowers({
      authorId: orgUserId,
      postId,
      followerIds: [playerId],
    });

    const feed = await request(app)
      .get('/api/v1/posts/feed')
      .set('Authorization', `Bearer ${playerToken}`);
    expect(feed.status).toBe(200);
    expect(feed.body.data.source).toBe('hybrid_cache');
    expect(feed.body.data.items.length).toBe(1);

    const like = await request(app)
      .post(`/api/v1/posts/${postId}/like`)
      .set('Authorization', `Bearer ${playerToken}`);
    expect(like.status).toBe(200);
    expect(like.body.data.liked).toBe(true);
    expect(like.body.data.likesCount).toBe(1);

    const comment = await request(app)
      .post(`/api/v1/posts/${postId}/comments`)
      .set('Authorization', `Bearer ${playerToken}`)
      .send({ content: 'Insane clutch!' });
    expect(comment.status).toBe(201);
  });

  it('Chat edit, pin, unread count, and emoji reactions work', async () => {
    const edit = await request(app)
      .patch(`/api/v1/messaging/teams/${team1}/messages/${teamMsgId}`)
      .set('Authorization', `Bearer ${playerToken}`)
      .send({ content: 'Updated scrim time: 9 PM IST', isPinned: true });
    expect(edit.status).toBe(200);
    expect(edit.body.data.message.is_pinned).toBe(true);

    const read = await request(app)
      .post(`/api/v1/messaging/teams/${team1}/read`)
      .set('Authorization', `Bearer ${playerToken}`)
      .send({ lastReadSeq: 3 });
    expect(read.status).toBe(200);
    expect(read.body.data.unreadCount).toBe(2);

    const react = await request(app)
      .post(`/api/v1/messaging/messages/${teamMsgId}/reactions`)
      .set('Authorization', `Bearer ${playerToken}`)
      .send({ scope: 'team', emoji: '🔥' });
    expect(react.status).toBe(201);
    expect(react.body.data.reacted).toBe(true);
  });

  it('Account Data Export, Deletion & Cross-Schema Scrub Worker work', async () => {
    const exp = await request(app)
      .get('/api/v1/auth/export')
      .set('Authorization', `Bearer ${playerToken}`);
    expect(exp.status).toBe(200);
    expect(exp.body.data.account.email).toBe('p@flux.gg');

    const del = await request(app)
      .delete('/api/v1/auth/me')
      .set('Authorization', `Bearer ${playerToken}`);
    expect(del.status).toBe(200);
    expect(del.body.data.deleted).toBe(true);
    expect(db.__outbox.some((e) => e.event_type === 'user.deleted')).toBe(true);

    // Deleted user's old access token is now rejected
    const afterDel = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${playerToken}`);
    expect(afterDel.status).toBe(401);

    // Scrub worker processes user.deleted idempotently
    const scrubbed = await handleUserDeletedEvent({
      eventId: 'aaaa0000-0000-4000-8000-000000000001',
      eventType: 'user.deleted',
      payload: { userId: playerId },
    });
    expect(scrubbed).toBe(true);
  });
});
