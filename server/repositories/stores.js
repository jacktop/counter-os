function toPublicStore(row) {
  if (!row) return null;
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    address: row.address,
    phone: row.phone,
    status: row.status,
    business_day_cutoff: row.business_day_cutoff,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

async function findById(id, db) {
  const { rows } = await db.query(
    `SELECT id, code, name, address, phone, status, business_day_cutoff, created_at, updated_at
       FROM stores WHERE id = $1`,
    [id]
  );
  return rows[0] || null;
}

async function findByIdForUpdate(id, db) {
  const { rows } = await db.query(
    `SELECT id, code, name, address, phone, status, business_day_cutoff, created_at, updated_at
       FROM stores WHERE id = $1 FOR UPDATE`,
    [id]
  );
  return rows[0] || null;
}

async function findByCode(code, db) {
  const { rows } = await db.query(
    `SELECT id, code, name, address, phone, status, business_day_cutoff, created_at, updated_at
       FROM stores WHERE code = $1`,
    [code]
  );
  return rows[0] || null;
}

async function listStores({ page, pageSize, selectable, storeId }, db) {
  const where = [];
  const params = [];
  if (selectable) {
    where.push(`status = 'ACTIVE'`);
  }
  if (storeId != null) {
    params.push(storeId);
    where.push(`id = $${params.length}`);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const totalRes = await db.query(`SELECT COUNT(*)::int AS total FROM stores ${whereSql}`, params);
  params.push(pageSize);
  const limitIdx = params.length;
  params.push((page - 1) * pageSize);
  const offsetIdx = params.length;
  const { rows } = await db.query(
    `SELECT id, code, name, address, phone, status, business_day_cutoff, created_at, updated_at
       FROM stores
       ${whereSql}
      ORDER BY id ASC
      LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
    params
  );
  return { total: totalRes.rows[0].total, items: rows };
}

async function insertStore(input, db) {
  const { rows } = await db.query(
    `INSERT INTO stores (code, name, address, phone, status, business_day_cutoff)
     VALUES ($1, $2, $3, $4, 'ACTIVE', $5)
     RETURNING id, code, name, address, phone, status, business_day_cutoff, created_at, updated_at`,
    [input.code, input.name, input.address, input.phone, input.businessDayCutoff]
  );
  return rows[0];
}

async function updateStore(id, fields, db) {
  const { rows } = await db.query(
    `UPDATE stores
        SET name = $2,
            address = $3,
            phone = $4,
            status = $5,
            business_day_cutoff = $6,
            updated_at = NOW()
      WHERE id = $1
      RETURNING id, code, name, address, phone, status, business_day_cutoff, created_at, updated_at`,
    [id, fields.name, fields.address, fields.phone, fields.status, fields.businessDayCutoff]
  );
  return rows[0];
}

module.exports = {
  toPublicStore,
  findById,
  findByIdForUpdate,
  findByCode,
  listStores,
  insertStore,
  updateStore
};
