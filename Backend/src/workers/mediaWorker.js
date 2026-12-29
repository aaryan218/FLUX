'use strict';

const db = require('../shared/db');
const { createConsumer } = require('../shared/kafka/client');
const { claimEventOnce } = require('../shared/kafka/idempotency');
const { enqueueJob, getRabbitChannel } = require('../shared/rabbitmq/client');
const mediaService = require('../modules/media/media.service');

async function handleKafkaPostEvent(event) {
  if (!event || !event.eventId) return false;

  const claimed = await db.withTransaction((client) =>
    claimEventOnce(client, 'media-kafka-consumer', event.eventId)
  );
  if (!claimed) return false;

  if (event.eventType === 'post.uploaded') {
    await enqueueJob({
      exchange: 'media',
      routingKey: 'scan',
      correlationId: event.correlationId,
      payload: event.payload,
    });
    return true;
  }
  return false;
}

async function handleMediaScanJob(job) {
  if (!job || !job.jobId || !job.payload?.postId) return false;

  const claimed = await db.withTransaction((client) =>
    claimEventOnce(client, 'media-scan-worker', job.jobId)
  );
  if (!claimed) return false;

  // Production hook: run ClamAV / CSAM hash-match / EXIF strip / Mux transcode status check here
  await mediaService.applyMediaScanResult(
    job.payload.postId,
    { passed: true },
    job.correlationId
  );
  return true;
}

async function startMediaWorker() {
  const consumer = await createConsumer('flux-media-worker');
  await consumer.subscribe({ topic: 'posts', fromBeginning: false });

  await consumer.run({
    eachMessage: async ({ message }) => {
      const event = JSON.parse(message.value.toString());
      await handleKafkaPostEvent(event);
    },
  });

  const ch = await getRabbitChannel();
  await ch.prefetch(10);
  await ch.consume('media.scan', async (msg) => {
    if (!msg) return;
    try {
      const job = JSON.parse(msg.content.toString());
      await handleMediaScanJob(job);
      ch.ack(msg);
    } catch (err) {
      console.error('[media-worker] scan job failed, routing to DLQ:', err.message);
      ch.nack(msg, false, false);
    }
  });

  console.log('[media-worker] listening on Kafka(posts) & RabbitMQ(media.scan)');
  return async () => {
    await consumer.disconnect();
  };
}

module.exports = {
  handleKafkaPostEvent,
  handleMediaScanJob,
  startMediaWorker,
};
