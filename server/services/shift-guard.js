const shiftsRepo = require('../repositories/shifts');
const { appError } = require('../utils/errors');

/**
 * 供 WP-06 开台调用：返回本门店当前 OPEN 班次，没有则返回 null。
 * db 可为 pool 或事务 client。
 */
async function getOpenShift(storeId, db) {
  return shiftsRepo.findOpenByStore(storeId, db);
}

/**
 * 供 WP-06 开台调用：本门店必须存在 OPEN 班次，否则抛出 40915
 * 「本门店没有进行中的班次」。本包不实现开台。
 */
async function assertOpenShift(storeId, db) {
  const shift = await shiftsRepo.findOpenByStore(storeId, db);
  if (!shift) {
    throw appError('NO_OPEN_SHIFT');
  }
  return shift;
}

module.exports = {
  getOpenShift,
  assertOpenShift
};
