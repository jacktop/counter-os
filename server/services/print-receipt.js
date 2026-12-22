const ordersRepo = require('../repositories/orders');
const printJobsRepo = require('../repositories/print-jobs');
const { executePrint } = require('./printer');
const { buildReceiptSnapshot, isCompleteSnapshot } = require('./receipt');
const { writeLog } = require('./operation-log');
const { appError } = require('../utils/errors');
const { STORE_BOUND_ROLES } = require('../middleware/rbac');

function assertPrintRole(actor) {
  if (!['MANAGER', 'CASHIER'].includes(actor.role)) {
    throw appError('FORBIDDEN');
  }
}

function assertStore(actor, storeId) {
  if (!STORE_BOUND_ROLES.has(actor.role) || Number(actor.store_id) !== Number(storeId)) {
    throw appError('FORBIDDEN');
  }
}

function parsePayload(job) {
  try {
    return JSON.parse(job.payload_json);
  } catch (_err) {
    return {};
  }
}

function toPublic(job) {
  return {
    id: job.id,
    store_id: job.store_id,
    order_id: job.order_id,
    job_type: job.job_type,
    payload: parsePayload(job),
    status: job.status,
    print_count: Number(job.print_count),
    fail_reason: job.fail_reason,
    requested_by: job.requested_by,
    created_at: job.created_at,
    updated_at: job.updated_at
  };
}

async function getPrintJob(id, actor, pool) {
  assertPrintRole(actor);
  const job = await printJobsRepo.findById(id, pool);
  if (!job) throw appError('NOT_FOUND', '打印任务不存在');
  assertStore(actor, job.store_id);
  return toPublic(job);
}

async function printReceipt(orderId, actor, ip, pool) {
  assertPrintRole(actor);
  const order = await ordersRepo.findById(orderId, pool);
  if (!order) throw appError('NOT_FOUND', '订单不存在');
  assertStore(actor, order.store_id);
  if (order.status !== 'SETTLED') {
    throw appError('ORDER_NOT_OPEN', '订单未结账，不可打印小票');
  }

  let job = await printJobsRepo.findReceiptByOrder(orderId, pool);
  if (!job) {
    const snapshot = await buildReceiptSnapshot(order, pool);
    job = await ordersRepo.insertPrintJob({
      storeId: order.store_id,
      orderId,
      jobType: 'RECEIPT',
      payloadJson: JSON.stringify(snapshot),
      requestedBy: actor.id
    }, pool);
  } else if (!isCompleteSnapshot(parsePayload(job))) {
    const snapshot = await buildReceiptSnapshot(order, pool);
    job = await printJobsRepo.updatePayload(job.id, JSON.stringify(snapshot), pool);
  }

  try {
    await executePrint(job);
    const done = await ordersRepo.markPrintJobDone(job.id, pool);
    await writeLog({
      userId: actor.id,
      storeId: order.store_id,
      action: 'ORDER_PRINT_RECEIPT',
      targetType: 'PRINT_JOB',
      targetId: done.id,
      detail: { order_id: orderId, print_count: Number(done.print_count) },
      ip
    }, pool);
    return toPublic(done);
  } catch (_err) {
    await ordersRepo.markPrintJobFailed(job.id, '打印失败', pool);
    throw appError('PRINT_FAILED', '打印失败，可在订单详情中重打');
  }
}

module.exports = {
  getPrintJob,
  printReceipt,
  toPublic
};
