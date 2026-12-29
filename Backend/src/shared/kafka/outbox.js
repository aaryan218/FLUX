'use strict';

const { v4: uuidv4 } = require('uuid');

/**
 * Transactional Outbox writer.
 * Must be called inside the same PostgreSQL transaction as the domain mutation
 * to guarantee atomic state + event persistence (zero dual-write loss).
 */
async function publishEvent(client, {
  schema = 'identity',
  aggregateType,
  aggregateId,
  eventType,
  eventVersion = 'v1',
  correlationId,
  payload,
}) {
  const cid = correlationId || uuidv4();
  const sql = `
    INSERT INTO ${schema}.outbox (
      aggregate_type, aggregate_id, event_type, event_version, correlation_id, payload
    ) VALUES ($1, $2, $3, $4, $5, $6)
    RETURNING id
  `;
  const { rows } = await client.query(sql, [
    aggregateType,
    aggregateId,
    eventType,
    eventVersion,
    cid,
    JSON.stringify(payload),
  ]);
  return rows[0].id;
}

module.exports = {
  publishEvent,
};
