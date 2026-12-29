'use strict';

/**
 * Idempotency guard for Kafka and RabbitMQ consumers.
 * Returns true if this consumer has NOT processed eventId yet (and claims it),
 * or false if it is a duplicate delivery.
 */
async function claimEventOnce(client, consumerName, eventId) {
  const { rowCount } = await client.query(
    `INSERT INTO public.processed_events (consumer_name, event_id)
     VALUES ($1, $2)
     ON CONFLICT (consumer_name, event_id) DO NOTHING`,
    [consumerName, eventId]
  );
  return rowCount === 1;
}

module.exports = {
  claimEventOnce,
};
