const { withTransaction } = require('../db/pool');
const settlementsRepo = require('../repositories/settlements');
const storesRepo = require('../repositories/stores');
const { writeLog } = require('./operation-log');
const { appError } = require('../utils/errors');
const { fenToYuan } = require('../utils/money');
const { businessDateFor, toDateOnly } = require('../utils/store-date');
const { STORE_BOUND_ROLES } = require('../middleware/rbac');

function assertReadRole(actor) {
  if (!['OWNER', 'MEMBER_OWNER', 'MANAGER'].includes(actor.role)) {
    throw appError('FORBIDDEN');
  }
}

function assertConfirmRole(actor) {
  if (!['OWNER', 'MANAGER'].includes(actor.role)) {
    throw appError('FORBIDDEN');
  }
}

function assertStore(actor, storeId) {
  if (actor.role === 'OWNER' || actor.role === 'MEMBER_OWNER') return;
  if (!STORE_BOUND_ROLES.has(actor.role) || Number(actor.store_id) !== Number(storeId)) {
    throw appError('FORBIDDEN');
  }
}

function toPublic(row) {
  return {
    id: row.id,
    store_id: row.store_id,
    business_date: toDateOnly(row.business_date),
    order_count: Number(row.order_count),
    void_count: Number(row.void_count),
    gross_fen: Number(row.gross_fen),
    gross: fenToYuan(row.gross_fen),
    discount_fen: Number(row.discount_fen),
    discount: fenToYuan(row.discount_fen),
    rounding_fen: Number(row.rounding_fen),
    rounding: fenToYuan(row.rounding_fen),
    receivable_fen: Number(row.receivable_fen),
    receivable: fenToYuan(row.receivable_fen),
    cash_fen: Number(row.cash_fen),
    cash: fenToYuan(row.cash_fen),
    wechat_fen: Number(row.wechat_fen),
    wechat: fenToYuan(row.wechat_fen),
    alipay_fen: Number(row.alipay_fen),
    alipay: fenToYuan(row.alipay_fen),
    stored_fen: Number(row.stored_fen),
    stored: fenToYuan(row.stored_fen),
    debt_fen: Number(row.debt_fen),
    debt: fenToYuan(row.debt_fen),
    refund_fen: Number(row.refund_fen),
    refund: fenToYuan(row.refund_fen),
    status: row.status,
    generated_at: row.generated_at,
    confirmed_by: row.confirmed_by,
    confirmed_at: row.confirmed_at,
    adjust_note: row.adjust_note
  };
}

function orderBusinessDate(order, cutoff) {
  const stamp = order.status === 'VOIDED' ? (order.voided_at || order.settled_at) : order.settled_at;
  if (!stamp) return null;
  return businessDateFor(cutoff, new Date(stamp));
}

async function aggregateDay(store, businessDate, db, { forUpdate = false } = {}) {
  const orders = await settlementsRepo.listStoreOrders(store.id, db, { forUpdate });
  const payments = await settlementsRepo.listStorePayments(store.id, db, { forUpdate });
  const cutoff = store.business_day_cutoff || '03:00';
  const settled = [];
  const voided = [];
  for (const order of orders) {
    const day = orderBusinessDate(order, cutoff);
    if (day !== businessDate) continue;
    if (order.status === 'SETTLED') settled.push(order);
    if (order.status === 'VOIDED' && order.settled_at) voided.push(order);
  }
  const settledIds = new Set(settled.map((row) => Number(row.id)));
  const voidedIds = new Set(voided.map((row) => Number(row.id)));
  const sums = {
    orderCount: settled.length,
    voidCount: voided.length,
    grossFen: 0,
    discountFen: 0,
    roundingFen: 0,
    receivableFen: 0,
    cashFen: 0,
    wechatFen: 0,
    alipayFen: 0,
    storedFen: 0,
    debtFen: 0,
    refundFen: 0
  };
  for (const order of settled) {
    sums.grossFen += Number(order.gross_fen);
    sums.discountFen += Number(order.discount_fen);
    sums.roundingFen += Number(order.rounding_fen);
    sums.receivableFen += Number(order.receivable_fen);
  }
  for (const pay of payments) {
    if (pay.status === 'SUCCESS' && settledIds.has(Number(pay.order_id))) {
      const amount = Number(pay.amount_fen);
      if (pay.method === 'CASH') sums.cashFen += amount;
      if (pay.method === 'WECHAT') sums.wechatFen += amount;
      if (pay.method === 'ALIPAY') sums.alipayFen += amount;
      if (pay.method === 'STORED') sums.storedFen += amount;
      if (pay.method === 'DEBT') sums.debtFen += amount;
    }
    if (voidedIds.has(Number(pay.order_id))) {
      const refunded = Number(pay.refunded_fen);
      sums.refundFen += refunded > 0 ? refunded : Number(pay.amount_fen || 0);
    }
  }
  return sums;
}

async function generateSettlement(storeId, businessDate, { manual = false, pool, actor = null, ip = null } = {}) {
  const db = pool;
  try {
    return await withTransaction(async (client) => {
      const store = await storesRepo.findByIdForUpdate(storeId, client);
      if (!store) throw appError('NOT_FOUND', '门店不存在');
      const existing = await settlementsRepo.findByStoreDate(storeId, businessDate, client);
      if (existing) {
        if (manual) throw appError('SETTLEMENT_EXISTS');
        return { skipped: true, reason: 'EXISTS', settlement: existing };
      }
      const openShifts = await settlementsRepo.listOpenShifts(storeId, businessDate, client);
      if (openShifts.length) {
        if (manual) throw appError('SETTLEMENT_OPEN_SHIFT');
        return { skipped: true, reason: 'OPEN_SHIFT' };
      }
      const sums = await aggregateDay(store, businessDate, client, { forUpdate: true });
      const created = await settlementsRepo.insertSettlement({
        storeId,
        businessDate,
        ...sums
      }, client);
      let operatorId = actor && actor.id ? actor.id : null;
      if (!operatorId) {
        const owner = await client.query(
          `SELECT id FROM users WHERE role = 'OWNER' AND status = 'ACTIVE' ORDER BY id ASC LIMIT 1`
        );
        operatorId = owner.rows[0] ? owner.rows[0].id : null;
      }
      if (operatorId) {
        await writeLog({
          userId: operatorId,
          storeId,
          action: 'SETTLEMENT_GENERATE',
          targetType: 'SETTLEMENT',
          targetId: created.id,
          detail: { business_date: businessDate, receivable_fen: sums.receivableFen },
          ip
        }, client);
      }
      return { skipped: false, settlement: created };
    }, db);
  } catch (err) {
    if (err && err.code === '23505') {
      if (manual) throw appError('SETTLEMENT_EXISTS');
      return { skipped: true, reason: 'EXISTS' };
    }
    throw err;
  }
}

async function listSettlements(query, pagination, actor, pool) {
  assertReadRole(actor);
  const filters = {
    storeId: query.store_id ? Number(query.store_id) : null,
    businessDate: query.business_date || query.date || null,
    status: query.status || null
  };
  if (actor.role === 'MANAGER') {
    if (filters.storeId && Number(filters.storeId) !== Number(actor.store_id)) {
      throw appError('FORBIDDEN');
    }
    filters.storeId = actor.store_id;
  }
  const result = await settlementsRepo.listSettlements(filters, pagination, pool);
  return {
    total: result.total,
    page: pagination.page,
    pageSize: pagination.pageSize,
    items: result.items.map(toPublic)
  };
}

async function getSettlement(id, actor, pool) {
  assertReadRole(actor);
  const row = await settlementsRepo.findById(id, pool);
  if (!row) throw appError('NOT_FOUND', '日结单不存在');
  assertStore(actor, row.store_id);
  return toPublic(row);
}

function paymentSum(row) {
  return Number(row.cash_fen) + Number(row.wechat_fen) + Number(row.alipay_fen)
    + Number(row.stored_fen) + Number(row.debt_fen);
}

async function confirmSettlement(id, input, actor, ip, pool) {
  assertConfirmRole(actor);
  return withTransaction(async (client) => {
    const row = await settlementsRepo.lockById(id, client);
    if (!row) throw appError('NOT_FOUND', '日结单不存在');
    assertStore(actor, row.store_id);
    if (row.status !== 'AUTO') {
      return toPublic(row);
    }
    const hasDiff = paymentSum(row) !== Number(row.receivable_fen);
    const note = input && input.adjust_note != null ? String(input.adjust_note).trim() : '';
    if (hasDiff && (note.length < 1 || note.length > 200)) {
      throw appError('VALIDATION', '请填写差异处理说明', [
        { field: 'adjust_note', message: '请填写差异处理说明' }
      ]);
    }
    const status = hasDiff ? 'ADJUSTED' : 'CONFIRMED';
    const updated = await settlementsRepo.confirmSettlement(
      id,
      status,
      actor.id,
      hasDiff ? note : (note || null),
      client
    );
    if (!updated) {
      const fresh = await settlementsRepo.findById(id, client);
      return toPublic(fresh);
    }
    await writeLog({
      userId: actor.id,
      storeId: row.store_id,
      action: 'SETTLEMENT_CONFIRM',
      targetType: 'SETTLEMENT',
      targetId: id,
      detail: { status, adjust_note: updated.adjust_note },
      ip
    }, client);
    return toPublic(updated);
  }, pool);
}

module.exports = {
  generateSettlement,
  listSettlements,
  getSettlement,
  confirmSettlement,
  aggregateDay,
  toPublic
};
