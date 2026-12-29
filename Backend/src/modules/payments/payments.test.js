'use strict';

const request = require('supertest');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const config = require('../../shared/config/env');

jest.mock('../../shared/db', () => {
  const nodeCrypto = require('crypto');
  const ownerId = '11111111-1111-4111-8111-111111111111';
  const financeId = '99999999-9999-4999-8999-999999999999';
  const tournamentId = '22222222-2222-4222-8222-222222222222';
  const cancelledTournId = '33333333-3333-4333-8333-333333333333';
  const teamId = '44444444-4444-4444-8444-444444444444';

  const users = [
    { id: ownerId, username: 'rohit_igl', display_name: 'Rohit', role: 'player', status: 'active', is_verified: true, token_version: 1 },
    { id: financeId, username: 'fin_admin', display_name: 'Finance', role: 'finance_admin', status: 'active', is_verified: true, token_version: 1 },
  ];

  const events = [
    { id: tournamentId, status: 'open', entry_fee_inr: 500 },
    { id: cancelledTournId, status: 'open', entry_fee_inr: 300 },
  ];
  const teams = [{ id: teamId, owner_id: ownerId, status: 'active' }];
  const teamMembers = [{ team_id: teamId, user_id: ownerId, username: 'rohit_igl', ign: 'FLUX_Rohit', role: 'IGL', is_captain: true, status: 'active' }];
  const registrations = [];
  const orders = [];
  const ledgerEntries = [];
  const refunds = [];
  const reconciliationRuns = [];
  const outbox = [];

  const mockClient = {
    query: jest.fn(async (sql, params = []) => {
      const s = sql.replace(/\s+/g, ' ').trim();

      if (s.startsWith('SELECT id, username, display_name, email, role, status, is_verified, token_version FROM identity.users')) {
        const u = users.find((x) => x.id === params[0]);
        return { rows: u ? [u] : [] };
      }

      if (s.startsWith('SELECT * FROM payments.orders WHERE idempotency_key')) {
        const o = orders.find((x) => x.idempotency_key === params[0]);
        return { rows: o ? [o] : [] };
      }

      if (s.startsWith('SELECT * FROM tournaments.events WHERE id = $1')) {
        const ev = events.find((x) => x.id === params[0]);
        return { rows: ev ? [ev] : [] };
      }

      if (s.startsWith('SELECT status FROM tournaments.events WHERE id = $1')) {
        const ev = events.find((x) => x.id === params[0]);
        return { rows: ev ? [{ status: ev.status }] : [] };
      }

      if (s.startsWith('SELECT t.*, g.slug AS game_slug')) {
        const t = teams.find((x) => x.id === params[0]);
        return { rows: t ? [t] : [] };
      }

      if (s.startsWith('SELECT tm.id, tm.team_id')) {
        return { rows: teamMembers.filter((m) => m.team_id === params[0]) };
      }

      if (s.startsWith('INSERT INTO tournaments.registrations')) {
        const [tid, tmId, regBy, snap, status, idem] = params;
        const r = { id: nodeCrypto.randomUUID(), tournament_id: tid, team_id: tmId, registered_by: regBy, roster_snapshot: JSON.parse(snap), status, idempotency_key: idem };
        registrations.push(r);
        return { rows: [r] };
      }

      if (s.startsWith('INSERT INTO payments.orders')) {
        const [uid, tid, tmId, regId, gw, gwOrderId, amt, fee, idem] = params;
        const o = { id: nodeCrypto.randomUUID(), user_id: uid, tournament_id: tid, team_id: tmId, registration_id: regId, gateway: gw, gateway_order_id: gwOrderId, gateway_payment_id: null, amount_paise: amt, platform_fee_paise: fee, status: 'created', idempotency_key: idem };
        orders.push(o);
        return { rows: [o] };
      }

      if (s.startsWith('SELECT * FROM payments.orders WHERE gateway_order_id')) {
        const o = orders.find((x) => x.gateway_order_id === params[0]);
        return { rows: o ? [o] : [] };
      }

      if (s.startsWith('SELECT * FROM payments.orders WHERE id = $1')) {
        const o = orders.find((x) => x.id === params[0]);
        return { rows: o ? [o] : [] };
      }

      if (s.startsWith('INSERT INTO payments.ledger_entries')) {
        const [groupId, orderId, debitAcc, amt, desc, creditAcc] = params;
        ledgerEntries.push(
          { id: nodeCrypto.randomUUID(), transaction_group_id: groupId, order_id: orderId, account_code: debitAcc, direction: 'debit', amount_paise: amt, description: desc },
          { id: nodeCrypto.randomUUID(), transaction_group_id: groupId, order_id: orderId, account_code: creditAcc, direction: 'credit', amount_paise: amt, description: desc }
        );
        return { rows: [] };
      }

      if (s.startsWith('UPDATE payments.orders SET status = \'paid\'')) {
        const o = orders.find((x) => x.id === params[0]);
        if (o) { o.status = 'paid'; o.gateway_payment_id = params[1]; }
        return { rows: o ? [o] : [] };
      }

      if (s.startsWith('UPDATE payments.orders SET status = \'refunded\'')) {
        const o = orders.find((x) => x.id === params[0]);
        if (o) { o.status = 'refunded'; if (params[1]) o.gateway_payment_id = params[1]; }
        return { rows: o ? [o] : [] };
      }

      if (s.startsWith('UPDATE tournaments.registrations SET status')) {
        return { rows: [] };
      }

      if (s.startsWith('INSERT INTO payments.refunds')) {
        const r = { id: nodeCrypto.randomUUID(), order_id: params[0], amount_paise: params[1], reason: params[2], status: 'processed' };
        refunds.push(r);
        return { rows: [r] };
      }

      if (s.startsWith('SELECT * FROM payments.ledger_entries WHERE order_id')) {
        return { rows: ledgerEntries.filter((e) => e.order_id === params[0]) };
      }

      if (s.startsWith('SELECT id, status, amount_paise FROM payments.orders')) {
        return { rows: orders.filter((o) => ['paid', 'refunded'].includes(o.status)) };
      }

      if (s.startsWith('INSERT INTO payments.reconciliation_runs')) {
        const run = { id: nodeCrypto.randomUUID(), checked_orders: params[0], mismatches_found: params[1], details: JSON.parse(params[2]) };
        reconciliationRuns.push(run);
        return { rows: [run] };
      }

      if (s.startsWith('INSERT INTO payments.outbox')) {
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
    __ids: { ownerId, financeId, tournamentId, cancelledTournId, teamId },
    __events: events,
    __outbox: outbox,
  };
});

const app = require('../../app');
const db = require('../../shared/db');

function makeToken(userId, role = 'player') {
  return jwt.sign({ sub: userId, role, tv: 1 }, config.jwt.accessSecret, {
    expiresIn: '15m',
    issuer: 'flux-identity',
    audience: 'flux-api',
  });
}

function signRazorpay(body) {
  return crypto
    .createHmac('sha256', config.payments.razorpayWebhookSecret)
    .update(JSON.stringify(body))
    .digest('hex');
}

describe('FLUX Payments & Double-Entry Ledger API (v1)', () => {
  const { ownerId, financeId, tournamentId, cancelledTournId, teamId } = db.__ids;
  const ownerToken = makeToken(ownerId, 'player');
  const finToken = makeToken(financeId, 'finance_admin');
  let orderId;
  let gatewayOrderId;

  it('Checkout Saga: creates idempotent order + pending registration, confirms via signed webhook & balanced ledger', async () => {
    const idem = 'pay-idem-12345678';
    const c1 = await request(app)
      .post('/api/v1/payments/checkout')
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('Idempotency-Key', idem)
      .send({ tournamentId, teamId, gatewayName: 'razorpay' });
    expect(c1.status).toBe(201);
    expect(c1.body.data.order.amount_paise).toBe(50000);
    expect(c1.body.data.order.platform_fee_paise).toBe(2500); // 5%
    orderId = c1.body.data.order.id;
    gatewayOrderId = c1.body.data.order.gateway_order_id;

    // Idempotent replay returns 200 with same order
    const c2 = await request(app)
      .post('/api/v1/payments/checkout')
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('Idempotency-Key', idem)
      .send({ tournamentId, teamId, gatewayName: 'razorpay' });
    expect(c2.status).toBe(200);
    expect(c2.body.data.idempotentReplay).toBe(true);

    // Invalid webhook signature rejected with 401
    const webhookBody = { gatewayOrderId, gatewayPaymentId: 'pay_rzp_999', status: 'captured' };
    const badWh = await request(app)
      .post('/api/v1/payments/webhooks/razorpay')
      .set('x-razorpay-signature', 'bad_sig')
      .send(webhookBody);
    expect(badWh.status).toBe(401);

    // Valid webhook confirms payment & writes balanced double-entry ledger
    const okWh = await request(app)
      .post('/api/v1/payments/webhooks/razorpay')
      .set('x-razorpay-signature', signRazorpay(webhookBody))
      .send(webhookBody);
    expect(okWh.status).toBe(200);
    expect(okWh.body.data.order.status).toBe('paid');
    expect(db.__outbox.some((e) => e.event_type === 'payment.succeeded')).toBe(true);

    // Finance admin checks double-entry ledger -> balanced (50000 == 50000)
    const ledgerRes = await request(app)
      .get(`/api/v1/payments/ledger/${orderId}`)
      .set('Authorization', `Bearer ${finToken}`);
    expect(ledgerRes.status).toBe(200);
    expect(ledgerRes.body.data.balanced).toBe(true);
    expect(ledgerRes.body.data.totalDebitsPaise).toBe(50000);
    expect(ledgerRes.body.data.totalCreditsPaise).toBe(50000);
  });

  it('Compensating Refund & Reconciliation: auto-refunds if tournament cancelled before webhook, reconciliation reports 0 mismatches', async () => {
    const c = await request(app)
      .post('/api/v1/payments/checkout')
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('Idempotency-Key', 'pay-idem-cancel-99')
      .send({ tournamentId: cancelledTournId, teamId, gatewayName: 'razorpay' });
    expect(c.status).toBe(201);

    // Simulate tournament getting cancelled before UPI webhook arrives
    db.__events[1].status = 'cancelled';

    const whBody = {
      gatewayOrderId: c.body.data.order.gateway_order_id,
      gatewayPaymentId: 'pay_rzp_cancel_1',
      status: 'captured',
    };
    const whRes = await request(app)
      .post('/api/v1/payments/webhooks/razorpay')
      .set('x-razorpay-signature', signRazorpay(whBody))
      .send(whBody);
    expect(whRes.status).toBe(200);
    expect(whRes.body.data.compensatedRefund).toBe(true);
    expect(whRes.body.data.order.status).toBe('refunded');

    // Reconciliation run checks all paid/refunded orders
    const recRes = await request(app)
      .post('/api/v1/payments/admin/reconcile')
      .set('Authorization', `Bearer ${finToken}`);
    expect(recRes.status).toBe(200);
    expect(recRes.body.data.reconciliation.checked_orders).toBe(2);
    expect(recRes.body.data.reconciliation.mismatches_found).toBe(0);
  });
});
