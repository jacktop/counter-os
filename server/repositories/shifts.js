const SHIFT_COLUMNS = `
  s.id, s.store_id, s.shift_no, s.business_date, s.status,
  s.opened_by, s.opened_at, s.opening_cash_fen,
  s.closed_by, s.closed_at, s.closing_cash_fen,
  s.expected_cash_fen, s.cash_diff_fen, s.diff_reason, s.created_at
`;

async function findOpenByStore(storeId, db) {
  const { rows } = await db.query(
    `SELECT ${SHIFT_COLUMNS}
       FROM shifts s
      WHERE s.store_id = $1 AND s.status = 'OPEN'
      LIMIT 1`,
    [storeId]
  );
  return rows[0] || null;
}

async function findById(id, db) {
  const { rows } = await db.query(
    `SELECT ${SHIFT_COLUMNS} FROM shifts s WHERE s.id = $1`,
    [id]
  );
  return rows[0] || null;
}

async function lockById(id, db) {
  const { rows } = await db.query(
    `SELECT ${SHIFT_COLUMNS} FROM shifts s WHERE s.id = $1 FOR UPDATE`,
    [id]
  );
  return rows[0] || null;
}

async function nextShiftSeq(storeId, businessDate, db) {
  const { rows } = await db.query(
    `SELECT COUNT(*)::int AS n
       FROM shifts
      WHERE store_id = $1 AND business_date = $2::date`,
    [storeId, businessDate]
  );
  return rows[0].n + 1;
}

async function insertShift(input, db) {
  const { rows } = await db.query(
    `INSERT INTO shifts (
       store_id, shift_no, business_date, status, opened_by, opening_cash_fen
     ) VALUES ($1, $2, $3::date, 'OPEN', $4, $5)
     RETURNING id, store_id, shift_no, business_date, status, opened_by, opened_at,
               opening_cash_fen, closed_by, closed_at, closing_cash_fen,
               expected_cash_fen, cash_diff_fen, diff_reason, created_at`,
    [input.storeId, input.shiftNo, input.businessDate, input.openedBy, input.openingCashFen]
  );
  return rows[0];
}

async function countOpenOrders(shiftId, db) {
  const { rows } = await db.query(
    `SELECT COUNT(*)::int AS n FROM orders WHERE shift_id = $1 AND status = 'OPEN'`,
    [shiftId]
  );
  return rows[0].n;
}

async function summarizePayments(shiftId, db) {
  const { rows } = await db.query(
    `SELECT method,
            COALESCE(SUM(CASE WHEN status IN ('SUCCESS', 'REFUNDED') THEN amount_fen ELSE 0 END), 0)::bigint AS received_fen,
            COALESCE(SUM(
              CASE
                WHEN status = 'REFUNDED' THEN CASE WHEN refunded_fen > 0 THEN refunded_fen ELSE amount_fen END
                WHEN refunded_fen > 0 THEN refunded_fen
                ELSE 0
              END
            ), 0)::bigint AS refund_fen
       FROM payments
      WHERE shift_id = $1
      GROUP BY method`,
    [shiftId]
  );
  return rows;
}

async function closeIfOpen(id, fields, db) {
  const { rows } = await db.query(
    `UPDATE shifts
        SET status = 'CLOSED',
            closed_by = $2,
            closed_at = NOW(),
            closing_cash_fen = $3,
            expected_cash_fen = $4,
            cash_diff_fen = $5,
            diff_reason = $6
      WHERE id = $1 AND status = 'OPEN'
      RETURNING id, store_id, shift_no, business_date, status, opened_by, opened_at,
                opening_cash_fen, closed_by, closed_at, closing_cash_fen,
                expected_cash_fen, cash_diff_fen, diff_reason, created_at`,
    [id, fields.closedBy, fields.closingCashFen, fields.expectedCashFen, fields.cashDiffFen, fields.diffReason]
  );
  return rows[0] || null;
}

async function listShifts({ storeId, status, page, pageSize }, db) {
  const where = [];
  const params = [];
  if (storeId != null) {
    params.push(storeId);
    where.push(`s.store_id = $${params.length}`);
  }
  if (status) {
    params.push(status);
    where.push(`s.status = $${params.length}`);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const totalRes = await db.query(`SELECT COUNT(*)::int AS total FROM shifts s ${whereSql}`, params);
  params.push(pageSize);
  const limitIdx = params.length;
  params.push((page - 1) * pageSize);
  const offsetIdx = params.length;
  const { rows } = await db.query(
    `SELECT ${SHIFT_COLUMNS}
       FROM shifts s
       ${whereSql}
      ORDER BY s.opened_at DESC, s.id DESC
      LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
    params
  );
  return { total: totalRes.rows[0].total, items: rows };
}

module.exports = {
  findOpenByStore,
  findById,
  lockById,
  nextShiftSeq,
  insertShift,
  countOpenOrders,
  summarizePayments,
  closeIfOpen,
  listShifts
};
