#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

node -e '
const { loadConfig } = require("./server/config");
const { initPool, closePool } = require("./server/db/pool");
const { migrate } = require("./server/db/migrate");
const { runBackup } = require("./server/services/backup");

(async () => {
  const config = loadConfig();
  if (!config.databaseUrl) {
    console.error("数据库连接失败");
    process.exit(1);
  }
  const pool = initPool(config.databaseUrl);
  try {
    await pool.query("SELECT 1");
    await migrate(pool);
    const result = await runBackup({
      pool,
      databaseUrl: config.databaseUrl,
      retentionDays: config.backupRetentionDays
    });
    console.log(result.dir);
  } catch (err) {
    console.error("备份失败");
    process.exit(1);
  } finally {
    await closePool();
  }
})();
'
