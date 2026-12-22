const { withTransaction } = require('../db/pool');
const storesRepo = require('../repositories/stores');
const menuRepo = require('../repositories/menu');
const { appError } = require('../utils/errors');
const { writeLog } = require('./operation-log');
const { StoreStatus } = require('../utils/enums');

const CUTOFF_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function validateCode(code) {
  const value = String(code || '');
  if (value.length < 2 || value.length > 20) {
    throw appError('VALIDATION', '参数校验失败', [
      { field: 'code', message: '门店编码须为 2-20 位' }
    ]);
  }
  return value;
}

function validateName(name) {
  const value = String(name || '');
  if (value.length < 1 || value.length > 50) {
    throw appError('VALIDATION', '参数校验失败', [
      { field: 'name', message: '门店名称须为 1-50 位' }
    ]);
  }
  return value;
}

function validateCutoff(cutoff) {
  const value = cutoff == null || cutoff === '' ? '03:00' : String(cutoff);
  if (!CUTOFF_RE.test(value)) {
    throw appError('VALIDATION', '营业日切分时刻格式应为 HH:mm', [
      { field: 'business_day_cutoff', message: '营业日切分时刻格式应为 HH:mm' }
    ]);
  }
  return value;
}

function optionalText(value, field, max) {
  if (value == null || value === '') return null;
  const text = String(value);
  if (text.length > max) {
    throw appError('VALIDATION', '参数校验失败', [
      { field, message: `${field} 最长 ${max} 位` }
    ]);
  }
  return text;
}

async function listStores(query, pagination, actor, pool) {
  const selectable = query.selectable === '1' || query.selectable === 'true' || query.for_pos === '1';
  let storeId = null;
  if (query.store_id != null && query.store_id !== '') {
    storeId = Number(query.store_id);
    if (!Number.isInteger(storeId) || storeId <= 0) {
      throw appError('VALIDATION');
    }
  }
  const result = await storesRepo.listStores({
    page: pagination.page,
    pageSize: pagination.pageSize,
    selectable,
    storeId
  }, pool);
  return {
    total: result.total,
    page: pagination.page,
    pageSize: pagination.pageSize,
    items: result.items.map(storesRepo.toPublicStore)
  };
}

async function createStore(input, actor, ip, pool) {
  const code = validateCode(input.code);
  const name = validateName(input.name);
  const cutoff = validateCutoff(input.business_day_cutoff);
  const address = optionalText(input.address, 'address', 200);
  const phone = optionalText(input.phone, 'phone', 20);

  try {
    return await withTransaction(async (client) => {
      const created = await storesRepo.insertStore({
        code,
        name,
        address,
        phone,
        businessDayCutoff: cutoff
      }, client);
      await menuRepo.ensureMenuVersion(created.id, client);
      await menuRepo.ensureStoreItemsForStore(created.id, actor.id, client);
      await writeLog({
        userId: actor.id,
        storeId: created.id,
        action: 'STORE_CREATE',
        targetType: 'STORE',
        targetId: created.id,
        detail: { code: created.code, name: created.name, business_day_cutoff: created.business_day_cutoff },
        ip
      }, client);
      return storesRepo.toPublicStore(created);
    }, pool);
  } catch (err) {
    if (err && err.code === '23505') {
      throw appError('STORE_CODE_TAKEN');
    }
    throw err;
  }
}

async function updateStore(id, input, actor, ip, pool) {
  if (Object.prototype.hasOwnProperty.call(input, 'code')) {
    const current = await storesRepo.findById(id, pool);
    if (!current) {
      throw appError('NOT_FOUND');
    }
    if (String(input.code) !== current.code) {
      throw appError('VALIDATION', '门店编码不可修改', [
        { field: 'code', message: '门店编码不可修改' }
      ]);
    }
  }

  return withTransaction(async (client) => {
    const current = await storesRepo.findByIdForUpdate(id, client);
    if (!current) {
      throw appError('NOT_FOUND');
    }

    const name = input.name == null ? current.name : validateName(input.name);
    const address = Object.prototype.hasOwnProperty.call(input, 'address')
      ? optionalText(input.address, 'address', 200)
      : current.address;
    const phone = Object.prototype.hasOwnProperty.call(input, 'phone')
      ? optionalText(input.phone, 'phone', 20)
      : current.phone;
    const cutoff = input.business_day_cutoff == null
      ? current.business_day_cutoff
      : validateCutoff(input.business_day_cutoff);

    let status = current.status;
    if (input.status != null && input.status !== current.status) {
      if (current.status === StoreStatus.ACTIVE && input.status === StoreStatus.CLOSED) {
        status = StoreStatus.CLOSED;
      } else {
        throw appError('VALIDATION', '门店状态仅允许从营业改为闭店', [
          { field: 'status', message: '门店状态仅允许从营业改为闭店' }
        ]);
      }
    }

    const updated = await storesRepo.updateStore(id, {
      name,
      address,
      phone,
      status,
      businessDayCutoff: cutoff
    }, client);
    await writeLog({
      userId: actor.id,
      storeId: updated.id,
      action: status === StoreStatus.CLOSED && current.status === StoreStatus.ACTIVE
        ? 'STORE_CLOSE'
        : 'STORE_UPDATE',
      targetType: 'STORE',
      targetId: updated.id,
      detail: {
        name: updated.name,
        status: updated.status,
        business_day_cutoff: updated.business_day_cutoff
      },
      ip
    }, client);
    return storesRepo.toPublicStore(updated);
  }, pool);
}

module.exports = {
  listStores,
  createStore,
  updateStore
};
