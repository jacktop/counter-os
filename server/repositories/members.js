async function findLevelById(id, db) {
  const { rows } = await db.query(
    `SELECT id, name, discount_rate_bp, sort_order, status, created_at, updated_at
       FROM member_levels WHERE id = $1`,
    [id]
  );
  return rows[0] || null;
}

async function findLevelByName(name, db) {
  const { rows } = await db.query(
    `SELECT id, name, discount_rate_bp, sort_order, status, created_at, updated_at
       FROM member_levels WHERE name = $1`,
    [name]
  );
  return rows[0] || null;
}

async function listLevels(status, db) {
  const params = [];
  let where = '';
  if (status) {
    params.push(status);
    where = 'WHERE status = $1';
  }
  const { rows } = await db.query(
    `SELECT id, name, discount_rate_bp, sort_order, status, created_at, updated_at
       FROM member_levels ${where}
      ORDER BY sort_order ASC, id ASC`,
    params
  );
  return rows;
}

async function insertLevel(input, db) {
  const { rows } = await db.query(
    `INSERT INTO member_levels (name, discount_rate_bp, sort_order, status)
     VALUES ($1, $2, $3, 'ACTIVE')
     RETURNING id, name, discount_rate_bp, sort_order, status, created_at, updated_at`,
    [input.name, input.discountRateBp, input.sortOrder]
  );
  return rows[0];
}

async function updateLevel(id, fields, db) {
  const { rows } = await db.query(
    `UPDATE member_levels
        SET name = COALESCE($2, name),
            discount_rate_bp = COALESCE($3, discount_rate_bp),
            sort_order = COALESCE($4, sort_order),
            status = COALESCE($5, status),
            updated_at = NOW()
      WHERE id = $1
      RETURNING id, name, discount_rate_bp, sort_order, status, created_at, updated_at`,
    [id, fields.name, fields.discountRateBp, fields.sortOrder, fields.status]
  );
  return rows[0] || null;
}

async function countMembersByLevel(levelId, db) {
  const { rows } = await db.query(
    'SELECT COUNT(*)::int AS n FROM members WHERE level_id = $1',
    [levelId]
  );
  return rows[0].n;
}

async function nextMemberId(db) {
  const { rows } = await db.query(
    `SELECT nextval(pg_get_serial_sequence('members', 'id')) AS id`
  );
  return Number(rows[0].id);
}

async function insertMember(input, db) {
  const { rows } = await db.query(
    `INSERT INTO members (id, member_code, phone, name, level_id, status)
     VALUES ($1, $2, $3, $4, $5, 'ACTIVE')
     RETURNING id, member_code, phone, name, level_id, status, created_at, updated_at`,
    [input.id, input.memberCode, input.phone, input.name, input.levelId]
  );
  return rows[0];
}

async function insertStoredBalance(memberId, db) {
  await db.query(
    `INSERT INTO stored_balance (member_id, balance_fen) VALUES ($1, 0)`,
    [memberId]
  );
}

async function insertDebtBalance(memberId, db) {
  await db.query(
    `INSERT INTO debt_balance (member_id, balance_fen) VALUES ($1, 0)`,
    [memberId]
  );
}

async function findMemberById(id, db) {
  const { rows } = await db.query(
    `SELECT m.id, m.member_code, m.phone, m.name, m.level_id, m.status, m.created_at, m.updated_at,
            sb.balance_fen, db.balance_fen AS debt_balance_fen,
            lv.name AS level_name, lv.discount_rate_bp, lv.status AS level_status
       FROM members m
       LEFT JOIN stored_balance sb ON sb.member_id = m.id
       LEFT JOIN debt_balance db ON db.member_id = m.id
       LEFT JOIN member_levels lv ON lv.id = m.level_id
      WHERE m.id = $1`,
    [id]
  );
  return rows[0] || null;
}

async function lockMemberById(id, db) {
  const { rows } = await db.query(
    `SELECT id, member_code, phone, name, level_id, status, created_at, updated_at
       FROM members WHERE id = $1 FOR UPDATE`,
    [id]
  );
  return rows[0] || null;
}

async function findByPhone(phone, db) {
  const { rows } = await db.query(
    `SELECT m.id, m.member_code, m.phone, m.name, m.level_id, m.status, m.created_at, m.updated_at,
            lv.name AS level_name, lv.discount_rate_bp
       FROM members m
       LEFT JOIN member_levels lv ON lv.id = m.level_id
      WHERE m.phone = $1`,
    [phone]
  );
  return rows[0] || null;
}

async function findByPhoneLast4(last4, db) {
  const { rows } = await db.query(
    `SELECT m.id, m.member_code, m.phone, m.name, m.level_id, m.status, m.created_at, m.updated_at,
            lv.name AS level_name, lv.discount_rate_bp
       FROM members m
       LEFT JOIN member_levels lv ON lv.id = m.level_id
      WHERE RIGHT(m.phone, 4) = $1
      ORDER BY m.id ASC`,
    [last4]
  );
  return rows;
}

async function findByMemberCode(memberCode, db) {
  const { rows } = await db.query(
    `SELECT m.id, m.member_code, m.phone, m.name, m.level_id, m.status, m.created_at, m.updated_at,
            lv.name AS level_name, lv.discount_rate_bp
       FROM members m
       LEFT JOIN member_levels lv ON lv.id = m.level_id
      WHERE m.member_code = $1`,
    [memberCode]
  );
  return rows[0] || null;
}

async function listMembers(filters, pagination, db) {
  const where = [];
  const params = [];
  if (filters.phone) {
    params.push(`%${filters.phone}%`);
    where.push(`m.phone LIKE $${params.length}`);
  }
  if (filters.status) {
    params.push(filters.status);
    where.push(`m.status = $${params.length}`);
  }
  if (filters.levelId) {
    params.push(filters.levelId);
    where.push(`m.level_id = $${params.length}`);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const totalRes = await db.query(
    `SELECT COUNT(*)::int AS total FROM members m ${whereSql}`,
    params
  );
  const offset = (pagination.page - 1) * pagination.pageSize;
  params.push(pagination.pageSize, offset);
  const { rows } = await db.query(
    `SELECT m.id, m.member_code, m.phone, m.name, m.level_id, m.status, m.created_at, m.updated_at,
            sb.balance_fen, db.balance_fen AS debt_balance_fen,
            lv.name AS level_name, lv.discount_rate_bp
       FROM members m
       LEFT JOIN stored_balance sb ON sb.member_id = m.id
       LEFT JOIN debt_balance db ON db.member_id = m.id
       LEFT JOIN member_levels lv ON lv.id = m.level_id
       ${whereSql}
      ORDER BY m.id DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return { total: totalRes.rows[0].total, items: rows };
}

async function updateMember(id, fields, db) {
  const { rows } = await db.query(
    `UPDATE members
        SET phone = COALESCE($2, phone),
            name = COALESCE($3, name),
            level_id = COALESCE($4, level_id),
            status = COALESCE($5, status),
            updated_at = NOW()
      WHERE id = $1
      RETURNING id, member_code, phone, name, level_id, status, created_at, updated_at`,
    [id, fields.phone, fields.name, fields.levelId, fields.status]
  );
  return rows[0] || null;
}

module.exports = {
  findLevelById,
  findLevelByName,
  listLevels,
  insertLevel,
  updateLevel,
  countMembersByLevel,
  nextMemberId,
  insertMember,
  insertStoredBalance,
  insertDebtBalance,
  findMemberById,
  lockMemberById,
  findByPhone,
  findByPhoneLast4,
  findByMemberCode,
  listMembers,
  updateMember
};
