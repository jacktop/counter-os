const ORDER_COLUMNS = `
  o.id, o.order_no, o.store_id, o.table_id, o.member_id, o.shift_id, o.status,
  o.guest_count, o.gross_fen, o.discount_type, o.discount_fen, o.rounding_fen,
  o.receivable_fen, o.paid_fen, o.debt_fen, o.opened_by, o.settled_by, o.settled_at,
  o.voided_by, o.voided_at, o.void_reason, o.idempotency_key, o.settle_idempotency_key,
  o.created_at, o.updated_at
`;

const LINE_COLUMNS = `
  l.id, l.order_id, l.item_id, l.item_name_snapshot, l.unit_price_fen, l.quantity,
  l.line_amount_fen, l.cooking_note, l.avoid_note, l.status, l.returned_quantity,
  l.returned_reason, l.returned_by, l.returned_at, l.kitchen_printed, l.served,
  l.created_by, l.created_at
`;

async function findById(id, db) {
  const { rows } = await db.query(
    `SELECT ${ORDER_COLUMNS}, t.table_no
       FROM orders o
       LEFT JOIN dining_tables t ON t.id = o.table_id
      WHERE o.id = $1`,
    [id]
  );
  return rows[0] || null;
}

async function lockById(id, db) {
  const { rows } = await db.query(
    `SELECT ${ORDER_COLUMNS} FROM orders o WHERE o.id = $1 FOR UPDATE`,
    [id]
  );
  return rows[0] || null;
}

async function findByIdempotencyKey(key, db) {
  if (!key) return null;
  const { rows } = await db.query(
    `SELECT ${ORDER_COLUMNS}, t.table_no
       FROM orders o
       LEFT JOIN dining_tables t ON t.id = o.table_id
      WHERE o.idempotency_key = $1`,
    [key]
  );
  return rows[0] || null;
}

async function nextOrderSeq(storeId, ymd, db) {
  const { rows } = await db.query(
    `SELECT COUNT(*)::int AS n
       FROM orders
      WHERE store_id = $1 AND order_no LIKE $2`,
    [storeId, `ORD-${ymd}-%`]
  );
  return rows[0].n + 1;
}

async function insertOrder(input, db) {
  const { rows } = await db.query(
    `INSERT INTO orders (
       order_no, store_id, table_id, shift_id, status, guest_count,
       gross_fen, discount_type, discount_fen, rounding_fen, receivable_fen,
       paid_fen, debt_fen, opened_by, idempotency_key
     ) VALUES ($1, $2, $3, $4, 'OPEN', $5, 0, 'NONE', 0, 0, 0, 0, 0, $6, $7)
     RETURNING id, order_no, store_id, table_id, member_id, shift_id, status,
               guest_count, gross_fen, discount_type, discount_fen, rounding_fen,
               receivable_fen, paid_fen, debt_fen, opened_by, settled_by, settled_at,
               voided_by, voided_at, void_reason, idempotency_key, created_at, updated_at`,
    [
      input.orderNo,
      input.storeId,
      input.tableId,
      input.shiftId,
      input.guestCount,
      input.openedBy,
      input.idempotencyKey
    ]
  );
  return rows[0];
}

async function markTableOrdered(tableId, storeId, db) {
  const { rows } = await db.query(
    `UPDATE dining_tables
        SET status = 'ORDERED', updated_at = NOW()
      WHERE id = $1
        AND store_id = $2
        AND status = 'SEATED'
        AND current_order_id IS NULL
        AND enabled = TRUE
      RETURNING id, store_id, table_no, status, guest_count, current_order_id`,
    [tableId, storeId]
  );
  return rows[0] || null;
}

async function bindTableOrder(tableId, orderId, db) {
  await db.query(
    `UPDATE dining_tables
        SET current_order_id = $2, updated_at = NOW()
      WHERE id = $1`,
    [tableId, orderId]
  );
}

async function findTable(tableId, db) {
  const { rows } = await db.query(
    `SELECT id, store_id, table_no, status, guest_count, current_order_id, enabled
       FROM dining_tables WHERE id = $1`,
    [tableId]
  );
  return rows[0] || null;
}

async function lockTable(tableId, db) {
  const { rows } = await db.query(
    `SELECT id, store_id, table_no, status, guest_count, current_order_id, enabled
       FROM dining_tables WHERE id = $1 FOR UPDATE`,
    [tableId]
  );
  return rows[0] || null;
}

async function markEmptyCancelled(orderId, voidedBy, reason, db) {
  const { rows } = await db.query(
    `UPDATE orders
        SET status = 'VOIDED',
            voided_by = $2,
            voided_at = NOW(),
            void_reason = $3,
            updated_at = NOW()
      WHERE id = $1 AND status = 'OPEN'
      RETURNING id, order_no, status, member_id, store_id, table_id, shift_id,
                guest_count, gross_fen, discount_type, discount_fen, rounding_fen,
                receivable_fen, paid_fen, debt_fen, opened_by, settled_by, settled_at,
                voided_by, voided_at, void_reason, idempotency_key, created_at, updated_at`,
    [orderId, voidedBy, reason]
  );
  return rows[0] || null;
}

async function markVoided(orderId, voidedBy, reason, db) {
  const { rows } = await db.query(
    `UPDATE orders
        SET status = 'VOIDED',
            voided_by = $2,
            voided_at = NOW(),
            void_reason = $3,
            paid_fen = 0,
            debt_fen = 0,
            updated_at = NOW()
      WHERE id = $1 AND status = 'SETTLED'
      RETURNING id, order_no, status, member_id, store_id, table_id, shift_id,
                paid_fen, debt_fen, voided_by, voided_at, void_reason`,
    [orderId, voidedBy, reason]
  );
  return rows[0] || null;
}

async function insertLine(input, db) {
  const { rows } = await db.query(
    `INSERT INTO order_lines (
       order_id, item_id, item_name_snapshot, unit_price_fen, quantity, line_amount_fen,
       cooking_note, avoid_note, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id, order_id, item_id, item_name_snapshot, unit_price_fen, quantity,
               line_amount_fen, cooking_note, avoid_note, status, returned_quantity,
               returned_reason, returned_by, returned_at, kitchen_printed, served,
               created_by, created_at`,
    [
      input.orderId,
      input.itemId,
      input.itemName,
      input.unitPriceFen,
      input.quantity,
      input.lineAmountFen,
      input.cookingNote,
      input.avoidNote,
      input.createdBy
    ]
  );
  return rows[0];
}

async function addGross(orderId, amountFen, db) {
  const { rows } = await db.query(
    `UPDATE orders
        SET gross_fen = gross_fen + $2,
            receivable_fen = receivable_fen + $2,
            updated_at = NOW()
      WHERE id = $1 AND status = 'OPEN'
      RETURNING id, gross_fen, receivable_fen, status`,
    [orderId, amountFen]
  );
  return rows[0] || null;
}

async function subtractGross(orderId, amountFen, db) {
  const { rows } = await db.query(
    `UPDATE orders
        SET gross_fen = gross_fen - $2,
            receivable_fen = receivable_fen - $2,
            updated_at = NOW()
      WHERE id = $1 AND status = 'OPEN' AND gross_fen >= $2
      RETURNING id, gross_fen, receivable_fen, status`,
    [orderId, amountFen]
  );
  return rows[0] || null;
}

async function listLines(orderId, db) {
  const { rows } = await db.query(
    `SELECT ${LINE_COLUMNS} FROM order_lines l WHERE l.order_id = $1 ORDER BY l.id ASC`,
    [orderId]
  );
  return rows;
}

async function lockLine(lineId, db) {
  const { rows } = await db.query(
    `SELECT ${LINE_COLUMNS} FROM order_lines l WHERE l.id = $1 FOR UPDATE`,
    [lineId]
  );
  return rows[0] || null;
}

async function applyReturn(lineId, input, db) {
  const { rows } = await db.query(
    `UPDATE order_lines
        SET returned_quantity = returned_quantity + $2,
            returned_reason = $3,
            returned_by = $4,
            returned_at = NOW(),
            status = CASE
              WHEN returned_quantity + $2 >= quantity THEN 'RETURNED'
              ELSE status
            END
      WHERE id = $1
      RETURNING id, order_id, item_id, item_name_snapshot, unit_price_fen, quantity,
                line_amount_fen, cooking_note, avoid_note, status, returned_quantity,
                returned_reason, returned_by, returned_at, kitchen_printed, served,
                created_by, created_at`,
    [lineId, input.quantity, input.reason, input.userId]
  );
  return rows[0];
}

async function listUnprintedLines(orderId, db) {
  const { rows } = await db.query(
    `SELECT ${LINE_COLUMNS}
       FROM order_lines l
      WHERE l.order_id = $1
        AND l.kitchen_printed = FALSE
        AND l.status = 'ACTIVE'
        AND l.quantity > l.returned_quantity
      ORDER BY l.id ASC
      FOR UPDATE`,
    [orderId]
  );
  return rows;
}

async function markLinesPrinted(lineIds, printed, db) {
  if (!lineIds.length) return;
  await db.query(
    `UPDATE order_lines SET kitchen_printed = $2 WHERE id = ANY($1::int[])`,
    [lineIds, printed]
  );
}

async function insertPrintJob(input, db) {
  const { rows } = await db.query(
    `INSERT INTO print_jobs (store_id, order_id, job_type, payload_json, status, requested_by)
     VALUES ($1, $2, $3, $4, 'PENDING', $5)
     RETURNING id, store_id, order_id, job_type, payload_json, status, print_count,
               fail_reason, requested_by, created_at, updated_at`,
    [input.storeId, input.orderId, input.jobType || 'KITCHEN', input.payloadJson, input.requestedBy]
  );
  return rows[0];
}

async function findBySettleKey(key, db) {
  if (!key) return null;
  const { rows } = await db.query(
    `SELECT ${ORDER_COLUMNS}, t.table_no
       FROM orders o
       LEFT JOIN dining_tables t ON t.id = o.table_id
      WHERE o.settle_idempotency_key = $1`,
    [key]
  );
  return rows[0] || null;
}

async function markSettled(orderId, settledBy, settleKey, db) {
  const { rows } = await db.query(
    `UPDATE orders
        SET status = 'SETTLED',
            settled_by = $2,
            settled_at = NOW(),
            settle_idempotency_key = COALESCE($3, settle_idempotency_key),
            updated_at = NOW()
      WHERE id = $1 AND status = 'OPEN'
      RETURNING id, order_no, status, member_id, store_id, table_id, shift_id,
                gross_fen, discount_type, discount_fen, rounding_fen, receivable_fen,
                paid_fen, settled_by, settled_at, settle_idempotency_key`,
    [orderId, settledBy, settleKey]
  );
  return rows[0] || null;
}

async function releaseTable(tableId, db) {
  await db.query(
    `UPDATE dining_tables
        SET status = 'FREE',
            current_order_id = NULL,
            guest_count = NULL,
            updated_at = NOW()
      WHERE id = $1`,
    [tableId]
  );
}

async function persistAmounts(orderId, fields, db) {
  const { rows } = await db.query(
    `UPDATE orders
        SET discount_type = $2,
            discount_fen = $3,
            rounding_fen = $4,
            receivable_fen = $5,
            updated_at = NOW()
      WHERE id = $1 AND status = 'OPEN'
      RETURNING id, order_no, status, member_id, store_id, table_id, shift_id,
                gross_fen, discount_type, discount_fen, rounding_fen, receivable_fen,
                paid_fen, settled_by, settled_at`,
    [orderId, fields.discountType, fields.discountFen, fields.roundingFen, fields.receivableFen]
  );
  return rows[0] || null;
}

async function markPrintJobDone(id, db) {
  const { rows } = await db.query(
    `UPDATE print_jobs
        SET status = 'DONE', print_count = print_count + 1, fail_reason = NULL, updated_at = NOW()
      WHERE id = $1
      RETURNING id, store_id, order_id, job_type, payload_json, status, print_count,
                fail_reason, requested_by, created_at, updated_at`,
    [id]
  );
  return rows[0];
}

async function markPrintJobFailed(id, reason, db) {
  const { rows } = await db.query(
    `UPDATE print_jobs
        SET status = 'FAILED', fail_reason = $2, updated_at = NOW()
      WHERE id = $1
      RETURNING id, store_id, order_id, job_type, payload_json, status, print_count,
                fail_reason, requested_by, created_at, updated_at`,
    [id, reason]
  );
  return rows[0];
}

async function markServed(lineId, db) {
  const { rows } = await db.query(
    `UPDATE order_lines
        SET served = TRUE
      WHERE id = $1 AND served = FALSE
      RETURNING id, order_id, item_id, item_name_snapshot, unit_price_fen, quantity,
                line_amount_fen, cooking_note, avoid_note, status, returned_quantity,
                returned_reason, returned_by, returned_at, kitchen_printed, served,
                created_by, created_at`,
    [lineId]
  );
  return rows[0] || null;
}

async function bindMember(orderId, memberId, db) {
  const { rows } = await db.query(
    `UPDATE orders
        SET member_id = $2,
            updated_at = NOW()
      WHERE id = $1 AND status = 'OPEN'
      RETURNING id, member_id, status`,
    [orderId, memberId]
  );
  return rows[0] || null;
}

async function listOrders({ storeId, status, orderNo, page, pageSize }, db) {
  const where = [];
  const params = [];
  if (storeId != null) {
    params.push(storeId);
    where.push(`o.store_id = $${params.length}`);
  }
  if (status) {
    params.push(status);
    where.push(`o.status = $${params.length}`);
  }
  if (orderNo) {
    params.push(`%${orderNo}%`);
    where.push(`o.order_no ILIKE $${params.length}`);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const totalRes = await db.query(`SELECT COUNT(*)::int AS total FROM orders o ${whereSql}`, params);
  params.push(pageSize);
  const limitIdx = params.length;
  params.push((page - 1) * pageSize);
  const offsetIdx = params.length;
  const { rows } = await db.query(
    `SELECT ${ORDER_COLUMNS}, t.table_no
       FROM orders o
       LEFT JOIN dining_tables t ON t.id = o.table_id
       ${whereSql}
      ORDER BY o.created_at DESC, o.id DESC
      LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
    params
  );
  return { total: totalRes.rows[0].total, items: rows };
}

module.exports = {
  findById,
  lockById,
  findByIdempotencyKey,
  nextOrderSeq,
  insertOrder,
  markTableOrdered,
  bindTableOrder,
  findTable,
  lockTable,
  markVoided,
  markEmptyCancelled,
  insertLine,
  addGross,
  subtractGross,
  listLines,
  lockLine,
  applyReturn,
  listUnprintedLines,
  markLinesPrinted,
  insertPrintJob,
  findBySettleKey,
  markSettled,
  releaseTable,
  persistAmounts,
  markPrintJobDone,
  markPrintJobFailed,
  markServed,
  bindMember,
  listOrders
};
