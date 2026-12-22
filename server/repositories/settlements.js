const COLUMNS = `
  id, store_id, business_date, order_count, void_count,
  gross_fen, discount_fen, rounding_fen, receivable_fen,
  cash_fen, wechat_fen, alipay_fen, stored_fen, debt_fen, refund_fen,
  status, generated_at, confirmed_by, confirmed_at, adjust_note
`;

async function findByStoreDate(storeId, businessDate, db) {
  const { rows } = await db.query(
    `SELECT ${COLUMNS} FROM daily_settlements WHERE store_id = $1 AND business_date = $2::date`,
    [storeId, businessDate]
  );
  return rows[0] || null;
}

async function findById(id, db) {
  const { rows } = await db.query(
    `SELECT ${COLUMNS} FROM daily_settlements WHERE id = $1`,
    [id]
  );
  return rows[0] || null;
}

async function lockById(id, db) {
  const { rows } = await db.query(
    `SELECT ${COLUMNS} FROM daily_settlements WHERE id = $1 FOR UPDATE`,
    [id]
  );
  return rows[0] || null;
}

async function insertSettlement(input, db) {
  const { rows } = await db.query(
    `INSERT INTO daily_settlements (
       store_id, business_date, order_count, void_count,
       gross_fen, discount_fen, rounding_fen, receivable_fen,
       cash_fen, wechat_fen, alipay_fen, stored_fen, debt_fen, refund_fen, status
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'AUTO')
     RETURNING ${COLUMNS}`,
    [
      input.storeId,
      input.businessDate,
      input.orderCount,
      input.voidCount,
      input.grossFen,
      input.discountFen,
      input.roundingFen,
      input.receivableFen,
      input.cashFen,
      input.wechatFen,
      input.alipayFen,
      input.storedFen,
      input.debtFen,
      input.refundFen
    ]
  );
  return rows[0];
}

async function confirmSettlement(id, status, confirmedBy, adjustNote, db) {
  const { rows } = await db.query(
    `UPDATE daily_settlements
        SET status = $2,
            confirmed_by = $3,
            confirmed_at = NOW(),
            adjust_note = $4
      WHERE id = $1 AND status = 'AUTO'
      RETURNING ${COLUMNS}`,
    [id, status, confirmedBy, adjustNote]
  );
  return rows[0] || null;
}

async function listSettlements(filters, pagination, db) {
  const where = [];
  const params = [];
  if (filters.storeId) {
    params.push(filters.storeId);
    where.push(`store_id = $${params.length}`);
  }
  if (filters.businessDate) {
    params.push(filters.businessDate);
    where.push(`business_date = $${params.length}::date`);
  }
  if (filters.status) {
    params.push(filters.status);
    where.push(`status = $${params.length}`);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const totalRes = await db.query(`SELECT COUNT(*)::int AS total FROM daily_settlements ${whereSql}`, params);
  params.push(pagination.pageSize);
  params.push((pagination.page - 1) * pagination.pageSize);
  const { rows } = await db.query(
    `SELECT ${COLUMNS} FROM daily_settlements
      ${whereSql}
      ORDER BY business_date DESC, store_id ASC
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return { total: totalRes.rows[0].total, items: rows };
}

async function listOpenShifts(storeId, businessDate, db) {
  const { rows } = await db.query(
    `SELECT id, store_id, business_date, status
       FROM shifts
      WHERE store_id = $1 AND status = 'OPEN' AND business_date = $2::date`,
    [storeId, businessDate]
  );
  return rows;
}

async function listStoreOrders(storeId, db, { forUpdate = false } = {}) {
  const { rows } = await db.query(
    `SELECT id, store_id, status, gross_fen, discount_fen, rounding_fen, receivable_fen,
            paid_fen, debt_fen, settled_at, voided_at
       FROM orders
      WHERE store_id = $1 AND status IN ('SETTLED', 'VOIDED')
      ${forUpdate ? 'FOR UPDATE' : ''}`,
    [storeId]
  );
  return rows;
}

async function listStorePayments(storeId, db, { forUpdate = false } = {}) {
  const { rows } = await db.query(
    `SELECT id, order_id, store_id, method, amount_fen, status, refunded_fen
       FROM payments
      WHERE store_id = $1
      ${forUpdate ? 'FOR UPDATE' : ''}`,
    [storeId]
  );
  return rows;
}

async function listActiveStores(db) {
  const { rows } = await db.query(
    `SELECT id, code, name, business_day_cutoff, status
       FROM stores
      WHERE status = 'ACTIVE'
      ORDER BY id ASC`
  );
  return rows;
}

module.exports = {
  findByStoreDate,
  findById,
  lockById,
  insertSettlement,
  confirmSettlement,
  listSettlements,
  listOpenShifts,
  listStoreOrders,
  listStorePayments,
  listActiveStores
};
