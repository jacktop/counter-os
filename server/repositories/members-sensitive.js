async function findMemberById(id, db) {
  const { rows } = await db.query(
    `SELECT m.id, m.member_code, m.phone, m.name, m.level_id, m.status, m.created_at, m.updated_at,
            sb.balance_fen, db.balance_fen AS debt_balance_fen
       FROM members m
       LEFT JOIN stored_balance sb ON sb.member_id = m.id
       LEFT JOIN debt_balance db ON db.member_id = m.id
      WHERE m.id = $1`,
    [id]
  );
  return rows[0] || null;
}

async function getStoredBalance(memberId, db) {
  const { rows } = await db.query(
    `SELECT member_id, balance_fen, updated_at FROM stored_balance WHERE member_id = $1`,
    [memberId]
  );
  return rows[0] || null;
}

async function listStoredLedger(memberId, { page, pageSize }, db) {
  const offset = (page - 1) * pageSize;
  const totalRes = await db.query(
    'SELECT COUNT(*)::int AS total FROM stored_ledger WHERE member_id = $1',
    [memberId]
  );
  const { rows } = await db.query(
    `SELECT id, member_id, direction, ref_type, ref_id, amount_fen, balance_after_fen,
            operator_id, remark, created_at
       FROM stored_ledger
      WHERE member_id = $1
      ORDER BY created_at DESC, id DESC
      LIMIT $2 OFFSET $3`,
    [memberId, pageSize, offset]
  );
  return { total: totalRes.rows[0].total, items: rows };
}

async function getDebtBalance(memberId, db) {
  const { rows } = await db.query(
    `SELECT member_id, balance_fen, updated_at FROM debt_balance WHERE member_id = $1`,
    [memberId]
  );
  return rows[0] || null;
}

async function listDebtLedger(memberId, { page, pageSize }, db) {
  const offset = (page - 1) * pageSize;
  const totalRes = await db.query(
    'SELECT COUNT(*)::int AS total FROM debt_ledger WHERE member_id = $1',
    [memberId]
  );
  const { rows } = await db.query(
    `SELECT id, member_id, direction, ref_type, ref_id, amount_fen, balance_after_fen,
            approval_id, operator_id, remark, created_at
       FROM debt_ledger
      WHERE member_id = $1
      ORDER BY created_at ASC, id ASC
      LIMIT $2 OFFSET $3`,
    [memberId, pageSize, offset]
  );
  return { total: totalRes.rows[0].total, items: rows };
}

module.exports = {
  findMemberById,
  getStoredBalance,
  listStoredLedger,
  getDebtBalance,
  listDebtLedger
};
