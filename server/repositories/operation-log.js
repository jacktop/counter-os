async function insertLog(entry, db) {
  const { rows } = await db.query(
    `INSERT INTO operation_log (user_id, store_id, action, target_type, target_id, detail_json, ip)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id, user_id, store_id, action, target_type, target_id, detail_json, ip, created_at`,
    [
      entry.userId,
      entry.storeId == null ? null : entry.storeId,
      entry.action,
      entry.targetType,
      entry.targetId == null ? null : String(entry.targetId),
      entry.detailJson == null ? null : entry.detailJson,
      entry.ip || null
    ]
  );
  return rows[0];
}

async function listLogs(filters, db) {
  const where = [];
  const params = [];

  if (filters.storeId != null) {
    params.push(filters.storeId);
    where.push(`store_id = $${params.length}`);
  }
  if (filters.userId != null) {
    params.push(filters.userId);
    where.push(`user_id = $${params.length}`);
  }
  if (filters.action) {
    params.push(filters.action);
    where.push(`action = $${params.length}`);
  }
  if (filters.targetType) {
    params.push(filters.targetType);
    where.push(`target_type = $${params.length}`);
  }
  if (filters.dateFrom) {
    params.push(filters.dateFrom);
    where.push(`created_at >= $${params.length}`);
  }
  if (filters.dateTo) {
    params.push(filters.dateTo);
    where.push(`created_at <= $${params.length}`);
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const totalRes = await db.query(
    `SELECT COUNT(*)::int AS total FROM operation_log ${whereSql}`,
    params
  );

  params.push(filters.pageSize);
  const limitIdx = params.length;
  params.push((filters.page - 1) * filters.pageSize);
  const offsetIdx = params.length;

  const { rows } = await db.query(
    `SELECT id, user_id, store_id, action, target_type, target_id, detail_json, ip, created_at
       FROM operation_log
       ${whereSql}
      ORDER BY created_at DESC, id DESC
      LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
    params
  );

  return { total: totalRes.rows[0].total, items: rows };
}

module.exports = {
  insertLog,
  listLogs
};
