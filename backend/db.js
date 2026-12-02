/**
 * db.js — BrainyGrasp
 * ─────────────────────────────────────────────────────────────────────────────
 * Single shared PostgreSQL connection pool.
 *
 * All route files (routes/*.js) and server.js import this module so the
 * entire application shares ONE pool instead of creating multiple pools.
 *
 * Configuration (via .env):
 *   DATABASE_URL          — Neon/Supabase/cloud Postgres connection string
 *   DB_USER / DB_HOST / DB_NAME / DB_PASSWORD / DB_PORT — local Docker vars
 */

'use strict';

const { Pool, types } = require('pg');

// Keep PostgreSQL DATE columns (OID 1082) as 'YYYY-MM-DD' strings so local
// server timezones never shift calendar dates when serialized as JSON.
types.setTypeParser(1082, value => value);

const poolConfig = require('./databaseConfig').databaseConfig();

const pool = new Pool(poolConfig);

pool.on('error', (err) => {
  console.error('Unexpected error on idle PostgreSQL client:', err.message);
});

module.exports = pool;
