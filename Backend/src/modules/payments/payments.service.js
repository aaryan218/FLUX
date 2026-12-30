'use strict';

const { v4: uuidv4 } = require('uuid');
const db = require('../../shared/db');
const config = require('../../shared/config/env');
const { publishEvent } = require('../../shared/kafka/outbox');
const {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
  UnauthorizedError,
} = require('../../shared/errors');
const teamsRepo = require('../teams/teams.repository');
const gateway = require('./payments.gateway');

function ensurePaymentsEnabled() {
  if (!config.payments.enabled) {
    throw new ServiceUnavailableError('Payments are disabled via feature flag', 'PAYMENTS_DISABLED');
  }
}

async function recordBalancedLedgerPair(client, { orderId, debitAccount, creditAccount, amountPaise, description }) {
  const groupId = uuidv4();
  await client.query(
    `INSERT INTO payments.ledger_entries (transaction_group_id, order_id, account_code, direction, amount_paise, description)
     VALUES ($1, $2, $3, 'debit', $4, $5), ($1, $2, $6, 'credit', $4, $5)`,
    [groupId, orderId, debitAccount, amountPaise, description, creditAccount]
  );
  return groupId;
}

async function createCheckoutOrder(userId, { tournamentId, teamId, gatewayName = 'razorpay', idempotencyKey }) {
  ensurePaymentsEnabled();

  return db.withTransaction(async (client) => {
    if (idempotencyKey) {
      const existing = await client.query(
        `SELECT * FROM payments.orders WHERE idempotency_key = $1`,
        [idempotencyKey]
      );
      if (existing.rows[0]) {
        return { order: existing.rows[0], idempotentReplay: true };
      }
    }

    const evRes = await client.query(`SELECT * FROM tournaments.events WHERE id = $1 FOR UPDATE`, [tournamentId]);
    const event = evRes.rows[0];
    if (!event) throw new NotFoundError('Tournament not found');
    if (event.status !== 'open') throw new ConflictError(`Tournament is not open (status: ${event.status})`);
    if (event.entry_fee_inr <= 0) throw new BadRequestError('This tournament has no entry fee');

    const team = await teamsRepo.findTeamById(teamId, client);
    if (!team || team.status !== 'active') throw new NotFoundError('Team not found');
    if (team.owner_id !== userId) throw new ForbiddenError('Only the team owner can pay for registration');

    const roster = await teamsRepo.getActiveRoster(teamId, client);
    const snapshot = roster.map((m) => ({
      userId: m.user_id,
      username: m.username,
      ign: m.ign,
      role: m.role,
      isCaptain: m.is_captain,
    }));

    // Saga Step 1: Reserve a 'pending' registration slot
    const regRes = await client.query(
      `INSERT INTO tournaments.registrations (tournament_id, team_id, registered_by, roster_snapshot, status, idempotency_key)
       VALUES ($1, $2, $3, $4, 'pending', $5)
       RETURNING *`,
      [tournamentId, teamId, userId, JSON.stringify(snapshot), idempotencyKey || null]
    );
    const registration = regRes.rows[0];

    const amountPaise = event.entry_fee_inr * 100;
    const platformFeePaise = Math.round((amountPaise * config.payments.platformFeeBps) / 10000);
    const gwOrder = gateway.createGatewayOrder({
      amountPaise,
      receipt: registration.id,
      gateway: gatewayName,
    });

    const orderRes = await client.query(
      `INSERT INTO payments.orders (
        user_id, tournament_id, team_id, registration_id, gateway, gateway_order_id,
        amount_paise, platform_fee_paise, idempotency_key
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      RETURNING *`,
      [
        userId,
        tournamentId,
        teamId,
        registration.id,
        gatewayName,
        gwOrder.gatewayOrderId,
        amountPaise,
        platformFeePaise,
        idempotencyKey || null,
      ]
    );

    return { order: orderRes.rows[0], registration, idempotentReplay: false };
  });
}

async function handleGatewayWebhook(gatewayName, payload, signatureHeader, correlationId, rawBody = null) {
  if (!gateway.verifyWebhookSignature(rawBody || payload, signatureHeader, gatewayName)) {
    throw new UnauthorizedError('Invalid payment webhook signature', 'INVALID_WEBHOOK_SIGNATURE');
  }

  const { gatewayOrderId, gatewayPaymentId, status } = payload;

  return db.withTransaction(async (client) => {
    const orderRes = await client.query(
      `SELECT * FROM payments.orders WHERE gateway_order_id = $1 FOR UPDATE`,
      [gatewayOrderId]
    );
    const order = orderRes.rows[0];
    if (!order) throw new NotFoundError('Order not found');

    if (order.status === 'paid' || order.status === 'refunded') {
      return { order, idempotent: true };
    }

    if (status !== 'captured') {
      await client.query(`UPDATE payments.orders SET status = 'failed', updated_at = NOW() WHERE id = $1`, [order.id]);
      await client.query(`UPDATE tournaments.registrations SET status = 'rejected' WHERE id = $1`, [order.registration_id]);
      return { order: { ...order, status: 'failed' }, idempotent: false };
    }

    // Record balanced double-entry ledger: player_external -> platform_escrow
    await recordBalancedLedgerPair(client, {
      orderId: order.id,
      debitAccount: 'player_external',
      creditAccount: 'platform_escrow',
      amountPaise: order.amount_paise,
      description: `Entry fee captured for tournament ${order.tournament_id}`,
    });

    // Check if tournament is still open; if cancelled/closed, trigger compensating refund!
    const evRes = await client.query(`SELECT status FROM tournaments.events WHERE id = $1`, [order.tournament_id]);
    const eventStatus = evRes.rows[0]?.status;

    if (eventStatus !== 'open') {
      const gwRefund = gateway.issueGatewayRefund({ gatewayPaymentId, amountPaise: order.amount_paise });
      await client.query(
        `UPDATE payments.orders SET status = 'refunded', gateway_payment_id = $2, updated_at = NOW() WHERE id = $1`,
        [order.id, gatewayPaymentId]
      );
      await client.query(
        `INSERT INTO payments.refunds (order_id, amount_paise, reason, status, gateway_refund_id, processed_at)
         VALUES ($1, $2, 'Tournament closed/cancelled before confirmation', 'processed', $3, NOW())`,
        [order.id, order.amount_paise, gwRefund.gatewayRefundId]
      );
      await recordBalancedLedgerPair(client, {
        orderId: order.id,
        debitAccount: 'platform_escrow',
        creditAccount: 'refund_out',
        amountPaise: order.amount_paise,
        description: 'Compensating refund: tournament closed before confirmation',
      });
      await publishEvent(client, {
        schema: 'payments',
        aggregateType: 'order',
        aggregateId: order.id,
        eventType: 'refund.issued',
        correlationId,
        payload: { orderId: order.id, registrationId: order.registration_id, amountPaise: order.amount_paise },
      });
      return { order: { ...order, status: 'refunded' }, compensatedRefund: true };
    }

    // Saga Step 2: Confirm payment & finalize registration
    const updatedOrder = await client.query(
      `UPDATE payments.orders SET status = 'paid', gateway_payment_id = $2, updated_at = NOW() WHERE id = $1 RETURNING *`,
      [order.id, gatewayPaymentId]
    );
    await client.query(
      `UPDATE tournaments.registrations SET status = 'approved' WHERE id = $1`,
      [order.registration_id]
    );

    await publishEvent(client, {
      schema: 'payments',
      aggregateType: 'order',
      aggregateId: order.id,
      eventType: 'payment.succeeded',
      correlationId,
      payload: { orderId: order.id, registrationId: order.registration_id, amountPaise: order.amount_paise },
    });

    return { order: updatedOrder.rows[0], idempotent: false };
  });
}

async function issueRefund(actorUserId, { orderId, reason }, correlationId) {
  return db.withTransaction(async (client) => {
    const orderRes = await client.query(`SELECT * FROM payments.orders WHERE id = $1 FOR UPDATE`, [orderId]);
    const order = orderRes.rows[0];
    if (!order) throw new NotFoundError('Order not found');
    if (order.status !== 'paid') throw new ConflictError(`Cannot refund order in status ${order.status}`);

    const gwRefund = gateway.issueGatewayRefund({
      gatewayPaymentId: order.gateway_payment_id,
      amountPaise: order.amount_paise,
    });

    const refRes = await client.query(
      `INSERT INTO payments.refunds (order_id, amount_paise, reason, status, gateway_refund_id, initiated_by, processed_at)
       VALUES ($1, $2, $3, 'processed', $4, $5, NOW())
       RETURNING *`,
      [order.id, order.amount_paise, reason, gwRefund.gatewayRefundId, actorUserId]
    );

    await client.query(`UPDATE payments.orders SET status = 'refunded', updated_at = NOW() WHERE id = $1`, [order.id]);
    await client.query(`UPDATE tournaments.registrations SET status = 'withdrawn' WHERE id = $1`, [order.registration_id]);

    await recordBalancedLedgerPair(client, {
      orderId: order.id,
      debitAccount: 'platform_escrow',
      creditAccount: 'refund_out',
      amountPaise: order.amount_paise,
      description: `Admin refund: ${reason}`,
    });

    await publishEvent(client, {
      schema: 'payments',
      aggregateType: 'order',
      aggregateId: order.id,
      eventType: 'refund.issued',
      correlationId,
      payload: { orderId: order.id, refundId: refRes.rows[0].id, amountPaise: order.amount_paise },
    });

    return refRes.rows[0];
  });
}

async function getOrderLedger(orderId) {
  const { rows } = await db.query(
    `SELECT * FROM payments.ledger_entries WHERE order_id = $1 ORDER BY created_at ASC`,
    [orderId]
  );
  const totalDebits = rows.filter((r) => r.direction === 'debit').reduce((sum, r) => sum + Number(r.amount_paise), 0);
  const totalCredits = rows.filter((r) => r.direction === 'credit').reduce((sum, r) => sum + Number(r.amount_paise), 0);

  return {
    entries: rows,
    totalDebitsPaise: totalDebits,
    totalCreditsPaise: totalCredits,
    balanced: totalDebits === totalCredits,
  };
}

async function runReconciliation() {
  const { rows: orders } = await db.query(
    `SELECT id, status, amount_paise FROM payments.orders WHERE status IN ('paid', 'refunded')`
  );
  const mismatches = [];

  for (const o of orders) {
    const ledger = await getOrderLedger(o.id);
    if (!ledger.balanced || ledger.totalDebitsPaise === 0) {
      mismatches.push({ orderId: o.id, status: o.status, issue: 'LEDGER_MISMATCH' });
    }
  }

  const { rows } = await db.query(
    `INSERT INTO payments.reconciliation_runs (checked_orders, mismatches_found, details)
     VALUES ($1, $2, $3)
     RETURNING *`,
    [orders.length, mismatches.length, JSON.stringify(mismatches)]
  );
  return rows[0];
}

module.exports = {
  createCheckoutOrder,
  handleGatewayWebhook,
  issueRefund,
  getOrderLedger,
  runReconciliation,
};
