async function findByKey(key, db) {
  const { rows } = await db.query(
    'SELECT key, value, "desc", updated_by, updated_at FROM system_config WHERE key = $1',
    [key]
  );
  return rows[0] || null;
}

async function updateValue(key, value, db) {
  const { rows } = await db.query(
    `UPDATE system_config
        SET value = $1,
            updated_at = NOW()
      WHERE key = $2
      RETURNING key, value, "desc", updated_by, updated_at`,
    [value, key]
  );
  return rows[0] || null;
}

module.exports = {
  findByKey,
  updateValue
};
