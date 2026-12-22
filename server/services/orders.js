const { withTransaction } = require('../db/pool');
const ordersRepo = require('../repositories/orders');
const { appError } = require('../utils/errors');
const { writeLog } = require('./operation-log');
const { fenToYuan } = require('../utils/money');
const { storeLocalDate } = require('../utils/store-date');
const { assertOpenShift } = require('./shift-guard');
const { assertItemOrderable } = require('./menu-visibility');
const { executePrint } = require('./printer');
const { STORE_BOUND_ROLES } = require('../middleware/rbac');
const paymentsRepo = require('../repositories/payments');
const { toPublicPayment } = require('./payments');
const { recomputeUnpaidOrder } = require('./checkout');

const MONEY_ORDER_FIELDS = [
  'gross', 'gross_fen', 'discount_type', 'discount', 'discount_fen',
  'rounding', 'rounding_fen', 'receivable', 'receivable_fen',
  'paid', 'paid_fen', 'debt', 'debt_fen'
];
const MONEY_LINE_FIELDS = ['unit_price', 'unit_price_fen', 'line_amount', 'line_amount_fen'];

function rejectClientOwnedFields(input, fields) {
  for (const field of fields) {
    if (Object.prototype.hasOwnProperty.call(input, field)) {
      throw appError('VALIDATION', '参数校验失败', [
        { field, message: `${field} 由服务端计算，客户端不得指定` }
      ]);
    }
  }
}

function assertStoreWriter(actor, roles) {
  if (!roles.includes(actor.role)) {
    throw appError('FORBIDDEN');
  }
  if (STORE_BOUND_ROLES.has(actor.role) && !actor.store_id) {
    throw appError('FORBIDDEN');
  }
}

function assertOrderStore(order, actor) {
  if (actor.role === 'OWNER') return;
  if (!STORE_BOUND_ROLES.has(actor.role) || Number(order.store_id) !== Number(actor.store_id)) {
    throw appError('FORBIDDEN');
  }
}

function toPublicLine(row, hideMoney) {
  const data = {
    id: row.id,
    order_id: row.order_id,
    item_id: row.item_id,
    item_name_snapshot: row.item_name_snapshot,
    quantity: row.quantity,
    cooking_note: row.cooking_note,
    avoid_note: row.avoid_note,
    status: row.status,
    returned_quantity: row.returned_quantity,
    returned_reason: row.returned_reason,
    returned_by: row.returned_by,
    returned_at: row.returned_at,
    kitchen_printed: row.kitchen_printed,
    served: row.served,
    created_by: row.created_by,
    created_at: row.created_at
  };
  if (!hideMoney) {
    data.unit_price_fen = Number(row.unit_price_fen);
    data.unit_price = fenToYuan(row.unit_price_fen);
    data.line_amount_fen = Number(row.line_amount_fen);
    data.line_amount = fenToYuan(row.line_amount_fen);
  }
  return data;
}

function toPublicOrder(row, lines, actor) {
  const hideMoney = actor.role === 'WAITER';
  const data = {
    id: row.id,
    order_no: row.order_no,
    store_id: row.store_id,
    table_id: row.table_id,
    table_no: row.table_no || null,
    member_id: row.member_id,
    shift_id: row.shift_id,
    status: row.status,
    guest_count: row.guest_count,
    opened_by: row.opened_by,
    settled_by: row.settled_by,
    settled_at: row.settled_at,
    voided_by: row.voided_by,
    voided_at: row.voided_at,
    void_reason: row.void_reason,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
  if (!hideMoney) {
    data.gross_fen = Number(row.gross_fen);
    data.gross = fenToYuan(row.gross_fen);
    data.discount_type = row.discount_type;
    data.discount_fen = Number(row.discount_fen);
    data.discount = fenToYuan(row.discount_fen);
    data.rounding_fen = Number(row.rounding_fen);
    data.rounding = fenToYuan(row.rounding_fen);
    data.receivable_fen = Number(row.receivable_fen);
    data.receivable = fenToYuan(row.receivable_fen);
    data.paid_fen = Number(row.paid_fen);
    data.paid = fenToYuan(row.paid_fen);
    data.debt_fen = Number(row.debt_fen);
    data.debt = fenToYuan(row.debt_fen);
  }
  if (lines) {
    data.lines = lines.map((line) => toPublicLine(line, hideMoney));
  }
  return data;
}

function formatOrderNo(ymd, seq) {
  return `ORD-${ymd}-${String(seq).padStart(4, '0')}`;
}

function validateNote(value, field) {
  if (value == null || value === '') return null;
  const text = String(value);
  if (text.length > 100) {
    throw appError('VALIDATION', '备注不能超过 100 字', [
      { field, message: '备注不能超过 100 字' }
    ]);
  }
  return text;
}

function validateQuantity(value) {
  const quantity = Number(value);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
    throw appError('VALIDATION', '数量需在 1-99 之间', [
      { field: 'quantity', message: '数量需在 1-99 之间' }
    ]);
  }
  return quantity;
}

async function explainOpenFailure(tableId, actor, pool) {
  const table = await ordersRepo.findTable(tableId, pool);
  if (!table) {
    throw appError('NOT_FOUND');
  }
  if (Number(table.store_id) !== Number(actor.store_id)) {
    throw appError('FORBIDDEN');
  }
  if (table.current_order_id || table.status === 'ORDERED') {
    throw appError('TABLE_HAS_OPEN_ORDER');
  }
  throw appError('TABLE_NOT_SEATED');
}

async function openOrder(input, actor, ip, pool, idempotencyKey) {
  assertStoreWriter(actor, ['MANAGER', 'CASHIER']);
  rejectClientOwnedFields(input, ['order_no', 'shift_id']);
  const tableId = Number(input.table_id);
  if (!Number.isInteger(tableId) || tableId <= 0) {
    throw appError('VALIDATION', '参数校验失败', [
      { field: 'table_id', message: '请指定桌台' }
    ]);
  }

  if (idempotencyKey) {
    const existing = await ordersRepo.findByIdempotencyKey(idempotencyKey, pool);
    if (existing) {
      return toPublicOrder(existing, null, actor);
    }
  }

  try {
    return await withTransaction(async (client) => {
      if (idempotencyKey) {
        const existing = await ordersRepo.findByIdempotencyKey(idempotencyKey, client);
        if (existing) {
          return toPublicOrder(existing, null, actor);
        }
      }
      const shift = await assertOpenShift(actor.store_id, client);
      const table = await ordersRepo.markTableOrdered(tableId, actor.store_id, client);
      if (!table) {
        return null;
      }
      const guestCount = input.guest_count == null ? table.guest_count : Number(input.guest_count);
      const ymd = storeLocalDate().replace(/-/g, '');
      let created = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const seq = await ordersRepo.nextOrderSeq(actor.store_id, ymd, client);
        const orderNo = formatOrderNo(ymd, seq + attempt);
        await client.query('SAVEPOINT order_insert');
        try {
          created = await ordersRepo.insertOrder({
            orderNo,
            storeId: actor.store_id,
            tableId,
            shiftId: shift.id,
            guestCount,
            openedBy: actor.id,
            idempotencyKey: idempotencyKey || null
          }, client);
          await client.query('RELEASE SAVEPOINT order_insert');
          break;
        } catch (err) {
          await client.query('ROLLBACK TO SAVEPOINT order_insert');
          if (err && err.code === '23505' && String(err.constraint || '').includes('order_no')) {
            continue;
          }
          throw err;
        }
      }
      if (!created) {
        throw appError('INTERNAL');
      }
      await ordersRepo.bindTableOrder(tableId, created.id, client);
      created.table_no = table.table_no;
      await writeLog({
        userId: actor.id,
        storeId: actor.store_id,
        action: 'ORDER_OPEN',
        targetType: 'ORDER',
        targetId: created.id,
        detail: { order_no: created.order_no, table_id: tableId, table_no: table.table_no },
        ip
      }, client);
      return toPublicOrder(created, null, actor);
    }, pool);
  } catch (err) {
    if (err && err.code === '23505') {
      if (idempotencyKey) {
        const existing = await ordersRepo.findByIdempotencyKey(idempotencyKey, pool);
        if (existing) {
          return toPublicOrder(existing, null, actor);
        }
      }
      throw appError('TABLE_HAS_OPEN_ORDER');
    }
    throw err;
  }
}

async function finishOpen(result, tableId, actor, pool) {
  if (result) return result;
  await explainOpenFailure(tableId, actor, pool);
}

async function addLine(orderId, input, actor, ip, pool) {
  assertStoreWriter(actor, ['MANAGER', 'CASHIER']);
  rejectClientOwnedFields(input, ['unit_price', 'unit_price_fen', 'line_amount', 'line_amount_fen', 'item_name_snapshot']);
  const quantity = validateQuantity(input.quantity);
  const cookingNote = validateNote(input.cooking_note, 'cooking_note');
  const avoidNote = validateNote(input.avoid_note, 'avoid_note');
  const itemId = Number(input.item_id);
  if (!Number.isInteger(itemId) || itemId <= 0) {
    throw appError('VALIDATION');
  }

  return withTransaction(async (client) => {
    const order = await ordersRepo.lockById(orderId, client);
    if (!order) {
      throw appError('NOT_FOUND', '订单不存在');
    }
    assertOrderStore(order, actor);
    if (order.status !== 'OPEN') {
      throw appError('ORDER_NOT_OPEN', order.status === 'SETTLED' ? '订单已结账或已作废，不可下单' : '订单已结账或已作废，不可下单');
    }
    if (Number(order.paid_fen) > 0) {
      throw appError('ORDER_NOT_OPEN', '订单已开始收款，不可再加菜');
    }
    const { item } = await assertItemOrderable(order.store_id, itemId, client);
    const unitPriceFen = Number(item.price_fen);
    const lineAmountFen = unitPriceFen * quantity;
    const line = await ordersRepo.insertLine({
      orderId,
      itemId,
      itemName: item.name,
      unitPriceFen,
      quantity,
      lineAmountFen,
      cookingNote,
      avoidNote,
      createdBy: actor.id
    }, client);
    const updated = await ordersRepo.addGross(orderId, lineAmountFen, client);
    if (!updated) {
      throw appError('ORDER_NOT_OPEN');
    }
    await recomputeUnpaidOrder(orderId, client);
    await writeLog({
      userId: actor.id,
      storeId: order.store_id,
      action: 'ORDER_LINE_ADD',
      targetType: 'ORDER_LINE',
      targetId: line.id,
      detail: {
        order_id: orderId,
        item_id: itemId,
        quantity,
        cooking_note: cookingNote,
        avoid_note: avoidNote
      },
      ip
    }, client);
    return toPublicLine(line, false);
  }, pool);
}

async function returnLine(orderId, lineId, input, actor, ip, pool) {
  assertStoreWriter(actor, ['MANAGER', 'CASHIER']);
  const quantity = Number(input.returned_quantity);
  if (!Number.isInteger(quantity) || quantity <= 0) {
    throw appError('VALIDATION', '退回数量须为正整数', [
      { field: 'returned_quantity', message: '退回数量须为正整数' }
    ]);
  }
  const reason = input.returned_reason == null ? '' : String(input.returned_reason).trim();
  if (!reason || reason.length > 100) {
    throw appError('VALIDATION', '请填写退菜原因', [
      { field: 'returned_reason', message: '请填写退菜原因' }
    ]);
  }

  return withTransaction(async (client) => {
    const order = await ordersRepo.lockById(orderId, client);
    if (!order) {
      throw appError('NOT_FOUND', '订单不存在');
    }
    assertOrderStore(order, actor);
    if (order.status !== 'OPEN') {
      throw appError('ORDER_NOT_OPEN', '订单已结账，退菜需走退单审批');
    }
    if (Number(order.paid_fen) > 0) {
      throw appError('ORDER_NOT_OPEN', '订单已开始收款，退菜需走退单审批');
    }
    const line = await ordersRepo.lockLine(lineId, client);
    if (!line || Number(line.order_id) !== Number(orderId)) {
      throw appError('NOT_FOUND');
    }
    if (line.status === 'RETURNED' || Number(line.returned_quantity) >= Number(line.quantity)) {
      throw appError('LINE_FULLY_RETURNED', '该菜品已全部退回');
    }
    const remain = Number(line.quantity) - Number(line.returned_quantity);
    if (quantity > remain) {
      throw appError('RETURN_QTY_EXCEEDED');
    }
    const updatedLine = await ordersRepo.applyReturn(lineId, {
      quantity,
      reason,
      userId: actor.id
    }, client);
    const amountFen = Number(line.unit_price_fen) * quantity;
    const updatedOrder = await ordersRepo.subtractGross(orderId, amountFen, client);
    if (!updatedOrder) {
      throw appError('ORDER_NOT_OPEN', '订单已结账，退菜需走退单审批');
    }
    await recomputeUnpaidOrder(orderId, client);
    await writeLog({
      userId: actor.id,
      storeId: order.store_id,
      action: 'ORDER_LINE_RETURN',
      targetType: 'ORDER_LINE',
      targetId: lineId,
      detail: { order_id: orderId, returned_quantity: quantity, returned_reason: reason },
      ip
    }, client);
    return toPublicLine(updatedLine, false);
  }, pool);
}

async function listOrders(query, pagination, actor, pool) {
  if (!['OWNER', 'MANAGER', 'CASHIER', 'WAITER'].includes(actor.role)) {
    throw appError('FORBIDDEN');
  }
  let storeId = null;
  if (actor.role === 'OWNER') {
    if (query.store_id != null && query.store_id !== '') {
      storeId = Number(query.store_id);
    }
  } else {
    storeId = Number(actor.store_id);
    if (query.store_id != null && query.store_id !== '' && Number(query.store_id) !== storeId) {
      throw appError('FORBIDDEN');
    }
  }
  const status = query.status || null;
  if (status && !['OPEN', 'SETTLED', 'VOIDED'].includes(status)) {
    throw appError('VALIDATION');
  }
  const result = await ordersRepo.listOrders({
    storeId,
    status,
    orderNo: query.order_no || null,
    page: pagination.page,
    pageSize: pagination.pageSize
  }, pool);
  return {
    total: result.total,
    page: pagination.page,
    pageSize: pagination.pageSize,
    items: result.items.map((row) => toPublicOrder(row, null, actor))
  };
}

async function cancelEmptyOrder(orderId, actor, ip, pool) {
  assertStoreWriter(actor, ['MANAGER', 'CASHIER']);
  return withTransaction(async (client) => {
    const order = await ordersRepo.lockById(orderId, client);
    if (!order) {
      throw appError('NOT_FOUND', '订单不存在');
    }
    assertOrderStore(order, actor);
    if (order.status !== 'OPEN') {
      throw appError('ORDER_NOT_OPEN', '订单已结账或已作废');
    }
    if (Number(order.paid_fen) > 0) {
      throw appError('ORDER_STATUS', '订单已开始收款，不可取消空单');
    }
    const lines = await ordersRepo.listLines(orderId, client);
    if (lines.length) {
      throw appError('ORDER_STATUS', '订单已有菜品，不可取消空单');
    }
    const cancelled = await ordersRepo.markEmptyCancelled(orderId, actor.id, '空单取消', client);
    if (!cancelled) {
      throw appError('ORDER_NOT_OPEN', '订单已结账或已作废');
    }
    if (order.table_id) {
      await ordersRepo.releaseTable(order.table_id, client);
    }
    await writeLog({
      userId: actor.id,
      storeId: order.store_id,
      action: 'ORDER_CANCEL',
      targetType: 'ORDER',
      targetId: orderId,
      detail: { order_no: order.order_no, table_id: order.table_id, reason: '空单取消' },
      ip
    }, client);
    cancelled.table_no = order.table_no || null;
    return toPublicOrder(cancelled, [], actor);
  }, pool);
}

async function getOrder(id, actor, pool) {
  if (!['OWNER', 'MANAGER', 'CASHIER', 'WAITER'].includes(actor.role)) {
    throw appError('FORBIDDEN');
  }
  const order = await ordersRepo.findById(id, pool);
  if (!order) {
    throw appError('NOT_FOUND', '订单不存在');
  }
  assertOrderStore(order, actor);
  const lines = await ordersRepo.listLines(id, pool);
  const data = toPublicOrder(order, lines, actor);
  if (actor.role !== 'WAITER') {
    const payments = await paymentsRepo.listByOrder(id, pool);
    data.payments = payments.map(toPublicPayment);
  }
  return data;
}

async function printKitchen(orderId, actor, ip, pool) {
  assertStoreWriter(actor, ['MANAGER', 'CASHIER']);
  const prepared = await withTransaction(async (client) => {
    const order = await ordersRepo.lockById(orderId, client);
    if (!order) {
      throw appError('NOT_FOUND', '订单不存在');
    }
    assertOrderStore(order, actor);
    const table = order.table_id ? await ordersRepo.findTable(order.table_id, client) : null;
    const lines = await ordersRepo.listUnprintedLines(orderId, client);
    if (!lines.length) {
      throw appError('VALIDATION', '没有需要打印的菜品');
    }
    const payload = {
      table_no: table ? table.table_no : null,
      order_no: order.order_no,
      lines: lines.map((line) => ({
        line_id: line.id,
        item_name: line.item_name_snapshot,
        quantity: Number(line.quantity) - Number(line.returned_quantity),
        cooking_note: line.cooking_note,
        avoid_note: line.avoid_note
      }))
    };
    const job = await ordersRepo.insertPrintJob({
      storeId: order.store_id,
      orderId,
      payloadJson: JSON.stringify(payload),
      requestedBy: actor.id
    }, client);
    const lineIds = lines.map((line) => line.id);
    await ordersRepo.markLinesPrinted(lineIds, true, client);
    await writeLog({
      userId: actor.id,
      storeId: order.store_id,
      action: 'ORDER_PRINT_KITCHEN',
      targetType: 'PRINT_JOB',
      targetId: job.id,
      detail: { order_id: orderId, line_ids: lineIds },
      ip
    }, client);
    return { job, payload, lineIds, storeId: order.store_id };
  }, pool);

  try {
    await executePrint(prepared.job);
    const done = await ordersRepo.markPrintJobDone(prepared.job.id, pool);
    return {
      id: done.id,
      status: done.status,
      payload: prepared.payload
    };
  } catch (_err) {
    await withTransaction(async (client) => {
      await ordersRepo.markLinesPrinted(prepared.lineIds, false, client);
      await ordersRepo.markPrintJobFailed(prepared.job.id, '打印失败', client);
    }, pool);
    throw appError('PRINT_FAILED');
  }
}

async function markServed(orderId, lineId, actor, ip, pool) {
  assertStoreWriter(actor, ['MANAGER', 'CASHIER', 'WAITER']);
  return withTransaction(async (client) => {
    const order = await ordersRepo.lockById(orderId, client);
    if (!order) {
      throw appError('NOT_FOUND', '订单不存在');
    }
    assertOrderStore(order, actor);
    const line = await ordersRepo.lockLine(lineId, client);
    if (!line || Number(line.order_id) !== Number(orderId)) {
      throw appError('NOT_FOUND');
    }
    if (line.status === 'RETURNED') {
      throw appError('LINE_FULLY_RETURNED', '该菜品已退回');
    }
    if (line.kitchen_printed !== true) {
      throw appError('LINE_NOT_PRINTED');
    }
    if (line.served === true) {
      return toPublicLine(line, actor.role === 'WAITER');
    }
    const updated = await ordersRepo.markServed(lineId, client);
    await writeLog({
      userId: actor.id,
      storeId: order.store_id,
      action: 'ORDER_LINE_SERVED',
      targetType: 'ORDER_LINE',
      targetId: lineId,
      detail: { order_id: orderId },
      ip
    }, client);
    return toPublicLine(updated || line, actor.role === 'WAITER');
  }, pool);
}

module.exports = {
  openOrder,
  finishOpen,
  addLine,
  returnLine,
  listOrders,
  getOrder,
  printKitchen,
  markServed,
  cancelEmptyOrder,
  MONEY_ORDER_FIELDS,
  MONEY_LINE_FIELDS
};
