const menuRepo = require('../repositories/menu');
const { appError } = require('../utils/errors');
const { isSeasonalActive, storeLocalDate } = require('../utils/store-date');

function isVisibleRow(row, today = storeLocalDate()) {
  if (!row) return false;
  if (row.item_status && row.item_status !== 'ACTIVE') return false;
  if (row.status && row.status !== 'ACTIVE' && row.item_status == null) return false;
  if (row.listed !== true) return false;
  if (row.sold_out === true) return false;
  return isSeasonalActive(row, today);
}

async function getStoreItemVisibility(storeId, itemId, db) {
  const item = await menuRepo.findItem(itemId, db);
  if (!item) {
    throw appError('NOT_FOUND', '菜品不存在');
  }
  const storeItem = await menuRepo.findStoreItemByStoreAndItem(storeId, itemId, db);
  const today = storeLocalDate();
  return {
    item,
    storeItem,
    today,
    visible: Boolean(
      item.status === 'ACTIVE'
      && storeItem
      && storeItem.listed === true
      && storeItem.sold_out === false
      && isSeasonalActive(item, today)
    )
  };
}

async function assertItemOrderable(storeId, itemId, db) {
  const { item, storeItem, today } = await getStoreItemVisibility(storeId, itemId, db);
  if (item.status !== 'ACTIVE') {
    throw appError('ITEM_UNLISTED');
  }
  if (!storeItem || storeItem.listed !== true) {
    throw appError('ITEM_NOT_LISTED');
  }
  if (storeItem.sold_out === true) {
    throw appError('ITEM_SOLD_OUT');
  }
  if (!isSeasonalActive(item, today)) {
    throw appError('ITEM_UNLISTED');
  }
  return { item, storeItem };
}

module.exports = {
  isVisibleRow,
  getStoreItemVisibility,
  assertItemOrderable
};
