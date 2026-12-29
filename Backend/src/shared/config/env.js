'use strict';

const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../../.env') });

const isProd = process.env.NODE_ENV === 'production';

if (isProd && (!process.env.JWT_ACCESS_SECRET || process.env.JWT_ACCESS_SECRET.length < 32)) {
  throw new Error('FATAL: JWT_ACCESS_SECRET must be at least 32 characters in production');
}

const config = Object.freeze({
  env: process.env.NODE_ENV || 'development',
  isProd,
  port: Number(process.env.PORT || 3000),
  databaseUrl: process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:5432/gamers_g',
  redisUrl: process.env.REDIS_URL || 'redis://127.0.0.1:6379',
  kafka: {
    brokers: (process.env.KAFKA_BROKERS || '127.0.0.1:9092').split(',').map((s) => s.trim()).filter(Boolean),
    clientId: process.env.KAFKA_CLIENT_ID || 'flux-platform',
  },
  rabbitmq: {
    url: process.env.RABBITMQ_URL || 'amqp://flux:flux_dev_pass@127.0.0.1:5672',
  },
  outbox: {
    pollIntervalMs: Number(process.env.OUTBOX_POLL_INTERVAL_MS || 1000),
    batchSize: Number(process.env.OUTBOX_BATCH_SIZE || 50),
  },
  disputeWindowMs: Number(process.env.DISPUTE_WINDOW_MS || 48 * 60 * 60 * 1000),
  payments: {
    enabled: process.env.PAYMENTS_ENABLED !== 'false',
    platformFeeBps: Number(process.env.PLATFORM_FEE_BPS || 500), // 5% = 500 bps
    razorpayWebhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || 'dev_razorpay_webhook_secret',
    cashfreeWebhookSecret: process.env.CASHFREE_WEBHOOK_SECRET || 'dev_cashfree_webhook_secret',
  },
  jwt: {
    accessSecret: process.env.JWT_ACCESS_SECRET || 'flux_dev_access_secret_key_change_in_prod_32chars',
    accessExpiresIn: process.env.JWT_ACCESS_EXPIRES_IN || '15m',
    refreshExpiresDays: Number(process.env.JWT_REFRESH_EXPIRES_DAYS || 30),
  },
  google: {
    clientId: process.env.GOOGLE_CLIENT_ID || '',
    clientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
    redirectUri: process.env.GOOGLE_REDIRECT_URI || 'http://localhost:3000/api/v1/auth/google/callback',
  },
  frontendUrl: process.env.FRONTEND_URL || 'http://localhost:5173',
  corsOrigins: (process.env.CORS_ORIGINS || 'http://localhost:5173')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  rateLimit: {
    windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS || 15 * 60 * 1000),
    max: Number(process.env.RATE_LIMIT_MAX || 100),
    strictWindowMs: Number(process.env.STRICT_LIMIT_WINDOW_MS || 15 * 60 * 1000),
    strictMax: Number(process.env.STRICT_LIMIT_MAX || 15),
  },
  otp: {
    ttlMinutes: Number(process.env.OTP_TTL_MINUTES || 10),
    maxAttempts: Number(process.env.OTP_MAX_ATTEMPTS || 5),
  },
});

module.exports = config;
