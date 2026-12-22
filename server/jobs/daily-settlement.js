const logger = require('../utils/logger');
const { getPool } = require('../db/pool');
const settlementsRepo = require('../repositories/settlements');
const { generateSettlement } = require('../services/settlements');
const { businessDateFor, addDays } = require('../utils/store-date');

let failForTest = false;

function setSettlementFailForTest(value) {
  failForTest = Boolean(value);
}

async function runDailySettlement({ now = new Date(), pool } = {}) {
  const db = pool || getPool();
  const stores = await settlementsRepo.listActiveStores(db);
  const results = [];
  for (const store of stores) {
    try {
      if (failForTest) {
        throw new Error('settlement job failed');
      }
      const current = businessDateFor(store.business_day_cutoff || '03:00', now);
      const ended = addDays(current, -1);
      const result = await generateSettlement(store.id, ended, { manual: false, pool: db });
      results.push({ store_id: store.id, business_date: ended, ...result });
    } catch (err) {
      logger.error({ err: { message: err.message }, store_id: store.id }, '日末对账失败');
      results.push({ store_id: store.id, failed: true });
    }
  }
  return results;
}

module.exports = {
  runDailySettlement,
  setSettlementFailForTest
};
