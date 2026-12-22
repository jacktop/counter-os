-- WP-04：为既有门店补齐菜单版本行，不改 001 表结构。
INSERT INTO menu_versions (store_id, version)
SELECT id, 1 FROM stores
ON CONFLICT (store_id) DO NOTHING;
