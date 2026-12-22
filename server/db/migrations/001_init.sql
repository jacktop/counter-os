-- 账号
CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  username      VARCHAR(20) NOT NULL UNIQUE,
  password_hash VARCHAR(100) NOT NULL,
  display_name  VARCHAR(30) NOT NULL,
  role          VARCHAR(20) NOT NULL CHECK (role IN ('OWNER','MEMBER_OWNER','MANAGER','CASHIER','WAITER')),
  store_id      INTEGER NULL,
  status        VARCHAR(10) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED')),
  fail_count    INTEGER NOT NULL DEFAULT 0,
  locked_until  TIMESTAMPTZ NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_users_store CHECK (
    (role IN ('MANAGER','CASHIER','WAITER') AND store_id IS NOT NULL) OR
    (role IN ('OWNER','MEMBER_OWNER') AND store_id IS NULL)
  )
);
CREATE INDEX IF NOT EXISTS idx_users_status ON users(status);
CREATE INDEX IF NOT EXISTS idx_users_store ON users(store_id);

-- 门店
CREATE TABLE IF NOT EXISTS stores (
  id                   SERIAL PRIMARY KEY,
  code                 VARCHAR(20) NOT NULL UNIQUE,
  name                 VARCHAR(50) NOT NULL,
  address              VARCHAR(200) NULL,
  phone                VARCHAR(20) NULL,
  status               VARCHAR(10) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','CLOSED')),
  business_day_cutoff  VARCHAR(5) NOT NULL DEFAULT '03:00',
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 桌台
CREATE TABLE IF NOT EXISTS dining_tables (
  id               SERIAL PRIMARY KEY,
  store_id         INTEGER NOT NULL REFERENCES stores(id),
  area             VARCHAR(20) NULL,
  table_no         VARCHAR(20) NOT NULL,
  seat_count       INTEGER NOT NULL CHECK (seat_count >= 1),
  status           VARCHAR(10) NOT NULL DEFAULT 'FREE' CHECK (status IN ('FREE','SEATED','ORDERED')),
  current_order_id INTEGER NULL,
  seated_at        TIMESTAMPTZ NULL,
  guest_count      INTEGER NULL CHECK (guest_count IS NULL OR guest_count >= 1),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (store_id, table_no)
);
CREATE INDEX IF NOT EXISTS idx_tables_store_status ON dining_tables(store_id, status);

-- 菜品分类
CREATE TABLE IF NOT EXISTS menu_categories (
  id         SERIAL PRIMARY KEY,
  name       VARCHAR(30) NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  status     VARCHAR(10) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ARCHIVED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 菜品
CREATE TABLE IF NOT EXISTS menu_items (
  id            SERIAL PRIMARY KEY,
  category_id   INTEGER NOT NULL REFERENCES menu_categories(id),
  code          VARCHAR(20) NOT NULL UNIQUE,
  name          VARCHAR(50) NOT NULL,
  unit          VARCHAR(10) NOT NULL,
  price_fen     BIGINT NOT NULL CHECK (price_fen > 0),
  is_seasonal   BOOLEAN NOT NULL DEFAULT FALSE,
  seasonal_from DATE NULL,
  seasonal_to   DATE NULL,
  status        VARCHAR(10) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ARCHIVED')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_seasonal CHECK (
    (is_seasonal = FALSE) OR
    (is_seasonal = TRUE AND seasonal_from IS NOT NULL AND seasonal_to IS NOT NULL AND seasonal_to >= seasonal_from)
  )
);
CREATE INDEX IF NOT EXISTS idx_items_category ON menu_items(category_id);
CREATE INDEX IF NOT EXISTS idx_items_status ON menu_items(status);

-- 做法与忌口选项
CREATE TABLE IF NOT EXISTS item_options (
  id          SERIAL PRIMARY KEY,
  item_id     INTEGER NULL REFERENCES menu_items(id),
  option_type VARCHAR(10) NOT NULL CHECK (option_type IN ('COOKING','AVOID')),
  label       VARCHAR(20) NOT NULL,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  status      VARCHAR(10) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ARCHIVED')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_options_item ON item_options(item_id, option_type);

-- 门店菜品状态
CREATE TABLE IF NOT EXISTS store_items (
  id              SERIAL PRIMARY KEY,
  store_id        INTEGER NOT NULL REFERENCES stores(id),
  item_id         INTEGER NOT NULL REFERENCES menu_items(id),
  listed          BOOLEAN NOT NULL DEFAULT TRUE,
  sold_out        BOOLEAN NOT NULL DEFAULT FALSE,
  sold_out_reason VARCHAR(100) NULL,
  sold_out_at     TIMESTAMPTZ NULL,
  updated_by      INTEGER NOT NULL REFERENCES users(id),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (store_id, item_id)
);
CREATE INDEX IF NOT EXISTS idx_store_items_lookup ON store_items(store_id, item_id, listed, sold_out);

-- 菜单版本
CREATE TABLE IF NOT EXISTS menu_versions (
  store_id   INTEGER PRIMARY KEY REFERENCES stores(id),
  version    INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 会员等级
CREATE TABLE IF NOT EXISTS member_levels (
  id                SERIAL PRIMARY KEY,
  name              VARCHAR(20) NOT NULL UNIQUE,
  discount_rate_bp  INTEGER NOT NULL CHECK (discount_rate_bp BETWEEN 1000 AND 10000),
  sort_order        INTEGER NOT NULL DEFAULT 0,
  status            VARCHAR(10) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ARCHIVED')),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 会员（不含余额）
CREATE TABLE IF NOT EXISTS members (
  id          SERIAL PRIMARY KEY,
  member_code VARCHAR(20) NOT NULL UNIQUE,
  phone       VARCHAR(11) NOT NULL UNIQUE,
  name        VARCHAR(30) NULL,
  level_id    INTEGER NOT NULL REFERENCES member_levels(id),
  status      VARCHAR(10) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_members_phone ON members(phone);

-- 储值余额（派生数据，可由 stored_ledger 重建）
CREATE TABLE IF NOT EXISTS stored_balance (
  member_id   INTEGER PRIMARY KEY REFERENCES members(id),
  balance_fen BIGINT NOT NULL DEFAULT 0 CHECK (balance_fen >= 0),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 储值流水（只追加）
CREATE TABLE IF NOT EXISTS stored_ledger (
  id                SERIAL PRIMARY KEY,
  member_id         INTEGER NOT NULL REFERENCES members(id),
  direction         VARCHAR(3) NOT NULL CHECK (direction IN ('IN','OUT')),
  ref_type          VARCHAR(20) NOT NULL CHECK (ref_type IN ('RECHARGE','CONSUME','REFUND','ADJUST')),
  ref_id            INTEGER NULL,
  amount_fen        BIGINT NOT NULL CHECK (amount_fen > 0),
  balance_after_fen BIGINT NOT NULL CHECK (balance_after_fen >= 0),
  operator_id       INTEGER NOT NULL REFERENCES users(id),
  remark            VARCHAR(200) NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_stored_ledger_member ON stored_ledger(member_id, created_at DESC, id DESC);

-- 挂账余额（派生数据，可由 debt_ledger 重建）
CREATE TABLE IF NOT EXISTS debt_balance (
  member_id   INTEGER PRIMARY KEY REFERENCES members(id),
  balance_fen BIGINT NOT NULL DEFAULT 0 CHECK (balance_fen >= 0),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 挂账流水（只追加）
CREATE TABLE IF NOT EXISTS debt_ledger (
  id                SERIAL PRIMARY KEY,
  member_id         INTEGER NOT NULL REFERENCES members(id),
  direction         VARCHAR(3) NOT NULL CHECK (direction IN ('IN','OUT')),
  ref_type          VARCHAR(20) NOT NULL CHECK (ref_type IN ('ORDER','REPAYMENT','VOID')),
  ref_id            INTEGER NULL,
  amount_fen        BIGINT NOT NULL CHECK (amount_fen > 0),
  balance_after_fen BIGINT NOT NULL CHECK (balance_after_fen >= 0),
  approval_id       INTEGER NULL,
  operator_id       INTEGER NOT NULL REFERENCES users(id),
  remark            VARCHAR(200) NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_debt_approval CHECK (direction <> 'IN' OR approval_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_debt_ledger_member ON debt_ledger(member_id, created_at DESC, id DESC);

-- 积分流水（只追加）
CREATE TABLE IF NOT EXISTS point_ledger (
  id            SERIAL PRIMARY KEY,
  member_id     INTEGER NOT NULL REFERENCES members(id),
  direction     VARCHAR(3) NOT NULL CHECK (direction IN ('IN','OUT')),
  ref_type      VARCHAR(20) NOT NULL CHECK (ref_type IN ('ORDER','DEBT_REPAY','ADJUST','VOID')),
  ref_id        INTEGER NULL,
  points        INTEGER NOT NULL CHECK (points > 0),
  balance_after INTEGER NOT NULL CHECK (balance_after >= 0),
  operator_id   INTEGER NOT NULL REFERENCES users(id),
  remark        VARCHAR(200) NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_point_ledger_member ON point_ledger(member_id, created_at DESC, id DESC);

-- 满减规则
CREATE TABLE IF NOT EXISTS full_reduction_rules (
  id            SERIAL PRIMARY KEY,
  name          VARCHAR(50) NOT NULL,
  threshold_fen BIGINT NOT NULL CHECK (threshold_fen > 0),
  reduce_fen    BIGINT NOT NULL CHECK (reduce_fen > 0),
  status        VARCHAR(10) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ARCHIVED')),
  created_by    INTEGER NOT NULL REFERENCES users(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_reduce_lt_threshold CHECK (reduce_fen < threshold_fen)
);

-- 班次
CREATE TABLE IF NOT EXISTS shifts (
  id                SERIAL PRIMARY KEY,
  store_id          INTEGER NOT NULL REFERENCES stores(id),
  shift_no          VARCHAR(30) NOT NULL,
  business_date     DATE NOT NULL,
  status            VARCHAR(10) NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CLOSED')),
  opened_by         INTEGER NOT NULL REFERENCES users(id),
  opened_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  opening_cash_fen  BIGINT NOT NULL DEFAULT 0 CHECK (opening_cash_fen >= 0),
  closed_by         INTEGER NULL REFERENCES users(id),
  closed_at         TIMESTAMPTZ NULL,
  closing_cash_fen  BIGINT NULL CHECK (closing_cash_fen IS NULL OR closing_cash_fen >= 0),
  expected_cash_fen BIGINT NULL,
  cash_diff_fen     BIGINT NULL,
  diff_reason       VARCHAR(200) NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (store_id, shift_no)
);
-- 同一门店同一时刻只能有一个 OPEN 班次
CREATE UNIQUE INDEX IF NOT EXISTS uq_shifts_open ON shifts(store_id) WHERE status = 'OPEN';
CREATE INDEX IF NOT EXISTS idx_shifts_store_date ON shifts(store_id, business_date);

-- 订单
CREATE TABLE IF NOT EXISTS orders (
  id              SERIAL PRIMARY KEY,
  order_no        VARCHAR(30) NOT NULL,
  store_id        INTEGER NOT NULL REFERENCES stores(id),
  table_id        INTEGER NULL REFERENCES dining_tables(id),
  member_id       INTEGER NULL REFERENCES members(id),
  shift_id        INTEGER NOT NULL REFERENCES shifts(id),
  status          VARCHAR(10) NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','SETTLED','VOIDED')),
  guest_count     INTEGER NULL,
  gross_fen       BIGINT NOT NULL DEFAULT 0 CHECK (gross_fen >= 0),
  discount_type   VARCHAR(20) NOT NULL DEFAULT 'NONE' CHECK (discount_type IN ('NONE','MEMBER','FULL_REDUCTION')),
  discount_fen    BIGINT NOT NULL DEFAULT 0 CHECK (discount_fen >= 0),
  rounding_fen    BIGINT NOT NULL DEFAULT 0 CHECK (rounding_fen >= 0 AND rounding_fen < 100),
  receivable_fen  BIGINT NOT NULL DEFAULT 0 CHECK (receivable_fen >= 0),
  paid_fen        BIGINT NOT NULL DEFAULT 0 CHECK (paid_fen >= 0),
  debt_fen        BIGINT NOT NULL DEFAULT 0 CHECK (debt_fen >= 0),
  opened_by       INTEGER NOT NULL REFERENCES users(id),
  settled_by      INTEGER NULL REFERENCES users(id),
  settled_at      TIMESTAMPTZ NULL,
  voided_by       INTEGER NULL REFERENCES users(id),
  voided_at       TIMESTAMPTZ NULL,
  void_reason     VARCHAR(200) NULL,
  idempotency_key VARCHAR(64) NULL UNIQUE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (store_id, order_no),
  CONSTRAINT chk_receivable CHECK (receivable_fen = gross_fen - discount_fen - rounding_fen),
  CONSTRAINT chk_paid_not_over CHECK (paid_fen <= receivable_fen)
);
CREATE INDEX IF NOT EXISTS idx_orders_store_created ON orders(store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_store_status ON orders(store_id, status);
CREATE INDEX IF NOT EXISTS idx_orders_shift ON orders(shift_id);
CREATE INDEX IF NOT EXISTS idx_orders_member ON orders(member_id);
-- 同一桌台同一时刻只能有一张未结订单
CREATE UNIQUE INDEX IF NOT EXISTS uq_orders_open_table ON orders(table_id) WHERE status = 'OPEN' AND table_id IS NOT NULL;

-- 订单明细
CREATE TABLE IF NOT EXISTS order_lines (
  id                SERIAL PRIMARY KEY,
  order_id          INTEGER NOT NULL REFERENCES orders(id),
  item_id           INTEGER NOT NULL REFERENCES menu_items(id),
  item_name_snapshot VARCHAR(50) NOT NULL,
  unit_price_fen    BIGINT NOT NULL CHECK (unit_price_fen > 0),
  quantity          INTEGER NOT NULL CHECK (quantity >= 1 AND quantity <= 99),
  line_amount_fen   BIGINT NOT NULL CHECK (line_amount_fen = unit_price_fen * quantity),
  cooking_note      VARCHAR(100) NULL,
  avoid_note        VARCHAR(100) NULL,
  status            VARCHAR(10) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','RETURNED')),
  returned_quantity INTEGER NOT NULL DEFAULT 0 CHECK (returned_quantity >= 0 AND returned_quantity <= quantity),
  returned_reason   VARCHAR(100) NULL,
  returned_by       INTEGER NULL REFERENCES users(id),
  returned_at       TIMESTAMPTZ NULL,
  kitchen_printed   BOOLEAN NOT NULL DEFAULT FALSE,
  served            BOOLEAN NOT NULL DEFAULT FALSE,
  created_by        INTEGER NOT NULL REFERENCES users(id),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_order_lines_order ON order_lines(order_id);
CREATE INDEX IF NOT EXISTS idx_order_lines_kitchen ON order_lines(order_id) WHERE kitchen_printed = FALSE;

-- 支付记录
CREATE TABLE IF NOT EXISTS payments (
  id              SERIAL PRIMARY KEY,
  order_id        INTEGER NOT NULL REFERENCES orders(id),
  store_id        INTEGER NOT NULL REFERENCES stores(id),
  shift_id        INTEGER NOT NULL REFERENCES shifts(id),
  method          VARCHAR(10) NOT NULL CHECK (method IN ('CASH','WECHAT','ALIPAY','STORED','DEBT')),
  amount_fen      BIGINT NOT NULL CHECK (amount_fen > 0),
  tendered_fen    BIGINT NULL,
  change_fen      BIGINT NULL,
  channel_ref     VARCHAR(64) NULL,
  status          VARCHAR(10) NOT NULL DEFAULT 'SUCCESS' CHECK (status IN ('SUCCESS','REFUNDED')),
  refunded_fen    BIGINT NOT NULL DEFAULT 0 CHECK (refunded_fen >= 0),
  refund_note     VARCHAR(200) NULL,
  idempotency_key VARCHAR(64) NULL UNIQUE,
  created_by      INTEGER NOT NULL REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_cash_tendered CHECK (
    (method = 'CASH' AND tendered_fen IS NOT NULL AND tendered_fen >= amount_fen
     AND change_fen = tendered_fen - amount_fen)
    OR (method <> 'CASH' AND tendered_fen IS NULL AND change_fen IS NULL)
  )
);
CREATE INDEX IF NOT EXISTS idx_payments_order ON payments(order_id);
CREATE INDEX IF NOT EXISTS idx_payments_shift_method ON payments(shift_id, method);
CREATE INDEX IF NOT EXISTS idx_payments_store_created ON payments(store_id, created_at DESC);

-- 审批单
CREATE TABLE IF NOT EXISTS approvals (
  id              SERIAL PRIMARY KEY,
  approval_no     VARCHAR(30) NOT NULL UNIQUE,
  type            VARCHAR(20) NOT NULL CHECK (type IN ('VOID_ORDER','REOPEN_ORDER','DEBT')),
  store_id        INTEGER NOT NULL REFERENCES stores(id),
  target_id       INTEGER NOT NULL,
  payload_json    TEXT NULL,
  reason          VARCHAR(200) NOT NULL,
  status          VARCHAR(10) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
  requested_by    INTEGER NOT NULL REFERENCES users(id),
  requested_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_by     INTEGER NULL REFERENCES users(id),
  reviewed_at     TIMESTAMPTZ NULL,
  review_comment  VARCHAR(200) NULL,
  idempotency_key VARCHAR(64) NULL UNIQUE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_no_self_approve CHECK (reviewed_by IS NULL OR reviewed_by <> requested_by)
);
CREATE INDEX IF NOT EXISTS idx_approvals_store_status ON approvals(store_id, status, requested_at);
CREATE INDEX IF NOT EXISTS idx_approvals_target ON approvals(type, target_id);
-- 同一订单同一类型只能有一张待审批单
CREATE UNIQUE INDEX IF NOT EXISTS uq_approvals_pending ON approvals(type, target_id) WHERE status = 'PENDING';

-- 日结单
CREATE TABLE IF NOT EXISTS daily_settlements (
  id             SERIAL PRIMARY KEY,
  store_id       INTEGER NOT NULL REFERENCES stores(id),
  business_date  DATE NOT NULL,
  order_count    INTEGER NOT NULL DEFAULT 0 CHECK (order_count >= 0),
  void_count     INTEGER NOT NULL DEFAULT 0 CHECK (void_count >= 0),
  gross_fen      BIGINT NOT NULL DEFAULT 0,
  discount_fen   BIGINT NOT NULL DEFAULT 0,
  rounding_fen   BIGINT NOT NULL DEFAULT 0,
  receivable_fen BIGINT NOT NULL DEFAULT 0,
  cash_fen       BIGINT NOT NULL DEFAULT 0,
  wechat_fen     BIGINT NOT NULL DEFAULT 0,
  alipay_fen     BIGINT NOT NULL DEFAULT 0,
  stored_fen     BIGINT NOT NULL DEFAULT 0,
  debt_fen       BIGINT NOT NULL DEFAULT 0,
  refund_fen     BIGINT NOT NULL DEFAULT 0,
  status         VARCHAR(10) NOT NULL DEFAULT 'AUTO' CHECK (status IN ('AUTO','CONFIRMED','ADJUSTED')),
  generated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  confirmed_by   INTEGER NULL REFERENCES users(id),
  confirmed_at   TIMESTAMPTZ NULL,
  adjust_note    VARCHAR(200) NULL,
  UNIQUE (store_id, business_date)
);

-- 打印任务
CREATE TABLE IF NOT EXISTS print_jobs (
  id           SERIAL PRIMARY KEY,
  store_id     INTEGER NOT NULL REFERENCES stores(id),
  order_id     INTEGER NOT NULL REFERENCES orders(id),
  job_type     VARCHAR(10) NOT NULL CHECK (job_type IN ('RECEIPT','KITCHEN','SHIFT')),
  payload_json TEXT NOT NULL,
  status       VARCHAR(10) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','DONE','FAILED')),
  print_count  INTEGER NOT NULL DEFAULT 0 CHECK (print_count >= 0),
  fail_reason  VARCHAR(200) NULL,
  requested_by INTEGER NOT NULL REFERENCES users(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_print_jobs_order ON print_jobs(order_id);

-- 操作日志（只追加）
CREATE TABLE IF NOT EXISTS operation_log (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  store_id    INTEGER NULL,
  action      VARCHAR(50) NOT NULL,
  target_type VARCHAR(30) NOT NULL,
  target_id   VARCHAR(50) NULL,
  detail_json TEXT NULL,
  ip          VARCHAR(45) NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_log_created ON operation_log(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_log_user ON operation_log(user_id);
CREATE INDEX IF NOT EXISTS idx_log_store ON operation_log(store_id, created_at DESC);

-- 系统配置
CREATE TABLE IF NOT EXISTS system_config (
  key        VARCHAR(50) PRIMARY KEY,
  value      VARCHAR(500) NOT NULL,
  "desc"     VARCHAR(200) NULL,
  updated_by INTEGER NULL REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 收银终端
CREATE TABLE IF NOT EXISTS terminals (
  id                SERIAL PRIMARY KEY,
  store_id          INTEGER NOT NULL REFERENCES stores(id),
  terminal_code     VARCHAR(20) NOT NULL,
  name              VARCHAR(30) NOT NULL,
  printer_name      VARCHAR(100) NULL,
  last_heartbeat_at TIMESTAMPTZ NULL,
  status            VARCHAR(10) NOT NULL DEFAULT 'ONLINE' CHECK (status IN ('ONLINE','OFFLINE')),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (store_id, terminal_code)
);

-- 初始系统配置
INSERT INTO system_config (key, value, "desc") VALUES
  ('debt.limit_fen', '50000', '单个会员挂账余额上限，单位分，默认 500 元'),
  ('points.per_yuan', '1', '每 1 元实收累计的积分数'),
  ('menu.push_timeout_ms', '2000', '菜单变更推送到前厅的超时上限')
ON CONFLICT (key) DO NOTHING;
