'use strict';

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const { v4: uuidv4 } = require('uuid');

const config = require('./shared/config/env');
const db = require('./shared/db');
const redis = require('./shared/redis');
const { apiLimiter } = require('./shared/ratelimit');
const { metricsMiddleware, renderPrometheusMetrics } = require('./shared/metrics');
const { errorHandler, NotFoundError } = require('./shared/errors');
const authRoutes = require('./modules/auth/auth.routes');
const gamesRoutes = require('./modules/games/games.routes');
const playersRoutes = require('./modules/players/players.routes');
const orgsRoutes = require('./modules/orgs/orgs.routes');
const teamsRoutes = require('./modules/teams/teams.routes');
const discoveryRoutes = require('./modules/discovery/discovery.routes');
const relationshipsRoutes = require('./modules/relationships/relationships.routes');
const recruitmentRoutes = require('./modules/recruitment/recruitment.routes');
const messagingRoutes = require('./modules/messaging/messaging.routes');
const tournamentsRoutes = require('./modules/tournaments/tournaments.routes');
const trustRoutes = require('./modules/trust/trust.routes');
const notificationsRoutes = require('./modules/notifications/notifications.routes');
const mediaRoutes = require('./modules/media/media.routes');
const voiceRoutes = require('./modules/voice/voice.routes');
const paymentsRoutes = require('./modules/payments/payments.routes');

const app = express();

app.set('trust proxy', 1);
app.disable('x-powered-by');

// Security headers
app.use(helmet());

// CORS
app.use(cors({
  origin: config.corsOrigins,
  credentials: true,
}));

// Request Correlation ID (X-Request-Id)
app.use((req, res, next) => {
  const correlationId = req.headers['x-request-id'] || uuidv4();
  req.correlationId = correlationId;
  res.setHeader('X-Request-Id', correlationId);
  next();
});

// Body parsing with strict size limits + rawBody capture for webhook HMAC verification
app.use(express.json({
  limit: '1mb',
  verify: (req, _res, buf) => {
    req.rawBody = buf.toString('utf8');
  },
}));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));

// Structured JSON request logging (includes correlationId & outcome)
if (config.env !== 'test') {
  app.use((req, res, next) => {
    const start = process.hrtime.bigint();
    res.on('finish', () => {
      const durationMs = Number((Number(process.hrtime.bigint() - start) / 1e6).toFixed(2));
      const log = {
        timestamp: new Date().toISOString(),
        level: res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
        service: 'flux-api',
        requestId: req.correlationId,
        method: req.method,
        path: req.originalUrl,
        status: res.statusCode,
        durationMs,
        outcome: res.statusCode < 400 ? 'success' : 'error',
      };
      console.log(JSON.stringify(log));
    });
    next();
  });
}

app.use(metricsMiddleware);

// Health, Readiness & Prometheus Metrics probes
app.get('/metrics', (_req, res) => {
  res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
  res.status(200).send(renderPrometheusMetrics());
});
app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok', service: 'flux-api', timestamp: new Date().toISOString() });
});

app.get('/ready', async (_req, res) => {
  const pgOk = await db.healthCheck();
  const redisOk = await redis.healthCheck();
  const status = pgOk ? 200 : 503;
  res.status(status).json({
    status: pgOk ? 'ready' : 'degraded',
    dependencies: {
      postgres: pgOk ? 'up' : 'down',
      redis: redisOk ? 'up' : 'degraded',
    },
  });
});

// Global API rate limit
app.use('/api', apiLimiter);

// Versioned API v1
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/games', gamesRoutes);
app.use('/api/v1/players', playersRoutes);
app.use('/api/v1/orgs', orgsRoutes);
app.use('/api/v1/teams', teamsRoutes);
app.use('/api/v1/search', discoveryRoutes);
app.use('/api/v1/relationships', relationshipsRoutes);
app.use('/api/v1/recruitment', recruitmentRoutes);
app.use('/api/v1/messaging', messagingRoutes);
app.use('/api/v1/tournaments', tournamentsRoutes);
app.use('/api/v1/trust', trustRoutes);
app.use('/api/v1/notifications', notificationsRoutes);
app.use('/api/v1/posts', mediaRoutes);
app.use('/api/v1/voice', voiceRoutes);
app.use('/api/v1/payments', paymentsRoutes);

// 404 handler
app.use((req, _res, next) => {
  next(new NotFoundError(`Route not found: ${req.method} ${req.originalUrl}`));
});

// Centralized error handler
app.use(errorHandler);

module.exports = app;
