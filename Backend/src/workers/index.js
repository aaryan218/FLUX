'use strict';

const { pool } = require('../shared/db');
const { disconnectKafka } = require('../shared/kafka/client');
const { closeRabbit } = require('../shared/rabbitmq/client');
const { startOutboxPublisher } = require('./outboxPublisher');
const { startResultsWorker } = require('./resultsWorker');
const { startNotificationsWorker } = require('./notificationsWorker');
const { startMediaWorker } = require('./mediaWorker');
const { startAccountDeletionWorker } = require('./accountDeletionWorker');

async function main() {
  console.log('[flux-workers] starting async backbone...');

  const stopOutbox = startOutboxPublisher();
  const stopResults = await startResultsWorker();
  const stopNotifications = await startNotificationsWorker();
  const stopMedia = await startMediaWorker();
  const stopDeletion = await startAccountDeletionWorker();

  async function shutdown(signal) {
    console.log(`[flux-workers] ${signal} received, shutting down...`);
    stopOutbox();
    await Promise.allSettled([
      stopResults(),
      stopNotifications(),
      stopMedia(),
      stopDeletion(),
      disconnectKafka(),
      closeRabbit(),
      pool.end(),
    ]);
    process.exit(0);
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('[flux-workers] fatal startup error:', err);
  process.exit(1);
});
