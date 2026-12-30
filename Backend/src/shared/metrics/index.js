'use strict';

const db = require('../db');

const BUCKETS_MS = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000];
const requestCounts = new Map();
const durationBuckets = new Map();
const durationSums = new Map();
const durationCounts = new Map();

function normalizeRoute(req) {
  if (req.route && req.route.path) {
    return `${req.baseUrl || ''}${req.route.path}`;
  }
  return req.path || '/unknown';
}

function metricsMiddleware(req, res, next) {
  if (req.path === '/metrics') return next();

  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
    const route = normalizeRoute(req);
    const labelKey = `${req.method}|${route}|${res.statusCode}`;
    requestCounts.set(labelKey, (requestCounts.get(labelKey) || 0) + 1);

    const histKey = `${req.method}|${route}`;
    if (!durationBuckets.has(histKey)) {
      durationBuckets.set(histKey, new Array(BUCKETS_MS.length + 1).fill(0));
    }
    const counts = durationBuckets.get(histKey);
    for (let i = 0; i < BUCKETS_MS.length; i++) {
      if (elapsedMs <= BUCKETS_MS[i]) counts[i] += 1;
    }
    counts[BUCKETS_MS.length] += 1; // +Inf

    durationSums.set(histKey, (durationSums.get(histKey) || 0) + elapsedMs);
    durationCounts.set(histKey, (durationCounts.get(histKey) || 0) + 1);
  });

  next();
}

function renderPrometheusMetrics() {
  const lines = [
    '# HELP flux_http_requests_total Total HTTP requests processed by FLUX API',
    '# TYPE flux_http_requests_total counter',
  ];

  for (const [key, count] of requestCounts.entries()) {
    const [method, route, status] = key.split('|');
    lines.push(`flux_http_requests_total{method="${method}",route="${route}",status="${status}"} ${count}`);
  }

  lines.push(
    '# HELP flux_http_request_duration_ms HTTP request latency in milliseconds',
    '# TYPE flux_http_request_duration_ms histogram'
  );

  for (const [histKey, counts] of durationBuckets.entries()) {
    const [method, route] = histKey.split('|');
    for (let i = 0; i < BUCKETS_MS.length; i++) {
      lines.push(`flux_http_request_duration_ms_bucket{method="${method}",route="${route}",le="${BUCKETS_MS[i]}"} ${counts[i]}`);
    }
    lines.push(`flux_http_request_duration_ms_bucket{method="${method}",route="${route}",le="+Inf"} ${counts[BUCKETS_MS.length]}`);
    lines.push(`flux_http_request_duration_ms_sum{method="${method}",route="${route}"} ${(durationSums.get(histKey) || 0).toFixed(2)}`);
    lines.push(`flux_http_request_duration_ms_count{method="${method}",route="${route}"} ${durationCounts.get(histKey) || 0}`);
  }

  const mem = process.memoryUsage();
  const pool = db.pool || {};
  lines.push(
    '# HELP process_resident_memory_bytes Resident memory size in bytes',
    '# TYPE process_resident_memory_bytes gauge',
    `process_resident_memory_bytes ${mem.rss}`,
    '# HELP process_uptime_seconds Process uptime in seconds',
    '# TYPE process_uptime_seconds gauge',
    `process_uptime_seconds ${Math.floor(process.uptime())}`,
    '# HELP flux_pg_pool_total Total PostgreSQL pool clients',
    '# TYPE flux_pg_pool_total gauge',
    `flux_pg_pool_total ${pool.totalCount ?? 0}`,
    '# HELP flux_pg_pool_idle Idle PostgreSQL pool clients',
    '# TYPE flux_pg_pool_idle gauge',
    `flux_pg_pool_idle ${pool.idleCount ?? 0}`,
    '# HELP flux_pg_pool_waiting Waiting PostgreSQL pool requests',
    '# TYPE flux_pg_pool_waiting gauge',
    `flux_pg_pool_waiting ${pool.waitingCount ?? 0}`
  );

  return `${lines.join('\n')}\n`;
}

module.exports = {
  metricsMiddleware,
  renderPrometheusMetrics,
};
