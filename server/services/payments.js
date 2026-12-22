const { withTransaction } = require('../db/pool');
const ordersRepo = require('../repositories/orders');
const paymentsRepo = require('../repositories/payments');
const { getChannel } = require('./payment-channels');
const { applyDiscountToOrder } = require('./checkout');
const { writeLog } = require('./operation-log');
const { appError } = require('../utils/errors');
const { yuanToFen, yuanToFenAllowZero, fenToYuan } = require('../utils/money');
const { STORE_BOUND_ROLES } = require('../middleware/rbac');

function assertPayRole(actor) {
  if (!['MANAGER', 'CASHIER'].includes(actor.role)) {
    throw appError('FORBIDDEN');
  }
}

function assertReadRole(actor) {
  if (!['OWNER', 'MANAGER', 'CASHIER'].includes(actor.role)) {
    throw appError('FORBIDDEN');
  }
}

function assertOrderStore(order, actor) {
  if (actor.role === 'OWNER') return;
  if (!STORE_BOUND_ROLES.has(actor.role) || Number(order.store_id) !== Number(actor.store_id)) {
    throw appError('FORBIDDEN');
  }
}

function toPublicPayment(row) {
  return {
    id: row.id,
    order_id: row.order_id,
    method: row.method,
    amount_fen: Number(row.amount_fen),
    amount: fenToYuan(row.amount_fen),
    tendered_fen: row.tendered_fen == null ? null : Number(row.tendered_fen),
    tendered: row.tendered_fen == null ? null : fenToYuan(row.tendered_fen),
    change_fen: row.change_fen == null ? null : Number(row.change_fen),
    change: row.change_fen == null ? null : fenToYuan(row.change_fen),
    channel_ref: row.channel_ref,
    status: row.status,
    refunded_fen: row.refunded_fen == null ? 0 : Number(row.refunded_fen),
    refund_note: row.refund_note || null,
    created_by: row.created_by,
    created_at: row.created_at
  };
}

async function createPayment(orderId, input, actor, ip, pool, idempotencyKey) {
  assertPayRole(actor);
  const amountFen = yuanToFen(input.amount);
  if (idempotencyKey) {
    const existing = await paymentsRepo.findByIdempotencyKey(idempotencyKey, pool);
    if (existing) {
      if (
        Number(existing.order_id) !== Number(orderId)
        || existing.method !== input.method
        || Number(existing.amount_fen) !== amountFen
      ) {
        throw appError('IDEMPOTENCY_CONFLICT');
      }
      return toPublicPayment(existing);
    }
  }

  const channel = getChannel(input.method);
  const tenderedFen = input.tendered == null || input.tendered === ''
    ? null
    : yuanToFenAllowZero(input.tendered, 'tendered', '实收金额不足');

  try {
    return await withTransaction(async (client) => {
      let order = await ordersRepo.lockById(orderId, client);
      if (!order) throw appError('NOT_FOUND', '订单不存在');
      assertOrderStore(order, actor);
      if (order.status !== 'OPEN') throw appError('ORDER_NOT_OPEN', '订单已结账');

      if (Number(order.paid_fen) === 0) {
        order = await applyDiscountToOrder(order, client, { keepRounding: true });
      }

      const remain = Number(order.receivable_fen) - Number(order.paid_fen);
      if (amountFen > remain) {
        throw appError('PAY_OVER_RECEIVABLE');
      }

      const charged = await channel.charge({
        order,
        amountFen,
        tenderedFen,
        channelRef: input.channel_ref,
        actor,
        client
      });

      const payment = await paymentsRepo.insertPayment({
        orderId,
        storeId: order.store_id,
        shiftId: order.shift_id,
        method: channel.method,
        amountFen,
        tenderedFen: charged.tenderedFen,
        changeFen: charged.changeFen,
        channelRef: charged.channelRef,
        idempotencyKey: idempotencyKey || null,
        createdBy: actor.id
      }, client);

      const updated = await paymentsRepo.addPaid(orderId, amountFen, client);
      if (!updated) {
        throw appError('PAY_OVER_RECEIVABLE');
      }

      await writeLog({
        userId: actor.id,
        storeId: order.store_id,
        action: 'ORDER_PAY',
        targetType: 'PAYMENT',
        targetId: payment.id,
        detail: { order_id: orderId, method: channel.method, amount_fen: amountFen },
        ip
      }, client);

      return toPublicPayment(payment);
    }, pool);
  } catch (err) {
    if (err && err.code === '23505' && idempotencyKey) {
      const existing = await paymentsRepo.findByIdempotencyKey(idempotencyKey, pool);
      if (existing) return toPublicPayment(existing);
    }
    throw err;
  }
}

async function listPayments(orderId, actor, pool) {
  assertReadRole(actor);
  const order = await ordersRepo.findById(orderId, pool);
  if (!order) throw appError('NOT_FOUND', '订单不存在');
  assertOrderStore(order, actor);
  const items = await paymentsRepo.listByOrder(orderId, pool);
  return {
    order_id: orderId,
    paid_fen: Number(order.paid_fen),
    paid: fenToYuan(order.paid_fen),
    items: items.map(toPublicPayment)
  };
}

module.exports = {
  createPayment,
  listPayments,
  toPublicPayment
};
