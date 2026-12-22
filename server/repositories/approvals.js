const APPROVAL_COLUMNS = `
  a.id, a.approval_no, a.type, a.store_id, a.target_id, a.payload_json, a.reason,
  a.status, a.requested_by, a.requested_at, a.reviewed_by, a.reviewed_at,
  a.review_comment, a.idempotency_key, a.created_at
`;

async function nextApprovalSeq(ymd, db) {
  const { rows } = await db.query(
    `SELECT COUNT(*)::int AS n FROM approvals WHERE approval_no LIKE $1`,
    [`APV-${ymd}-%`]
  );
  return rows[0].n + 1;
}

async function insertApproval(input, db) {
  const { rows } = await db.query(
    `INSERT INTO approvals (
       approval_no, type, store_id, target_id, payload_json, reason, status,
       requested_by, idempotency_key
     ) VALUES ($1, $2, $3, $4, $5, $6, 'PENDING', $7, $8)
     RETURNING id, approval_no, type, store_id, target_id, payload_json, reason,
               status, requested_by, requested_at, reviewed_by, reviewed_at,
               review_comment, idempotency_key, created_at`,
    [
      input.approvalNo,
      input.type,
      input.storeId,
      input.targetId,
      input.payloadJson,
      input.reason,
      input.requestedBy,
      input.idempotencyKey
    ]
  );
  return rows[0];
}

async function findById(id, db) {
  const { rows } = await db.query(
    `SELECT ${APPROVAL_COLUMNS},
            req.display_name AS requested_by_name,
            rev.display_name AS reviewed_by_name
       FROM approvals a
       LEFT JOIN users req ON req.id = a.requested_by
       LEFT JOIN users rev ON rev.id = a.reviewed_by
      WHERE a.id = $1`,
    [id]
  );
  return rows[0] || null;
}

async function lockById(id, db) {
  const { rows } = await db.query(
    `SELECT ${APPROVAL_COLUMNS} FROM approvals a WHERE a.id = $1 FOR UPDATE`,
    [id]
  );
  return rows[0] || null;
}

async function findByIdempotencyKey(key, db) {
  if (!key) return null;
  const { rows } = await db.query(
    `SELECT ${APPROVAL_COLUMNS} FROM approvals a WHERE a.idempotency_key = $1`,
    [key]
  );
  return rows[0] || null;
}

async function findPending(type, targetId, db) {
  const { rows } = await db.query(
    `SELECT ${APPROVAL_COLUMNS}
       FROM approvals a
      WHERE a.type = $1 AND a.target_id = $2 AND a.status = 'PENDING'`,
    [type, targetId]
  );
  return rows[0] || null;
}

async function markReviewed(id, status, reviewedBy, comment, db) {
  const { rows } = await db.query(
    `UPDATE approvals
        SET status = $2,
            reviewed_by = $3,
            reviewed_at = NOW(),
            review_comment = $4
      WHERE id = $1 AND status = 'PENDING'
      RETURNING id, approval_no, type, store_id, target_id, payload_json, reason,
                status, requested_by, requested_at, reviewed_by, reviewed_at,
                review_comment, idempotency_key, created_at`,
    [id, status, reviewedBy, comment]
  );
  return rows[0] || null;
}

async function listApprovals(filters, pagination, db) {
  const where = [];
  const params = [];
  if (filters.storeId) {
    params.push(filters.storeId);
    where.push(`a.store_id = $${params.length}`);
  }
  if (filters.requestedBy) {
    params.push(filters.requestedBy);
    where.push(`a.requested_by = $${params.length}`);
  }
  if (filters.type) {
    params.push(filters.type);
    where.push(`a.type = $${params.length}`);
  }
  if (filters.status) {
    params.push(filters.status);
    where.push(`a.status = $${params.length}`);
  }
  if (filters.dateFrom) {
    params.push(filters.dateFrom);
    where.push(`a.requested_at >= $${params.length}::date`);
  }
  if (filters.dateTo) {
    params.push(filters.dateTo);
    where.push(`a.requested_at < ($${params.length}::date + INTERVAL '1 day')`);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const totalRes = await db.query(`SELECT COUNT(*)::int AS total FROM approvals a ${whereSql}`, params);
  const orderSql = filters.pendingAsc
    ? 'ORDER BY a.requested_at ASC, a.id ASC'
    : 'ORDER BY a.requested_at DESC, a.id DESC';
  params.push(pagination.pageSize);
  params.push((pagination.page - 1) * pagination.pageSize);
  const { rows } = await db.query(
    `SELECT ${APPROVAL_COLUMNS},
            req.display_name AS requested_by_name,
            rev.display_name AS reviewed_by_name
       FROM approvals a
       LEFT JOIN users req ON req.id = a.requested_by
       LEFT JOIN users rev ON rev.id = a.reviewed_by
       ${whereSql}
       ${orderSql}
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return { total: totalRes.rows[0].total, items: rows };
}

module.exports = {
  nextApprovalSeq,
  insertApproval,
  findById,
  lockById,
  findByIdempotencyKey,
  findPending,
  markReviewed,
  listApprovals
};
