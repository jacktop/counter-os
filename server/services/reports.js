const settlementsRepo = require('../repositories/settlements');
const storesRepo = require('../repositories/stores');
const { aggregateDay } = require('./settlements');
const { appError } = require('../utils/errors');
const { fenToYuan } = require('../utils/money');
const { addDays, toDateOnly } = require('../utils/store-date');
const { STORE_BOUND_ROLES } = require('../middleware/rbac');

function assertReportRole(actor) {
  if (!['OWNER', 'MEMBER_OWNER', 'MANAGER'].includes(actor.role)) {
    throw appError('FORBIDDEN');
  }
}

function parseRange(query) {
  const from = toDateOnly(query.date_from || query.from || '');
  const to = toDateOnly(query.date_to || query.to || '');
  if (!from || !to || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) {
    throw appError('VALIDATION', '起止日期不正确', [
      { field: 'date_from', message: '起止日期不正确' }
    ]);
  }
  let days = 0;
  let cursor = from;
  while (cursor <= to) {
    days += 1;
    if (days > 366) {
      throw appError('VALIDATION', '查询范围不能超过一年', [
        { field: 'date_to', message: '查询范围不能超过一年' }
      ]);
    }
    cursor = addDays(cursor, 1);
  }
  return { from, to };
}

function eachDate(from, to) {
  const dates = [];
  let cursor = from;
  while (cursor <= to) {
    dates.push(cursor);
    cursor = addDays(cursor, 1);
  }
  return dates;
}

function emptyAgg() {
  return {
    orderCount: 0,
    voidCount: 0,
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
}

function addAgg(target, part) {
  target.orderCount += part.orderCount;
  target.voidCount += part.voidCount;
  target.grossFen += part.grossFen;
  target.discountFen += part.discountFen;
  target.roundingFen += part.roundingFen;
  target.receivableFen += part.receivableFen;
  target.cashFen += part.cashFen;
  target.wechatFen += part.wechatFen;
  target.alipayFen += part.alipayFen;
  target.storedFen += part.storedFen;
  target.debtFen += part.debtFen;
  target.refundFen += part.refundFen;
}

function toReport(store, range, agg) {
  const avgFen = agg.orderCount > 0 ? Math.round(agg.receivableFen / agg.orderCount) : 0;
  const payTotal = agg.cashFen + agg.wechatFen + agg.alipayFen + agg.storedFen + agg.debtFen;
  function share(fen) {
    if (payTotal <= 0) return 0;
    return Math.round((fen / payTotal) * 10000) / 100;
  }
  return {
    store_id: store.id,
    store_name: store.name,
    date_from: range.from,
    date_to: range.to,
    order_count: agg.orderCount,
    void_count: agg.voidCount,
    receivable_fen: agg.receivableFen,
    receivable: fenToYuan(agg.receivableFen),
    avg_ticket_fen: avgFen,
    avg_ticket: fenToYuan(avgFen),
    refund_fen: agg.refundFen,
    refund: fenToYuan(agg.refundFen),
    cash_fen: agg.cashFen,
    cash: fenToYuan(agg.cashFen),
    wechat_fen: agg.wechatFen,
    wechat: fenToYuan(agg.wechatFen),
    alipay_fen: agg.alipayFen,
    alipay: fenToYuan(agg.alipayFen),
    stored_fen: agg.storedFen,
    stored: fenToYuan(agg.storedFen),
    debt_fen: agg.debtFen,
    debt: fenToYuan(agg.debtFen),
    payments: [
      { method: 'CASH', amount_fen: agg.cashFen, amount: fenToYuan(agg.cashFen), ratio: share(agg.cashFen) },
      { method: 'WECHAT', amount_fen: agg.wechatFen, amount: fenToYuan(agg.wechatFen), ratio: share(agg.wechatFen) },
      { method: 'ALIPAY', amount_fen: agg.alipayFen, amount: fenToYuan(agg.alipayFen), ratio: share(agg.alipayFen) },
      { method: 'STORED', amount_fen: agg.storedFen, amount: fenToYuan(agg.storedFen), ratio: share(agg.storedFen) },
      { method: 'DEBT', amount_fen: agg.debtFen, amount: fenToYuan(agg.debtFen), ratio: share(agg.debtFen) }
    ]
  };
}

async function aggregateStoreRange(store, range, pool) {
  const total = emptyAgg();
  for (const day of eachDate(range.from, range.to)) {
    addAgg(total, await aggregateDay(store, day, pool));
  }
  return total;
}

async function dailyReport(query, actor, pool) {
  assertReportRole(actor);
  const range = parseRange(query);
  let storeId = query.store_id ? Number(query.store_id) : null;
  if (actor.role === 'MANAGER') {
    if (storeId && Number(storeId) !== Number(actor.store_id)) {
      throw appError('FORBIDDEN');
    }
    storeId = Number(actor.store_id);
  }
  if (!storeId) {
    throw appError('VALIDATION', '参数校验失败', [
      { field: 'store_id', message: '请指定门店' }
    ]);
  }
  if (STORE_BOUND_ROLES.has(actor.role) && Number(actor.store_id) !== Number(storeId)) {
    throw appError('FORBIDDEN');
  }
  const store = await storesRepo.findById(storeId, pool);
  if (!store) throw appError('NOT_FOUND', '门店不存在');
  const agg = await aggregateStoreRange(store, range, pool);
  return toReport(store, range, agg);
}

async function storesReport(query, actor, pool) {
  if (!['OWNER', 'MEMBER_OWNER'].includes(actor.role)) {
    throw appError('FORBIDDEN');
  }
  const range = parseRange(query);
  const stores = await settlementsRepo.listActiveStores(pool);
  const items = [];
  const total = emptyAgg();
  for (const store of stores) {
    const agg = await aggregateStoreRange(store, range, pool);
    addAgg(total, agg);
    items.push(toReport(store, range, agg));
  }
  items.sort((a, b) => b.receivable_fen - a.receivable_fen || a.store_id - b.store_id);
  const avgFen = total.orderCount > 0 ? Math.round(total.receivableFen / total.orderCount) : 0;
  return {
    date_from: range.from,
    date_to: range.to,
    items,
    total: {
      order_count: total.orderCount,
      receivable_fen: total.receivableFen,
      receivable: fenToYuan(total.receivableFen),
      avg_ticket_fen: avgFen,
      avg_ticket: fenToYuan(avgFen),
      cash_fen: total.cashFen,
      wechat_fen: total.wechatFen,
      alipay_fen: total.alipayFen,
      stored_fen: total.storedFen,
      debt_fen: total.debtFen
    }
  };
}

module.exports = {
  dailyReport,
  storesReport
};
