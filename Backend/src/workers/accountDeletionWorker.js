'use strict';

const db = require('../shared/db');
const { createConsumer } = require('../shared/kafka/client');
const { claimEventOnce } = require('../shared/kafka/idempotency');

/**
 * Consumes identity.user.deleted events and scrubs derived personal data
 * across bounded contexts without rewriting immutable Kafka history.
 */
async function handleUserDeletedEvent(event) {
  if (!event || event.eventType !== 'user.deleted' || !event.payload?.userId) return false;
  const userId = event.payload.userId;

  return db.withTransaction(async (client) => {
    const claimed = await claimEventOnce(client, 'account-deletion-scrubber', event.eventId);
    if (!claimed) return false;

    const anonName = `deleted_${userId.slice(0, 8)}`;

    await client.query(
      `UPDATE profiles.player_profiles
       SET username = $2, display_name = 'Deleted Player', real_name = NULL,
           avatar_url = NULL, bio = NULL, social_links = '{}'::jsonb,
           status = 'deleted', updated_at = NOW()
       WHERE user_id = $1`,
      [userId, anonName]
    );
    await client.query(`DELETE FROM notifications.push_tokens WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM notifications.items WHERE user_id = $1`, [userId]);
    await client.query(`UPDATE media.posts SET moderation_status = 'takedown', updated_at = NOW() WHERE author_id = $1`, [userId]);

    return true;
  });
}

async function startAccountDeletionWorker() {
  const consumer = await createConsumer('flux-account-deletion-worker');
  await consumer.subscribe({ topic: 'identity', fromBeginning: false });

  await consumer.run({
    eachMessage: async ({ message }) => {
      const event = JSON.parse(message.value.toString());
      await handleUserDeletedEvent(event);
    },
  });

  console.log('[account-deletion-worker] listening on Kafka(identity)');
  return async () => {
    await consumer.disconnect();
  };
}

module.exports = {
  handleUserDeletedEvent,
  startAccountDeletionWorker,
};
