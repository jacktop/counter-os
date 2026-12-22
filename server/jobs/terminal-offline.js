const { getPool } = require('../db/pool');
const terminalsRepo = require('../repositories/terminals');
const logger = require('../utils/logger');

async function runTerminalOfflineSweep(pool = getPool()) {
  const changed = await terminalsRepo.markStaleOffline(pool);
  if (changed > 0) {
    logger.info({ changed }, '收银终端超时未心跳，已标记为 OFFLINE');
  }
  return changed;
}

module.exports = {
  runTerminalOfflineSweep
};
