const JOB_COLUMNS = `
  id, store_id, order_id, job_type, payload_json, status, print_count,
  fail_reason, requested_by, created_at, updated_at
`;

async function findById(id, db) {
  const { rows } = await db.query(
    `SELECT ${JOB_COLUMNS} FROM print_jobs WHERE id = $1`,
    [id]
  );
  return rows[0] || null;
}

async function findReceiptByOrder(orderId, db) {
  const { rows } = await db.query(
    `SELECT ${JOB_COLUMNS}
       FROM print_jobs
      WHERE order_id = $1 AND job_type = 'RECEIPT'
      ORDER BY id DESC
      LIMIT 1`,
    [orderId]
  );
  return rows[0] || null;
}

async function updatePayload(id, payloadJson, db) {
  const { rows } = await db.query(
    `UPDATE print_jobs
        SET payload_json = $2, updated_at = NOW()
      WHERE id = $1
      RETURNING ${JOB_COLUMNS}`,
    [id, payloadJson]
  );
  return rows[0] || null;
}

module.exports = {
  findById,
  findReceiptByOrder,
  updatePayload
};
