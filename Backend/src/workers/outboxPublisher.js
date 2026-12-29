'use strict';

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

async function publishSchemaOutboxBatch(schema, producer, batchSize = config.outbox.batchSize) {
  return db.withTransaction(async (client) => {
    const { rows } = await client.query(
      `SELECT id, aggregate_type, aggregate_id, event_type, event_version, correlation_id, payload, created_at
       FROM ${schema}.outbox
       WHERE published_at IS NULL
       ORDER BY created_at ASC
       LIMIT $1
       FOR UPDATE SKIP LOCKED`,
      [batchSize]
    );

    if (rows.length === 0) return 0;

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

    for (const [topic, messages] of byTopic.entries()) {
      await producer.send({ topic, messages });
    }

    const ids = rows.map((r) => r.id);
    await client.query(
      `UPDATE ${schema}.outbox SET published_at = NOW() WHERE id = ANY($1::uuid[])`,
      [ids]
    );

    return rows.length;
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
      console.error(`[outbox-publisher] error polling ${schema}.outbox:`, err.message);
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
  console.log(`[outbox-publisher] started (interval=${config.outbox.pollIntervalMs}ms)`);

  return () => {
    if (timer) clearInterval(timer);
  };
}

module.exports = {
  OUTBOX_SCHEMAS,
  publishSchemaOutboxBatch,
  pollAllOutboxesOnce,
  startOutboxPublisher,
};
