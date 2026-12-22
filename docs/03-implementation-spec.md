# CounterOS · 实施规格层

> 团队级资产，跨 PRD 复用。本文件是编译时的**叠加层**，不是某份需求的附属品。
> 版本：v1.0 · 2026-12-21 · 适用 PRD 版本：2026-12-21-001

本文档回答一件事：**当 Coding Agent 拿到工作包时，哪些约束已经替它做好了决定。**
凡本文件写明的，Agent 不得自行改选；凡本文件未写明的，Agent 应在实现中保持最小、最常规的取舍，并在交付说明中列出。

---

## 一、技术栈与工程约定

### 1.1 运行时与框架（硬性）

| 项 | 选型 | 版本约束 | 说明 |
|---|---|---|---|
| 运行时 | Node.js | 20.x LTS | 服务端进程 |
| 后端框架 | Express | 4.x | 不使用 Express 5 |
| 数据库 | PostgreSQL | 15.x 及以上 | **多门店云端部署，必须支持行级锁与并发事务** |
| 数据库驱动 | pg | 8.x | 连接池模式 |
| 前端框架 | Vue | 3.x（Composition API + `<script setup>`） | 不使用 Options API |
| 构建工具 | Vite | 5.x | 前端产物输出到 `dist/` |
| 组件库 | Element Plus | 2.x | 中文 locale，收银端与手机端共用一套 |
| 实时通信 | ws | 8.x | 菜单变更推送，WebSocket |
| 参数校验 | zod | 3.x | 请求体/查询参数统一经 zod schema 校验 |
| 鉴权 | jsonwebtoken | 9.x | HS256 |
| 密码哈希 | bcryptjs | 2.x | 纯 JS 实现 |
| 定时任务 | node-cron | 3.x | 时令菜下架、日末对账、备份 |
| 导出 | exceljs | 4.x | 纯 JS，不依赖系统 Office |
| 日志 | pino | 9.x | 结构化输出 |
| 测试 | vitest + supertest | — | 单元测试与接口测试 |

**为什么不用 SQLite**：库存管理系统用的是 SQLite，因为它是单机局域网、单进程、并发极低。本系统是**多门店云端部署**，多家门店的收银机同时写入同一份数据，且存在「同一会员在两台收银机上同时刷储值」这类真实争抢。SQLite 的文件级锁无法支撑这种并发模型。**不得因为「部署简单」而改用 SQLite。**

**关于收银端**：收银机为 Windows 64 位触摸屏，运行 Chrome 或 Edge 全屏访问 Web 应用，**不安装任何原生客户端**。打印、钱箱、扫码枪的驱动由操作系统与浏览器处理，前端通过浏览器打印接口与键盘事件对接。

### 1.2 目录结构（硬性）

```
pos-cloud/
├── package.json
├── scripts/
│   ├── restore.sh                 # F-063 恢复脚本
│   └── backup.sh                  # 定时备份入口
├── data/
│   ├── config.json                # 监听地址、端口、数据库连接
│   ├── backup/YYYYMMDD_HHMMSS/    # 备份产物
│   └── logs/                      # 运行日志
├── server/
│   ├── index.js                   # 进程入口：读配置、起服务、起 WebSocket、起定时任务
│   ├── app.js                     # Express app 组装（中间件顺序在此确定）
│   ├── config.js                  # 配置读取与默认值兜底
│   ├── db/
│   │   ├── pool.js                # 连接池单例
│   │   ├── migrate.js             # 迁移执行器
│   │   └── migrations/001_init.sql
│   ├── middleware/
│   │   ├── auth.js                # 令牌校验 + 账号状态实时校验
│   │   ├── rbac.js                # 角色 → 权限判定
│   │   ├── sensitive.js           # 储值数据字段剥离（F-007）
│   │   ├── idempotency.js         # 幂等键（F-037）
│   │   ├── validate.js            # zod schema 校验
│   │   └── error.js               # 统一错误出口
│   ├── routes/                    # 只做路由绑定与参数校验，不写业务逻辑
│   ├── services/                  # 业务逻辑与事务边界
│   │   ├── discount.js            # 折扣择优（F-028）
│   │   ├── rounding.js            # 抹零（F-029）
│   │   ├── points.js              # 积分（F-043）
│   │   ├── approval-guard.js      # 审批权限（F-052）
│   │   └── payment-channels/      # 支付渠道适配层（F-036）
│   │       ├── index.js           # 注册表
│   │       ├── cash.js
│   │       ├── wechat.js          # 一期为记账实现
│   │       ├── alipay.js          # 一期为记账实现
│   │       ├── stored.js
│   │       └── debt.js
│   ├── repositories/              # SQL 读写，不含业务判断
│   ├── jobs/
│   │   ├── seasonal-expire.js     # F-018
│   │   ├── daily-settlement.js    # F-056
│   │   └── backup.js              # F-063
│   ├── ws/
│   │   └── menu-push.js           # F-019
│   └── utils/
├── web/                           # Vue 源码
│   ├── src/{api,views,components,router,stores,composables,main.js}
│   │   └── composables/useConnectivity.js   # F-064
│   ├── index.html
│   └── vite.config.js
└── dist/                          # web 构建产物，由 Express 静态托管
```

### 1.3 分层依赖方向（硬性）

```
routes  →  services  →  repositories  →  db
```

- **禁止反向引用**：repository 不得 import service，service 不得 import route。
- **事务边界只在 service 层**：`pool.connect()` 与 `BEGIN/COMMIT/ROLLBACK` 必须在 service 里开启，repository 只接收 `client` 参数，不自行开事务。
- **routes 层不写 SQL**，**repositories 层不做业务判断**（如"储值是否足够"属 service）。
- 跨层不得直接透传 `req`/`res` 对象；service 只接收纯数据。

### 1.4 编码约定

- 源码 UTF-8，换行 LF。
- 命名：文件名 kebab-case；JS 变量/函数 camelCase；数据库表名与列名 snake_case；JSON 字段 snake_case。
- 金额**一律整数分**，见 §2.2。
- 所有 SQL 走参数化查询，**禁止字符串拼接 SQL**。
- 事务内不得出现网络 IO（打印、推送、HTTP 调用），这些动作必须在事务提交后执行。

---

## 二、全局数据模型

### 2.1 实体清单

| 实体 | 表名 | 职责 |
|---|---|---|
| 账号 | `users` | 登录身份、角色、归属门店、锁定信息 |
| 门店 | `stores` | 门店档案与营业日切分时刻 |
| 桌台 | `dining_tables` | 桌台档案与实时占用状态 |
| 菜品分类 | `menu_categories` | 分类与排序 |
| 菜品 | `menu_items` | 菜品主数据与时令有效期 |
| 做法与忌口选项 | `item_options` | 可复用的备注标签 |
| 门店菜品状态 | `store_items` | 上架与估清状态，前厅可见性依据 |
| 订单 | `orders` | 订单主表与金额构成 |
| 订单明细 | `order_lines` | 菜品行、备注与出品状态 |
| 支付记录 | `payments` | 每笔支付，组合支付时一单多行 |
| 会员 | `members` | 会员档案，**不含余额** |
| 会员等级 | `member_levels` | 等级与折扣率 |
| 储值余额 | `stored_balance` | 储值余额（派生数据） |
| 储值流水 | `stored_ledger` | 只追加的储值变动 |
| 挂账余额 | `debt_balance` | 挂账余额（派生数据） |
| 挂账流水 | `debt_ledger` | 只追加的挂账变动 |
| 积分流水 | `point_ledger` | 只追加的积分变动 |
| 满减规则 | `full_reduction_rules` | 整单满减配置 |
| 审批单 | `approvals` | 退单、重开、挂账三类审批的统一载体 |
| 班次 | `shifts` | 收银班次与现金实盘 |
| 日结单 | `daily_settlements` | 营业日对账结果 |
| 菜单版本 | `menu_versions` | 每门店一份，前厅缓存校验依据 |
| 打印任务 | `print_jobs` | 小票与后厨单任务 |
| 操作日志 | `operation_log` | 只追加的审计记录 |
| 系统配置 | `system_config` | 全局可调参数 |
| 收银终端 | `terminals` | 终端登记与心跳 |

### 2.2 金额存储规则（关键，务必遵守）

**所有金额字段以「分」的整数存储**，列名统一带 `_fen` 后缀：

```
存储值 = 实际金额（元）× 100，取整
实际金额（元）= 存储值 ÷ 100
```

- 数据库层类型为 `INTEGER`（PostgreSQL 的 `INTEGER` 上限约 2147 万元，即 21.47 万元；**单笔金额与余额一律用 `BIGINT`**），**不得使用 `REAL` / `FLOAT` / `DOUBLE`**。
- 原因：IEEE 754 双精度下 `0.1 + 0.2 !== 0.3`。收银系统一天几千笔交易，浮点累积必然导致账实不符且极难排查。
- 转换只允许发生在两处：`services` 层入库前（×100）与出参前（÷100）。`repositories` 层不做转换。
- 接口出入参一律是**元**（JSON number，最多 2 位小数），Agent 不得让前端传整数分。
- **所有金额运算必须用整数完成**，包括折扣计算、抹零、找零。禁止在任何金额运算中出现浮点乘除。

### 2.3 折扣计算规则（关键，务必遵守）

结账时的折扣计算严格遵循以下算法，**不得自行设计其他算法**：

```
输入：gross_fen（订单原价合计，整数分）、member（可空）、rules（ACTIVE 满减规则列表）

候选 A —— 会员折扣：
    若 member 存在 且 member.level.discount_rate_bp < 10000：
        A_fen = floor( gross_fen × (10000 - discount_rate_bp) / 10000 )
        A_type = 'MEMBER'
    否则不存在候选 A

候选 B —— 满减：
    在 rules 中筛出 threshold_fen <= gross_fen 的规则
    若存在：取 threshold_fen 最大的那条
        B_fen = reduce_fen
        B_type = 'FULL_REDUCTION'
    否则不存在候选 B

择优（严格互斥，只取一个）：
    若只有 A → 采用 A
    若只有 B → 采用 B
    若 A 与 B 都存在 → 比较 A_fen 与 B_fen：
        A_fen >  B_fen → 采用 A
        A_fen <  B_fen → 采用 B
        A_fen == B_fen → 采用 A（对会员有利且确定性强）
    若都不存在 → discount_type = 'NONE'，discount_fen = 0

抹零（独立于择优，由收银员手动触发）：
    若触发：
        base_fen = gross_fen - discount_fen
        rounding_fen = base_fen mod 100
        receivable_fen = base_fen - rounding_fen
    若不触发：
        rounding_fen = 0
        receivable_fen = gross_fen - discount_fen
```

**四条不可违反的约束**：

1. 会员折扣与满减**从不同时生效**。`discount_fen` 恒等于被选中那一项的减免额。
2. 满减门槛以**订单原价合计**为判定基数，**不是**折后金额。
3. `A_fen` 的除法用**向下取整**（对顾客不利方向），避免出现"多优惠一分钱"的账实不符。
4. 抹零不参与择优，`rounding_fen` 恒在 0–99 之间。

### 2.4 时间存储规则

- 一律 `TIMESTAMPTZ`，由服务端生成。
- **不接受客户端写入** `created_at` / `updated_at`。
- **营业日不是自然日**：营业日按门店的 `business_day_cutoff` 切分。默认 03:00，意味着凌晨 2 点结的账属于前一个营业日。班次与日结单都按营业日归属。
- 展示时由前端转门店所在时区。

### 2.5 建表 DDL（`server/db/migrations/001_init.sql`）

```sql
-- 账号
CREATE TABLE users (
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
CREATE INDEX idx_users_status ON users(status);
CREATE INDEX idx_users_store ON users(store_id);

-- 门店
CREATE TABLE stores (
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
CREATE TABLE dining_tables (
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
CREATE INDEX idx_tables_store_status ON dining_tables(store_id, status);

-- 菜品分类
CREATE TABLE menu_categories (
  id         SERIAL PRIMARY KEY,
  name       VARCHAR(30) NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  status     VARCHAR(10) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ARCHIVED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 菜品
CREATE TABLE menu_items (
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
CREATE INDEX idx_items_category ON menu_items(category_id);
CREATE INDEX idx_items_status ON menu_items(status);

-- 做法与忌口选项
CREATE TABLE item_options (
  id          SERIAL PRIMARY KEY,
  item_id     INTEGER NULL REFERENCES menu_items(id),
  option_type VARCHAR(10) NOT NULL CHECK (option_type IN ('COOKING','AVOID')),
  label       VARCHAR(20) NOT NULL,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  status      VARCHAR(10) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ARCHIVED')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_options_item ON item_options(item_id, option_type);

-- 门店菜品状态
CREATE TABLE store_items (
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
CREATE INDEX idx_store_items_lookup ON store_items(store_id, item_id, listed, sold_out);

-- 菜单版本
CREATE TABLE menu_versions (
  store_id   INTEGER PRIMARY KEY REFERENCES stores(id),
  version    INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 会员等级
CREATE TABLE member_levels (
  id                SERIAL PRIMARY KEY,
  name              VARCHAR(20) NOT NULL UNIQUE,
  discount_rate_bp  INTEGER NOT NULL CHECK (discount_rate_bp BETWEEN 1000 AND 10000),
  sort_order        INTEGER NOT NULL DEFAULT 0,
  status            VARCHAR(10) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ARCHIVED')),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 会员（不含余额）
CREATE TABLE members (
  id          SERIAL PRIMARY KEY,
  member_code VARCHAR(20) NOT NULL UNIQUE,
  phone       VARCHAR(11) NOT NULL UNIQUE,
  name        VARCHAR(30) NULL,
  level_id    INTEGER NOT NULL REFERENCES member_levels(id),
  status      VARCHAR(10) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_members_phone ON members(phone);

-- 储值余额（派生数据，可由 stored_ledger 重建）
CREATE TABLE stored_balance (
  member_id   INTEGER PRIMARY KEY REFERENCES members(id),
  balance_fen BIGINT NOT NULL DEFAULT 0 CHECK (balance_fen >= 0),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 储值流水（只追加）
CREATE TABLE stored_ledger (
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
CREATE INDEX idx_stored_ledger_member ON stored_ledger(member_id, created_at DESC, id DESC);

-- 挂账余额（派生数据，可由 debt_ledger 重建）
CREATE TABLE debt_balance (
  member_id   INTEGER PRIMARY KEY REFERENCES members(id),
  balance_fen BIGINT NOT NULL DEFAULT 0 CHECK (balance_fen >= 0),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 挂账流水（只追加）
CREATE TABLE debt_ledger (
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
CREATE INDEX idx_debt_ledger_member ON debt_ledger(member_id, created_at DESC, id DESC);

-- 积分流水（只追加）
CREATE TABLE point_ledger (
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
CREATE INDEX idx_point_ledger_member ON point_ledger(member_id, created_at DESC, id DESC);

-- 满减规则
CREATE TABLE full_reduction_rules (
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
CREATE TABLE shifts (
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
CREATE UNIQUE INDEX uq_shifts_open ON shifts(store_id) WHERE status = 'OPEN';
CREATE INDEX idx_shifts_store_date ON shifts(store_id, business_date);

-- 订单
CREATE TABLE orders (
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
CREATE INDEX idx_orders_store_created ON orders(store_id, created_at DESC);
CREATE INDEX idx_orders_store_status ON orders(store_id, status);
CREATE INDEX idx_orders_shift ON orders(shift_id);
CREATE INDEX idx_orders_member ON orders(member_id);
-- 同一桌台同一时刻只能有一张未结订单
CREATE UNIQUE INDEX uq_orders_open_table ON orders(table_id) WHERE status = 'OPEN' AND table_id IS NOT NULL;

-- 订单明细
CREATE TABLE order_lines (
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
CREATE INDEX idx_order_lines_order ON order_lines(order_id);
CREATE INDEX idx_order_lines_kitchen ON order_lines(order_id) WHERE kitchen_printed = FALSE;

-- 支付记录
CREATE TABLE payments (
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
CREATE INDEX idx_payments_order ON payments(order_id);
CREATE INDEX idx_payments_shift_method ON payments(shift_id, method);
CREATE INDEX idx_payments_store_created ON payments(store_id, created_at DESC);

-- 审批单
CREATE TABLE approvals (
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
CREATE INDEX idx_approvals_store_status ON approvals(store_id, status, requested_at);
CREATE INDEX idx_approvals_target ON approvals(type, target_id);
-- 同一订单同一类型只能有一张待审批单
CREATE UNIQUE INDEX uq_approvals_pending ON approvals(type, target_id) WHERE status = 'PENDING';

-- 日结单
CREATE TABLE daily_settlements (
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
CREATE TABLE print_jobs (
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
CREATE INDEX idx_print_jobs_order ON print_jobs(order_id);

-- 操作日志（只追加）
CREATE TABLE operation_log (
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
CREATE INDEX idx_log_created ON operation_log(created_at DESC);
CREATE INDEX idx_log_user ON operation_log(user_id);
CREATE INDEX idx_log_store ON operation_log(store_id, created_at DESC);

-- 系统配置
CREATE TABLE system_config (
  key        VARCHAR(50) PRIMARY KEY,
  value      VARCHAR(500) NOT NULL,
  desc       VARCHAR(200) NULL,
  updated_by INTEGER NULL REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 收银终端
CREATE TABLE terminals (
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
INSERT INTO system_config (key, value, desc) VALUES
  ('debt.limit_fen', '50000', '单个会员挂账余额上限，单位分，默认 500 元'),
  ('points.per_yuan', '1', '每 1 元实收累计的积分数'),
  ('menu.push_timeout_ms', '2000', '菜单变更推送到前厅的超时上限');
```

### 2.6 全局枚举

| 枚举 | 取值 | 出现位置 |
|---|---|---|
| `UserRole` | `OWNER` / `MEMBER_OWNER` / `MANAGER` / `CASHIER` / `WAITER` | `users.role` |
| `UserStatus` | `ACTIVE` / `DISABLED` | `users.status` |
| `StoreStatus` | `ACTIVE` / `CLOSED` | `stores.status` |
| `TableStatus` | `FREE` / `SEATED` / `ORDERED` | `dining_tables.status` |
| `MenuStatus` | `ACTIVE` / `ARCHIVED` | `menu_categories.status`、`menu_items.status`、`item_options.status` |
| `OptionType` | `COOKING` / `AVOID` | `item_options.option_type` |
| `OrderStatus` | `OPEN` / `SETTLED` / `VOIDED` | `orders.status` |
| `OrderLineStatus` | `ACTIVE` / `RETURNED` | `order_lines.status` |
| `DiscountType` | `NONE` / `MEMBER` / `FULL_REDUCTION` | `orders.discount_type` |
| `PayMethod` | `CASH` / `WECHAT` / `ALIPAY` / `STORED` / `DEBT` | `payments.method` |
| `PayStatus` | `SUCCESS` / `REFUNDED` | `payments.status` |
| `LedgerDirection` | `IN` / `OUT` | 三张流水表的 `direction` |
| `StoredRefType` | `RECHARGE` / `CONSUME` / `REFUND` / `ADJUST` | `stored_ledger.ref_type` |
| `DebtRefType` | `ORDER` / `REPAYMENT` / `VOID` | `debt_ledger.ref_type` |
| `PointRefType` | `ORDER` / `DEBT_REPAY` / `ADJUST` / `VOID` | `point_ledger.ref_type` |
| `ApprovalType` | `VOID_ORDER` / `REOPEN_ORDER` / `DEBT` | `approvals.type` |
| `ApprovalStatus` | `PENDING` / `APPROVED` / `REJECTED` | `approvals.status` |
| `ShiftStatus` | `OPEN` / `CLOSED` | `shifts.status` |
| `SettlementStatus` | `AUTO` / `CONFIRMED` / `ADJUSTED` | `daily_settlements.status` |
| `PrintJobType` | `RECEIPT` / `KITCHEN` / `SHIFT` | `print_jobs.job_type` |
| `PrintStatus` | `PENDING` / `DONE` / `FAILED` | `print_jobs.status` |
| `TerminalStatus` | `ONLINE` / `OFFLINE` | `terminals.status` |

枚举值**一律大写**，不得在代码中另立一套小写或中文取值。

### 2.7 全局状态机

```
users.status:           ACTIVE ⇄ DISABLED                    （双向）
stores.status:          ACTIVE → CLOSED                      （单向）
dining_tables.status:   FREE → SEATED → ORDERED → FREE       （循环）
menu_items.status:      ACTIVE → ARCHIVED                    （单向）
orders.status:          OPEN → SETTLED → VOIDED              （单向；已结账作废仅经审批）
                        OPEN → VOIDED                        （仅空单取消：无订单行且未收款）
order_lines.status:     ACTIVE → RETURNED                    （单向）
payments.status:        SUCCESS → REFUNDED                   （单向，仅经审批）
approvals.status:       PENDING → APPROVED / REJECTED        （单向）
shifts.status:          OPEN → CLOSED                        （单向）
daily_settlements.status: AUTO → CONFIRMED / ADJUSTED        （单向）
store_items.listed:     true ⇄ false                         （双向）
store_items.sold_out:   true ⇄ false                         （双向）
三张流水表:             无状态，只追加
operation_log:          无状态，只追加
```

### 2.8 全局不变量（必须成立，测试需覆盖）

1. **订单金额自洽**：`orders.receivable_fen = gross_fen - discount_fen - rounding_fen`，且 `paid_fen <= receivable_fen`。
2. **订单明细汇总**：`orders.gross_fen` 恒等于该订单全部 `status='ACTIVE'` 且扣减 `returned_quantity` 后的金额之和。
3. **支付汇总**：`orders.paid_fen` 恒等于该订单全部 `status='SUCCESS'` 的 `payments.amount_fen` 之和。
4. **储值余额一致**：对任意会员，`stored_balance.balance_fen` 恒等于其全部 `stored_ledger` 中 IN 金额之和减 OUT 金额之和。
5. **挂账余额一致**：对任意会员，`debt_balance.balance_fen` 恒等于其全部 `debt_ledger` 中 IN 金额之和减 OUT 金额之和。
6. **积分余额一致**：对任意会员，最新一条 `point_ledger.balance_after` 恒等于其全部积分流水的方向汇总。
7. **余额非负**：储值余额、挂账余额、积分余额均 ≥ 0，由 CHECK 约束兜底；业务层必须在写入前判定。
8. **流水只追加**：三张流水表与 `operation_log` 不存在任何 UPDATE 或 DELETE 语句。
9. **单据不物理删除**：订单作废只改 `status`，原记录保留；订单行退菜只改 `status` 与 `returned_quantity`。
10. **挂账必有审批**：每条 `direction='IN'` 的 `debt_ledger` 记录必关联一张 `approvals` 记录。
11. **审批不得自批**：`approvals.reviewed_by <> approvals.requested_by`，由 CHECK 约束兜底。
12. **一桌一单**：同一桌台同一时刻至多一张 `status='OPEN'` 的订单。
13. **一店一班**：同一门店同一时刻至多一个 `status='OPEN'` 的班次。
14. **一单一审**：同一订单同一审批类型同一时刻至多一张 `PENDING` 的审批单。
15. **折扣互斥**：`orders.discount_type` 为 `NONE` 时 `discount_fen = 0`；为 `MEMBER` 或 `FULL_REDUCTION` 时 `discount_fen > 0`，且该金额等于被选中那一项的减免额。

### 2.9 单据号生成规则

- 订单号：`ORD-YYYYMMDD-NNNN`，`NNNN` 为四位日内序号，从 `0001` 起，**同门店内唯一**。
- 班次号：`SHF-YYYYMMDD-NNN`，三位日内序号。
- 审批单号：`APV-YYYYMMDD-NNNN`，四位日内序号，**全局唯一**。
- 日期取**服务端本地日期**，不是 UTC 日期。
- 生成必须在事务内完成，依赖 UNIQUE 约束兜底；并发冲突时重试最多 3 次，仍失败返回 50001。
- **客户端不得指定单据号**，传入即视为参数错误（40001）。

---

## 三、接口契约规范

### 3.1 基础约定

| 项 | 约定 |
|---|---|
| 基础路径 | `/api/v1` |
| 认证 | `Authorization: Bearer <token>`，除登录与健康检查外全部必需 |
| 内容类型 | 请求与响应一律 `application/json; charset=utf-8` |
| 字段命名 | **snake_case**，与数据库列名一致 |
| 时间格式 | ISO 8601 带时区字符串 |
| 金额格式 | JSON number，单位**元**，最多 2 位小数 |
| 字符集 | UTF-8 |

### 3.2 统一响应包

**成功**（HTTP 200）：

```json
{ "code": 0, "message": "ok", "data": { } }
```

**失败**（HTTP 4xx / 5xx）：

```json
{
  "code": 40001,
  "message": "参数校验失败",
  "data": null,
  "errors": [ { "field": "quantity", "message": "必须大于 0" } ]
}
```

- `errors` 仅在 `code = 40001` 时出现，其他错误码省略该字段。
- **HTTP 状态码必须与业务码语义一致**，不得一律返回 200 再靠 body 里的 code 区分。
- `message` 为中文可读文案，可直接展示给用户。

### 3.3 分页约定

请求：`?page=1&pageSize=20`（`page` 从 1 起，`pageSize` 默认 20，**上限 200**）

响应：

```json
{
  "code": 0,
  "message": "ok",
  "data": { "total": 137, "page": 1, "pageSize": 20, "items": [ ] }
}
```

- `page < 1` 或 `pageSize > 200` 或非整数 → `40001`。
- 排序由各接口**显式声明**，不接受客户端传 `sortBy` 字段。

### 3.4 幂等约定

所有**写操作接口必须支持** `Idempotency-Key` 请求头：

- 客户端在发起前生成 UUID，随请求发送。
- 服务端将 key 存入对应表的 `idempotency_key`（UNIQUE）。
- 重复 key 命中时，**返回首次创建的结果**（HTTP 200），不重复产生副作用。
- 同一 key 携带不同请求体时返回 `40006`。
- 未传 key 时不做去重（允许，但前端必须传）。
- key 作用域为全局，不区分用户。

必须支持幂等的接口：开台、下单、支付、结账、取消空单、审批提交、审批处理、挂账还款。

### 3.5 错误码全表

| 码 | HTTP | 语义 | 出现场景 |
|---|---|---|---|
| 0 | 200 | 成功 | — |
| 40001 | 400 | 参数校验失败 | 字段规则、分页参数、非法单据号指定 |
| 40002 | 400 | 不能停用当前登录账号 | F-002 |
| 40003 | 400 | 必须保留至少一个老板账号 | F-002、F-003 |
| 40006 | 400 | 幂等键已被不同请求占用 | F-037 |
| 40101 | 401 | 未认证或令牌无效 | 所有受保护接口 |
| 40102 | 401 | 令牌已过期 | 所有受保护接口 |
| 40103 | 401 | 账号或密码错误 | F-004、F-005 |
| 40104 | 401 | 账号已停用 | F-004 |
| 40105 | 401 | 账号已锁定 | F-004 |
| 40301 | 403 | 无权限 | 所有越权访问 |
| 40302 | 403 | 无权限查看储值数据 | F-007、F-041、F-042、F-047 |
| 40401 | 404 | 资源不存在 | 各查询与操作接口 |
| 40901 | 409 | 用户名已存在 | F-001 |
| 40902 | 409 | 门店编码已存在 | F-008 |
| 40903 | 409 | 桌号已存在 | F-009 |
| 40904 | 409 | 桌台已被占用 | F-009、F-010 |
| 40905 | 409 | 终端编号已存在 | F-012 |
| 40906 | 409 | 分类名已存在 | F-013 |
| 40907 | 409 | 分类下仍有菜品 | F-013 |
| 40908 | 409 | 菜品编码已存在 | F-014 |
| 40909 | 409 | 资源被引用，不可删除 | F-014 |
| 40910 | 409 | 选项已存在 | F-015 |
| 40911 | 409 | 菜品已归档，不可上架 | F-016 |
| 40912 | 409 | 菜品未上架，无需估清 | F-017 |
| 40913 | 409 | 桌台尚未带位或已有订单 | F-021 |
| 40914 | 409 | 该桌台已有未结订单 | F-021 |
| 40915 | 409 | 本门店没有进行中的班次 | F-021 |
| 40916 | 409 | 菜品在本店未上架 | F-022 |
| 40917 | 409 | 菜品已估清 | F-022、F-023 |
| 40918 | 409 | 菜品已下架 | F-022 |
| 40919 | 409 | 订单已结账或已作废 | F-022~F-024、F-031~F-035、F-039、F-045、F-060、F-065 |
| 40920 | 409 | 退回数量超过已点数量 | F-024 |
| 40921 | 409 | 该菜品已全部退回 | F-024、F-027 |
| 40922 | 409 | 该菜品尚未下单到后厨 | F-027 |
| 40923 | 409 | 支付金额超过应收 | F-031~F-034、F-045 |
| 40924 | 409 | 储值支付需先绑定会员 | F-033、F-045 |
| 40925 | 409 | 储值余额不足 | F-033、F-046 |
| 40926 | 409 | 会员已停用 | F-033、F-039、F-043 |
| 40927 | 409 | 尚有未收金额 | F-035 |
| 40928 | 409 | 有菜品尚未下发后厨 | F-035 |
| 40929 | 409 | 手机号已注册会员 | F-038 |
| 40930 | 409 | 匹配到多个会员 | F-039 |
| 40931 | 409 | 等级名已存在 | F-040 |
| 40932 | 409 | 该等级下仍有会员 | F-040 |
| 40933 | 409 | 积分余额不足，不可扣减 | F-044 |
| 40934 | 409 | 挂账已达上限 | F-045 |
| 40935 | 409 | 不可审批自己提交的申请 | F-045、F-049、F-050、F-052 |
| 40936 | 409 | 还款金额超过挂账余额 | F-046 |
| 40937 | 409 | 该会员无挂账 | F-046 |
| 40938 | 409 | 订单状态不满足要求 | F-035、F-048~F-050、F-065 |
| 40939 | 409 | 该订单已有待审批的申请 | F-048、F-050 |
| 40940 | 409 | 该申请已处理 | F-049 |
| 40941 | 409 | 本门店已有未交班的班次 | F-054 |
| 40942 | 409 | 本班次仍有未结账订单 | F-055 |
| 40943 | 409 | 该班次已交班 | F-055 |
| 40944 | 409 | 该营业日已对账 | F-056 |
| 40945 | 409 | 该营业日仍有未交班班次 | F-056 |
| 40946 | 409 | 该日结单已确认 | F-057 |
| 50001 | 500 | 内部错误 | 事务失败等 |
| 50002 | 500 | 导出结果超过 10 万行 | F-058、F-059 |
| 50004 | 500 | 配置读取失败 | F-062 |
| 50005 | 500 | 数据库连接失败 | F-062 |
| 50006 | 500 | 打印失败 | F-026、F-060、F-061 |
| 50007 | 500 | 支付渠道未就绪 | F-036 |
| 50008 | 500 | 备份失败 | F-063 |
| 50009 | 500 | 服务运行中不可恢复数据 | F-063（脚本退出码） |
| 50010 | 500 | 网络已断开 | F-064（前端状态，不经 HTTP） |

**50009 与 50010 不经 HTTP 返回**，分别由恢复脚本与前端状态表达。

### 3.6 鉴权中间件行为（关键）

`middleware/auth.js` 每次请求**必须**完成以下校验，不得只验 JWT 签名：

1. 解析 Bearer 令牌，验签失败 → `40101`；`exp` 已过期 → `40102`。
2. 按令牌中的 `sub` **查询 `users` 表**，取当前 `status`、`role` 与 `store_id`。
3. `status = 'DISABLED'` → `40101`（这是 F-002「停用立即失效」的实现方式）。
4. 用**数据库中的 `role`** 判定权限，不使用令牌里携带的 role（这是 F-003「角色变更立即生效」的实现方式）。
5. 校验通过后把 `{ id, username, role, store_id }` 挂到 `req.user`。

> 代价说明：每次请求多一次主键查询，PostgreSQL 主键查询 < 2ms，对本系统并发规模可接受。**不得为省这一次查询而改用纯无状态 JWT。**

### 3.7 RBAC 判定

`middleware/rbac.js` 暴露 `requireRole(...roles)`，按 `req.user.role` 判定。

**门店隔离规则**：对于 `role` 为 `MANAGER` / `CASHIER` / `WAITER` 的账号，任何涉及 `store_id` 的接口都必须校验 `req.user.store_id === 目标 store_id`，不一致即返回 `40301`。`OWNER` 与 `MEMBER_OWNER` 不受此限制。

**权限矩阵以事实源的 `overview.roles` 与各功能的 `detail.roles` 为准。**

### 3.8 储值数据隔离（关键）

`middleware/sensitive.js` 提供两道防线，**必须同时实现**：

**第一道 · 接口级**：以下四个接口仅 `MEMBER_OWNER` 可调用，其他角色一律 `40302`，响应体中不含任何金额：
- `GET /api/v1/members/{id}/stored-balance`
- `GET /api/v1/members/{id}/stored-ledger`
- `GET /api/v1/members/{id}/debt-balance`
- `GET /api/v1/members/{id}/debt-ledger`

**第二道 · 字段级**：所有返回会员对象的接口，序列化时按 `req.user.role` 剥离字段。**剥离是删除该键，不是置为 null**：

```js
// 正确：字段不存在
{ "id": 12, "member_code": "M0000012", "phone": "138****1234", "level_id": 3 }

// 错误：字段为 null
{ "id": 12, "member_code": "M0000012", "balance_fen": null }
```

受保护字段清单：`stored_balance.balance_fen`、`debt_balance.balance_fen`，以及任何储值流水、挂账流水的聚合值。

**业务提示的隔离**：储值不足、挂账超限等业务提示只说明「不足」「已达上限」，**不得回显具体金额**。例如 `40925` 的 message 是「储值余额不足」，不是「储值余额不足，当前 12.50 元」。

**例外说明**：营业报表中的「储值抵扣合计」属于**营业数据**（当日有多少钱是用储值收的），不是会员隐私，`OWNER` 可见。这与会员储值余额是两回事，不受本节限制。

### 3.9 事务边界

以下操作**必须**在单个数据库事务内完成，任一步失败整体回滚：

| 操作 | 事务内步骤 |
|---|---|
| 开台 | 校验班次 → 条件更新桌台状态 → 插入 orders → 回写桌台 current_order_id → 写日志 |
| 取消空单 | 锁定订单 → 校验 OPEN、未收款、无订单行 → 条件更新 VOIDED → 释放桌台 → 写日志 |
| 下单 | 校验订单状态 → 校验菜品可见性 → 插入 order_lines → 原子累加 orders.gross_fen → 写日志 |
| 退菜 | 锁定订单行 → 校验可退数量 → 累加 returned_quantity → 原子扣减 orders.gross_fen → 写日志 |
| 支付 | 锁定订单 → 校验剩余应收 → 插入 payments → 原子累加 orders.paid_fen → 写日志 |
| 储值支付 | 锁定订单 → 条件扣减储值余额 → 写 stored_ledger → 插入 payments → 累加 paid_fen → 写日志 |
| 结账 | 锁定订单 → 校验订单有菜品 → 校验金额结平 → 更新 orders.status → 释放桌台 → 创建打印任务 → 累计积分 → 写日志 |
| 挂账批准 | 锁定订单 → 条件更新挂账余额 → 写 debt_ledger → 插入 payments(DEBT) → 累加 paid_fen → 更新审批单 → 写日志 |
| 挂账还款 | 条件扣减挂账余额 → 写 debt_ledger → 条件扣减储值余额（若储值还款）→ 补记积分 → 写日志 |
| 退单执行 | 锁定审批单与订单 → 逐笔冲正支付 → 冲减积分 → 更新订单为 VOIDED → 更新审批单 → 写日志 |
| 交班 | 锁定班次 → 校验无未结订单 → 汇总现金收退 → 计算差异 → 更新班次 → 写日志 |

**余额扣减必须用条件更新**，不得"先查后改"：

```sql
-- 储值扣减
UPDATE stored_balance
   SET balance_fen = balance_fen - :amount,
       updated_at  = NOW()
 WHERE member_id   = :mid
   AND balance_fen >= :amount;
-- 影响行数为 0 即表示余额不足，事务回滚并返回 40925

-- 挂账上限校验
UPDATE debt_balance
   SET balance_fen = balance_fen + :amount,
       updated_at  = NOW()
 WHERE member_id   = :mid
   AND balance_fen + :amount <= :limit;
-- 影响行数为 0 即表示超出上限，事务回滚并返回 40934

-- 订单金额累加
UPDATE orders
   SET gross_fen  = gross_fen + :amount,
       updated_at = NOW()
 WHERE id = :oid AND status = 'OPEN';

-- 订单金额扣减（退菜）
UPDATE orders
   SET gross_fen  = gross_fen - :amount,
       updated_at = NOW()
 WHERE id = :oid AND status = 'OPEN' AND gross_fen >= :amount;
```

这些语句同时解决了充足性判定与并发争抢。**禁止**写成 `SELECT` 后在应用层比较再 `UPDATE`——两个并发请求会同时通过检查，把余额扣成负数或把订单金额扣穿。

**关键写操作必须加行锁**：涉及订单状态与金额的操作，事务开始时执行 `SELECT ... FROM orders WHERE id = :oid FOR UPDATE`，锁定该订单行，防止两台收银机并发操作同一订单。

### 3.10 事务外动作

以下动作**不得**放在事务内，必须在事务提交后执行：

- 打印（结账小票、后厨单）
- WebSocket 推送（菜单变更）
- 任何 HTTP 外部调用

这些动作失败时**不回滚业务事务**。打印失败仅把 `print_jobs` 标记为 `FAILED`，订单状态不变；推送失败仅记录告警日志。

### 3.11 菜单实时下发

**版本号机制**：

1. 任何影响前厅可见性的变更（菜品档案、分类、选项、上架、估清、时令到期）在同一事务内执行 `UPDATE menu_versions SET version = version + 1, updated_at = NOW() WHERE store_id = :sid`。
2. 事务提交后，向该门店的全部 WebSocket 连接广播 `{ "type": "menu_changed", "store_id": 12, "version": 87 }`。
3. 推送**只带版本号，不带菜单内容**。收银端收到后自行调用 `GET /api/v1/menu/full` 拉取。

**为什么推送不带内容**：菜单体积可能上万字节，多店广播时带宽与序列化开销都不划算；且推内容会让「推送」与「拉取」两条路径产生数据不一致风险。

**兜底机制**（推送不可靠时的保险）：

1. 收银端每次进入点餐界面前，调用 `GET /api/v1/menu/full` 并比对版本号。
2. WebSocket 断线重连后，**必须**重新拉取全量菜单。
3. 点餐接口在服务端二次校验菜品可见性，不信任客户端缓存。

三条兜底中任意一条生效，都能保证「估清的菜点不进去」。**推送只是体验优化，正确性不依赖推送。**

### 3.12 导出约定

- 使用 `exceljs` 生成 `.xlsx`，流式写出，响应头 `Content-Disposition: attachment; filename="<名称>.xlsx"`（中文文件名需 URL 编码）。
- 表头中文，列顺序与页面一致。
- 结果集超过 10 万行时返回 `50002`，不生成文件。
- 导出内容必须与相同筛选条件下的列表接口结果**完全一致**，包括排序。

---

## 四、非功能指标

| 维度 | 指标 | 说明 |
|---|---|---|
| 门店数 | ≤ 20 | 用户已确认的上限，不再重评（Q-001 已锁定） |
| 单店收银终端 | ≤ 5 | — |
| 单店并发 | ≤ 10 | — |
| 结账响应 | P95 ≤ 800 ms | **不含打印**；这是「不能让客人排队等」的硬指标 |
| 下单响应 | P95 ≤ 300 ms | — |
| 菜单拉取 | P95 ≤ 500 ms | 全量菜单 |
| 菜单推送延迟 | ≤ 2 秒 | 从事务提交到收银端收到推送 |
| 报表查询 | P95 ≤ 2 s | 单门店 30 天范围 |
| 数据量 | 3 年内 ≤ 500 万条支付记录、≤ 100 万张订单 | PostgreSQL 可承载 |
| 可用性 | 单实例 + 定时备份 | 一期不做集群；进程重启后数据不丢 |
| 备份 | 每日一次，保留 30 天 | 备份期间服务不中断 |
| 密码强度 | bcrypt cost = 10 | — |
| 令牌有效期 | 8 小时 | 不做自动续期，过期重新登录 |
| 登录失败锁定 | 连续 5 次 → 锁定 15 分钟 | 锁定期间正确密码亦拒绝 |
| 浏览器 | Chrome / Edge 近两年版本 | 收银端与手机端共用 |
| 收银端形态 | Windows 64 位触摸屏，全屏浏览器 | 不装原生客户端 |
| 手机端形态 | 响应式 Web，浏览器直接打开 | 不做小程序、不做 App |
| 断网策略 | **不做离线收银**，断网即停止收银并显式提示 | 见 §4.3 |

### 4.1 安全要求（硬性）

1. 密码只存 bcrypt 哈希，cost = 10，**任何接口都不得返回 `password_hash`**。
2. 登录失败时，账号不存在与密码错误返回**同一错误码与同一文案**，防止用户名枚举。
3. 所有 SQL 参数化，禁止拼接。
4. 储值数据隔离按 §3.8 实施，**服务端响应体层面剥离，不依赖前端隐藏**。
5. 响应体中不得出现服务器绝对路径、堆栈信息、SQL 语句。
6. `operation_log` 无删除接口，审计不可篡改；`detail_json` 中不得写入密码、储值余额、挂账余额。
7. 接口默认不返回敏感字段；列表接口只返回展示所需字段。
8. 审批接口必须校验「审批人 ≠ 申请人」，该约束同时由数据库 CHECK 兜底。

### 4.2 部署与运行（硬性）

- 服务默认监听 `0.0.0.0`，端口默认 `8080`，均可由 `data/config.json` 覆盖。
- 数据库连接串由环境变量或 `data/config.json` 提供，**不得硬编码**。
- 配置文件缺失或格式错误时使用内置默认值启动，并输出警告，**不得崩溃**。
- 健康检查接口 `GET /api/v1/health` 在数据库可达时返回 200，不可达时返回 503。
- 数据库连接池：`max = 20`，`idleTimeoutMillis = 30000`，`connectionTimeoutMillis = 5000`。
- 定时任务：时令菜到期检查（每 10 分钟）、日末对账（每 10 分钟，按门店营业日切分时刻判定）、备份（每日一次）。
- 备份产物为 `data/backup/YYYYMMDD_HHMMSS/`，使用 `pg_dump` 导出。
- 备份通过 `POST /api/v1/admin/backup` 执行（服务运行中可用）。
- **恢复只提供 `scripts/restore.sh`，不提供 HTTP 接口**——恢复必然要求服务停止，而 HTTP 接口只在服务运行时可达，两者互斥。脚本检测到服务仍在运行时拒绝执行，退出码 1。

### 4.3 断网策略（硬性）

**一期不做离线收银。** 断网时收银端立即停止收银并显式提示，原因如下：

- 储值余额、挂账余额、积分余额都在服务端。离线收银无法判断储值是否足够，也无法防止同一会员在两家门店同时刷储值。
- 折扣择优依赖服务端的会员等级与满减规则，离线无法计算。
- 离线订单在恢复后补传，会产生订单号冲突、金额不一致、审批状态缺失等一系列问题。

**收银端行为**：

1. 前端每 5 秒发送一次心跳（`POST /api/v1/terminals/{id}/heartbeat`）。
2. 连续 3 次失败即判定断网。
3. 断网时界面顶部显示红色横幅，禁用开台、下单、加菜、退菜、结账、取消空单按钮，**不发起任何写请求**。
4. 恢复连接后自动解除限制，并重新校验菜单版本。

**门店侧兜底**：要求门店配备宽带加 4G 备用路由。断网期间使用纸质单据，恢复后人工补录。补录功能一期不做。

**这条是本系统最大的可用性风险**。`Q-001` 的规模上限（≤20 家门店、单店 ≤5 台收银终端、单店并发 ≤10）已由用户确认并锁定，实施中不得自行变更；`Q-007` 相关假设若不成立，仍需重新评估。

---

## 五、实施拓扑

### 5.1 模块划分与依赖方向

切包为**纯串行链**，共 12 个包：

```
WP-01  运行底座      F-062 F-063                    工程骨架 / 全量 schema / 配置 / 健康检查 / 备份
  ↓
WP-02  账号与权限    F-001 ~ F-007                  账号、角色、登录鉴权、操作日志、储值隔离
  ↓
WP-03  门店与桌台    F-008 ~ F-012                  门店、桌台、带位、看板、终端
  ↓
WP-04  菜单管理      F-013 ~ F-020                  菜品、选项、上架、估清、时令、推送、版本
  ↓
WP-05  交班与对账    F-054 F-055                    班次开启、交班实盘（先于点餐，因为开台依赖班次）
  ↓
WP-06  点餐与订单    F-021 ~ F-027 F-065            开台、下单、加菜、退菜、后厨单、取消空单
  ↓
WP-07  会员与储值    F-038 ~ F-044 F-046 F-047      会员、等级、储值、积分、挂账还款
  ↓
WP-08  结账与支付    F-028 ~ F-037                  折扣择优、抹零、四种支付、组合支付、结账
  ↓
WP-09  审批          F-045 F-048 ~ F-053            挂账审批、退单审批、重开审批、审批权限
  ↓
WP-10  打印与外设    F-060 F-061                    结账小票、扫码枪、钱箱
  ↓
WP-11  报表          F-058 F-059                    门店报表、多店汇总
  ↓
WP-12  收银端联调    F-064                          断网检测与降级
```

### 5.2 为什么是串行，以及几个刻意的切包决定

**为什么串行而非并行**：本系统的每个包都依赖前一包产生的真实数据才能验证。结账要有订单才能测金额结平，审批要有已结账订单才能测退单冲正，报表要有多类订单与支付才能测汇总守恒。在 65 个功能的规模下，并行收益不足以抵消集成风险。

**为什么交班（WP-05）排在点餐（WP-06）之前**：开台接口必须校验「本门店存在 OPEN 班次」，这是 `F-021` 的验收标准之一。如果先做点餐，WP-06 的验收无法独立通过——开台会被班次校验拦住。班次本身不依赖订单，所以提前是安全的。

**为什么挂账（F-045）不在会员包（WP-07）里**：挂账的完成形态是「在结账过程中产生一笔 DEBT 支付记录，使订单得以结平」，它依赖 WP-08 的支付与结账。放在 WP-07 会导致该功能无法独立验收。因此把它与退单审批、重开审批一起放进 WP-09。

**为什么积分累计（F-043）在会员包里**：积分累计由结账事务调用，但它的实现（积分流水、余额连续性、挂账补记）不依赖结账接口本身。放在 WP-07 可以独立测试「余额连续」「并发不重复」这些核心性质，WP-08 只需在结账事务中调用它。

**为什么储值数据隔离（F-007）在 WP-02 而非会员包**：它是横切能力，会员包、挂账、报表都要用到。放在 WP-02 一次性建好，后续包不得修改其行为。

### 5.3 跨包共享与冻结

以下内容在 `WP-01` 一次性建全，**后续工作包不得修改**：

- 全部数据库表结构（`001_init.sql`）——包括本包尚未用到的表，避免后续包改 schema
- 统一响应包格式与错误处理中间件
- 数据库连接池与事务封装
- 全局枚举常量
- 配置读取与默认值兜底

`WP-02` 建立鉴权、RBAC 与储值隔离中间件，`WP-03` 起所有包依赖它，**不得修改其行为**。

跨包共享的**接口契约视为冻结**：某个包需要调整契约时，必须先改本规格层，再改工作包，**不得在实现中私自偏离**。

### 5.4 实施顺序

```
WP-01 → WP-02 → WP-03 → WP-04 → WP-05 → WP-06 → WP-07 → WP-08 → WP-09 → WP-10 → WP-11 → WP-12
```

严格串行，前一包未通过 `done_when` 不得开始下一包。

### 5.5 每个工作包的完成判据

统一见各工作包的 `done_when` 字段。补充三条全局要求：

1. 该包 `acceptance` 的每一条都有对应自动化测试用例且通过。
2. 该包 `contract` 声明的接口已实现，且通过接口测试。
3. 未引入 `scope.excluded` 与全局 `global_excluded` 中的任何功能。

---

## 附：本规格层明确不做的事

- 不定义 Agent 选型与提示词策略——属工具链范畴。
- 不定义前端视觉设计——由原型与组件库决定。
- 不定义运维监控与告警——一期单实例部署。
- 不定义数据迁移方案——首版为全新建库，无历史数据。
- 不定义离线收银方案——见 §4.3，一期明确不做。
- 不定义微信、支付宝的官方接口对接——见 `Q-006` 与 `Q-007`，二期再议。
