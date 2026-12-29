'use strict';

const mockProducerSend = jest.fn(async () => {});
const mockEnqueueJob = jest.fn(async () => 'job-uuid-1');
const mockFinalize = jest.fn(async () => ({ status: 'completed' }));

jest.mock('../shared/kafka/client', () => {
  const actual = jest.requireActual('../shared/kafka/client');
  return {
    ...actual,
    getProducer: jest.fn(async () => ({ send: mockProducerSend })),
  };
});

jest.mock('../shared/rabbitmq/client', () => ({
  enqueueJob: (...args) => mockEnqueueJob(...args),
  getRabbitChannel: jest.fn(),
}));

jest.mock('../modules/tournaments/tournaments.service', () => ({
  finalizeVerifiedResults: (...args) => mockFinalize(...args),
}));

jest.mock('../shared/db', () => {
  const processed = new Set();
  const outboxRows = [
    {
      id: '11111111-1111-4111-8111-111111111111',
      aggregate_type: 'tournament',
      aggregate_id: '22222222-2222-4222-8222-222222222222',
      event_type: 'result.submitted',
      event_version: 'v1',
      correlation_id: '33333333-3333-4333-8333-333333333333',
      payload: { tournamentId: '22222222-2222-4222-8222-222222222222' },
      created_at: new Date().toISOString(),
      published_at: null,
    },
  ];

  const mockClient = {
    query: jest.fn(async (sql, params = []) => {
      const s = sql.replace(/\s+/g, ' ').trim();

      if (s.includes('FROM tournaments.outbox WHERE published_at IS NULL')) {
        return { rows: outboxRows.filter((r) => !r.published_at) };
      }

      if (s.startsWith('UPDATE tournaments.outbox SET published_at = NOW()')) {
        outboxRows.forEach((r) => {
          if (params[0].includes(r.id)) r.published_at = new Date().toISOString();
        });
        return { rows: [] };
      }

      if (s.startsWith('INSERT INTO public.processed_events')) {
        const key = `${params[0]}:${params[1]}`;
        if (processed.has(key)) return { rowCount: 0 };
        processed.add(key);
        return { rowCount: 1 };
      }

      return { rows: [] };
    }),
  };

  return {
    pool: { end: jest.fn() },
    query: (sql, params) => mockClient.query(sql, params),
    withTransaction: async (fn) => fn(mockClient),
    __outboxRows: outboxRows,
  };
});

const { resolveTopicForEvent } = require('../shared/kafka/client');
const { publishSchemaOutboxBatch } = require('./outboxPublisher');
const { handleKafkaResultEvent, handleDisputeExpiryJob } = require('./resultsWorker');
const { routeEventToNotifications } = require('./notificationsWorker');
const db = require('../shared/db');

describe('FLUX Async Backbone (Outbox, Kafka, RabbitMQ 48h Delay & Idempotency)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('resolveTopicForEvent maps domain events to their Kafka topics', () => {
    expect(resolveTopicForEvent('result.submitted')).toBe('results');
    expect(resolveTopicForEvent('verification.approved')).toBe('verification');
    expect(resolveTopicForEvent('application.accepted')).toBe('teams');
    expect(resolveTopicForEvent('user.registered')).toBe('identity');
    expect(resolveTopicForEvent('message.sent')).toBe('messaging');
  });

  it('OutboxPublisher batches unpublished rows, sends to Kafka, and marks published_at', async () => {
    const count = await publishSchemaOutboxBatch('tournaments', { send: mockProducerSend }, 50);
    expect(count).toBe(1);
    expect(mockProducerSend).toHaveBeenCalledTimes(1);
    expect(mockProducerSend.mock.calls[0][0].topic).toBe('results');
    expect(db.__outboxRows[0].published_at).toBeTruthy();

    // Second poll should find 0 unpublished rows
    const secondCount = await publishSchemaOutboxBatch('tournaments', { send: mockProducerSend }, 50);
    expect(secondCount).toBe(0);
  });

  it('ResultsWorker schedules 48h RabbitMQ delay job on result.submitted and deduplicates replays', async () => {
    const event = {
      eventId: 'aaaa1111-1111-4111-8111-111111111111',
      eventType: 'result.submitted',
      correlationId: 'corr-1',
      payload: { tournamentId: 'tourn-1' },
    };

    const first = await handleKafkaResultEvent(event);
    expect(first).toBe(true);
    expect(mockEnqueueJob).toHaveBeenCalledTimes(1);
    expect(mockEnqueueJob.mock.calls[0][0]).toMatchObject({
      exchange: 'results',
      routingKey: 'dispute-window-delay',
      delayMs: 48 * 60 * 60 * 1000,
    });

    // Duplicate Kafka delivery must be ignored idempotently
    const replay = await handleKafkaResultEvent(event);
    expect(replay).toBe(false);
    expect(mockEnqueueJob).toHaveBeenCalledTimes(1);
  });

  it('ResultsWorker finalizes results when 48h timer fires and skips cleanly if disputed (409)', async () => {
    const job = {
      jobId: 'bbbb2222-2222-4222-8222-222222222222',
      correlationId: 'corr-2',
      payload: { tournamentId: 'tourn-1' },
    };

    const ok = await handleDisputeExpiryJob(job);
    expect(ok).toBe(true);
    expect(mockFinalize).toHaveBeenCalledWith('tourn-1', 'corr-2');

    // Open dispute (409) should be handled gracefully without throwing
    mockFinalize.mockRejectedValueOnce(Object.assign(new Error('Open dispute'), { statusCode: 409 }));
    const skipped = await handleDisputeExpiryJob({
      jobId: 'cccc3333-3333-4333-8333-333333333333',
      correlationId: 'corr-3',
      payload: { tournamentId: 'tourn-2' },
    });
    expect(skipped).toBe(false);
  });

  it('NotificationsWorker routes Kafka domain events to RabbitMQ notification queues', async () => {
    const routed = await routeEventToNotifications({
      eventId: 'dddd4444-4444-4444-8444-444444444444',
      eventType: 'application.accepted',
      correlationId: 'corr-4',
      payload: { teamId: 'team-1', applicantId: 'user-2' },
    });
    expect(routed).toBe(true);
    expect(mockEnqueueJob).toHaveBeenCalledWith(
      expect.objectContaining({
        exchange: 'notifications',
        routingKey: 'push',
      })
    );
  });
});
