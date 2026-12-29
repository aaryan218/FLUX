'use strict';

const http = require('http');
const app = require('./app');
const config = require('./shared/config/env');
const { pool } = require('./shared/db');
const { getRedisClient } = require('./shared/redis');
const { initSocket } = require('./shared/socket');

const server = http.createServer(app);
initSocket(server);

// Initialize Redis connection on boot (non-blocking)
getRedisClient();

server.listen(config.port, () => {
  console.log(`[flux-api] listening on port ${config.port} (${config.env})`);
});

async function shutdown(signal) {
  console.log(`[flux-api] ${signal} received, shutting down gracefully...`);
  server.close(async () => {
    try {
      await pool.end();
      const redis = getRedisClient();
      if (redis) await redis.quit();
    } catch (err) {
      console.error('[flux-api] shutdown cleanup error:', err);
    }
    process.exit(0);
  });

  setTimeout(() => process.exit(1), 10000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
