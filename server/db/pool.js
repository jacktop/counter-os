const { Pool } = require('pg');

let singleton = null;

function createPool(connectionString) {
  return new Pool({
    connectionString,
    max: 20,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000
  });
}

function initPool(connectionString) {
  if (singleton) {
    return singleton;
  }
  singleton = createPool(connectionString);
  return singleton;
}

function getPool() {
  if (!singleton) {
    throw new Error('数据库连接池尚未初始化');
  }
  return singleton;
}

async function closePool() {
  if (singleton) {
    const pool = singleton;
    singleton = null;
    await pool.end();
  }
}

async function withTransaction(fn, pool = getPool()) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (_rollbackErr) {
      // 连接可能已断开，仍需释放
    }
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  createPool,
  initPool,
  getPool,
  closePool,
  withTransaction
};
