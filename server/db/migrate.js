const fs = require('fs');
const path = require('path');
const { getPool } = require('./pool');

const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

function listMigrationFiles() {
  return fs.readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map((name) => path.join(MIGRATIONS_DIR, name));
}

async function migrate(pool = getPool()) {
  for (const file of listMigrationFiles()) {
    const sql = fs.readFileSync(file, 'utf8');
    await pool.query(sql);
  }
}

async function main() {
  const { loadConfig } = require('../config');
  const { initPool, closePool } = require('./pool');
  const config = loadConfig();
  if (!config.databaseUrl) {
    console.error('数据库连接失败');
    process.exit(1);
  }
  const pool = initPool(config.databaseUrl);
  try {
    await migrate(pool);
    console.log('数据库迁移完成');
  } catch (err) {
    console.error('数据库连接失败');
    process.exit(1);
  } finally {
    await closePool();
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  migrate
};
