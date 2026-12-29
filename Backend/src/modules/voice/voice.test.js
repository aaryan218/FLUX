'use strict';

const request = require('supertest');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const config = require('../../shared/config/env');

jest.mock('../../shared/db', () => {
  const nodeCrypto = require('crypto');
  const captainId = '11111111-1111-4111-8111-111111111111';
  const memberId = '22222222-2222-4222-8222-222222222222';
  const outsiderId = '33333333-3333-4333-8333-333333333333';
  const teamId = '44444444-4444-4444-8444-444444444444';

  const users = [
    { id: captainId, username: 'cap', display_name: 'Captain', role: 'player', status: 'active', is_verified: true, token_version: 1 },
    { id: memberId, username: 'mem', display_name: 'Member', role: 'player', status: 'active', is_verified: true, token_version: 1 },
    { id: outsiderId, username: 'out', display_name: 'Outsider', role: 'player', status: 'active', is_verified: false, token_version: 1 },
  ];

  const teamMembers = [
    { team_id: teamId, user_id: captainId, role: 'IGL', is_captain: true, status: 'active' },
    { team_id: teamId, user_id: memberId, role: 'Assaulter', is_captain: false, status: 'active' },
  ];

  const voiceRooms = [];
  const callSessions = [];

  const mockClient = {
    query: jest.fn(async (sql, params = []) => {
      const s = sql.replace(/\s+/g, ' ').trim();

      if (s.startsWith('SELECT id, username, display_name, email, role, status, is_verified, token_version FROM identity.users')) {
        const u = users.find((x) => x.id === params[0]);
        return { rows: u ? [u] : [] };
      }

      if (s.startsWith('SELECT role, is_captain FROM profiles.team_members')) {
        const m = teamMembers.find((x) => x.team_id === params[0] && x.user_id === params[1] && ['active', 'substitute'].includes(x.status));
        return { rows: m ? [m] : [] };
      }

      if (s.startsWith('INSERT INTO messaging.voice_rooms')) {
        const [tid, roomName] = params;
        if (!voiceRooms.find((r) => r.team_id === tid)) {
          const room = { id: nodeCrypto.randomUUID(), team_id: tid, room_name: roomName, provider: 'livekit', is_locked: false, token_version: 1 };
          voiceRooms.push(room);
          return { rows: [room] };
        }
        return { rows: [] };
      }

      if (s.startsWith('SELECT * FROM messaging.voice_rooms WHERE team_id')) {
        const r = voiceRooms.find((x) => x.team_id === params[0]);
        return { rows: r ? [r] : [] };
      }

      if (s.startsWith('SELECT * FROM messaging.voice_rooms WHERE room_name')) {
        const r = voiceRooms.find((x) => x.room_name === params[0]);
        return { rows: r ? [r] : [] };
      }

      if (s.startsWith('UPDATE messaging.voice_rooms SET is_locked')) {
        const r = voiceRooms.find((x) => x.id === params[0]);
        if (r) {
          r.is_locked = params[1];
          r.token_version += 1;
        }
        return { rows: r ? [r] : [] };
      }

      if (s.startsWith('UPDATE messaging.voice_rooms SET token_version')) {
        const r = voiceRooms.find((x) => x.id === params[0]);
        if (r) r.token_version += 1;
        return { rows: [] };
      }

      if (s.startsWith('INSERT INTO messaging.call_sessions')) {
        const [roomId, uid, sid] = params;
        const sess = { id: nodeCrypto.randomUUID(), room_id: roomId, user_id: uid, participant_sid: sid, joined_at: new Date().toISOString(), left_at: null, is_muted: false };
        callSessions.push(sess);
        return { rows: [sess] };
      }

      if (s.startsWith('UPDATE messaging.call_sessions SET left_at = NOW()')) {
        callSessions.forEach((c) => {
          if (c.room_id === params[0] && c.user_id === params[1] && !c.left_at) {
            c.left_at = new Date().toISOString();
            c.duration_sec = 120;
            if (params[2]) c.kicked_by = params[2];
          }
        });
        return { rows: [] };
      }

      if (s.startsWith('SELECT user_id, participant_sid, is_muted, joined_at FROM messaging.call_sessions')) {
        return { rows: callSessions.filter((c) => c.room_id === params[0] && !c.left_at) };
      }

      return { rows: [] };
    }),
  };

  return {
    pool: { end: jest.fn() },
    query: (sql, params) => mockClient.query(sql, params),
    withTransaction: async (fn) => fn(mockClient),
    healthCheck: async () => true,
    __ids: { captainId, memberId, outsiderId, teamId },
  };
});

const app = require('../../app');
const db = require('../../shared/db');

function makeToken(userId) {
  return jwt.sign({ sub: userId, role: 'player', tv: 1 }, config.jwt.accessSecret, {
    expiresIn: '15m',
    issuer: 'flux-identity',
    audience: 'flux-api',
  });
}

function signWebhook(body) {
  const secret = process.env.LIVEKIT_API_SECRET || 'flux_livekit_dev_secret_change_in_prod';
  return crypto.createHmac('sha256', secret).update(JSON.stringify(body)).digest('hex');
}

describe('FLUX Team Voice Rooms API (v1)', () => {
  const { captainId, memberId, outsiderId, teamId } = db.__ids;
  const capToken = makeToken(captainId);
  const memToken = makeToken(memberId);
  const outToken = makeToken(outsiderId);
  let roomName;

  it('Blocks non-members and issues short-lived LiveKit JWT join token to active members', async () => {
    const denied = await request(app)
      .post(`/api/v1/voice/teams/${teamId}/token`)
      .set('Authorization', `Bearer ${outToken}`);
    expect(denied.status).toBe(403);

    const ok = await request(app)
      .post(`/api/v1/voice/teams/${teamId}/token`)
      .set('Authorization', `Bearer ${memToken}`);
    expect(ok.status).toBe(200);
    expect(ok.body.data.provider).toBe('livekit');
    expect(ok.body.data.token).toBeTruthy();
    roomName = ok.body.data.roomName;

    const decoded = jwt.decode(ok.body.data.token);
    expect(decoded.video.roomJoin).toBe(true);
    expect(decoded.video.roomAdmin).toBe(false);
  });

  it('Tracks presence via signed provider webhooks and enforces captain lock/kick controls', async () => {
    const joinPayload = { event: 'participant_joined', roomName, userId: memberId, participantSid: 'PA_123' };
    const badSig = await request(app)
      .post('/api/v1/voice/webhooks/provider')
      .set('x-voice-signature', 'invalid')
      .send(joinPayload);
    expect(badSig.status).toBe(401);

    const goodJoin = await request(app)
      .post('/api/v1/voice/webhooks/provider')
      .set('x-voice-signature', signWebhook(joinPayload))
      .send(joinPayload);
    expect(goodJoin.status).toBe(200);

    const presence1 = await request(app)
      .get(`/api/v1/voice/teams/${teamId}/presence`)
      .set('Authorization', `Bearer ${capToken}`);
    expect(presence1.status).toBe(200);
    expect(presence1.body.data.participants.length).toBe(1);

    // Captain locks room -> member cannot request new join token
    await request(app)
      .post(`/api/v1/voice/teams/${teamId}/lock`)
      .set('Authorization', `Bearer ${capToken}`)
      .send({ locked: true });

    const lockedJoin = await request(app)
      .post(`/api/v1/voice/teams/${teamId}/token`)
      .set('Authorization', `Bearer ${memToken}`);
    expect(lockedJoin.status).toBe(403);

    // Captain kicks member -> presence becomes 0
    await request(app)
      .post(`/api/v1/voice/teams/${teamId}/kick/${memberId}`)
      .set('Authorization', `Bearer ${capToken}`);

    const presence2 = await request(app)
      .get(`/api/v1/voice/teams/${teamId}/presence`)
      .set('Authorization', `Bearer ${capToken}`);
    expect(presence2.body.data.participants.length).toBe(0);
  });
});
