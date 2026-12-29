'use strict';

const db = require('../shared/db');
const config = require('../shared/config/env');
const { createConsumer } = require('../shared/kafka/client');
const { claimEventOnce } = require('../shared/kafka/idempotency');
const { enqueueJob, getRabbitChannel } = require('../shared/rabbitmq/client');
const tournamentsService = require('../modules/tournaments/tournaments.service');

async function handleKafkaResultEvent(event) {
  if (!event || !event.eventId) return false;

  const claimed = await db.withTransaction((client) =>
    claimEventOnce(client, 'results-kafka-consumer', event.eventId)
  );
  if (!claimed) {
    return false; // Duplicate delivery skipped idempotently
  }

  if (event.eventType === 'result.submitted') {
    await enqueueJob({
      exchange: 'results',
      routingKey: 'dispute-window-delay',
      delayMs: config.disputeWindowMs,
      correlationId: event.correlationId,
      payload: {
        tournamentId: event.payload.tournamentId,
      },
    });
    return true;
  }

  return false;
}

async function handleDisputeExpiryJob(job) {
  if (!job || !job.jobId || !job.payload?.tournamentId) return false;

  const claimed = await db.withTransaction((client) =>
    claimEventOnce(client, 'results-dispute-expiry', job.jobId)
  );
  if (!claimed) {
    return false;
  }

  try {
    await tournamentsService.finalizeVerifiedResults(job.payload.tournamentId, job.correlationId);
    return true;
  } catch (err) {
    if (err.statusCode === 409 || err.statusCode === 404) {
      // Expected when a dispute is open or event was already finalized/cancelled
      console.log(`[results-worker] skipping finalize for ${job.payload.tournamentId}: ${err.message}`);
      return false;
    }
    throw err;
  }
}

async function startResultsWorker() {
  const consumer = await createConsumer('flux-results-worker');
  await consumer.subscribe({ topic: 'results', fromBeginning: false });

  await consumer.run({
    eachMessage: async ({ message }) => {
      const event = JSON.parse(message.value.toString());
      await handleKafkaResultEvent(event);
    },
  });

  const ch = await getRabbitChannel();
  await ch.prefetch(10);
  await ch.consume('results.dispute_expiry', async (msg) => {
    if (!msg) return;
    try {
      const job = JSON.parse(msg.content.toString());
      await handleDisputeExpiryJob(job);
      ch.ack(msg);
    } catch (err) {
      console.error('[results-worker] job failed, routing to DLQ:', err.message);
      ch.nack(msg, false, false); // Routes to flux.dlx -> results.dlq
    }
  });

  console.log('[results-worker] listening on Kafka(results) & RabbitMQ(results.dispute_expiry)');
  return async () => {
    await consumer.disconnect();
  };
}

module.exports = {
  handleKafkaResultEvent,
  handleDisputeExpiryJob,
  startResultsWorker,
};
