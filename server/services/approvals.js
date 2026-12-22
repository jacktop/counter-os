const { withTransaction } = require('../db/pool');
const approvalsRepo = require('../repositories/approvals');
const ordersRepo = require('../repositories/orders');
const paymentsRepo = require('../repositories/payments');
const membersRepo = require('../repositories/members');
const ledgersRepo = require('../repositories/ledgers');
const configRepo = require('../repositories/system-config');
const { applyDiscountToOrder } = require('./checkout');
const { reverseOrderPoints } = require('./points');
const { writeLog } = require('./operation-log');
const {
  assertCanReview,
  assertCanApply,
  assertCanRead,
  assertCanPending
} = require('./approval-guard');
const { appError } = require('../utils/errors');
const { yuanToFen, fenToYuan } = require('../utils/money');
const { storeLocalDate } = require('../utils/store-date');
const { STORE_BOUND_ROLES } = require('../middleware/rbac');

function parsePayload(row) {
  if (!row || !row.payload_json) return {};
  try {
    return JSON.parse(row.payload_json);
  } catch (_err) {
    return {};
  }
}

function toPublic(row) {
  const payload = parsePayload(row);
  const data = {
    id: row.id,
    approval_no: row.approval_no,
    type: row.type,
    store_id: row.store_id,
    target_id: row.target_id,
    reason: row.reason,
    status: row.status,
    requested_by: row.requested_by,
    requested_by_name: row.requested_by_name || null,
    requested_at: row.requested_at,
    reviewed_by: row.reviewed_by,
    reviewed_by_name: row.reviewed_by_name || null,
    reviewed_at: row.reviewed_at,
    review_comment: row.review_comment
  };
  if (payload.amount_fen != null) {
    data.amount_fen = Number(payload.amount_fen);
    data.amount = fenToYuan(payload.amount_fen);
  }
  if (payload.order_id != null) {
    data.order_id = payload.order_id;
  }
  return data;
}

function validateReason(reason, emptyMessage) {
  const value = String(reason == null ? '' : reason).trim();
  if (value.length < 1 || value.length > 200) {
    throw appError('VALIDATION', emptyMessage || '请填写申请原因', [
      { field: 'reason', message: emptyMessage || '请填写申请原因' }
    ]);
  }
  return value;
}

function assertStore(actor, storeId) {
  if (actor.role === 'OWNER') return;
  if (!STORE_BOUND_ROLES.has(actor.role) || Number(actor.store_id) !== Number(storeId)) {
    throw appError('FORBIDDEN');
  }
}

async function nextApprovalNo(client) {
  const ymd = storeLocalDate().replace(/-/g, '');
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const seq = await approvalsRepo.nextApprovalSeq(ymd, client);
    const approvalNo = `APV-${ymd}-${String(seq + attempt).padStart(4, '0')}`;
    return approvalNo;
  }
  throw appError('INTERNAL');
}

async function insertWithRetry(input, client) {
  const ymd = storeLocalDate().replace(/-/g, '');
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const seq = await approvalsRepo.nextApprovalSeq(ymd, client);
    const approvalNo = `APV-${ymd}-${String(seq).padStart(4, '0')}`;
    try {
      return await approvalsRepo.insertApproval({ ...input, approvalNo }, client);
    } catch (err) {
      lastErr = err;
      if (err && err.code === '23505') {
        if (String(err.constraint || '').includes('uq_approvals_pending')
          || String(err.detail || '').includes('uq_approvals_pending')) {
          throw appError('APPROVAL_PENDING');
        }
        continue;
      }
      throw err;
    }
  }
  throw lastErr || appError('INTERNAL');
}

async function createDebtApproval(input, actor, ip, pool, idempotencyKey) {
  assertCanApply(actor);
  if (input.approval_no) {
    throw appError('VALIDATION');
  }
  const reason = validateReason(input.reason, '请填写挂账原因');
  const amountFen = yuanToFen(input.amount);
  const orderId = Number(input.order_id);
  if (!Number.isInteger(orderId) || orderId <= 0) {
    throw appError('VALIDATION');
  }

  if (idempotencyKey) {
    const existing = await approvalsRepo.findByIdempotencyKey(idempotencyKey, pool);
    if (existing) return toPublic(existing);
  }

  try {
    return await withTransaction(async (client) => {
      const order = await ordersRepo.lockById(orderId, client);
      if (!order) throw appError('NOT_FOUND', '订单不存在');
      assertStore(actor, order.store_id);
      if (order.status !== 'OPEN') throw appError('ORDER_NOT_OPEN', '订单已结账');
      if (!order.member_id) throw appError('STORED_NEED_MEMBER', '挂账需先绑定会员');
      let current = order;
      if (Number(order.paid_fen) === 0) {
        current = await applyDiscountToOrder(order, client, { keepRounding: true });
      }
      const remain = Number(current.receivable_fen) - Number(current.paid_fen);
      if (amountFen > remain) {
        throw appError('PAY_OVER_RECEIVABLE', '挂账金额超过应收');
      }
      const pending = await approvalsRepo.findPending('DEBT', orderId, client);
      if (pending) throw appError('APPROVAL_PENDING');
      const created = await insertWithRetry({
        type: 'DEBT',
        storeId: order.store_id,
        targetId: orderId,
        payloadJson: JSON.stringify({ order_id: orderId, amount_fen: amountFen, member_id: order.member_id }),
        reason,
        requestedBy: actor.id,
        idempotencyKey: idempotencyKey || null
      }, client);
      await writeLog({
        userId: actor.id,
        storeId: order.store_id,
        action: 'APPROVAL_DEBT_APPLY',
        targetType: 'APPROVAL',
        targetId: created.id,
        detail: { order_id: orderId, amount_fen: amountFen },
        ip
      }, client);
      return toPublic(created);
    }, pool);
  } catch (err) {
    if (err && err.code === '23505' && idempotencyKey) {
      const existing = await approvalsRepo.findByIdempotencyKey(idempotencyKey, pool);
      if (existing) return toPublic(existing);
    }
    throw err;
  }
}

async function createOrderApproval(type, input, actor, ip, pool, idempotencyKey) {
  assertCanApply(actor);
  const reason = validateReason(
    input.reason,
    type === 'VOID_ORDER' ? '请填写退单原因' : '请填写重开原因'
  );
  const orderId = Number(input.order_id);
  if (!Number.isInteger(orderId) || orderId <= 0) {
    throw appError('VALIDATION');
  }
  if (idempotencyKey) {
    const existing = await approvalsRepo.findByIdempotencyKey(idempotencyKey, pool);
    if (existing) return toPublic(existing);
  }

  try {
    return await withTransaction(async (client) => {
      const order = await ordersRepo.lockById(orderId, client);
      if (!order) throw appError('NOT_FOUND', '订单不存在');
      assertStore(actor, order.store_id);
      if (order.status !== 'SETTLED') {
        throw appError('ORDER_STATUS', type === 'VOID_ORDER' ? '只有已结账订单可申请退单' : '只有已结账订单可申请重开');
      }
      const pending = await approvalsRepo.findPending(type, orderId, client);
      if (pending) throw appError('APPROVAL_PENDING');
      const created = await insertWithRetry({
        type,
        storeId: order.store_id,
        targetId: orderId,
        payloadJson: JSON.stringify({ order_id: orderId }),
        reason,
        requestedBy: actor.id,
        idempotencyKey: idempotencyKey || null
      }, client);
      await writeLog({
        userId: actor.id,
        storeId: order.store_id,
        action: type === 'VOID_ORDER' ? 'APPROVAL_VOID_APPLY' : 'APPROVAL_REOPEN_APPLY',
        targetType: 'APPROVAL',
        targetId: created.id,
        detail: { order_id: orderId },
        ip
      }, client);
      return toPublic(created);
    }, pool);
  } catch (err) {
    if (err && err.code === '23505') {
      if (idempotencyKey) {
        const existing = await approvalsRepo.findByIdempotencyKey(idempotencyKey, pool);
        if (existing) return toPublic(existing);
      }
      throw appError('APPROVAL_PENDING');
    }
    throw err;
  }
}

async function loadDebtLimit(client) {
  const row = await configRepo.findByKey('debt.limit_fen', client);
  const value = Number(row && row.value != null ? row.value : 50000);
  return Number.isInteger(value) && value > 0 ? value : 50000;
}

async function approveDebt(approval, actor, comment, client) {
  const payload = parsePayload(approval);
  const amountFen = Number(payload.amount_fen);
  const order = await ordersRepo.lockById(approval.target_id, client);
  if (!order) throw appError('NOT_FOUND', '订单不存在');
  if (order.status !== 'OPEN') throw appError('ORDER_NOT_OPEN', '订单已结账');
  if (!order.member_id) throw appError('STORED_NEED_MEMBER', '挂账需先绑定会员');
  const remain = Number(order.receivable_fen) - Number(order.paid_fen);
  if (amountFen > remain) throw appError('PAY_OVER_RECEIVABLE', '挂账金额超过应收');

  const member = await membersRepo.findMemberById(order.member_id, client);
  if (!member) throw appError('NOT_FOUND', '会员不存在');
  if (member.status === 'DISABLED') throw appError('MEMBER_DISABLED');

  const limitFen = await loadDebtLimit(client);
  const updated = await ledgersRepo.addDebtBalanceWithinLimit(order.member_id, amountFen, limitFen, client);
  if (!updated) {
    throw appError('DEBT_LIMIT');
  }

  await ledgersRepo.insertDebtLedger({
    memberId: order.member_id,
    direction: 'IN',
    refType: 'ORDER',
    refId: order.id,
    amountFen,
    balanceAfterFen: updated.balance_fen,
    approvalId: approval.id,
    operatorId: actor.id,
    remark: approval.reason
  }, client);

  await paymentsRepo.insertPayment({
    orderId: order.id,
    storeId: order.store_id,
    shiftId: order.shift_id,
    method: 'DEBT',
    amountFen,
    tenderedFen: null,
    changeFen: null,
    channelRef: null,
    idempotencyKey: null,
    createdBy: actor.id
  }, client);

  const paid = await paymentsRepo.addDebtPaid(order.id, amountFen, client);
  if (!paid) throw appError('PAY_OVER_RECEIVABLE', '挂账金额超过应收');
  return order;
}

async function reverseOrderFunds(order, actor, refundNote, client) {
  const payments = await paymentsRepo.listByOrder(order.id, client);
  for (const payment of payments) {
    if (payment.status !== 'SUCCESS') continue;
    if (payment.method === 'STORED') {
      if (!order.member_id) throw appError('STORED_NEED_MEMBER');
      const after = await ledgersRepo.addStoredBalance(order.member_id, Number(payment.amount_fen), client);
      await ledgersRepo.insertStoredLedger({
        memberId: order.member_id,
        direction: 'IN',
        refType: 'REFUND',
        refId: order.id,
        amountFen: Number(payment.amount_fen),
        balanceAfterFen: after.balance_fen,
        operatorId: actor.id,
        remark: refundNote
      }, client);
    } else if (payment.method === 'DEBT') {
      if (!order.member_id) throw appError('STORED_NEED_MEMBER');
      const current = await ledgersRepo.lockDebtBalance(order.member_id, client);
      const reverseFen = Math.min(Number(payment.amount_fen), current ? Number(current.balance_fen) : 0);
      if (reverseFen > 0) {
        const after = await ledgersRepo.subtractDebtBalance(order.member_id, reverseFen, client);
        if (!after) throw appError('DEBT_INSUFFICIENT');
        await ledgersRepo.insertDebtLedger({
          memberId: order.member_id,
          direction: 'OUT',
          refType: 'VOID',
          refId: order.id,
          amountFen: reverseFen,
          balanceAfterFen: after.balance_fen,
          approvalId: null,
          operatorId: actor.id,
          remark: refundNote
        }, client);
      }
    }
    await paymentsRepo.markRefunded(payment.id, refundNote, client);
  }

  if (order.member_id) {
    await reverseOrderPoints({
      memberId: order.member_id,
      orderId: order.id,
      operatorId: actor.id
    }, client);
  }
}

async function approveVoidOrReopen(approval, actor, comment, refundNote, client) {
  const order = await ordersRepo.lockById(approval.target_id, client);
  if (!order) throw appError('NOT_FOUND', '订单不存在');
  if (order.status !== 'SETTLED') {
    throw appError('ORDER_STATUS', '该订单已作废');
  }

  if (approval.type === 'REOPEN_ORDER' && order.table_id) {
    const table = await ordersRepo.lockTable(order.table_id, client);
    if (!table || table.status !== 'FREE') {
      throw appError('ORDER_STATUS', '桌台当前不可重开');
    }
  }

  const note = refundNote || comment || '线下退款';
  await reverseOrderFunds(order, actor, note, client);
  const voided = await ordersRepo.markVoided(order.id, actor.id, approval.reason, client);
  if (!voided) {
    throw appError('ORDER_STATUS', '该订单已作废');
  }
  if (approval.type === 'REOPEN_ORDER' && order.table_id) {
    await ordersRepo.releaseTable(order.table_id, client);
  }
  return order;
}

async function reviewApproval(id, decision, input, actor, ip, pool) {
  const approvalId = Number(id);
  return withTransaction(async (client) => {
    const approval = await approvalsRepo.lockById(approvalId, client);
    if (!approval) throw appError('NOT_FOUND', '审批单不存在');
    assertCanReview(actor, approval);
    if (approval.status !== 'PENDING') {
      throw appError('APPROVAL_DONE');
    }
    const comment = input && input.comment != null ? String(input.comment).trim().slice(0, 200) : '';
    if (decision === 'REJECTED') {
      const reviewed = await approvalsRepo.markReviewed(approval.id, 'REJECTED', actor.id, comment || null, client);
      if (!reviewed) throw appError('APPROVAL_DONE');
      await writeLog({
        userId: actor.id,
        storeId: approval.store_id,
        action: 'APPROVAL_REJECT',
        targetType: 'APPROVAL',
        targetId: approval.id,
        detail: { type: approval.type, target_id: approval.target_id },
        ip
      }, client);
      return toPublic(reviewed);
    }

    if (approval.type === 'DEBT') {
      await approveDebt(approval, actor, comment, client);
    } else {
      await approveVoidOrReopen(approval, actor, comment, input && input.refund_note, client);
    }
    const reviewed = await approvalsRepo.markReviewed(approval.id, 'APPROVED', actor.id, comment || null, client);
    if (!reviewed) throw appError('APPROVAL_DONE');
    await writeLog({
      userId: actor.id,
      storeId: approval.store_id,
      action: 'APPROVAL_APPROVE',
      targetType: 'APPROVAL',
      targetId: approval.id,
      detail: { type: approval.type, target_id: approval.target_id },
      ip
    }, client);
    return toPublic(reviewed);
  }, pool);
}

async function getApproval(id, actor, pool) {
  assertCanRead(actor);
  const row = await approvalsRepo.findById(id, pool);
  if (!row) throw appError('NOT_FOUND', '审批单不存在');
  if (actor.role === 'MANAGER' && Number(actor.store_id) !== Number(row.store_id)) {
    throw appError('FORBIDDEN');
  }
  if (actor.role === 'CASHIER' && Number(actor.id) !== Number(row.requested_by)) {
    throw appError('FORBIDDEN');
  }
  return toPublic(row);
}

async function listApprovals(query, pagination, actor, pool, pendingOnly) {
  if (pendingOnly) {
    assertCanPending(actor);
  } else {
    assertCanRead(actor);
  }
  const filters = {
    type: query.type || null,
    status: pendingOnly ? 'PENDING' : (query.status || null),
    dateFrom: query.date_from || query.from || null,
    dateTo: query.date_to || query.to || null,
    pendingAsc: Boolean(pendingOnly)
  };
  if (filters.type && !['DEBT', 'VOID_ORDER', 'REOPEN_ORDER'].includes(filters.type)) {
    throw appError('VALIDATION');
  }
  if (filters.status && !['PENDING', 'APPROVED', 'REJECTED'].includes(filters.status)) {
    throw appError('VALIDATION');
  }
  if (actor.role === 'MANAGER') {
    filters.storeId = actor.store_id;
  }
  if (actor.role === 'CASHIER') {
    filters.requestedBy = actor.id;
  }
  const result = await approvalsRepo.listApprovals(filters, pagination, pool);
  return {
    total: result.total,
    page: pagination.page,
    pageSize: pagination.pageSize,
    items: result.items.map(toPublic)
  };
}

module.exports = {
  createDebtApproval,
  createVoidApproval: (input, actor, ip, pool, key) => createOrderApproval('VOID_ORDER', input, actor, ip, pool, key),
  createReopenApproval: (input, actor, ip, pool, key) => createOrderApproval('REOPEN_ORDER', input, actor, ip, pool, key),
  approveApproval: (id, input, actor, ip, pool) => reviewApproval(id, 'APPROVED', input, actor, ip, pool),
  rejectApproval: (id, input, actor, ip, pool) => reviewApproval(id, 'REJECTED', input, actor, ip, pool),
  getApproval,
  listApprovals,
  toPublic
};
