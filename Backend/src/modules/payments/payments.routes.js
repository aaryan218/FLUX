'use strict';

const express = require('express');
const { z } = require('zod');
const { validate } = require('../../shared/validation');
const { requireAuth, requireRole } = require('../../shared/auth/middleware');
const service = require('./payments.service');

const router = express.Router();

router.post(
  '/checkout',
  requireAuth,
  validate({
    body: z.object({
      tournamentId: z.string().uuid(),
      teamId: z.string().uuid(),
      gatewayName: z.enum(['razorpay', 'cashfree']).default('razorpay'),
      idempotencyKey: z.string().trim().min(8).max(120).optional(),
    }),
  }),
  async (req, res, next) => {
    try {
      const idempotencyKey = req.get('idempotency-key') || req.body.idempotencyKey;
      const result = await service.createCheckoutOrder(req.user.id, {
        ...req.body,
        idempotencyKey,
      });
      return res.status(result.idempotentReplay ? 200 : 201).json({
        success: true,
        data: result,
        correlationId: req.correlationId,
      });
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/webhooks/:gateway',
  validate({
    params: z.object({ gateway: z.enum(['razorpay', 'cashfree']) }),
    body: z.object({
      gatewayOrderId: z.string().min(4),
      gatewayPaymentId: z.string().min(4),
      status: z.enum(['captured', 'failed']),
    }),
  }),
  async (req, res, next) => {
    try {
      const signature = req.get('x-razorpay-signature') || req.get('x-webhook-signature');
      const result = await service.handleGatewayWebhook(
        req.params.gateway,
        req.body,
        signature,
        req.correlationId,
        req.rawBody
      );
      return res.status(200).json({ success: true, data: result, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/refunds',
  requireAuth,
  requireRole('finance_admin', 'super_admin'),
  validate({
    body: z.object({
      orderId: z.string().uuid(),
      reason: z.string().trim().min(5).max(500),
    }),
  }),
  async (req, res, next) => {
    try {
      const refund = await service.issueRefund(req.user.id, req.body, req.correlationId);
      return res.status(201).json({ success: true, data: { refund }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.get(
  '/ledger/:orderId',
  requireAuth,
  requireRole('finance_admin', 'super_admin'),
  validate({ params: z.object({ orderId: z.string().uuid() }) }),
  async (req, res, next) => {
    try {
      const ledger = await service.getOrderLedger(req.params.orderId);
      return res.status(200).json({ success: true, data: ledger, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/admin/reconcile',
  requireAuth,
  requireRole('finance_admin', 'super_admin'),
  async (req, res, next) => {
    try {
      const run = await service.runReconciliation();
      return res.status(200).json({ success: true, data: { reconciliation: run }, correlationId: req.correlationId });
    } catch (err) {
      return next(err);
    }
  }
);

module.exports = router;
