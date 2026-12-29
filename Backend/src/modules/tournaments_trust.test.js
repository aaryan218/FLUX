'use strict';

const request = require('supertest');
const jwt = require('jsonwebtoken');
const config = require('../shared/config/env');

jest.mock('../shared/db', () => {
  const nodeCrypto = require('crypto');
  const orgUserId = '11111111-1111-4111-8111-111111111111';
  const teamOwnerId = '22222222-2222-4222-8222-222222222222';
  const adminId = '99999999-9999-4999-8999-999999999999';
  const gameId = '33333333-3333-4333-8333-333333333333';
  const teamId = '44444444-4444-4444-8444-444444444444';

  const users = [
    { id: orgUserId, username: 'karan_org', display_name: 'Karan', role: 'organizer', status: 'active', is_verified: false, token_version: 1 },
    { id: teamOwnerId, username: 'rohit_igl', display_name: 'Rohit', role: 'player', status: 'active', is_verified: true, token_version: 1 },
    { id: adminId, username: 'admin', display_name: 'Super Admin', role: 'super_admin', status: 'active', is_verified: true, token_version: 1 },
  ];

  const teams = [{ id: teamId, owner_id: teamOwnerId, game_id: gameId, name: 'Team FLUX', status: 'active', max_roster_size: 5 }];
  const teamMembers = [
    { team_id: teamId, user_id: teamOwnerId, username: 'rohit_igl', ign: 'FLUX_Rohit', role: 'IGL', is_captain: true, status: 'active' },
  ];

  const organizers = [];
  const events = [];
  const registrations = [];
  const matchResults = [];
  const achievements = [];
  const rankings = [];
  const verifications = [];
  const disputes = [];
  const reports = [];
  const auditLogs = [];
  const outbox = [];

  const mockClient = {
    query: jest.fn(async (sql, params = []) => {
      const s = sql.replace(/\s+/g, ' ').trim();

      if (s.startsWith('SELECT id, username, display_name, email, role, status, is_verified, token_version FROM identity.users')) {
        const u = users.find((x) => x.id === params[0]);
        return { rows: u ? [u] : [] };
      }

      if (s.startsWith('SELECT * FROM tournaments.organizers WHERE user_id = $1')) {
        const o = organizers.find((x) => x.user_id === params[0]);
        return { rows: o ? [o] : [] };
      }

      if (s.startsWith('INSERT INTO tournaments.organizers')) {
        const [uid, name, slug, email, bio, proof, prior] = params;
        const o = { id: nodeCrypto.randomUUID(), user_id: uid, name, slug, contact_email: email, bio, verification_status: 'pending', reputation_score: 5.0 };
        organizers.push(o);
        return { rows: [o] };
      }

      if (s.startsWith('INSERT INTO trust.verifications')) {
        const [eid, subBy, payload] = params;
        const v = { id: nodeCrypto.randomUUID(), entity_type: 'organizer', entity_id: eid, submitted_by: subBy, payload: JSON.parse(payload), status: 'pending' };
        verifications.push(v);
        return { rows: [v] };
      }

      if (s.startsWith('SELECT * FROM trust.verifications WHERE id = $1')) {
        const v = verifications.find((x) => x.id === params[0]);
        return { rows: v ? [v] : [] };
      }

      if (s.startsWith('UPDATE trust.verifications SET status')) {
        const v = verifications.find((x) => x.id === params[0]);
        if (v) v.status = params[1];
        return { rows: v ? [v] : [] };
      }

      if (s.startsWith('UPDATE tournaments.organizers SET verification_status')) {
        const o = organizers.find((x) => x.id === params[0]);
        if (o) o.verification_status = params[1];
        return { rows: o ? [o] : [] };
      }

      if (s.startsWith('INSERT INTO tournaments.events')) {
        const [oid, gid, title, desc, fmt, isScrim, rules, region, state, fee, prize, maxT, rosterReq, startsAt] = params;
        const ev = {
          id: nodeCrypto.randomUUID(),
          organizer_id: oid,
          game_id: gid,
          title,
          format: fmt,
          is_scrim: isScrim,
          region,
          entry_fee_inr: fee,
          prize_pool_inr: prize,
          max_teams: maxT,
          roster_size_required: rosterReq,
          starts_at: startsAt,
          status: 'open',
        };
        events.push(ev);
        return { rows: [ev] };
      }

      if (s.startsWith('SELECT e.*, o.user_id AS organizer_user_id')) {
        const ev = events.find((x) => x.id === params[0]);
        if (!ev) return { rows: [] };
        const org = organizers.find((o) => o.id === ev.organizer_id);
        return { rows: [{ ...ev, organizer_user_id: org.user_id, org_verif_status: org.verification_status }] };
      }

      if (s.startsWith('SELECT * FROM tournaments.events WHERE id = $1')) {
        const ev = events.find((x) => x.id === params[0]);
        return { rows: ev ? [ev] : [] };
      }

      if (s.startsWith('SELECT * FROM tournaments.registrations WHERE idempotency_key')) {
        const r = registrations.find((x) => x.idempotency_key === params[0]);
        return { rows: r ? [r] : [] };
      }

      if (s.startsWith('SELECT t.*, g.slug AS game_slug')) {
        const t = teams.find((x) => x.id === params[0]);
        return { rows: t ? [t] : [] };
      }

      if (s.startsWith('SELECT tm.id, tm.team_id')) {
        return { rows: teamMembers.filter((m) => m.team_id === params[0]) };
      }

      if (s.startsWith('SELECT COUNT(*)::int AS count FROM tournaments.registrations')) {
        const count = registrations.filter((r) => r.tournament_id === params[0] && r.status === 'approved').length;
        return { rows: [{ count }] };
      }

      if (s.startsWith('INSERT INTO tournaments.registrations')) {
        const [tid, teamIdArg, regBy, snap, status, idem] = params;
        const r = { id: nodeCrypto.randomUUID(), tournament_id: tid, team_id: teamIdArg, registered_by: regBy, roster_snapshot: JSON.parse(snap), status, idempotency_key: idem };
        registrations.push(r);
        return { rows: [r] };
      }

      if (s.startsWith('UPDATE tournaments.events SET status = \'dispute_window\'')) {
        const ev = events.find((x) => x.id === params[0]);
        if (ev) ev.status = 'dispute_window';
        return { rows: [] };
      }

      if (s.startsWith('INSERT INTO tournaments.match_results')) {
        const [tid, teamIdArg, placement, pts, prize, subBy] = params;
        const mr = { id: nodeCrypto.randomUUID(), tournament_id: tid, team_id: teamIdArg, placement, points_awarded: pts, prize_won_inr: prize, submitted_by: subBy, verification_status: 'pending_window' };
        matchResults.push(mr);
        return { rows: [mr] };
      }

      if (s.startsWith('SELECT roster_snapshot FROM tournaments.registrations')) {
        const r = registrations.find((x) => x.tournament_id === params[0] && x.team_id === params[1]);
        return { rows: r ? [r] : [] };
      }

      if (s.startsWith('INSERT INTO tournaments.achievements')) {
        const tid = s.includes('user_id, team_id, tournament_id') ? params[2] : params[1];
        const a = { id: nodeCrypto.randomUUID(), tournament_id: tid, verification_status: 'under_review' };
        achievements.push(a);
        return { rows: [a] };
      }

      if (s.startsWith('INSERT INTO trust.disputes')) {
        const [tid, mrId, raisedBy, reason, evUrls] = params;
        const d = { id: nodeCrypto.randomUUID(), tournament_id: tid, match_result_id: mrId, raised_by: raisedBy, reason, status: 'open' };
        disputes.push(d);
        return { rows: [d] };
      }

      if (s.startsWith('UPDATE tournaments.match_results SET verification_status = \'under_review\'')) {
        matchResults.forEach((m) => { if (m.tournament_id === params[0]) m.verification_status = 'under_review'; });
        return { rows: [] };
      }

      if (s.startsWith('SELECT COUNT(*)::int AS count FROM trust.disputes')) {
        const count = disputes.filter((d) => d.tournament_id === params[0] && ['open', 'under_review'].includes(d.status)).length;
        return { rows: [{ count }] };
      }

      if (s.startsWith('SELECT * FROM trust.disputes WHERE id = $1')) {
        const d = disputes.find((x) => x.id === params[0]);
        return { rows: d ? [d] : [] };
      }

      if (s.startsWith('UPDATE trust.disputes SET status')) {
        const d = disputes.find((x) => x.id === params[0]);
        if (d) d.status = params[1];
        return { rows: d ? [d] : [] };
      }

      if (s.startsWith('UPDATE tournaments.match_results SET verification_status = \'pending_window\'')) {
        matchResults.forEach((m) => { if (m.tournament_id === params[0] && m.verification_status === 'under_review') m.verification_status = 'pending_window'; });
        return { rows: [] };
      }

      if (s.startsWith('UPDATE tournaments.match_results SET verification_status = \'verified\'')) {
        matchResults.forEach((m) => { if (m.tournament_id === params[0] && m.verification_status === 'pending_window') m.verification_status = 'verified'; });
        return { rows: [] };
      }

      if (s.startsWith('UPDATE tournaments.achievements SET verification_status = \'verified\'')) {
        achievements.forEach((a) => { if (a.tournament_id === params[0] && a.verification_status === 'under_review') a.verification_status = 'verified'; });
        return { rows: [] };
      }

      if (s.startsWith('UPDATE tournaments.events SET status = \'completed\'')) {
        const ev = events.find((x) => x.id === params[0]);
        if (ev) ev.status = 'completed';
        return { rows: [] };
      }

      if (s.startsWith('SELECT team_id, points_awarded FROM tournaments.match_results')) {
        return { rows: matchResults.filter((m) => m.tournament_id === params[0] && m.verification_status === 'verified') };
      }

      if (s.startsWith('INSERT INTO tournaments.rankings')) {
        const [gid, region, eid, score] = params;
        rankings.push({ game_id: gid, region, entity_type: 'team', entity_id: eid, score, verified_events_count: 1, methodology_version: 'beta-v1' });
        return { rows: [] };
      }

      if (s.startsWith('SELECT *, ROW_NUMBER()')) {
        return { rows: rankings.filter((r) => r.game_id === params[0]) };
      }

      if (s.startsWith('INSERT INTO trust.audit_logs')) {
        auditLogs.push({ action: params[2], reason_code: params[5] });
        return { rows: [] };
      }

      if (s.startsWith('INSERT INTO tournaments.outbox') || s.startsWith('INSERT INTO trust.outbox')) {
        outbox.push({ event_type: params[2] });
        return { rows: [{ id: nodeCrypto.randomUUID() }] };
      }

      return { rows: [] };
    }),
  };

  return {
    pool: { end: jest.fn() },
    query: (sql, params) => mockClient.query(sql, params),
    withTransaction: async (fn) => fn(mockClient),
    healthCheck: async () => true,
    __ids: { orgUserId, teamOwnerId, adminId, gameId, teamId },
    __state: { verifications, auditLogs, achievements, rankings, outbox },
  };
});

const app = require('../app');
const db = require('../shared/db');

function makeToken(userId, role) {
  return jwt.sign({ sub: userId, role, tv: 1 }, config.jwt.accessSecret, {
    expiresIn: '15m',
    issuer: 'flux-identity',
    audience: 'flux-api',
  });
}

describe('FLUX Tournaments, Verified Results & Trust Admin API (v1)', () => {
  const { orgUserId, teamOwnerId, adminId, gameId, teamId } = db.__ids;
  const orgToken = makeToken(orgUserId, 'organizer');
  const teamToken = makeToken(teamOwnerId, 'player');
  const adminToken = makeToken(adminId, 'super_admin');
  let eventId;
  let disputeId;

  it('Enforces unverified organizer entry-fee cap, then unlocks after admin verification + audit log', async () => {
    const applyRes = await request(app)
      .post('/api/v1/tournaments/organizers/apply')
      .set('Authorization', `Bearer ${orgToken}`)
      .send({ name: 'Karan Scrims', slug: 'karan-scrims', contactEmail: 'karan@flux.gg' });
    expect(applyRes.status).toBe(201);

    // Unverified organizer cannot create a ₹1000 entry-fee tournament
    const cappedRes = await request(app)
      .post('/api/v1/tournaments')
      .set('Authorization', `Bearer ${orgToken}`)
      .send({
        gameId,
        title: 'High Stakes Cup',
        entryFeeInr: 1000,
        startsAt: new Date(Date.now() + 86400000).toISOString(),
      });
    expect(cappedRes.status).toBe(403);

    // Admin approves organizer verification with mandatory reasonCode
    const verifId = db.__state.verifications[0].id;
    const approveRes = await request(app)
      .post(`/api/v1/trust/admin/verifications/${verifId}/decide`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'approved', reasonCode: 'VERIFIED_HOST_PROOF' });
    expect(approveRes.status).toBe(200);
    expect(db.__state.auditLogs.some((l) => l.action === 'VERIFICATION_APPROVED')).toBe(true);

    // Now verified organizer CAN create the ₹1000 tournament
    const okRes = await request(app)
      .post('/api/v1/tournaments')
      .set('Authorization', `Bearer ${orgToken}`)
      .send({
        gameId,
        title: 'FLUX India Open',
        entryFeeInr: 1000,
        rosterSizeRequired: 1,
        startsAt: new Date(Date.now() + 86400000).toISOString(),
      });
    expect(okRes.status).toBe(201);
    eventId = okRes.body.data.event.id;
  });

  it('Idempotent registration, 48h dispute window, dispute freeze, and verified result + Beta Rankings', async () => {
    const idemKey = 'reg-idem-key-123456';
    const r1 = await request(app)
      .post(`/api/v1/tournaments/${eventId}/register`)
      .set('Authorization', `Bearer ${teamToken}`)
      .set('Idempotency-Key', idemKey)
      .send({ teamId });
    expect(r1.status).toBe(201);
    expect(r1.body.data.registration.roster_snapshot.length).toBe(1);

    const r2 = await request(app)
      .post(`/api/v1/tournaments/${eventId}/register`)
      .set('Authorization', `Bearer ${teamToken}`)
      .set('Idempotency-Key', idemKey)
      .send({ teamId });
    expect(r2.status).toBe(200);
    expect(r2.body.data.idempotentReplay).toBe(true);

    // Organizer submits results -> enters dispute_window
    const subRes = await request(app)
      .post(`/api/v1/tournaments/${eventId}/results`)
      .set('Authorization', `Bearer ${orgToken}`)
      .send({ results: [{ teamId, placement: 1, prizeWonInr: 10000 }] });
    expect(subRes.status).toBe(200);
    expect(subRes.body.data.status).toBe('dispute_window');

    // Participant raises a dispute -> blocks finalization!
    const dispRes = await request(app)
      .post('/api/v1/trust/disputes')
      .set('Authorization', `Bearer ${teamToken}`)
      .send({ tournamentId: eventId, reason: 'Checking tiebreaker points for map 2' });
    expect(dispRes.status).toBe(201);
    disputeId = dispRes.body.data.dispute.id;

    const blockedFinalize = await request(app)
      .post(`/api/v1/tournaments/${eventId}/results/finalize`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(blockedFinalize.status).toBe(409);

    // Admin rejects invalid dispute -> finalize now succeeds!
    await request(app)
      .post(`/api/v1/trust/admin/disputes/${disputeId}/resolve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'rejected', reasonCode: 'VOD_CONFIRMED_SCORE' });

    const finRes = await request(app)
      .post(`/api/v1/tournaments/${eventId}/results/finalize`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(finRes.status).toBe(200);
    expect(finRes.body.data.status).toBe('completed');
    expect(db.__state.achievements.every((a) => a.verification_status === 'verified')).toBe(true);

    // Beta Rankings leaderboard reflects verified points
    const rankRes = await request(app).get(`/api/v1/tournaments/rankings/${gameId}`);
    expect(rankRes.status).toBe(200);
    expect(rankRes.body.data.label).toBe('Proposed Ranking — Beta');
    expect(rankRes.body.data.items.length).toBe(1);
  });
});
