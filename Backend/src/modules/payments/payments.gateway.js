'use strict';

const crypto = require('crypto');
const config = require('../../shared/config/env');

function createGatewayOrder({ amountPaise, currency = 'INR', receipt, gateway = 'razorpay' }) {
  const prefix = gateway === 'cashfree' ? 'cf_order_' : 'order_';
  return {
    gateway,
    gatewayOrderId: `${prefix}${crypto.randomBytes(10).toString('hex')}`,
    amountPaise,
    currency,
    receipt,
  };
}

function verifyWebhookSignature(rawBody, signatureHeader, gateway = 'razorpay') {
  if (!signatureHeader) return false;
  const secret =
    gateway === 'cashfree'
      ? config.payments.cashfreeWebhookSecret
      : config.payments.razorpayWebhookSecret;

  const payload = typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody);
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');

  const sigBuf = Buffer.from(signatureHeader);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

function issueGatewayRefund({ gatewayPaymentId, amountPaise }) {
  return {
    gatewayRefundId: `rfnd_${crypto.randomBytes(10).toString('hex')}`,
    gatewayPaymentId,
    amountPaise,
    status: 'processed',
  };
}

module.exports = {
  createGatewayOrder,
  verifyWebhookSignature,
  issueGatewayRefund,
};
