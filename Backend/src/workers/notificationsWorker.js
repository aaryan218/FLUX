'use strict';

const db = require('../shared/db');
const { createConsumer } = require('../shared/kafka/client');
const { claimEventOnce } = require('../shared/kafka/idempotency');
const { enqueueJob, getRabbitChannel } = require('../shared/rabbitmq/client');
const notificationsService = require('../modules/notifications/notifications.service');

async function routeEventToNotifications(event) {
  if (!event || !event.eventId) return false;

  const claimed = await db.withTransaction((client) =>
    claimEventOnce(client, 'notifications-router', event.eventId)
  );
  if (!claimed) return false;

  const notifMap = {
    'application.accepted': { routingKey: 'push', title: 'Roster Application Accepted' },
    'invitation.sent': { routingKey: 'push', title: 'New Team Invitation' },
    'result.submitted': { routingKey: 'inapp', title: 'Tournament Results Posted (48h Dispute Window Open)' },
    'result.verified': { routingKey: 'push', title: 'Achievement Verified via FLUX' },
    'verification.approved': { routingKey: 'email', title: 'Verification Approved' },
  };

  const template = notifMap[event.eventType];
  if (!template) return false;

  await enqueueJob({
    exchange: 'notifications',
    routingKey: template.routingKey,
    correlationId: event.correlationId,
    payload: {
      title: template.title,
      eventType: event.eventType,
      data: event.payload,
    },
  });

  return true;
}

async function startNotificationsWorker() {
  const consumer = await createConsumer('flux-notifications-router');
  await consumer.subscribe({ topics: ['results', 'teams', 'verification'], fromBeginning: false });

  await consumer.run({
    eachMessage: async ({ message }) => {
      const event = JSON.parse(message.value.toString());
      await routeEventToNotifications(event);
    },
  });

  const ch = await getRabbitChannel();
  await ch.prefetch(20);
  for (const queue of ['notifications.push', 'notifications.email', 'notifications.inapp']) {
    await ch.consume(queue, async (msg) => {
      if (!msg) return;
      try {
        const job = JSON.parse(msg.content.toString());
        if (queue === 'notifications.inapp' && job.payload?.data?.userId) {
          await notificationsService.createAndDeliverInAppNotification({
            userId: job.payload.data.userId,
            type: job.payload.eventType || 'system',
            title: job.payload.title,
            body: job.payload.body || job.payload.title,
            data: job.payload.data,
          });
        } else {
          console.log(`[notifications-worker] [${queue}] delivered job ${job.jobId}: ${job.payload.title}`);
        }
        ch.ack(msg);
      } catch (err) {
        console.error(`[notifications-worker] [${queue}] failed, routing to DLQ:`, err.message);
        ch.nack(msg, false, false);
      }
    });
  }

  console.log('[notifications-worker] listening on Kafka & RabbitMQ(notifications.*)');
  return async () => {
    await consumer.disconnect();
  };
}

module.exports = {
  routeEventToNotifications,
  startNotificationsWorker,
};
