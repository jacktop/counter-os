async function insertPayment(input, db) {
  const { rows } = await db.query(
    `INSERT INTO payments (
       order_id, store_id, shift_id, method, amount_fen, tendered_fen, change_fen,
       channel_ref, status, idempotency_key, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'SUCCESS', $9, $10)
     RETURNING id, order_id, store_id, shift_id, method, amount_fen, tendered_fen, change_fen,
               channel_ref, status, refunded_fen, refund_note, idempotency_key, created_by, created_at`,
    [
      input.orderId,
      input.storeId,
      input.shiftId,
      input.method,
      input.amountFen,
      input.tenderedFen,
      input.changeFen,
      input.channelRef,
      input.idempotencyKey,
      input.createdBy
    ]
  );
  return rows[0];
}

async function findByIdempotencyKey(key, db) {
  if (!key) return null;
  const { rows } = await db.query(
    `SELECT id, order_id, store_id, shift_id, method, amount_fen, tendered_fen, change_fen,
            channel_ref, status, refunded_fen, refund_note, idempotency_key, created_by, created_at
       FROM payments WHERE idempotency_key = $1`,
    [key]
  );
  return rows[0] || null;
}

async function listByOrder(orderId, db) {
  const { rows } = await db.query(
    `SELECT id, order_id, store_id, shift_id, method, amount_fen, tendered_fen, change_fen,
            channel_ref, status, refunded_fen, refund_note, idempotency_key, created_by, created_at
       FROM payments
      WHERE order_id = $1
      ORDER BY id ASC`,
    [orderId]
  );
  return rows;
}

async function markRefunded(paymentId, refundNote, db) {
  const { rows } = await db.query(
    `UPDATE payments
        SET status = 'REFUNDED',
            refunded_fen = amount_fen,
            refund_note = $2
      WHERE id = $1 AND status = 'SUCCESS'
      RETURNING id, order_id, method, amount_fen, status, refunded_fen, refund_note`,
    [paymentId, refundNote]
  );
  return rows[0] || null;
}

async function addPaid(orderId, amountFen, db) {
  const { rows } = await db.query(
    `UPDATE orders
        SET paid_fen = paid_fen + $2,
            updated_at = NOW()
      WHERE id = $1
        AND status = 'OPEN'
        AND paid_fen + $2 <= receivable_fen
      RETURNING id, paid_fen, receivable_fen, status`,
    [orderId, amountFen]
  );
  return rows[0] || null;
}

async function addDebtPaid(orderId, amountFen, db) {
  const { rows } = await db.query(
    `UPDATE orders
        SET paid_fen = paid_fen + $2,
            debt_fen = debt_fen + $2,
            updated_at = NOW()
      WHERE id = $1
        AND status = 'OPEN'
        AND paid_fen + $2 <= receivable_fen
      RETURNING id, paid_fen, debt_fen, receivable_fen, status`,
    [orderId, amountFen]
  );
  return rows[0] || null;
}

module.exports = {
  insertPayment,
  findByIdempotencyKey,
  listByOrder,
  markRefunded,
  addPaid,
  addDebtPaid
};
