'use strict';

const os = require('os');
const db = require('../shared/db');
const config = require('../shared/config/env');
const { getProducer, resolveTopicForEvent } = require('../shared/kafka/client');

const OUTBOX_SCHEMAS = [
  'identity',
  'profiles',
  'relationships',
  'messaging',
  'tournaments',
  'trust',
  'media',
  'payments',
];

const MAX_ATTEMPTS = 5;
const PUBLISHER_ID = `${os.hostname()}:${process.pid}`;

async function publishSchemaOutboxBatch(schema, producer, batchSize = config.outbox.batchSize) {
  return db.withTransaction(async (client) => {
    const { rows } = await client.query(
      `SELECT id, aggregate_type, aggregate_id, event_type, event_version, correlation_id, payload, attempt_count, created_at
       FROM ${schema}.outbox
       WHERE published_at IS NULL
         AND failed_at IS NULL
         AND next_attempt_at <= NOW()
         AND (lease_until IS NULL OR lease_until < NOW())
       ORDER BY next_attempt_at ASC, created_at ASC
       LIMIT $1
       FOR UPDATE SKIP LOCKED`,
      [batchSize]
    );

    if (rows.length === 0) return 0;

    const ids = rows.map((r) => r.id);

    // Group messages by Kafka topic
    const byTopic = new Map();
    for (const row of rows) {
      const topic = resolveTopicForEvent(row.event_type);
      if (!byTopic.has(topic)) byTopic.set(topic, []);
      byTopic.get(topic).push({
        key: String(row.aggregate_id),
        value: JSON.stringify({
          eventId: row.id,
          eventType: row.event_type,
          version: row.event_version,
          aggregateType: row.aggregate_type,
          aggregateId: row.aggregate_id,
          correlationId: row.correlation_id,
          occurredAt: row.created_at,
          payload: row.payload,
        }),
        headers: {
          'x-correlation-id': String(row.correlation_id),
          'x-event-version': String(row.event_version),
        },
      });
    }

    try {
      for (const [topic, messages] of byTopic.entries()) {
        await producer.send({ topic, messages });
      }
      await client.query(
        `UPDATE ${schema}.outbox
         SET published_at = NOW(), lease_owner = NULL, lease_until = NULL
         WHERE id = ANY($1::uuid[])`,
        [ids]
      );
      return rows.length;
    } catch (err) {
      // Bounded retry with exponential backoff; mark failed_at when attempts exhausted
      for (const row of rows) {
        const nextAttempts = (row.attempt_count || 0) + 1;
        const isTerminal = nextAttempts >= MAX_ATTEMPTS;
        const backoffSec = Math.min(300, Math.pow(2, nextAttempts) * 5);

        await client.query(
          `UPDATE ${schema}.outbox
           SET attempt_count = $2,
               last_error = $3,
               lease_owner = NULL,
               lease_until = NULL,
               next_attempt_at = NOW() + ($4 || ' seconds')::interval,
               failed_at = CASE WHEN $5::boolean THEN NOW() ELSE NULL END
           WHERE id = $1`,
          [row.id, nextAttempts, err.message, String(backoffSec), isTerminal]
        );
      }
      throw err;
    }
  });
}

async function pollAllOutboxesOnce() {
  const producer = await getProducer();
  let totalPublished = 0;

  for (const schema of OUTBOX_SCHEMAS) {
    try {
      const count = await publishSchemaOutboxBatch(schema, producer);
      totalPublished += count;
    } catch (err) {
      console.error(`[outbox-publisher] [${PUBLISHER_ID}] error polling ${schema}.outbox:`, err.message);
    }
  }

  return totalPublished;
}

function startOutboxPublisher() {
  let timer = null;
  let running = false;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await pollAllOutboxesOnce();
    } finally {
      running = false;
    }
  };

  timer = setInterval(tick, config.outbox.pollIntervalMs);
  console.log(`[outbox-publisher] started (${PUBLISHER_ID}, interval=${config.outbox.pollIntervalMs}ms)`);

  return () => {
    if (timer) clearInterval(timer);
  };
}

module.exports = {
  OUTBOX_SCHEMAS,
  MAX_ATTEMPTS,
  publishSchemaOutboxBatch,
  pollAllOutboxesOnce,
  startOutboxPublisher,
};
