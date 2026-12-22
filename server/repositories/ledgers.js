async function lockStoredBalance(memberId, db) {
  const { rows } = await db.query(
    `SELECT member_id, balance_fen, updated_at
       FROM stored_balance WHERE member_id = $1 FOR UPDATE`,
    [memberId]
  );
  return rows[0] || null;
}

async function addStoredBalance(memberId, amountFen, db) {
  const { rows } = await db.query(
    `UPDATE stored_balance
        SET balance_fen = balance_fen + $2,
            updated_at = NOW()
      WHERE member_id = $1
      RETURNING member_id, balance_fen, updated_at`,
    [memberId, amountFen]
  );
  return rows[0] || null;
}

async function subtractStoredBalance(memberId, amountFen, db) {
  const { rows } = await db.query(
    `UPDATE stored_balance
        SET balance_fen = balance_fen - $2,
            updated_at = NOW()
      WHERE member_id = $1
        AND balance_fen >= $2
      RETURNING member_id, balance_fen, updated_at`,
    [memberId, amountFen]
  );
  return rows[0] || null;
}

async function insertStoredLedger(entry, db) {
  const { rows } = await db.query(
    `INSERT INTO stored_ledger (
       member_id, direction, ref_type, ref_id, amount_fen, balance_after_fen,
       operator_id, remark
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, member_id, direction, ref_type, ref_id, amount_fen, balance_after_fen,
               operator_id, remark, created_at`,
    [
      entry.memberId,
      entry.direction,
      entry.refType,
      entry.refId || null,
      entry.amountFen,
      entry.balanceAfterFen,
      entry.operatorId,
      entry.remark || null
    ]
  );
  return rows[0];
}

async function lockDebtBalance(memberId, db) {
  const { rows } = await db.query(
    `SELECT member_id, balance_fen, updated_at
       FROM debt_balance WHERE member_id = $1 FOR UPDATE`,
    [memberId]
  );
  return rows[0] || null;
}

async function addDebtBalanceWithinLimit(memberId, amountFen, limitFen, db) {
  const { rows } = await db.query(
    `UPDATE debt_balance
        SET balance_fen = balance_fen + $2,
            updated_at = NOW()
      WHERE member_id = $1
        AND balance_fen + $2 <= $3
      RETURNING member_id, balance_fen, updated_at`,
    [memberId, amountFen, limitFen]
  );
  return rows[0] || null;
}

async function addDebtBalance(memberId, amountFen, db) {
  const { rows } = await db.query(
    `UPDATE debt_balance
        SET balance_fen = balance_fen + $2,
            updated_at = NOW()
      WHERE member_id = $1
      RETURNING member_id, balance_fen, updated_at`,
    [memberId, amountFen]
  );
  return rows[0] || null;
}

async function subtractDebtBalance(memberId, amountFen, db) {
  const { rows } = await db.query(
    `UPDATE debt_balance
        SET balance_fen = balance_fen - $2,
            updated_at = NOW()
      WHERE member_id = $1
        AND balance_fen >= $2
      RETURNING member_id, balance_fen, updated_at`,
    [memberId, amountFen]
  );
  return rows[0] || null;
}

async function insertDebtLedger(entry, db) {
  const { rows } = await db.query(
    `INSERT INTO debt_ledger (
       member_id, direction, ref_type, ref_id, amount_fen, balance_after_fen,
       approval_id, operator_id, remark
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id, member_id, direction, ref_type, ref_id, amount_fen, balance_after_fen,
               approval_id, operator_id, remark, created_at`,
    [
      entry.memberId,
      entry.direction,
      entry.refType,
      entry.refId || null,
      entry.amountFen,
      entry.balanceAfterFen,
      entry.approvalId || null,
      entry.operatorId,
      entry.remark || null
    ]
  );
  return rows[0];
}

async function latestPointBalance(memberId, db) {
  const { rows } = await db.query(
    `SELECT balance_after
       FROM point_ledger
      WHERE member_id = $1
      ORDER BY id DESC
      LIMIT 1`,
    [memberId]
  );
  return rows[0] ? Number(rows[0].balance_after) : 0;
}

async function findPointLedgerByRef(memberId, refType, refId, direction, db) {
  const { rows } = await db.query(
    `SELECT id, member_id, direction, ref_type, ref_id, points, balance_after,
            operator_id, remark, created_at
       FROM point_ledger
      WHERE member_id = $1 AND ref_type = $2 AND ref_id = $3 AND direction = $4
      ORDER BY id ASC
      LIMIT 1`,
    [memberId, refType, refId, direction]
  );
  return rows[0] || null;
}

async function insertPointLedger(entry, db) {
  const { rows } = await db.query(
    `INSERT INTO point_ledger (
       member_id, direction, ref_type, ref_id, points, balance_after, operator_id, remark
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, member_id, direction, ref_type, ref_id, points, balance_after,
               operator_id, remark, created_at`,
    [
      entry.memberId,
      entry.direction,
      entry.refType,
      entry.refId || null,
      entry.points,
      entry.balanceAfter,
      entry.operatorId,
      entry.remark || null
    ]
  );
  return rows[0];
}

async function listPointLedger(memberId, pagination, db) {
  const offset = (pagination.page - 1) * pagination.pageSize;
  const totalRes = await db.query(
    'SELECT COUNT(*)::int AS total FROM point_ledger WHERE member_id = $1',
    [memberId]
  );
  const { rows } = await db.query(
    `SELECT id, member_id, direction, ref_type, ref_id, points, balance_after,
            operator_id, remark, created_at
       FROM point_ledger
      WHERE member_id = $1
      ORDER BY created_at DESC, id DESC
      LIMIT $2 OFFSET $3`,
    [memberId, pagination.pageSize, offset]
  );
  return { total: totalRes.rows[0].total, items: rows };
}

async function sumPointLedger(memberId, db) {
  const { rows } = await db.query(
    `SELECT COALESCE(SUM(CASE WHEN direction = 'IN' THEN points ELSE -points END), 0)::int AS n
       FROM point_ledger WHERE member_id = $1`,
    [memberId]
  );
  return rows[0].n;
}

module.exports = {
  lockStoredBalance,
  addStoredBalance,
  subtractStoredBalance,
  insertStoredLedger,
  lockDebtBalance,
  addDebtBalance,
  addDebtBalanceWithinLimit,
  subtractDebtBalance,
  insertDebtLedger,
  latestPointBalance,
  findPointLedgerByRef,
  insertPointLedger,
  listPointLedger,
  sumPointLedger
};
