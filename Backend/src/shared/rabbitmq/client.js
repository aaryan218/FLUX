'use strict';

const amqplib = require('amqplib');
const { v4: uuidv4 } = require('uuid');
const config = require('../config/env');

let connection = null;
let channel = null;

const DOMAINS = ['results', 'notifications', 'media', 'payments', 'verification'];

async function getRabbitChannel() {
  if (channel) return channel;

  connection = await amqplib.connect(config.rabbitmq.url);
  connection.on('close', () => {
    channel = null;
    connection = null;
  });

  channel = await connection.createChannel();
  await setupTopology(channel);
  return channel;
}

async function setupTopology(ch) {
  // Dead-letter exchange for failed / poison jobs
  await ch.assertExchange('flux.dlx', 'direct', { durable: true });

  for (const domain of DOMAINS) {
    await ch.assertExchange(domain, 'direct', { durable: true });
    await ch.assertQueue(`${domain}.dlq`, { durable: true });
    await ch.bindQueue(`${domain}.dlq`, 'flux.dlx', `${domain}.dlq`);
  }

  // Results dispute-expiry queue (receives jobs after 48h delay)
  await ch.assertQueue('results.dispute_expiry', {
    durable: true,
    deadLetterExchange: 'flux.dlx',
    deadLetterRoutingKey: 'results.dlq',
  });
  await ch.bindQueue('results.dispute_expiry', 'results', 'dispute-expiry');

  // 48h Delay Queue (TTL expires -> dead-letters directly to results/dispute-expiry)
  await ch.assertQueue('results.dispute_window.delay', {
    durable: true,
    deadLetterExchange: 'results',
    deadLetterRoutingKey: 'dispute-expiry',
  });
  await ch.bindQueue('results.dispute_window.delay', 'results', 'dispute-window-delay');

  // Notifications queues
  for (const rk of ['push', 'email', 'inapp']) {
    await ch.assertQueue(`notifications.${rk}`, {
      durable: true,
      deadLetterExchange: 'flux.dlx',
      deadLetterRoutingKey: 'notifications.dlq',
    });
    await ch.bindQueue(`notifications.${rk}`, 'notifications', rk);
  }

  // Media scan/transcode queue
  await ch.assertQueue('media.scan', {
    durable: true,
    deadLetterExchange: 'flux.dlx',
    deadLetterRoutingKey: 'media.dlq',
  });
  await ch.bindQueue('media.scan', 'media', 'scan');
}

/**
 * Thin job enqueue helper so business code never touches AMQP broker details directly.
 */
async function enqueueJob({ exchange, routingKey, payload, correlationId = uuidv4(), delayMs = null }) {
  const ch = await getRabbitChannel();
  const message = {
    jobId: uuidv4(),
    correlationId,
    enqueuedAt: new Date().toISOString(),
    payload,
  };

  const options = {
    persistent: true,
    contentType: 'application/json',
    messageId: message.jobId,
    correlationId,
  };

  if (delayMs && delayMs > 0) {
    options.expiration = String(delayMs);
  }

  ch.publish(exchange, routingKey, Buffer.from(JSON.stringify(message)), options);
  return message.jobId;
}

async function closeRabbit() {
  if (channel) {
    await channel.close();
    channel = null;
  }
  if (connection) {
    await connection.close();
    connection = null;
  }
}

module.exports = {
  getRabbitChannel,
  setupTopology,
  enqueueJob,
  closeRabbit,
};
