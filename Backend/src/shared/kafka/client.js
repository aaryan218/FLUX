'use strict';

const { Kafka, logLevel } = require('kafkajs');
const config = require('../config/env');

let kafkaInstance = null;
let producerInstance = null;

const TOPIC_PREFIX_MAP = [
  ['result.', 'results'],
  ['achievement.', 'results'],
  ['ranking.', 'results'],
  ['verification.', 'verification'],
  ['organizer.', 'verification'],
  ['post.', 'posts'],
  ['payment.', 'payments'],
  ['refund.', 'payments'],
  ['team.', 'teams'],
  ['roster.', 'teams'],
  ['application.', 'teams'],
  ['invitation.', 'teams'],
  ['profile.', 'profiles'],
  ['user.', 'identity'],
  ['connection.', 'relationships'],
  ['relationship.', 'relationships'],
  ['message.', 'messaging'],
  ['team_message.', 'messaging'],
  ['report.', 'trust'],
];

function resolveTopicForEvent(eventType) {
  for (const [prefix, topic] of TOPIC_PREFIX_MAP) {
    if (eventType.startsWith(prefix)) {
      return topic;
    }
  }
  return 'domain-events';
}

function getKafka() {
  if (!kafkaInstance) {
    kafkaInstance = new Kafka({
      clientId: config.kafka.clientId,
      brokers: config.kafka.brokers,
      logLevel: logLevel.WARN,
    });
  }
  return kafkaInstance;
}

async function getProducer() {
  if (!producerInstance) {
    producerInstance = getKafka().producer({ allowAutoTopicCreation: true });
    await producerInstance.connect();
  }
  return producerInstance;
}

async function createConsumer(groupId) {
  const consumer = getKafka().consumer({ groupId });
  await consumer.connect();
  return consumer;
}

async function disconnectKafka() {
  if (producerInstance) {
    await producerInstance.disconnect();
    producerInstance = null;
  }
}

module.exports = {
  resolveTopicForEvent,
  getKafka,
  getProducer,
  createConsumer,
  disconnectKafka,
};
