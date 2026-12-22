#!/usr/bin/env node
const { loadConfig } = require('../server/config');
const { initPool, closePool } = require('../server/db/pool');
const { migrate } = require('../server/db/migrate');
const { hashPassword } = require('../server/utils/password');

async function main() {
  const config = loadConfig();
  if (!config.databaseUrl) {
    console.error('数据库连接失败');
    process.exit(1);
  }

  const username = process.env.BOOTSTRAP_USERNAME || 'owner';
  const password = process.env.BOOTSTRAP_PASSWORD || 'Owner1234';
  const displayName = process.env.BOOTSTRAP_DISPLAY_NAME || '老板';
  const storeCode = process.env.BOOTSTRAP_STORE_CODE || 'S001';
  const storeName = process.env.BOOTSTRAP_STORE_NAME || '测试门店';

  const pool = initPool(config.databaseUrl);
  try {
    await migrate(pool);

    const storeRes = await pool.query(
      `INSERT INTO stores (code, name)
       VALUES ($1, $2)
       ON CONFLICT (code) DO UPDATE SET name = stores.name
       RETURNING id, code, name`,
      [storeCode, storeName]
    );
    const store = storeRes.rows[0];

    const existing = await pool.query(
      `SELECT id, username FROM users WHERE role = 'OWNER' AND status = 'ACTIVE' LIMIT 1`
    );
    if (existing.rows[0]) {
      console.log(`已存在 ACTIVE 老板账号：${existing.rows[0].username}`);
      console.log(`测试门店：${store.code} / id=${store.id}`);
      return;
    }

    const passwordHash = await hashPassword(password);
    const userRes = await pool.query(
      `INSERT INTO users (username, password_hash, display_name, role, store_id, status)
       VALUES ($1, $2, $3, 'OWNER', NULL, 'ACTIVE')
       RETURNING id, username, role`,
      [username, passwordHash, displayName]
    );
    console.log(`已创建首个老板账号：${userRes.rows[0].username}`);
    console.log(`测试门店：${store.code} / id=${store.id}`);
  } catch (err) {
    console.error('初始化失败');
    process.exit(1);
  } finally {
    await closePool();
  }
}

main();
