-- WP-03：桌台不可物理删除，只能停用。001_init.sql 未提供停用字段，本迁移补齐。
ALTER TABLE dining_tables
  ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT TRUE;

CREATE INDEX IF NOT EXISTS idx_tables_store_enabled
  ON dining_tables(store_id, enabled);
