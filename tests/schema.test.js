const { createTestPool, resetDatabase } = require('./helpers');

const EXPECTED_TABLES = [
  'users',
  'stores',
  'dining_tables',
  'menu_categories',
  'menu_items',
  'item_options',
  'store_items',
  'menu_versions',
  'member_levels',
  'members',
  'stored_balance',
  'stored_ledger',
  'debt_balance',
  'debt_ledger',
  'point_ledger',
  'full_reduction_rules',
  'shifts',
  'orders',
  'order_lines',
  'payments',
  'approvals',
  'daily_settlements',
  'print_jobs',
  'operation_log',
  'system_config',
  'terminals'
];

describe('001_init.sql', () => {
  let pool;
  let migrate;

  beforeAll(async () => {
    pool = createTestPool();
    await resetDatabase(pool);
    ({ migrate } = require('../server/db/migrate'));
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  it('可重复执行并建出全部 26 张表、约束、索引与初始配置', async () => {
    await migrate(pool);
    await migrate(pool);

    const tables = await pool.query(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`
    );
    const names = tables.rows.map((r) => r.tablename);
    expect(names.sort()).toEqual([...EXPECTED_TABLES].sort());
    expect(names).toHaveLength(26);

    const moneyCols = await pool.query(`
      SELECT table_name, column_name, data_type
      FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name LIKE '%_fen'
    `);
    expect(moneyCols.rows.length).toBeGreaterThan(0);
    for (const col of moneyCols.rows) {
      expect(col.data_type).toBe('bigint');
    }

    const floatCols = await pool.query(`
      SELECT table_name, column_name, data_type
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND data_type IN ('real', 'double precision')
    `);
    expect(floatCols.rows).toEqual([]);

    const indexes = await pool.query(`
      SELECT indexname FROM pg_indexes WHERE schemaname = 'public'
    `);
    const indexNames = indexes.rows.map((r) => r.indexname);
    expect(indexNames).toEqual(expect.arrayContaining([
      'idx_users_status',
      'idx_users_store',
      'idx_tables_store_status',
      'idx_items_category',
      'idx_items_status',
      'idx_options_item',
      'idx_store_items_lookup',
      'idx_members_phone',
      'idx_stored_ledger_member',
      'idx_debt_ledger_member',
      'idx_point_ledger_member',
      'uq_shifts_open',
      'idx_shifts_store_date',
      'idx_orders_store_created',
      'idx_orders_store_status',
      'idx_orders_shift',
      'idx_orders_member',
      'uq_orders_open_table',
      'idx_order_lines_order',
      'idx_order_lines_kitchen',
      'idx_payments_order',
      'idx_payments_shift_method',
      'idx_payments_store_created',
      'idx_approvals_store_status',
      'idx_approvals_target',
      'uq_approvals_pending',
      'idx_print_jobs_order',
      'idx_log_created',
      'idx_log_user',
      'idx_log_store'
    ]));

    const checks = await pool.query(`
      SELECT conname FROM pg_constraint
      WHERE connamespace = 'public'::regnamespace AND contype = 'c'
    `);
    const checkNames = checks.rows.map((r) => r.conname);
    expect(checkNames).toEqual(expect.arrayContaining([
      'chk_users_store',
      'chk_seasonal',
      'chk_debt_approval',
      'chk_reduce_lt_threshold',
      'chk_receivable',
      'chk_paid_not_over',
      'chk_cash_tendered',
      'chk_no_self_approve'
    ]));

    const cfg = await pool.query(
      `SELECT key, value FROM system_config ORDER BY key`
    );
    expect(cfg.rows).toEqual([
      { key: 'debt.limit_fen', value: '50000' },
      { key: 'menu.push_timeout_ms', value: '2000' },
      { key: 'points.per_yuan', value: '1' }
    ]);
  });
});
