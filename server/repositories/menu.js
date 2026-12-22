async function ensureMenuVersion(storeId, db) {
  await db.query(
    `INSERT INTO menu_versions (store_id, version)
     VALUES ($1, 1)
     ON CONFLICT (store_id) DO NOTHING`,
    [storeId]
  );
}

async function bumpStoreVersion(storeId, db) {
  await ensureMenuVersion(storeId, db);
  const { rows } = await db.query(
    `UPDATE menu_versions
        SET version = version + 1,
            updated_at = NOW()
      WHERE store_id = $1
      RETURNING store_id, version`,
    [storeId]
  );
  return rows[0];
}

async function bumpAllStoreVersions(db) {
  await db.query(
    `INSERT INTO menu_versions (store_id, version)
     SELECT id, 1 FROM stores
     ON CONFLICT (store_id) DO NOTHING`
  );
  const { rows } = await db.query(
    `UPDATE menu_versions
        SET version = version + 1,
            updated_at = NOW()
      RETURNING store_id, version`
  );
  return rows;
}

async function getVersion(storeId, db) {
  await ensureMenuVersion(storeId, db);
  const { rows } = await db.query(
    `SELECT store_id, version FROM menu_versions WHERE store_id = $1`,
    [storeId]
  );
  return rows[0] ? rows[0].version : 1;
}

async function listCategories(db, { includeArchived = false } = {}) {
  const { rows } = await db.query(
    `SELECT id, name, sort_order, status, created_at, updated_at
       FROM menu_categories
      ${includeArchived ? '' : `WHERE status = 'ACTIVE'`}
      ORDER BY sort_order ASC, id ASC`
  );
  return rows;
}

async function findCategory(id, db) {
  const { rows } = await db.query(
    `SELECT id, name, sort_order, status, created_at, updated_at
       FROM menu_categories WHERE id = $1`,
    [id]
  );
  return rows[0] || null;
}

async function insertCategory(input, db) {
  const { rows } = await db.query(
    `INSERT INTO menu_categories (name, sort_order)
     VALUES ($1, $2)
     RETURNING id, name, sort_order, status, created_at, updated_at`,
    [input.name, input.sortOrder]
  );
  return rows[0];
}

async function updateCategory(id, fields, db) {
  const { rows } = await db.query(
    `UPDATE menu_categories
        SET name = $2, sort_order = $3, status = $4, updated_at = NOW()
      WHERE id = $1
      RETURNING id, name, sort_order, status, created_at, updated_at`,
    [id, fields.name, fields.sortOrder, fields.status]
  );
  return rows[0];
}

async function countActiveItemsInCategory(categoryId, db) {
  const { rows } = await db.query(
    `SELECT COUNT(*)::int AS n FROM menu_items WHERE category_id = $1 AND status = 'ACTIVE'`,
    [categoryId]
  );
  return rows[0].n;
}

async function listItems(db, filters = {}) {
  const where = [];
  const params = [];
  if (filters.status) {
    params.push(filters.status);
    where.push(`status = $${params.length}`);
  }
  if (filters.categoryId) {
    params.push(filters.categoryId);
    where.push(`category_id = $${params.length}`);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const { rows } = await db.query(
    `SELECT id, category_id, code, name, unit, price_fen, is_seasonal,
            seasonal_from, seasonal_to, status, created_at, updated_at
       FROM menu_items
       ${whereSql}
      ORDER BY id ASC`,
    params
  );
  return rows;
}

async function findItem(id, db) {
  const { rows } = await db.query(
    `SELECT id, category_id, code, name, unit, price_fen, is_seasonal,
            seasonal_from, seasonal_to, status, created_at, updated_at
       FROM menu_items WHERE id = $1`,
    [id]
  );
  return rows[0] || null;
}

async function insertItem(input, db) {
  const { rows } = await db.query(
    `INSERT INTO menu_items (
       category_id, code, name, unit, price_fen, is_seasonal, seasonal_from, seasonal_to
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, category_id, code, name, unit, price_fen, is_seasonal,
               seasonal_from, seasonal_to, status, created_at, updated_at`,
    [
      input.categoryId,
      input.code,
      input.name,
      input.unit,
      input.priceFen,
      input.isSeasonal,
      input.seasonalFrom,
      input.seasonalTo
    ]
  );
  return rows[0];
}

async function updateItem(id, fields, db) {
  const { rows } = await db.query(
    `UPDATE menu_items
        SET category_id = $2,
            name = $3,
            unit = $4,
            price_fen = $5,
            is_seasonal = $6,
            seasonal_from = $7,
            seasonal_to = $8,
            status = $9,
            updated_at = NOW()
      WHERE id = $1
      RETURNING id, category_id, code, name, unit, price_fen, is_seasonal,
                seasonal_from, seasonal_to, status, created_at, updated_at`,
    [
      id,
      fields.categoryId,
      fields.name,
      fields.unit,
      fields.priceFen,
      fields.isSeasonal,
      fields.seasonalFrom,
      fields.seasonalTo,
      fields.status
    ]
  );
  return rows[0];
}

async function itemReferenced(itemId, db) {
  const { rows } = await db.query(
    `SELECT 1 FROM order_lines WHERE item_id = $1 LIMIT 1`,
    [itemId]
  );
  return rows.length > 0;
}

async function listActiveStoreIds(db) {
  const { rows } = await db.query(`SELECT id FROM stores WHERE status = 'ACTIVE' ORDER BY id`);
  return rows.map((r) => r.id);
}

async function ensureStoreItemsForItem(itemId, actorId, db) {
  await db.query(
    `INSERT INTO store_items (store_id, item_id, listed, sold_out, updated_by)
     SELECT s.id, $1, FALSE, FALSE, $2
       FROM stores s
      WHERE s.status = 'ACTIVE'
     ON CONFLICT (store_id, item_id) DO NOTHING`,
    [itemId, actorId]
  );
}

async function ensureStoreItemsForStore(storeId, actorId, db) {
  await db.query(
    `INSERT INTO store_items (store_id, item_id, listed, sold_out, updated_by)
     SELECT $1, i.id, FALSE, FALSE, $2
       FROM menu_items i
      WHERE i.status = 'ACTIVE'
     ON CONFLICT (store_id, item_id) DO NOTHING`,
    [storeId, actorId]
  );
}

async function listOptions(db, filters = {}) {
  const where = [];
  const params = [];
  if (!filters.includeArchived) {
    where.push(`status = 'ACTIVE'`);
  }
  if (filters.itemId != null) {
    params.push(filters.itemId);
    where.push(`(item_id = $${params.length} OR item_id IS NULL)`);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const { rows } = await db.query(
    `SELECT id, item_id, option_type, label, sort_order, status, created_at
       FROM item_options
       ${whereSql}
      ORDER BY option_type ASC, sort_order ASC, id ASC`,
    params
  );
  return rows;
}

async function findOption(id, db) {
  const { rows } = await db.query(
    `SELECT id, item_id, option_type, label, sort_order, status, created_at
       FROM item_options WHERE id = $1`,
    [id]
  );
  return rows[0] || null;
}

async function findActiveOptionDup(itemId, optionType, label, db) {
  const { rows } = await db.query(
    `SELECT id FROM item_options
      WHERE COALESCE(item_id, 0) = COALESCE($1, 0)
        AND option_type = $2
        AND label = $3
        AND status = 'ACTIVE'
      LIMIT 1`,
    [itemId, optionType, label]
  );
  return rows[0] || null;
}

async function insertOption(input, db) {
  const { rows } = await db.query(
    `INSERT INTO item_options (item_id, option_type, label, sort_order)
     VALUES ($1, $2, $3, $4)
     RETURNING id, item_id, option_type, label, sort_order, status, created_at`,
    [input.itemId, input.optionType, input.label, input.sortOrder]
  );
  return rows[0];
}

async function updateOption(id, fields, db) {
  const { rows } = await db.query(
    `UPDATE item_options
        SET item_id = $2, option_type = $3, label = $4, sort_order = $5, status = $6
      WHERE id = $1
      RETURNING id, item_id, option_type, label, sort_order, status, created_at`,
    [id, fields.itemId, fields.optionType, fields.label, fields.sortOrder, fields.status]
  );
  return rows[0];
}

async function listStoreItems(storeId, db) {
  const { rows } = await db.query(
    `SELECT si.id, si.store_id, si.item_id, si.listed, si.sold_out, si.sold_out_reason,
            si.sold_out_at, si.updated_by, si.updated_at,
            i.code, i.name, i.unit, i.price_fen, i.is_seasonal, i.seasonal_from, i.seasonal_to,
            i.status AS item_status, i.category_id, c.name AS category_name,
            u.display_name AS updated_by_name
       FROM store_items si
       JOIN menu_items i ON i.id = si.item_id
       JOIN menu_categories c ON c.id = i.category_id
       LEFT JOIN users u ON u.id = si.updated_by
      WHERE si.store_id = $1
      ORDER BY c.sort_order ASC, i.id ASC`,
    [storeId]
  );
  return rows;
}

async function findStoreItemById(id, db) {
  const { rows } = await db.query(
    `SELECT si.id, si.store_id, si.item_id, si.listed, si.sold_out, si.sold_out_reason,
            si.sold_out_at, si.updated_by, si.updated_at,
            i.status AS item_status, i.is_seasonal, i.seasonal_from, i.seasonal_to, i.name
       FROM store_items si
       JOIN menu_items i ON i.id = si.item_id
      WHERE si.id = $1`,
    [id]
  );
  return rows[0] || null;
}

async function findStoreItemByStoreAndItem(storeId, itemId, db) {
  const { rows } = await db.query(
    `SELECT si.id, si.store_id, si.item_id, si.listed, si.sold_out, si.sold_out_reason,
            si.sold_out_at, si.updated_by, si.updated_at,
            i.status AS item_status, i.is_seasonal, i.seasonal_from, i.seasonal_to, i.name,
            i.price_fen, i.code
       FROM store_items si
       JOIN menu_items i ON i.id = si.item_id
      WHERE si.store_id = $1 AND si.item_id = $2`,
    [storeId, itemId]
  );
  return rows[0] || null;
}

async function lockStoreItem(id, db) {
  const { rows } = await db.query(
    `SELECT si.id, si.store_id, si.item_id, si.listed, si.sold_out, si.sold_out_reason,
            si.sold_out_at, si.updated_by, si.updated_at,
            i.status AS item_status, i.is_seasonal, i.seasonal_from, i.seasonal_to, i.name
       FROM store_items si
       JOIN menu_items i ON i.id = si.item_id
      WHERE si.id = $1
      FOR UPDATE OF si`,
    [id]
  );
  return rows[0] || null;
}

async function updateListed(id, listed, actorId, db) {
  const { rows } = await db.query(
    `UPDATE store_items
        SET listed = $2, updated_by = $3, updated_at = NOW()
      WHERE id = $1
      RETURNING id, store_id, item_id, listed, sold_out, sold_out_reason, sold_out_at, updated_by, updated_at`,
    [id, listed, actorId]
  );
  return rows[0];
}

async function updateSoldOut(id, soldOut, reason, actorId, db) {
  const { rows } = await db.query(
    `UPDATE store_items
        SET sold_out = $2,
            sold_out_reason = $3,
            sold_out_at = CASE WHEN $2 THEN NOW() ELSE NULL END,
            updated_by = $4,
            updated_at = NOW()
      WHERE id = $1
      RETURNING id, store_id, item_id, listed, sold_out, sold_out_reason, sold_out_at, updated_by, updated_at`,
    [id, soldOut, reason, actorId]
  );
  return rows[0];
}

async function listExpiredListedSeasonal(today, db) {
  const { rows } = await db.query(
    `SELECT i.id AS item_id, i.name, si.id AS store_item_id, si.store_id
       FROM menu_items i
       JOIN store_items si ON si.item_id = i.id
      WHERE i.is_seasonal = TRUE
        AND i.seasonal_to < $1::date
        AND si.listed = TRUE
      ORDER BY i.id, si.store_id`,
    [today]
  );
  return rows;
}

async function unlistIfListed(storeItemId, actorId, db) {
  const { rows } = await db.query(
    `UPDATE store_items
        SET listed = FALSE, updated_by = $2, updated_at = NOW()
      WHERE id = $1 AND listed = TRUE
      RETURNING id, store_id, item_id, listed`,
    [storeItemId, actorId]
  );
  return rows[0] || null;
}

async function findSystemActor(db) {
  const { rows } = await db.query(
    `SELECT id FROM users WHERE role = 'OWNER' AND status = 'ACTIVE' ORDER BY id LIMIT 1`
  );
  return rows[0] || null;
}

async function listVisibleMenu(storeId, today, db) {
  const { rows } = await db.query(
    `SELECT i.id, i.category_id, i.code, i.name, i.unit, i.price_fen,
            i.is_seasonal, i.seasonal_from, i.seasonal_to,
            c.name AS category_name, c.sort_order
       FROM store_items si
       JOIN menu_items i ON i.id = si.item_id
       JOIN menu_categories c ON c.id = i.category_id
      WHERE si.store_id = $1
        AND si.listed = TRUE
        AND si.sold_out = FALSE
        AND i.status = 'ACTIVE'
        AND c.status = 'ACTIVE'
        AND (
          i.is_seasonal = FALSE
          OR (i.seasonal_from <= $2::date AND i.seasonal_to >= $2::date)
        )
      ORDER BY c.sort_order ASC, i.id ASC`,
    [storeId, today]
  );
  return rows;
}

module.exports = {
  ensureMenuVersion,
  bumpStoreVersion,
  bumpAllStoreVersions,
  getVersion,
  listCategories,
  findCategory,
  insertCategory,
  updateCategory,
  countActiveItemsInCategory,
  listItems,
  findItem,
  insertItem,
  updateItem,
  itemReferenced,
  listActiveStoreIds,
  ensureStoreItemsForItem,
  ensureStoreItemsForStore,
  listOptions,
  findOption,
  findActiveOptionDup,
  insertOption,
  updateOption,
  listStoreItems,
  findStoreItemById,
  findStoreItemByStoreAndItem,
  lockStoreItem,
  updateListed,
  updateSoldOut,
  listExpiredListedSeasonal,
  unlistIfListed,
  findSystemActor,
  listVisibleMenu
};
