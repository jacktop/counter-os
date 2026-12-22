async function listRules(status, db) {
  const params = [];
  let where = '';
  if (status) {
    params.push(status);
    where = 'WHERE status = $1';
  }
  const { rows } = await db.query(
    `SELECT id, name, threshold_fen, reduce_fen, status, created_by, created_at, updated_at
       FROM full_reduction_rules ${where}
      ORDER BY threshold_fen DESC, id ASC`,
    params
  );
  return rows;
}

async function listActiveRules(db) {
  const { rows } = await db.query(
    `SELECT id, name, threshold_fen, reduce_fen, status
       FROM full_reduction_rules
      WHERE status = 'ACTIVE'
      ORDER BY threshold_fen DESC, id ASC`
  );
  return rows;
}

async function findById(id, db) {
  const { rows } = await db.query(
    `SELECT id, name, threshold_fen, reduce_fen, status, created_by, created_at, updated_at
       FROM full_reduction_rules WHERE id = $1`,
    [id]
  );
  return rows[0] || null;
}

async function insertRule(input, db) {
  const { rows } = await db.query(
    `INSERT INTO full_reduction_rules (name, threshold_fen, reduce_fen, status, created_by)
     VALUES ($1, $2, $3, 'ACTIVE', $4)
     RETURNING id, name, threshold_fen, reduce_fen, status, created_by, created_at, updated_at`,
    [input.name, input.thresholdFen, input.reduceFen, input.createdBy]
  );
  return rows[0];
}

async function archiveRule(id, db) {
  const { rows } = await db.query(
    `UPDATE full_reduction_rules
        SET status = 'ARCHIVED', updated_at = NOW()
      WHERE id = $1 AND status = 'ACTIVE'
      RETURNING id, name, threshold_fen, reduce_fen, status, created_by, created_at, updated_at`,
    [id]
  );
  return rows[0] || null;
}

module.exports = {
  listRules,
  listActiveRules,
  findById,
  insertRule,
  archiveRule
};
