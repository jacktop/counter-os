const { withTransaction } = require('../db/pool');
const terminalsRepo = require('../repositories/terminals');
const storesRepo = require('../repositories/stores');
const { appError } = require('../utils/errors');
const { writeLog } = require('./operation-log');
const { assertStoreAccess, STORE_BOUND_ROLES } = require('../middleware/rbac');

function resolveStoreId(actor, requested, { requiredForOwner = false } = {}) {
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
    if (requiredForOwner) {
      throw appError('VALIDATION', '参数校验失败', [
        { field: 'store_id', message: '请指定门店' }
      ]);
    }
    return null;
  }
  const storeId = Number(requested);
  if (!Number.isInteger(storeId) || storeId <= 0) {
    throw appError('VALIDATION');
  }
  return storeId;
}

function validateCode(code) {
  const value = String(code || '');
  if (value.length < 1 || value.length > 20) {
    throw appError('VALIDATION', '参数校验失败', [
      { field: 'terminal_code', message: '终端编号须为 1-20 位' }
    ]);
  }
  return value;
}

function validateName(name) {
  const value = String(name || '');
  if (value.length < 1 || value.length > 30) {
    throw appError('VALIDATION', '参数校验失败', [
      { field: 'name', message: '终端名称须为 1-30 位' }
    ]);
  }
  return value;
}

function validatePrinter(printerName) {
  if (printerName == null || printerName === '') return null;
  const value = String(printerName);
  if (value.length > 100) {
    throw appError('VALIDATION', '参数校验失败', [
      { field: 'printer_name', message: '打印机名最长 100 位' }
    ]);
  }
  return value;
}

async function refreshOffline(pool) {
  await terminalsRepo.markStaleOffline(pool);
}

async function listTerminals(query, pagination, actor, pool) {
  await refreshOffline(pool);
  const storeId = resolveStoreId(actor, query.store_id);
  if (storeId != null) {
    const store = await storesRepo.findById(storeId, pool);
    if (!store) {
      throw appError('NOT_FOUND');
    }
  }
  const result = await terminalsRepo.listTerminals({
    page: pagination.page,
    pageSize: pagination.pageSize,
    storeId
  }, pool);
  return {
    total: result.total,
    page: pagination.page,
    pageSize: pagination.pageSize,
    items: result.items.map(terminalsRepo.toPublicTerminal)
  };
}

async function createTerminal(input, actor, ip, pool) {
  const storeId = resolveStoreId(actor, input.store_id, { requiredForOwner: true });
  const store = await storesRepo.findById(storeId, pool);
  if (!store) {
    throw appError('NOT_FOUND');
  }
  if (store.status !== 'ACTIVE') {
    throw appError('VALIDATION', '闭店门店不可登记终端', [
      { field: 'store_id', message: '闭店门店不可登记终端' }
    ]);
  }
  const terminalCode = validateCode(input.terminal_code);
  const name = validateName(input.name);
  const printerName = validatePrinter(input.printer_name);

  try {
    return await withTransaction(async (client) => {
      const created = await terminalsRepo.insertTerminal({
        storeId,
        terminalCode,
        name,
        printerName
      }, client);
      await writeLog({
        userId: actor.id,
        storeId,
        action: 'TERMINAL_CREATE',
        targetType: 'TERMINAL',
        targetId: created.id,
        detail: { terminal_code: created.terminal_code, name: created.name },
        ip
      }, client);
      return terminalsRepo.toPublicTerminal(created);
    }, pool);
  } catch (err) {
    if (err && err.code === '23505') {
      throw appError('TERMINAL_CODE_TAKEN');
    }
    throw err;
  }
}

async function heartbeat(id, actor, pool) {
  const terminal = await terminalsRepo.findById(id, pool);
  if (!terminal) {
    throw appError('NOT_FOUND');
  }
  assertStoreAccess(actor, terminal.store_id);
  const updated = await terminalsRepo.heartbeat(id, pool);
  return terminalsRepo.toPublicTerminal(updated);
}

module.exports = {
  listTerminals,
  createTerminal,
  heartbeat,
  refreshOffline
};
