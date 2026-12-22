function toPublicTerminal(row) {
  if (!row) return null;
  return {
    id: row.id,
    store_id: row.store_id,
    terminal_code: row.terminal_code,
    name: row.name,
    printer_name: row.printer_name,
    last_heartbeat_at: row.last_heartbeat_at,
    status: row.status,
    created_at: row.created_at
  };
}

async function findById(id, db) {
  const { rows } = await db.query(
    `SELECT id, store_id, terminal_code, name, printer_name, last_heartbeat_at, status, created_at
       FROM terminals WHERE id = $1`,
    [id]
  );
  return rows[0] || null;
}

async function listTerminals({ page, pageSize, storeId }, db) {
  const params = [];
  let whereSql = '';
  if (storeId != null) {
    params.push(storeId);
    whereSql = 'WHERE store_id = $1';
  }
  const totalRes = await db.query(`SELECT COUNT(*)::int AS total FROM terminals ${whereSql}`, params);
  params.push(pageSize);
  const limitIdx = params.length;
  params.push((page - 1) * pageSize);
  const offsetIdx = params.length;
  const { rows } = await db.query(
    `SELECT id, store_id, terminal_code, name, printer_name, last_heartbeat_at, status, created_at
       FROM terminals
       ${whereSql}
      ORDER BY id ASC
      LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
    params
  );
  return { total: totalRes.rows[0].total, items: rows };
}

async function insertTerminal(input, db) {
  const { rows } = await db.query(
    `INSERT INTO terminals (store_id, terminal_code, name, printer_name, status, last_heartbeat_at)
     VALUES ($1, $2, $3, $4, 'ONLINE', NOW())
     RETURNING id, store_id, terminal_code, name, printer_name, last_heartbeat_at, status, created_at`,
    [input.storeId, input.terminalCode, input.name, input.printerName]
  );
  return rows[0];
}

async function heartbeat(id, db) {
  const { rows } = await db.query(
    `UPDATE terminals
        SET last_heartbeat_at = NOW(),
            status = 'ONLINE'
      WHERE id = $1
      RETURNING id, store_id, terminal_code, name, printer_name, last_heartbeat_at, status, created_at`,
    [id]
  );
  return rows[0] || null;
}

async function markStaleOffline(db) {
  const { rowCount } = await db.query(
    `UPDATE terminals
        SET status = 'OFFLINE'
      WHERE status = 'ONLINE'
        AND (
          (last_heartbeat_at IS NOT NULL AND last_heartbeat_at < NOW() - INTERVAL '30 seconds')
          OR (last_heartbeat_at IS NULL AND created_at < NOW() - INTERVAL '30 seconds')
        )`
  );
  return rowCount;
}

module.exports = {
  toPublicTerminal,
  findById,
  listTerminals,
  insertTerminal,
  heartbeat,
  markStaleOffline
};
