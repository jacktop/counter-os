const { withTransaction } = require('../db/pool');
const tablesRepo = require('../repositories/tables');
const storesRepo = require('../repositories/stores');
const { appError } = require('../utils/errors');
const { writeLog } = require('./operation-log');
const { assertStoreAccess, STORE_BOUND_ROLES } = require('../middleware/rbac');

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

function validateTableNo(tableNo) {
  const value = String(tableNo || '');
  if (value.length < 1 || value.length > 20) {
    throw appError('VALIDATION', '参数校验失败', [
      { field: 'table_no', message: '桌号须为 1-20 位' }
    ]);
  }
  return value;
}

function validateArea(area) {
  if (area == null || area === '') return null;
  const value = String(area);
  if (value.length > 20) {
    throw appError('VALIDATION', '参数校验失败', [
      { field: 'area', message: '区域最长 20 位' }
    ]);
  }
  return value;
}

function validateSeatCount(seatCount) {
  const value = Number(seatCount);
  if (!Number.isInteger(value) || value < 1) {
    throw appError('VALIDATION', '座位数必须大于 0', [
      { field: 'seat_count', message: '座位数必须大于 0' }
    ]);
  }
  return value;
}

function validateGuestCount(guestCount) {
  const value = Number(guestCount);
  if (!Number.isInteger(value) || value < 1) {
    throw appError('VALIDATION', '人数必须大于 0', [
      { field: 'guest_count', message: '人数必须大于 0' }
    ]);
  }
  return value;
}

async function requireStore(storeId, pool) {
  const store = await storesRepo.findById(storeId, pool);
  if (!store) {
    throw appError('NOT_FOUND');
  }
  return store;
}

async function listTables(query, pagination, actor, pool) {
  const storeId = resolveStoreId(actor, query.store_id);
  await requireStore(storeId, pool);
  const selectable = query.selectable === '1' || query.selectable === 'true';
  const result = await tablesRepo.listTables({
    page: pagination.page,
    pageSize: pagination.pageSize,
    storeId,
    selectable
  }, pool);
  return {
    total: result.total,
    page: pagination.page,
    pageSize: pagination.pageSize,
    items: result.items.map(tablesRepo.toPublicTable)
  };
}

async function createTable(input, actor, ip, pool) {
  const storeId = resolveStoreId(actor, input.store_id);
  const store = await requireStore(storeId, pool);
  if (store.status !== 'ACTIVE') {
    throw appError('VALIDATION', '闭店门店不可维护桌台', [
      { field: 'store_id', message: '闭店门店不可维护桌台' }
    ]);
  }
  const tableNo = validateTableNo(input.table_no);
  const area = validateArea(input.area);
  const seatCount = validateSeatCount(input.seat_count);

  try {
    return await withTransaction(async (client) => {
      const created = await tablesRepo.insertTable({
        storeId,
        area,
        tableNo,
        seatCount
      }, client);
      await writeLog({
        userId: actor.id,
        storeId,
        action: 'TABLE_CREATE',
        targetType: 'TABLE',
        targetId: created.id,
        detail: { table_no: created.table_no, area: created.area, seat_count: created.seat_count },
        ip
      }, client);
      return tablesRepo.toPublicTable(created);
    }, pool);
  } catch (err) {
    if (err && err.code === '23505') {
      throw appError('TABLE_NO_TAKEN');
    }
    throw err;
  }
}

async function updateTable(id, input, actor, ip, pool) {
  const existing = await tablesRepo.findById(id, pool);
  if (!existing) {
    throw appError('NOT_FOUND');
  }
  assertStoreAccess(actor, existing.store_id);

  if (Object.prototype.hasOwnProperty.call(input, 'enabled') && input.enabled === false) {
    return withTransaction(async (client) => {
      const disabled = await tablesRepo.disableIfFree(id, client);
      if (!disabled) {
        const current = await tablesRepo.findById(id, client);
        if (!current) {
          throw appError('NOT_FOUND');
        }
        if (current.status === 'SEATED' || current.status === 'ORDERED') {
          throw appError('TABLE_IN_USE');
        }
        return tablesRepo.toPublicTable(current);
      }
      await writeLog({
        userId: actor.id,
        storeId: disabled.store_id,
        action: 'TABLE_DISABLE',
        targetType: 'TABLE',
        targetId: disabled.id,
        detail: { table_no: disabled.table_no, enabled: false },
        ip
      }, client);
      return tablesRepo.toPublicTable(disabled);
    }, pool);
  }

  const tableNo = input.table_no == null ? existing.table_no : validateTableNo(input.table_no);
  const area = Object.prototype.hasOwnProperty.call(input, 'area')
    ? validateArea(input.area)
    : existing.area;
  const seatCount = input.seat_count == null ? existing.seat_count : validateSeatCount(input.seat_count);

  try {
    return await withTransaction(async (client) => {
      if (input.enabled === true && existing.enabled === false) {
        await tablesRepo.enableTable(id, client);
      }
      const updated = await tablesRepo.updateArchive(id, { area, tableNo, seatCount }, client);
      await writeLog({
        userId: actor.id,
        storeId: updated.store_id,
        action: 'TABLE_UPDATE',
        targetType: 'TABLE',
        targetId: updated.id,
        detail: {
          table_no: updated.table_no,
          area: updated.area,
          seat_count: updated.seat_count,
          enabled: updated.enabled
        },
        ip
      }, client);
      return tablesRepo.toPublicTable(updated);
    }, pool);
  } catch (err) {
    if (err && err.code === '23505') {
      throw appError('TABLE_NO_TAKEN');
    }
    throw err;
  }
}

async function explainSeatFailure(id, actor, pool) {
  const table = await tablesRepo.findById(id, pool);
  if (!table) {
    throw appError('NOT_FOUND');
  }
  assertStoreAccess(actor, table.store_id);
  throw appError('TABLE_OCCUPIED');
}

async function seatTable(id, input, actor, ip, pool) {
  const guestCount = validateGuestCount(input.guest_count);
  const boundStoreId = STORE_BOUND_ROLES.has(actor.role) ? Number(actor.store_id) : null;

  const seated = await withTransaction(async (client) => {
    const updated = await tablesRepo.seatIfFree(id, guestCount, boundStoreId, client);
    if (!updated) {
      return null;
    }
    await writeLog({
      userId: actor.id,
      storeId: updated.store_id,
      action: 'TABLE_SEAT',
      targetType: 'TABLE',
      targetId: updated.id,
      detail: { table_no: updated.table_no, guest_count: updated.guest_count },
      ip
    }, client);
    return tablesRepo.toPublicTable(updated);
  }, pool);

  if (!seated) {
    await explainSeatFailure(id, actor, pool);
  }
  return seated;
}

async function unseatTable(id, actor, ip, pool) {
  const boundStoreId = STORE_BOUND_ROLES.has(actor.role) ? Number(actor.store_id) : null;

  const freed = await withTransaction(async (client) => {
    const updated = await tablesRepo.unseatIfSeated(id, boundStoreId, client);
    if (!updated) {
      return null;
    }
    await writeLog({
      userId: actor.id,
      storeId: updated.store_id,
      action: 'TABLE_UNSEAT',
      targetType: 'TABLE',
      targetId: updated.id,
      detail: { table_no: updated.table_no },
      ip
    }, client);
    return tablesRepo.toPublicTable(updated);
  }, pool);

  if (!freed) {
    const table = await tablesRepo.findById(id, pool);
    if (!table) {
      throw appError('NOT_FOUND');
    }
    assertStoreAccess(actor, table.store_id);
    throw appError('TABLE_OCCUPIED');
  }
  return freed;
}

async function getBoard(query, actor, pool) {
  const storeId = resolveStoreId(actor, query.store_id);
  const store = await requireStore(storeId, pool);
  const rows = await tablesRepo.listBoard(storeId, pool);
  return {
    store_id: store.id,
    store_name: store.name,
    store_status: store.status,
    items: rows.map(tablesRepo.toBoardTable)
  };
}

module.exports = {
  listTables,
  createTable,
  updateTable,
  seatTable,
  unseatTable,
  getBoard
};
