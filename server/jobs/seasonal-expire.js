const { withTransaction, getPool } = require('../db/pool');
const menuRepo = require('../repositories/menu');
const { writeLog } = require('../services/operation-log');
const { publishMenuChanged } = require('../ws/menu-push');
const { storeLocalDate } = require('../utils/store-date');
const logger = require('../utils/logger');

async function expireOneStoreItem(row, actorId, pool) {
  const result = await withTransaction(async (client) => {
    const updated = await menuRepo.unlistIfListed(row.store_item_id, actorId, client);
    if (!updated) {
      return null;
    }
    const versionRow = await menuRepo.bumpStoreVersion(row.store_id, client);
    await writeLog({
      userId: actorId,
      storeId: row.store_id,
      action: 'SEASONAL_EXPIRE',
      targetType: 'STORE_ITEM',
      targetId: updated.id,
      detail: { item_id: row.item_id, item_name: row.name, listed: false },
      ip: null
    }, client);
    return versionRow;
  }, pool);
  if (result) {
    publishMenuChanged(result);
  }
  return Boolean(result);
}

async function runSeasonalExpire(pool = getPool()) {
  const today = storeLocalDate();
  const actor = await menuRepo.findSystemActor(pool);
  if (!actor) {
    logger.warn('时令菜到期检查跳过：没有可用的老板账号');
    return { expired: 0 };
  }
  const rows = await menuRepo.listExpiredListedSeasonal(today, pool);
  let expired = 0;
  for (const row of rows) {
    try {
      const changed = await expireOneStoreItem(row, actor.id, pool);
      if (changed) expired += 1;
    } catch (err) {
      logger.error(
        { err: { message: err.message }, item_id: row.item_id, store_id: row.store_id },
        '时令菜自动下架失败，将在下次调度重试'
      );
    }
  }
  logger.info({ today, expired }, '时令菜到期检查完成');
  return { expired, today };
}

module.exports = {
  runSeasonalExpire
};
