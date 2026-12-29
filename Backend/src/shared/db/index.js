'use strict';

const { Pool } = require('pg');
const config = require('../config/env');

const pool = new Pool({
  connectionString: config.databaseUrl,
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 3000,
});

// Optional PostgreSQL Read Replica pool (falls back to primary when unset)
const readPool = process.env.DATABASE_READ_URL
  ? new Pool({
      connectionString: process.env.DATABASE_READ_URL,
      max: 30,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 3000,
    })
  : pool;

pool.on('error', (err) => {
  console.error('[pg] unexpected idle client error:', err.message);
});

async function query(text, params = []) {
  return pool.query(text, params);
}

async function readQuery(text, params = []) {
  return readPool.query(text, params);
}

async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function healthCheck() {
  try {
    await pool.query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  pool,
  readPool,
  query,
  readQuery,
  withTransaction,
  healthCheck,
};
