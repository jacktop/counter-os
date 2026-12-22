const ordersRepo = require('../repositories/orders');
const paymentsRepo = require('../repositories/payments');
const storesRepo = require('../repositories/stores');
const membersRepo = require('../repositories/members');
const { fenToYuan } = require('../utils/money');

function lineQuantity(line) {
  return Math.max(0, Number(line.quantity) - Number(line.returned_quantity || 0));
}

async function buildReceiptSnapshot(order, client) {
  const store = await storesRepo.findById(order.store_id, client);
  const table = order.table_id ? await ordersRepo.findTable(order.table_id, client) : null;
  const lines = await ordersRepo.listLines(order.id, client);
  const payments = await paymentsRepo.listByOrder(order.id, client);
  let memberCode = null;
  let memberName = null;
  if (order.member_id) {
    const member = await membersRepo.findMemberById(order.member_id, client);
    if (member) {
      memberCode = member.member_code;
      memberName = member.name || null;
    }
  }

  const successPays = payments.filter((row) => row.status === 'SUCCESS');
  const snapshot = {
    store_name: store ? store.name : '',
    table_no: table ? table.table_no : null,
    order_no: order.order_no,
    lines: lines
      .filter((line) => line.status === 'ACTIVE' && lineQuantity(line) > 0)
      .map((line) => ({
        item_name: line.item_name_snapshot,
        quantity: lineQuantity(line),
        cooking_note: line.cooking_note || null,
        avoid_note: line.avoid_note || null,
        unit_price_fen: Number(line.unit_price_fen),
        unit_price: fenToYuan(line.unit_price_fen),
        line_amount_fen: Number(line.line_amount_fen),
        line_amount: fenToYuan(line.line_amount_fen)
      })),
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
    payments: successPays.map((row) => ({
      method: row.method,
      amount_fen: Number(row.amount_fen),
      amount: fenToYuan(row.amount_fen)
    }))
  };

  if (Number(order.debt_fen) > 0) {
    snapshot.debt_fen = Number(order.debt_fen);
    snapshot.debt = fenToYuan(order.debt_fen);
  }
  if (memberCode) {
    snapshot.member_code = memberCode;
    snapshot.member_name = memberName;
  }
  return snapshot;
}

function isCompleteSnapshot(payload) {
  return Boolean(
    payload
    && payload.store_name
    && payload.order_no
    && Array.isArray(payload.lines)
    && Array.isArray(payload.payments)
    && payload.receivable != null
    && payload.paid != null
  );
}

module.exports = {
  buildReceiptSnapshot,
  isCompleteSnapshot
};
