const PUBLIC_COLUMNS = `
  id, username, display_name, role, store_id, status,
  fail_count, locked_until, created_at, updated_at
`;

async function findById(id, db) {
  const { rows } = await db.query(
    `SELECT ${PUBLIC_COLUMNS} FROM users WHERE id = $1`,
    [id]
  );
  return rows[0] || null;
}

async function findAuthById(id, db) {
  const { rows } = await db.query(
    `SELECT id, username, password_hash, display_name, role, store_id, status, fail_count, locked_until
       FROM users WHERE id = $1`,
    [id]
  );
  return rows[0] || null;
}

async function findAuthByUsername(username, db) {
  const { rows } = await db.query(
    `SELECT id, username, password_hash, display_name, role, store_id, status, fail_count, locked_until
       FROM users WHERE username = $1`,
    [username]
  );
  return rows[0] || null;
}

async function findAuthByUsernameForUpdate(username, db) {
  const { rows } = await db.query(
    `SELECT id, username, password_hash, display_name, role, store_id, status, fail_count, locked_until
       FROM users WHERE username = $1 FOR UPDATE`,
    [username]
  );
  return rows[0] || null;
}

async function findByIdForUpdate(id, db) {
  const { rows } = await db.query(
    `SELECT id, username, password_hash, display_name, role, store_id, status, fail_count, locked_until
       FROM users WHERE id = $1 FOR UPDATE`,
    [id]
  );
  return rows[0] || null;
}

async function insertUser(data, db) {
  const { rows } = await db.query(
    `INSERT INTO users (username, password_hash, display_name, role, store_id, status)
     VALUES ($1, $2, $3, $4, $5, 'ACTIVE')
     RETURNING ${PUBLIC_COLUMNS}`,
    [data.username, data.passwordHash, data.displayName, data.role, data.storeId]
  );
  return rows[0];
}

async function listUsers({ page, pageSize }, db) {
  const offset = (page - 1) * pageSize;
  const totalRes = await db.query('SELECT COUNT(*)::int AS total FROM users');
  const { rows } = await db.query(
    `SELECT ${PUBLIC_COLUMNS}
       FROM users
      ORDER BY id ASC
      LIMIT $1 OFFSET $2`,
    [pageSize, offset]
  );
  return { total: totalRes.rows[0].total, items: rows };
}

async function updateStatus(id, status, db) {
  const { rows } = await db.query(
    `UPDATE users
        SET status = $1::varchar,
            fail_count = CASE WHEN $1::varchar = 'ACTIVE' THEN 0 ELSE fail_count END,
            locked_until = CASE WHEN $1::varchar = 'ACTIVE' THEN NULL ELSE locked_until END,
            updated_at = NOW()
      WHERE id = $2
      RETURNING ${PUBLIC_COLUMNS}`,
    [status, id]
  );
  return rows[0] || null;
}

async function updateRole(id, role, storeId, db) {
  const { rows } = await db.query(
    `UPDATE users
        SET role = $1,
            store_id = $2,
            updated_at = NOW()
      WHERE id = $3
      RETURNING ${PUBLIC_COLUMNS}`,
    [role, storeId, id]
  );
  return rows[0] || null;
}

async function updatePassword(id, passwordHash, db) {
  const { rows } = await db.query(
    `UPDATE users
        SET password_hash = $1,
            fail_count = 0,
            locked_until = NULL,
            updated_at = NOW()
      WHERE id = $2
      RETURNING ${PUBLIC_COLUMNS}`,
    [passwordHash, id]
  );
  return rows[0] || null;
}

async function recordLoginFailure(id, failCount, lockedUntil, db) {
  await db.query(
    `UPDATE users
        SET fail_count = $1,
            locked_until = $2,
            updated_at = NOW()
      WHERE id = $3`,
    [failCount, lockedUntil, id]
  );
}

async function clearLoginFailures(id, db) {
  await db.query(
    `UPDATE users
        SET fail_count = 0,
            locked_until = NULL,
            updated_at = NOW()
      WHERE id = $1`,
    [id]
  );
}

async function countActiveOwners(db) {
  const { rows } = await db.query(
    `SELECT COUNT(*)::int AS n FROM users WHERE role = 'OWNER' AND status = 'ACTIVE'`
  );
  return rows[0].n;
}

async function storeExists(storeId, db) {
  const { rows } = await db.query('SELECT id FROM stores WHERE id = $1', [storeId]);
  return Boolean(rows[0]);
}

function toPublicUser(row) {
  if (!row) {
    return null;
  }
  return {
    id: row.id,
    username: row.username,
    display_name: row.display_name,
    role: row.role,
    store_id: row.store_id,
    status: row.status,
    fail_count: row.fail_count,
    locked_until: row.locked_until,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

module.exports = {
  findById,
  findAuthById,
  findAuthByUsername,
  findAuthByUsernameForUpdate,
  findByIdForUpdate,
  insertUser,
  listUsers,
  updateStatus,
  updateRole,
  updatePassword,
  recordLoginFailure,
  clearLoginFailures,
  countActiveOwners,
  storeExists,
  toPublicUser
};
