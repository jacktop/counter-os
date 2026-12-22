const { loadConfig } = require('../config');
const { getPool } = require('../db/pool');
const { runBackup } = require('../services/backup');
const logger = require('../utils/logger');

async function runScheduledBackup() {
  const config = loadConfig();
  const result = await runBackup({
    pool: getPool(),
    databaseUrl: config.databaseUrl,
    retentionDays: config.backupRetentionDays
  });
  logger.info({ dir: result.dir }, '定时备份完成');
  return result;
}

module.exports = {
  runScheduledBackup
};
