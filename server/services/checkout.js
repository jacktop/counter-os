const { withTransaction } = require('../db/pool');
const ordersRepo = require('../repositories/orders');
const rulesRepo = require('../repositories/discount-rules');
const membersRepo = require('../repositories/members');
const { chooseDiscount } = require('./discount');
const { computeRounding, receivableWithoutRounding } = require('./rounding');
const { accrueOrderPoints } = require('./points');
const { executePrint } = require('./printer');
const { buildReceiptSnapshot } = require('./receipt');
const printJobsRepo = require('../repositories/print-jobs');
const { writeLog } = require('./operation-log');
const { appError } = require('../utils/errors');
const { fenToYuan } = require('../utils/money');
const { STORE_BOUND_ROLES } = require('../middleware/rbac');

function assertCheckoutRole(actor) {
  if (!['MANAGER', 'CASHIER'].includes(actor.role)) {
    throw appError('FORBIDDEN');
  }
}

function assertOrderStore(order, actor) {
  if (!STORE_BOUND_ROLES.has(actor.role) || Number(order.store_id) !== Number(actor.store_id)) {
    throw appError('FORBIDDEN');
  }
}

function toAmountView(order, extra) {
  const view = {
    id: order.id,
    order_no: order.order_no,
    status: order.status,
    member_id: order.member_id,
    gross_fen: Number(order.gross_fen),
    gross: fenToYuan(order.gross_fen),
    discount_type: order.discount_type,
    discount_fen: Number(order.discount_fen),
    discount: fenToYuan(order.discount_fen),
    rounding_fen: Number(order.rounding_fen),
    rounding: fenToYuan(order.rounding_fen),
    receivable_fen: Number(order.receivable_fen),
    receivable: fenToYuan(order.receivable_fen),
    paid_fen: Number(order.paid_fen),
    paid: fenToYuan(order.paid_fen),
    settled_by: order.settled_by,
    settled_at: order.settled_at
  };
  if (extra && extra.kitchen_unprinted) {
    view.kitchen_unprinted = true;
    view.warning_code = 40928;
    view.warning = '有菜品尚未下发后厨';
  }
  return view;
}

async function kitchenWarning(orderId, db) {
  const lines = await ordersRepo.listUnprintedLines(orderId, db);
  return lines.length > 0;
}

async function loadMemberRate(memberId, db) {
  if (!memberId) return null;
  const member = await membersRepo.findMemberById(memberId, db);
  if (!member) return null;
  return { id: member.id, discount_rate_bp: Number(member.discount_rate_bp), status: member.status };
}

async function applyDiscountToOrder(order, client, { keepRounding } = { keepRounding: true }) {
  if (Number(order.gross_fen) === 0) {
    return ordersRepo.persistAmounts(order.id, {
      discountType: 'NONE',
      discountFen: 0,
      roundingFen: 0,
      receivableFen: 0
    }, client);
  }
  const member = await loadMemberRate(order.member_id, client);
  const rules = await rulesRepo.listActiveRules(client);
  const chosen = chooseDiscount({
    grossFen: Number(order.gross_fen),
    member,
    rules
  });
  const base = receivableWithoutRounding(order.gross_fen, chosen.discount_fen);
  let roundingFen = 0;
  let receivableFen = base;
  if (keepRounding && Number(order.rounding_fen) > 0) {
    const rounded = computeRounding(base);
    roundingFen = rounded.rounding_fen;
    receivableFen = rounded.receivable_fen;
  }
  return ordersRepo.persistAmounts(order.id, {
    discountType: chosen.discount_type,
    discountFen: chosen.discount_fen,
    roundingFen,
    receivableFen
  }, client);
}

async function applyDiscount(orderId, actor, pool) {
  assertCheckoutRole(actor);
  return withTransaction(async (client) => {
    const order = await ordersRepo.lockById(orderId, client);
    if (!order) throw appError('NOT_FOUND', '订单不存在');
    assertOrderStore(order, actor);
    if (order.status !== 'OPEN') throw appError('ORDER_NOT_OPEN', '订单已结账');
    if (Number(order.paid_fen) > 0) {
      return toAmountView(order);
    }
    const updated = await applyDiscountToOrder(order, client, { keepRounding: true });
    return toAmountView(updated);
  }, pool);
}

async function applyRounding(orderId, actor, pool) {
  assertCheckoutRole(actor);
  return withTransaction(async (client) => {
    let order = await ordersRepo.lockById(orderId, client);
    if (!order) throw appError('NOT_FOUND', '订单不存在');
    assertOrderStore(order, actor);
    if (order.status !== 'OPEN') throw appError('ORDER_NOT_OPEN', '订单已结账');
    if (Number(order.paid_fen) > 0) {
      throw appError('VALIDATION', '已有收款，不可再抹零');
    }
    order = await applyDiscountToOrder(order, client, { keepRounding: false });
    const base = receivableWithoutRounding(order.gross_fen, order.discount_fen);
    const rounded = computeRounding(base);
    const updated = await ordersRepo.persistAmounts(order.id, {
      discountType: order.discount_type,
      discountFen: Number(order.discount_fen),
      roundingFen: rounded.rounding_fen,
      receivableFen: rounded.receivable_fen
    }, client);
    return toAmountView(updated);
  }, pool);
}

async function settleOrder(orderId, actor, ip, pool, idempotencyKey) {
  assertCheckoutRole(actor);

  if (idempotencyKey) {
    const existing = await ordersRepo.findBySettleKey(idempotencyKey, pool);
    if (existing) {
      if (Number(existing.id) !== Number(orderId)) {
        throw appError('IDEMPOTENCY_CONFLICT');
      }
      const warn = await kitchenWarning(orderId, pool);
      return toAmountView(existing, { kitchen_unprinted: warn });
    }
  }

  const prepared = await withTransaction(async (client) => {
    let order = await ordersRepo.lockById(orderId, client);
    if (!order) throw appError('NOT_FOUND', '订单不存在');
    assertOrderStore(order, actor);

    if (order.status === 'SETTLED') {
      if (idempotencyKey && order.settle_idempotency_key === idempotencyKey) {
        const warn = await kitchenWarning(orderId, client);
        return { already: true, order, job: null, kitchen_unprinted: warn };
      }
      throw appError('ORDER_NOT_OPEN', '订单已结账');
    }
    if (order.status !== 'OPEN') {
      throw appError('ORDER_NOT_OPEN', '订单已结账');
    }

    const lines = await ordersRepo.listLines(orderId, client);
    if (!lines.length) {
      throw appError('ORDER_STATUS', '订单没有菜品，不可结账');
    }

    if (Number(order.paid_fen) === 0) {
      order = await applyDiscountToOrder(order, client, { keepRounding: true });
    }

    if (Number(order.paid_fen) !== Number(order.receivable_fen)) {
      const owedFen = Number(order.receivable_fen) - Number(order.paid_fen);
      const err = appError('ORDER_UNPAID');
      err.data = { owed_fen: owedFen, owed: fenToYuan(owedFen) };
      throw err;
    }

    const closed = await ordersRepo.markSettled(orderId, actor.id, idempotencyKey || null, client);
    if (!closed) {
      throw appError('ORDER_NOT_OPEN', '订单已结账');
    }

    if (order.table_id) {
      await ordersRepo.releaseTable(order.table_id, client);
    }

    const settledOrder = await ordersRepo.lockById(orderId, client);
    const snapshot = await buildReceiptSnapshot(settledOrder, client);
    const job = await ordersRepo.insertPrintJob({
      storeId: order.store_id,
      orderId,
      jobType: 'RECEIPT',
      payloadJson: JSON.stringify(snapshot),
      requestedBy: actor.id
    }, client);

    const paidFen = Number(order.paid_fen);
    const kitchenUnprinted = await kitchenWarning(orderId, client);
    await accrueOrderPoints({
      memberId: order.member_id,
      orderId,
      paidFen,
      operatorId: actor.id
    }, client);

    await writeLog({
      userId: actor.id,
      storeId: order.store_id,
      action: 'ORDER_SETTLE',
      targetType: 'ORDER',
      targetId: orderId,
      detail: { order_no: order.order_no, paid_fen: paidFen },
      ip
    }, client);

    return { already: false, order: closed, job, kitchen_unprinted: kitchenUnprinted };
  }, pool);

  if (prepared.job) {
    try {
      await executePrint(prepared.job);
      await ordersRepo.markPrintJobDone(prepared.job.id, pool);
    } catch (_err) {
      await ordersRepo.markPrintJobFailed(prepared.job.id, '打印失败', pool);
    }
  }

  const fresh = await ordersRepo.findById(orderId, pool);
  const view = toAmountView(fresh, { kitchen_unprinted: prepared.kitchen_unprinted });
  const receipt = await printJobsRepo.findReceiptByOrder(orderId, pool);
  if (receipt) {
    view.print_job_id = receipt.id;
    view.print_status = receipt.status;
  }
  return view;
}

async function recomputeUnpaidOrder(orderId, client) {
  const order = await ordersRepo.lockById(orderId, client);
  if (!order || order.status !== 'OPEN' || Number(order.paid_fen) > 0) {
    return order;
  }
  return applyDiscountToOrder(order, client, { keepRounding: false });
}

module.exports = {
  applyDiscount,
  applyRounding,
  settleOrder,
  applyDiscountToOrder,
  recomputeUnpaidOrder,
  toAmountView
};
