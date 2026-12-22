const { withTransaction } = require('../db/pool');
const shiftsRepo = require('../repositories/shifts');
const storesRepo = require('../repositories/stores');
const { appError } = require('../utils/errors');
const { writeLog } = require('./operation-log');
const { yuanToFenAllowZero, fenToYuan } = require('../utils/money');
const { businessDateFor, toDateOnly } = require('../utils/store-date');
const { STORE_BOUND_ROLES } = require('../middleware/rbac');
const { assertOpenShift } = require('./shift-guard');

const PAY_METHODS = ['CASH', 'WECHAT', 'ALIPAY', 'STORED', 'DEBT'];

function resolveStoreId(actor, requested) {
  if (!STORE_BOUND_ROLES.has(actor.role) || (actor.role !== 'MANAGER' && actor.role !== 'CASHIER')) {
    if (actor.role === 'OWNER') {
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
    throw appError('FORBIDDEN');
  }
  if (requested != null && requested !== '' && Number(requested) !== Number(actor.store_id)) {
    throw appError('FORBIDDEN');
  }
  return Number(actor.store_id);
}

function assertWriter(actor) {
  if (actor.role !== 'MANAGER' && actor.role !== 'CASHIER') {
    throw appError('FORBIDDEN');
  }
  if (!actor.store_id) {
    throw appError('FORBIDDEN');
  }
}

function rejectClientOwnedFields(input, fields) {
  for (const field of fields) {
    if (Object.prototype.hasOwnProperty.call(input, field)) {
      throw appError('VALIDATION', '参数校验失败', [
        { field, message: `${field} 由服务端计算，客户端不得指定` }
      ]);
    }
  }
}

function toPublicShift(row, summary) {
  if (!row) return null;
  const data = {
    id: row.id,
    store_id: row.store_id,
    shift_no: row.shift_no,
    business_date: toDateOnly(row.business_date),
    status: row.status,
    opened_by: row.opened_by,
    opened_at: row.opened_at,
    opening_cash: fenToYuan(row.opening_cash_fen),
    opening_cash_fen: Number(row.opening_cash_fen),
    closed_by: row.closed_by,
    closed_at: row.closed_at,
    closing_cash: row.closing_cash_fen == null ? null : fenToYuan(row.closing_cash_fen),
    closing_cash_fen: row.closing_cash_fen == null ? null : Number(row.closing_cash_fen),
    expected_cash: row.expected_cash_fen == null ? null : fenToYuan(row.expected_cash_fen),
    expected_cash_fen: row.expected_cash_fen == null ? null : Number(row.expected_cash_fen),
    cash_diff: row.cash_diff_fen == null ? null : fenToYuan(row.cash_diff_fen),
    cash_diff_fen: row.cash_diff_fen == null ? null : Number(row.cash_diff_fen),
    diff_reason: row.diff_reason,
    created_at: row.created_at
  };
  if (summary) {
    data.payment_summary = summary;
  }
  return data;
}

function emptySummary() {
  const summary = {};
  for (const method of PAY_METHODS) {
    summary[method] = {
      received_fen: 0,
      refund_fen: 0,
      net_fen: 0,
      received: 0,
      refund: 0,
      net: 0
    };
  }
  return summary;
}

function buildSummary(rows) {
  const summary = emptySummary();
  for (const row of rows) {
    const receivedFen = Number(row.received_fen);
    const refundFen = Number(row.refund_fen);
    summary[row.method] = {
      received_fen: receivedFen,
      refund_fen: refundFen,
      net_fen: receivedFen - refundFen,
      received: fenToYuan(receivedFen),
      refund: fenToYuan(refundFen),
      net: fenToYuan(receivedFen - refundFen)
    };
  }
  return summary;
}

function formatShiftNo(businessDate, seq) {
  const ymd = businessDate.replace(/-/g, '');
  return `SHF-${ymd}-${String(seq).padStart(3, '0')}`;
}

async function openShift(input, actor, ip, pool) {
  assertWriter(actor);
  rejectClientOwnedFields(input, ['business_date', 'shift_no', 'expected_cash', 'cash_diff', 'expected_cash_fen', 'cash_diff_fen']);
  if (input.store_id != null && Number(input.store_id) !== Number(actor.store_id)) {
    throw appError('FORBIDDEN');
  }
  if (input.opening_cash_fen != null && input.opening_cash == null) {
    throw appError('VALIDATION', '参数校验失败', [
      { field: 'opening_cash', message: '备用金须以元传入' }
    ]);
  }
  const openingCashFen = yuanToFenAllowZero(input.opening_cash, 'opening_cash', '备用金不能为负');

  const store = await storesRepo.findById(actor.store_id, pool);
  if (!store) {
    throw appError('NOT_FOUND');
  }
  if (store.status !== 'ACTIVE') {
    throw appError('VALIDATION', '闭店门店不可开班');
  }

  try {
    return await withTransaction(async (client) => {
      const lockedStore = await storesRepo.findByIdForUpdate(actor.store_id, client);
      if (!lockedStore) {
        throw appError('NOT_FOUND');
      }
      const existing = await shiftsRepo.findOpenByStore(actor.store_id, client);
      if (existing) {
        throw appError('SHIFT_ALREADY_OPEN');
      }
      const businessDate = businessDateFor(lockedStore.business_day_cutoff);
      let created = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const seq = await shiftsRepo.nextShiftSeq(actor.store_id, businessDate, client);
        const shiftNo = formatShiftNo(businessDate, seq + attempt);
        await client.query('SAVEPOINT shift_insert');
        try {
          created = await shiftsRepo.insertShift({
            storeId: actor.store_id,
            shiftNo,
            businessDate,
            openedBy: actor.id,
            openingCashFen
          }, client);
          await client.query('RELEASE SAVEPOINT shift_insert');
          break;
        } catch (err) {
          await client.query('ROLLBACK TO SAVEPOINT shift_insert');
          if (err && err.code === '23505' && String(err.constraint || '').includes('shift_no')) {
            continue;
          }
          throw err;
        }
      }
      if (!created) {
        throw appError('INTERNAL');
      }
      await writeLog({
        userId: actor.id,
        storeId: actor.store_id,
        action: 'SHIFT_OPEN',
        targetType: 'SHIFT',
        targetId: created.id,
        detail: {
          shift_no: created.shift_no,
          business_date: businessDate,
          opening_cash: fenToYuan(openingCashFen)
        },
        ip
      }, client);
      return toPublicShift(created);
    }, pool);
  } catch (err) {
    if (err && err.code === '23505') {
      throw appError('SHIFT_ALREADY_OPEN');
    }
    throw err;
  }
}

async function closeShift(id, input, actor, ip, pool, { hasIdempotencyKey = false } = {}) {
  assertWriter(actor);
  rejectClientOwnedFields(input, ['expected_cash', 'cash_diff', 'expected_cash_fen', 'cash_diff_fen', 'business_date', 'shift_no']);
  if (input.closing_cash == null && input.closing_cash_fen != null) {
    throw appError('VALIDATION', '参数校验失败', [
      { field: 'closing_cash', message: '实盘现金须以元传入' }
    ]);
  }
  const closingCashFen = yuanToFenAllowZero(input.closing_cash, 'closing_cash', '实盘现金不能为负');

  return withTransaction(async (client) => {
    const shift = await shiftsRepo.lockById(id, client);
    if (!shift) {
      throw appError('NOT_FOUND');
    }
    if (Number(shift.store_id) !== Number(actor.store_id)) {
      throw appError('FORBIDDEN');
    }
    if (shift.status === 'CLOSED') {
      if (hasIdempotencyKey) {
        const summary = buildSummary(await shiftsRepo.summarizePayments(id, client));
        return toPublicShift(shift, summary);
      }
      throw appError('SHIFT_ALREADY_CLOSED');
    }

    const openOrders = await shiftsRepo.countOpenOrders(id, client);
    if (openOrders > 0) {
      throw appError('SHIFT_HAS_OPEN_ORDERS');
    }

    const summary = buildSummary(await shiftsRepo.summarizePayments(id, client));
    const cashReceivedFen = summary.CASH.received_fen;
    const cashRefundFen = summary.CASH.refund_fen;
    const expectedCashFen = Number(shift.opening_cash_fen) + cashReceivedFen - cashRefundFen;
    const cashDiffFen = closingCashFen - expectedCashFen;
    let diffReason = input.diff_reason == null ? null : String(input.diff_reason).trim();
    if (cashDiffFen !== 0) {
      if (!diffReason || diffReason.length < 1 || diffReason.length > 200) {
        throw appError('VALIDATION', '请填写现金差异说明', [
          { field: 'diff_reason', message: '请填写现金差异说明' }
        ]);
      }
    } else if (diffReason && diffReason.length > 200) {
      throw appError('VALIDATION');
    } else if (!diffReason) {
      diffReason = null;
    }

    const closed = await shiftsRepo.closeIfOpen(id, {
      closedBy: actor.id,
      closingCashFen,
      expectedCashFen,
      cashDiffFen,
      diffReason
    }, client);
    if (!closed) {
      const latest = await shiftsRepo.findById(id, client);
      if (hasIdempotencyKey && latest && latest.status === 'CLOSED') {
        return toPublicShift(latest, summary);
      }
      throw appError('SHIFT_ALREADY_CLOSED');
    }

    await writeLog({
      userId: actor.id,
      storeId: actor.store_id,
      action: 'SHIFT_CLOSE',
      targetType: 'SHIFT',
      targetId: closed.id,
      detail: {
        shift_no: closed.shift_no,
        expected_cash: fenToYuan(expectedCashFen),
        closing_cash: fenToYuan(closingCashFen),
        cash_diff: fenToYuan(cashDiffFen)
      },
      ip
    }, client);
    return toPublicShift(closed, summary);
  }, pool);
}

async function listShifts(query, pagination, actor, pool) {
  const storeId = resolveStoreId(actor, query.store_id);
  const status = query.status || null;
  if (status && status !== 'OPEN' && status !== 'CLOSED') {
    throw appError('VALIDATION');
  }
  const result = await shiftsRepo.listShifts({
    storeId,
    status,
    page: pagination.page,
    pageSize: pagination.pageSize
  }, pool);
  return {
    total: result.total,
    page: pagination.page,
    pageSize: pagination.pageSize,
    items: result.items.map((row) => toPublicShift(row))
  };
}

async function getShift(id, actor, pool) {
  const shift = await shiftsRepo.findById(id, pool);
  if (!shift) {
    throw appError('NOT_FOUND');
  }
  if (actor.role !== 'OWNER' && Number(shift.store_id) !== Number(actor.store_id)) {
    throw appError('FORBIDDEN');
  }
  if (!['OWNER', 'MANAGER', 'CASHIER'].includes(actor.role)) {
    throw appError('FORBIDDEN');
  }
  const summary = buildSummary(await shiftsRepo.summarizePayments(id, pool));
  return toPublicShift(shift, summary);
}

module.exports = {
  openShift,
  closeShift,
  listShifts,
  getShift,
  assertOpenShift,
  toPublicShift
};
