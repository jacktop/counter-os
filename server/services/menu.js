const { withTransaction } = require('../db/pool');
const menuRepo = require('../repositories/menu');
const storesRepo = require('../repositories/stores');
const { appError } = require('../utils/errors');
const { writeLog } = require('./operation-log');
const { yuanToFen, fenToYuan } = require('../utils/money');
const { storeLocalDate, isSeasonalActive, isSeasonalExpired, toDateOnly } = require('../utils/store-date');
const { publishMenuChanged } = require('../ws/menu-push');
const { STORE_BOUND_ROLES } = require('../middleware/rbac');

function toPublicItem(row) {
  return {
    id: row.id,
    category_id: row.category_id,
    code: row.code,
    name: row.name,
    unit: row.unit,
    price: fenToYuan(row.price_fen),
    is_seasonal: row.is_seasonal,
    seasonal_from: toDateOnly(row.seasonal_from),
    seasonal_to: toDateOnly(row.seasonal_to),
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

function toPublicStoreItem(row) {
  const today = storeLocalDate();
  const seasonalOk = isSeasonalActive(row, today);
  return {
    id: row.id,
    store_id: row.store_id,
    item_id: row.item_id,
    listed: row.listed,
    sold_out: row.sold_out,
    sold_out_reason: row.sold_out_reason,
    sold_out_at: row.sold_out_at,
    updated_by: row.updated_by,
    updated_by_name: row.updated_by_name || null,
    updated_at: row.updated_at,
    code: row.code,
    name: row.name,
    unit: row.unit,
    price: fenToYuan(row.price_fen),
    is_seasonal: row.is_seasonal,
    seasonal_from: toDateOnly(row.seasonal_from),
    seasonal_to: toDateOnly(row.seasonal_to),
    item_status: row.item_status,
    category_id: row.category_id,
    category_name: row.category_name,
    seasonal_expired: isSeasonalExpired(row, today),
    visible: row.item_status === 'ACTIVE' && row.listed && !row.sold_out && seasonalOk
  };
}

function resolveStoreId(actor, requested) {
  if (STORE_BOUND_ROLES.has(actor.role)) {
    if (requested != null && requested !== '' && Number(requested) !== Number(actor.store_id)) {
      throw appError('FORBIDDEN');
    }
    return Number(actor.store_id);
  }
  if (actor.role !== 'OWNER') {
    throw appError('FORBIDDEN');
  }
  if (requested == null || requested === '') {
    throw appError('VALIDATION', '参数校验失败', [
      { field: 'store_id', message: '请指定门店' }
    ]);
  }
  const storeId = Number(requested);
  if (!Number.isInteger(storeId) || storeId <= 0) {
    throw appError('VALIDATION');
  }
  return storeId;
}

function validateCategoryName(name) {
  const value = String(name || '');
  if (value.length < 1 || value.length > 30) {
    throw appError('VALIDATION', '参数校验失败', [
      { field: 'name', message: '分类名须为 1-30 位' }
    ]);
  }
  return value;
}

function validateSortOrder(value, fallback = 0) {
  if (value == null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n)) {
    throw appError('VALIDATION');
  }
  return n;
}

function validateItemCode(code) {
  const value = String(code || '');
  if (value.length < 2 || value.length > 20) {
    throw appError('VALIDATION', '参数校验失败', [
      { field: 'code', message: '菜品编码须为 2-20 位' }
    ]);
  }
  return value;
}

function validateItemName(name) {
  const value = String(name || '');
  if (value.length < 1 || value.length > 50) {
    throw appError('VALIDATION', '参数校验失败', [
      { field: 'name', message: '菜品名称须为 1-50 位' }
    ]);
  }
  return value;
}

function validateUnit(unit) {
  const value = String(unit || '');
  if (value.length < 1 || value.length > 10) {
    throw appError('VALIDATION', '参数校验失败', [
      { field: 'unit', message: '单位须为 1-10 位' }
    ]);
  }
  return value;
}

function validateSeasonal(input, current = {}) {
  const isSeasonal = input.is_seasonal == null ? Boolean(current.is_seasonal) : Boolean(input.is_seasonal);
  const seasonalFrom = Object.prototype.hasOwnProperty.call(input, 'seasonal_from')
    ? (input.seasonal_from || null)
    : toDateOnly(current.seasonal_from);
  const seasonalTo = Object.prototype.hasOwnProperty.call(input, 'seasonal_to')
    ? (input.seasonal_to || null)
    : toDateOnly(current.seasonal_to);
  if (isSeasonal) {
    if (!seasonalFrom || !seasonalTo) {
      throw appError('VALIDATION', '时令菜必须填写有效期', [
        { field: 'seasonal_from', message: '时令菜必须填写有效期' }
      ]);
    }
    if (String(seasonalTo) < String(seasonalFrom)) {
      throw appError('VALIDATION', '有效期止日不能早于起日', [
        { field: 'seasonal_to', message: '有效期止日不能早于起日' }
      ]);
    }
  }
  return {
    isSeasonal,
    seasonalFrom: isSeasonal ? seasonalFrom : null,
    seasonalTo: isSeasonal ? seasonalTo : null
  };
}

function validateOptionLabel(label) {
  const value = String(label || '');
  if (value.length < 1 || value.length > 20) {
    throw appError('VALIDATION', '选项文字需 1-20 位', [
      { field: 'label', message: '选项文字需 1-20 位' }
    ]);
  }
  return value;
}

async function afterCommit(changes) {
  publishMenuChanged(changes);
}

async function listCategories(query, pool) {
  const includeArchived = query.include_archived === '1' || query.include_archived === 'true';
  return { items: await menuRepo.listCategories(pool, { includeArchived }) };
}

async function createCategory(input, actor, ip, pool) {
  const name = validateCategoryName(input.name);
  const sortOrder = validateSortOrder(input.sort_order, 0);
  try {
    const result = await withTransaction(async (client) => {
      const created = await menuRepo.insertCategory({ name, sortOrder }, client);
      const versions = await menuRepo.bumpAllStoreVersions(client);
      await writeLog({
        userId: actor.id,
        storeId: actor.store_id,
        action: 'CATEGORY_CREATE',
        targetType: 'MENU_CATEGORY',
        targetId: created.id,
        detail: { name: created.name, sort_order: created.sort_order },
        ip
      }, client);
      return { created, versions };
    }, pool);
    await afterCommit(result.versions);
    return result.created;
  } catch (err) {
    if (err && err.code === '23505') {
      throw appError('CATEGORY_NAME_TAKEN');
    }
    throw err;
  }
}

async function updateCategory(id, input, actor, ip, pool) {
  try {
    const result = await withTransaction(async (client) => {
      const current = await menuRepo.findCategory(id, client);
      if (!current) throw appError('NOT_FOUND');
      const name = input.name == null ? current.name : validateCategoryName(input.name);
      const sortOrder = input.sort_order == null ? current.sort_order : validateSortOrder(input.sort_order);
      let status = current.status;
      if (input.status != null && input.status !== current.status) {
        if (current.status === 'ACTIVE' && input.status === 'ARCHIVED') {
          const activeItems = await menuRepo.countActiveItemsInCategory(id, client);
          if (activeItems > 0) {
            throw appError('CATEGORY_HAS_ITEMS');
          }
          status = 'ARCHIVED';
        } else {
          throw appError('VALIDATION', '分类仅允许归档');
        }
      }
      const updated = await menuRepo.updateCategory(id, { name, sortOrder, status }, client);
      const versions = await menuRepo.bumpAllStoreVersions(client);
      await writeLog({
        userId: actor.id,
        storeId: actor.store_id,
        action: status === 'ARCHIVED' && current.status === 'ACTIVE' ? 'CATEGORY_ARCHIVE' : 'CATEGORY_UPDATE',
        targetType: 'MENU_CATEGORY',
        targetId: updated.id,
        detail: { name: updated.name, sort_order: updated.sort_order, status: updated.status },
        ip
      }, client);
      return { updated, versions };
    }, pool);
    await afterCommit(result.versions);
    return result.updated;
  } catch (err) {
    if (err && err.code === '23505') {
      throw appError('CATEGORY_NAME_TAKEN');
    }
    throw err;
  }
}

async function listItems(query, pool) {
  const rows = await menuRepo.listItems(pool, {
    status: query.status,
    categoryId: query.category_id ? Number(query.category_id) : null
  });
  return { items: rows.map(toPublicItem) };
}

async function createItem(input, actor, ip, pool) {
  const categoryId = Number(input.category_id);
  if (!Number.isInteger(categoryId) || categoryId <= 0) {
    throw appError('VALIDATION');
  }
  const code = validateItemCode(input.code);
  const name = validateItemName(input.name);
  const unit = validateUnit(input.unit);
  const priceFen = yuanToFen(input.price);
  const seasonal = validateSeasonal(input);
  try {
    const result = await withTransaction(async (client) => {
      const category = await menuRepo.findCategory(categoryId, client);
      if (!category || category.status !== 'ACTIVE') {
        throw appError('NOT_FOUND', '分类不存在');
      }
      const created = await menuRepo.insertItem({
        categoryId,
        code,
        name,
        unit,
        priceFen,
        isSeasonal: seasonal.isSeasonal,
        seasonalFrom: seasonal.seasonalFrom,
        seasonalTo: seasonal.seasonalTo
      }, client);
      await menuRepo.ensureStoreItemsForItem(created.id, actor.id, client);
      const versions = await menuRepo.bumpAllStoreVersions(client);
      await writeLog({
        userId: actor.id,
        storeId: actor.store_id,
        action: 'ITEM_CREATE',
        targetType: 'MENU_ITEM',
        targetId: created.id,
        detail: { code: created.code, name: created.name, price: fenToYuan(created.price_fen) },
        ip
      }, client);
      return { created, versions };
    }, pool);
    await afterCommit(result.versions);
    return toPublicItem(result.created);
  } catch (err) {
    if (err && err.code === '23505') {
      throw appError('ITEM_CODE_TAKEN');
    }
    throw err;
  }
}

async function updateItem(id, input, actor, ip, pool) {
  if (Object.prototype.hasOwnProperty.call(input, 'code')) {
    const current = await menuRepo.findItem(id, pool);
    if (!current) throw appError('NOT_FOUND');
    if (String(input.code) !== current.code) {
      throw appError('VALIDATION', '菜品编码不可修改', [
        { field: 'code', message: '菜品编码不可修改' }
      ]);
    }
  }
  const result = await withTransaction(async (client) => {
    const current = await menuRepo.findItem(id, client);
    if (!current) throw appError('NOT_FOUND');
    const categoryId = input.category_id == null ? current.category_id : Number(input.category_id);
    const category = await menuRepo.findCategory(categoryId, client);
    if (!category) throw appError('NOT_FOUND', '分类不存在');
    const name = input.name == null ? current.name : validateItemName(input.name);
    const unit = input.unit == null ? current.unit : validateUnit(input.unit);
    const priceFen = input.price == null ? Number(current.price_fen) : yuanToFen(input.price);
    const seasonal = validateSeasonal(input, current);
    let status = current.status;
    if (input.status != null && input.status !== current.status) {
      if (current.status === 'ACTIVE' && input.status === 'ARCHIVED') {
        status = 'ARCHIVED';
      } else {
        throw appError('VALIDATION', '菜品仅允许归档');
      }
    }
    const updated = await menuRepo.updateItem(id, {
      categoryId,
      name,
      unit,
      priceFen,
      isSeasonal: seasonal.isSeasonal,
      seasonalFrom: seasonal.seasonalFrom,
      seasonalTo: seasonal.seasonalTo,
      status
    }, client);
    const versions = await menuRepo.bumpAllStoreVersions(client);
    await writeLog({
      userId: actor.id,
      storeId: actor.store_id,
      action: status === 'ARCHIVED' && current.status === 'ACTIVE' ? 'ITEM_ARCHIVE' : 'ITEM_UPDATE',
      targetType: 'MENU_ITEM',
      targetId: updated.id,
      detail: { name: updated.name, price: fenToYuan(updated.price_fen), status: updated.status },
      ip
    }, client);
    return { updated, versions };
  }, pool);
  await afterCommit(result.versions);
  return toPublicItem(result.updated);
}

async function deleteItem(id, pool) {
  const item = await menuRepo.findItem(id, pool);
  if (!item) throw appError('NOT_FOUND');
  const referenced = await menuRepo.itemReferenced(id, pool);
  if (referenced) {
    throw appError('ITEM_REFERENCED');
  }
  throw appError('ITEM_REFERENCED', '菜品不可物理删除，只能归档');
}

async function listOptions(query, pool) {
  const includeArchived = query.include_archived === '1' || query.include_archived === 'true';
  const itemId = query.item_id == null || query.item_id === '' ? null : Number(query.item_id);
  return {
    items: await menuRepo.listOptions(pool, { includeArchived, itemId })
  };
}

async function createOption(input, actor, ip, pool) {
  const optionType = input.option_type;
  if (optionType !== 'COOKING' && optionType !== 'AVOID') {
    throw appError('VALIDATION');
  }
  const label = validateOptionLabel(input.label);
  const sortOrder = validateSortOrder(input.sort_order, 0);
  let itemId = null;
  if (input.item_id != null && input.item_id !== '') {
    itemId = Number(input.item_id);
    const item = await menuRepo.findItem(itemId, pool);
    if (!item) throw appError('NOT_FOUND', '菜品不存在');
  }
  const dup = await menuRepo.findActiveOptionDup(itemId, optionType, label, pool);
  if (dup) throw appError('OPTION_TAKEN');
  const result = await withTransaction(async (client) => {
    const created = await menuRepo.insertOption({ itemId, optionType, label, sortOrder }, client);
    const versions = await menuRepo.bumpAllStoreVersions(client);
    await writeLog({
      userId: actor.id,
      storeId: actor.store_id,
      action: 'OPTION_CREATE',
      targetType: 'ITEM_OPTION',
      targetId: created.id,
      detail: { item_id: created.item_id, option_type: created.option_type, label: created.label },
      ip
    }, client);
    return { created, versions };
  }, pool);
  await afterCommit(result.versions);
  return result.created;
}

async function updateOption(id, input, actor, ip, pool) {
  const result = await withTransaction(async (client) => {
    const current = await menuRepo.findOption(id, client);
    if (!current) throw appError('NOT_FOUND');
    const optionType = input.option_type == null ? current.option_type : input.option_type;
    if (optionType !== 'COOKING' && optionType !== 'AVOID') {
      throw appError('VALIDATION');
    }
    const label = input.label == null ? current.label : validateOptionLabel(input.label);
    const sortOrder = input.sort_order == null ? current.sort_order : validateSortOrder(input.sort_order);
    let itemId = current.item_id;
    if (Object.prototype.hasOwnProperty.call(input, 'item_id')) {
      itemId = input.item_id == null || input.item_id === '' ? null : Number(input.item_id);
      if (itemId != null) {
        const item = await menuRepo.findItem(itemId, client);
        if (!item) throw appError('NOT_FOUND', '菜品不存在');
      }
    }
    let status = current.status;
    if (input.status != null && input.status !== current.status) {
      if (current.status === 'ACTIVE' && input.status === 'ARCHIVED') {
        status = 'ARCHIVED';
      } else {
        throw appError('VALIDATION', '选项仅允许归档');
      }
    }
    if (status === 'ACTIVE') {
      const dup = await menuRepo.findActiveOptionDup(itemId, optionType, label, client);
      if (dup && dup.id !== current.id) throw appError('OPTION_TAKEN');
    }
    const updated = await menuRepo.updateOption(id, {
      itemId,
      optionType,
      label,
      sortOrder,
      status
    }, client);
    const versions = await menuRepo.bumpAllStoreVersions(client);
    await writeLog({
      userId: actor.id,
      storeId: actor.store_id,
      action: status === 'ARCHIVED' && current.status === 'ACTIVE' ? 'OPTION_ARCHIVE' : 'OPTION_UPDATE',
      targetType: 'ITEM_OPTION',
      targetId: updated.id,
      detail: { label: updated.label, status: updated.status },
      ip
    }, client);
    return { updated, versions };
  }, pool);
  await afterCommit(result.versions);
  return result.updated;
}

async function listStoreItems(query, actor, pool) {
  const storeId = resolveStoreId(actor, query.store_id);
  const store = await storesRepo.findById(storeId, pool);
  if (!store) throw appError('NOT_FOUND');
  await menuRepo.ensureStoreItemsForStore(storeId, actor.id, pool);
  const version = await menuRepo.getVersion(storeId, pool);
  const rows = await menuRepo.listStoreItems(storeId, pool);
  return {
    store_id: storeId,
    store_name: store.name,
    version,
    items: rows.map(toPublicStoreItem)
  };
}

async function patchStoreItem(id, input, actor, ip, pool) {
  if (actor.role === 'CASHIER' || actor.role === 'WAITER' || actor.role === 'MEMBER_OWNER') {
    throw appError('FORBIDDEN');
  }
  if (typeof input.listed !== 'boolean') {
    throw appError('VALIDATION');
  }
  const result = await withTransaction(async (client) => {
    const current = await menuRepo.lockStoreItem(id, client);
    if (!current) throw appError('NOT_FOUND');
    if (STORE_BOUND_ROLES.has(actor.role) && Number(actor.store_id) !== Number(current.store_id)) {
      throw appError('FORBIDDEN');
    }
    if (input.listed === true && current.item_status !== 'ACTIVE') {
      throw appError('ITEM_ARCHIVED');
    }
    if (current.listed === input.listed) {
      return { updated: current, version: null, skipped: true };
    }
    const updated = await menuRepo.updateListed(id, input.listed, actor.id, client);
    const versionRow = await menuRepo.bumpStoreVersion(current.store_id, client);
    await writeLog({
      userId: actor.id,
      storeId: current.store_id,
      action: input.listed ? 'ITEM_LIST' : 'ITEM_UNLIST',
      targetType: 'STORE_ITEM',
      targetId: updated.id,
      detail: { item_id: updated.item_id, listed: updated.listed },
      ip
    }, client);
    return { updated, version: versionRow, skipped: false };
  }, pool);
  if (!result.skipped) {
    await afterCommit(result.version);
  }
  const fresh = await menuRepo.findStoreItemById(id, pool);
  const listed = await menuRepo.listStoreItems(fresh.store_id, pool);
  return toPublicStoreItem(listed.find((row) => row.id === id) || fresh);
}

async function soldOutStoreItem(id, input, actor, ip, pool) {
  const soldOut = input.sold_out !== false;
  if (soldOut) {
    const reason = String(input.sold_out_reason || '').trim();
    if (reason.length < 1 || reason.length > 100) {
      throw appError('VALIDATION', '请填写估清原因', [
        { field: 'sold_out_reason', message: '请填写估清原因' }
      ]);
    }
  }
  const result = await withTransaction(async (client) => {
    const current = await menuRepo.lockStoreItem(id, client);
    if (!current) throw appError('NOT_FOUND');
    if (STORE_BOUND_ROLES.has(actor.role) && Number(actor.store_id) !== Number(current.store_id)) {
      throw appError('FORBIDDEN');
    }
    if (current.listed !== true) {
      throw appError('ITEM_NOT_LISTED_SOLD_OUT');
    }
    if (current.sold_out === soldOut) {
      return { updated: current, version: null, skipped: true };
    }
    const reason = soldOut ? String(input.sold_out_reason).trim() : null;
    const updated = await menuRepo.updateSoldOut(id, soldOut, reason, actor.id, client);
    const versionRow = await menuRepo.bumpStoreVersion(current.store_id, client);
    await writeLog({
      userId: actor.id,
      storeId: current.store_id,
      action: soldOut ? 'ITEM_SOLD_OUT' : 'ITEM_RESTORE',
      targetType: 'STORE_ITEM',
      targetId: updated.id,
      detail: {
        item_id: updated.item_id,
        sold_out: updated.sold_out,
        sold_out_reason: updated.sold_out_reason
      },
      ip
    }, client);
    return { updated, version: versionRow, skipped: false };
  }, pool);
  if (!result.skipped) {
    await afterCommit(result.version);
  }
  const listed = await menuRepo.listStoreItems(result.updated.store_id, pool);
  return toPublicStoreItem(listed.find((row) => row.id === id));
}

async function getFullMenu(query, actor, pool) {
  const storeId = resolveStoreId(actor, query.store_id);
  const store = await storesRepo.findById(storeId, pool);
  if (!store) throw appError('NOT_FOUND');
  const today = storeLocalDate();
  const version = await menuRepo.getVersion(storeId, pool);
  const categories = await menuRepo.listCategories(pool, { includeArchived: false });
  const items = await menuRepo.listVisibleMenu(storeId, today, pool);
  const options = await menuRepo.listOptions(pool, { includeArchived: false });
  const itemIds = new Set(items.map((item) => item.id));
  const visibleOptions = options.filter((opt) => opt.item_id == null || itemIds.has(opt.item_id));
  return {
    store_id: storeId,
    version,
    categories: categories.map((cat) => ({
      id: cat.id,
      name: cat.name,
      sort_order: cat.sort_order
    })),
    items: items.map((item) => ({
      id: item.id,
      category_id: item.category_id,
      code: item.code,
      name: item.name,
      unit: item.unit,
      price: fenToYuan(item.price_fen),
      is_seasonal: item.is_seasonal,
      seasonal_from: toDateOnly(item.seasonal_from),
      seasonal_to: toDateOnly(item.seasonal_to),
      options: {
        cooking: visibleOptions.filter((opt) => opt.option_type === 'COOKING' && (opt.item_id == null || opt.item_id === item.id)),
        avoid: visibleOptions.filter((opt) => opt.option_type === 'AVOID' && (opt.item_id == null || opt.item_id === item.id))
      }
    }))
  };
}

module.exports = {
  listCategories,
  createCategory,
  updateCategory,
  listItems,
  createItem,
  updateItem,
  deleteItem,
  listOptions,
  createOption,
  updateOption,
  listStoreItems,
  patchStoreItem,
  soldOutStoreItem,
  getFullMenu,
  toPublicItem
};
