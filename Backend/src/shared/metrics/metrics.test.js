'use strict';

const request = require('supertest');

jest.mock('../db', () => ({
  pool: { end: jest.fn() },
  query: jest.fn(async () => ({ rows: [] })),
  withTransaction: jest.fn(),
  healthCheck: jest.fn(async () => true),
}));

const app = require('../../app');

describe('FLUX Production Observability (/metrics, /health, /ready)', () => {
  it('GET /metrics exposes Prometheus counters and latency histogram buckets', async () => {
    await request(app).get('/health');
    await request(app).get('/ready');

    const res = await request(app).get('/metrics');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/plain');
    expect(res.text).toContain('flux_http_requests_total{method="GET",route="/health",status="200"}');
    expect(res.text).toContain('flux_http_request_duration_ms_bucket{method="GET",route="/health",le="500"}');
    expect(res.text).toContain('process_resident_memory_bytes');
    expect(res.text).toContain('flux_pg_pool_total');
    expect(res.text).toContain('flux_pg_pool_waiting');
  });
});
