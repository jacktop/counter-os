const TABLE_COLUMNS = `
  t.id, t.store_id, t.area, t.table_no, t.seat_count, t.status,
  t.current_order_id, t.seated_at, t.guest_count, t.enabled,
  t.created_at, t.updated_at
`;

function toPublicTable(row) {
  if (!row) return null;
  return {
    id: row.id,
    store_id: row.store_id,
    area: row.area,
    table_no: row.table_no,
    seat_count: row.seat_count,
    status: row.status,
    seated_at: row.seated_at,
    guest_count: row.guest_count,
    enabled: row.enabled,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

function toBoardTable(row) {
  if (!row) return null;
  const item = {
    id: row.id,
    store_id: row.store_id,
    area: row.area,
    table_no: row.table_no,
    seat_count: row.seat_count,
    status: row.status,
    seated_at: row.seated_at,
    guest_count: row.guest_count
  };
  if (row.status === 'ORDERED' && row.order_no) {
    item.order_no = row.order_no;
    item.current_order_id = row.current_order_id;
    item.line_count = Number(row.line_count || 0);
  }
  return item;
}

async function findById(id, db) {
  const { rows } = await db.query(
    `SELECT ${TABLE_COLUMNS} FROM dining_tables t WHERE t.id = $1`,
    [id]
  );
  return rows[0] || null;
}

async function listTables({ page, pageSize, storeId, selectable }, db) {
  const where = ['t.store_id = $1'];
  const params = [storeId];
  if (selectable) {
    where.push('t.enabled = TRUE');
    where.push(`t.status = 'FREE'`);
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;
  const totalRes = await db.query(
    `SELECT COUNT(*)::int AS total FROM dining_tables t ${whereSql}`,
    params
  );
  params.push(pageSize);
  const limitIdx = params.length;
  params.push((page - 1) * pageSize);
  const offsetIdx = params.length;
  const { rows } = await db.query(
    `SELECT ${TABLE_COLUMNS}
       FROM dining_tables t
       ${whereSql}
      ORDER BY t.area NULLS LAST, t.table_no ASC, t.id ASC
      LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
    params
  );
  return { total: totalRes.rows[0].total, items: rows };
}

async function listBoard(storeId, db) {
  const { rows } = await db.query(
    `SELECT t.id, t.store_id, t.area, t.table_no, t.seat_count, t.status,
            t.seated_at, t.guest_count, t.current_order_id, o.order_no,
            COALESCE((
              SELECT COUNT(*)::int FROM order_lines l WHERE l.order_id = t.current_order_id
            ), 0) AS line_count
       FROM dining_tables t
       LEFT JOIN orders o ON o.id = t.current_order_id
      WHERE t.store_id = $1 AND t.enabled = TRUE
      ORDER BY t.area NULLS LAST, t.table_no ASC, t.id ASC`,
    [storeId]
  );
  return rows;
}

async function insertTable(input, db) {
  const { rows } = await db.query(
    `INSERT INTO dining_tables (store_id, area, table_no, seat_count, status, enabled)
     VALUES ($1, $2, $3, $4, 'FREE', TRUE)
     RETURNING id, store_id, area, table_no, seat_count, status, current_order_id,
               seated_at, guest_count, enabled, created_at, updated_at`,
    [input.storeId, input.area, input.tableNo, input.seatCount]
  );
  return rows[0];
}

async function updateArchive(id, fields, db) {
  const { rows } = await db.query(
    `UPDATE dining_tables
        SET area = $2,
            table_no = $3,
            seat_count = $4,
            updated_at = NOW()
      WHERE id = $1
      RETURNING id, store_id, area, table_no, seat_count, status, current_order_id,
                seated_at, guest_count, enabled, created_at, updated_at`,
    [id, fields.area, fields.tableNo, fields.seatCount]
  );
  return rows[0];
}

async function disableIfFree(id, db) {
  const { rows } = await db.query(
    `UPDATE dining_tables
        SET enabled = FALSE,
            updated_at = NOW()
      WHERE id = $1
        AND status = 'FREE'
        AND enabled = TRUE
      RETURNING id, store_id, area, table_no, seat_count, status, current_order_id,
                seated_at, guest_count, enabled, created_at, updated_at`,
    [id]
  );
  return rows[0] || null;
}

async function enableTable(id, db) {
  const { rows } = await db.query(
    `UPDATE dining_tables
        SET enabled = TRUE,
            updated_at = NOW()
      WHERE id = $1
      RETURNING id, store_id, area, table_no, seat_count, status, current_order_id,
                seated_at, guest_count, enabled, created_at, updated_at`,
    [id]
  );
  return rows[0] || null;
}

async function seatIfFree(id, guestCount, storeId, db) {
  const params = [id, guestCount];
  let storeClause = '';
  if (storeId != null) {
    params.push(storeId);
    storeClause = `AND t.store_id = $${params.length}`;
  }
  const { rows } = await db.query(
    `UPDATE dining_tables t
        SET status = 'SEATED',
            seated_at = NOW(),
            guest_count = $2,
            updated_at = NOW()
      WHERE t.id = $1
        AND t.status = 'FREE'
        AND t.enabled = TRUE
        ${storeClause}
        AND EXISTS (
          SELECT 1 FROM stores s
           WHERE s.id = t.store_id AND s.status = 'ACTIVE'
        )
      RETURNING t.id, t.store_id, t.area, t.table_no, t.seat_count, t.status,
                t.current_order_id, t.seated_at, t.guest_count, t.enabled,
                t.created_at, t.updated_at`,
    params
  );
  return rows[0] || null;
}

async function unseatIfSeated(id, storeId, db) {
  const params = [id];
  let storeClause = '';
  if (storeId != null) {
    params.push(storeId);
    storeClause = `AND store_id = $${params.length}`;
  }
  const { rows } = await db.query(
    `UPDATE dining_tables
        SET status = 'FREE',
            seated_at = NULL,
            guest_count = NULL,
            updated_at = NOW()
      WHERE id = $1
        AND status = 'SEATED'
        ${storeClause}
      RETURNING id, store_id, area, table_no, seat_count, status, current_order_id,
                seated_at, guest_count, enabled, created_at, updated_at`,
    params
  );
  return rows[0] || null;
}

module.exports = {
  toPublicTable,
  toBoardTable,
  findById,
  listTables,
  listBoard,
  insertTable,
  updateArchive,
  disableIfFree,
  enableTable,
  seatIfFree,
  unseatIfSeated
};
