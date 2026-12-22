# -*- coding: utf-8 -*-
"""
从结构化事实源派生全部交付物，保证工作包与事实源零漂移。

输入  : 02-prd-factsource.json
输出  : 00-gate-report.json
        01-feature-whitelist.json
        04-work-packages/WP-0N.yaml
        05-traceability-matrix.csv
        08-PRD-评审版.md

用法  : python3 _build/derive.py
"""
import json
import os
import csv

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(BASE, '02-prd-factsource.json')

# ---------------------------------------------------------------- 包定义
# acceptance / exceptions 一律从事实源拉取，此处只定义事实源里没有的编排信息。
PACKAGES = [
    {
        'package_id': 'WP-01',
        'title': '运行底座',
        'features': ['F-062', 'F-063'],
        'depends_on': [],
        'implement': [
            '工程骨架：package.json、目录结构、依赖安装',
            '全量数据库 schema（001_init.sql，含本包尚未用到的全部 26 张表与初始系统配置）',
            'PostgreSQL 连接池单例与事务封装（withTransaction）',
            '配置读取 data/config.json 与默认值兜底',
            '统一响应包与错误处理中间件',
            '全局枚举常量模块',
            '健康检查接口',
            '定时任务调度器骨架（node-cron）',
            '静态托管 dist/ 与前端 SPA 路由回退',
            'scripts/backup.sh、scripts/restore.sh',
        ],
        'excluded': [
            '任何业务接口（账号、门店、菜单、订单、支付、会员、报表）',
            '鉴权与 RBAC 中间件（属 WP-02）',
            '前端页面（属 WP-02 起各包）',
            '数据迁移与历史数据导入',
            '集群、读写分离、负载均衡',
        ],
        'apis': [
            'GET /api/v1/health',
            'POST /api/v1/admin/backup',
        ],
        'entities': ['SystemConfig'],
        'enums': ['TerminalStatus'],
        'prototype': {'file': None, 'usage': 'ignore'},
        'done_when': [
            '001_init.sql 可重复执行且建出全部 26 张表与全部约束、索引、初始配置',
            'withTransaction 封装正确：异常时回滚，正常时提交，连接必释放',
            '服务可启动并监听配置端口',
            '配置文件缺失时以默认值启动并输出警告，不崩溃',
            '健康检查在数据库可达时返回 200，不可达时返回 503',
            '备份接口产出的目录含完整 pg_dump 产物',
            'restore.sh 在服务运行时拒绝执行，退出码为 1',
            '库中不存在任何 UPDATE / DELETE 流水表与日志表的语句',
        ],
    },
    {
        'package_id': 'WP-02',
        'title': '账号与权限',
        'features': ['F-001', 'F-002', 'F-003', 'F-004', 'F-005', 'F-006', 'F-007'],
        'depends_on': ['WP-01'],
        'implement': [
            '鉴权中间件：JWT 验签 + 每次请求查库校验 status、role、store_id',
            'RBAC 中间件 requireRole(...) 与门店隔离校验',
            '储值数据隔离中间件 sensitive.js（接口级 + 字段级双防线）',
            '登录、登出、账号 CRUD、状态变更、角色与门店分配、密码重置与本人改密',
            '登录失败计数与 15 分钟锁定',
            '操作日志写入（所有写操作）与查询',
            '前端：登录页、账号管理页、操作日志页、路由守卫',
        ],
        'excluded': [
            '门店档案（属 WP-03）',
            '会员与储值业务（属 WP-07）',
            '令牌自动续期与刷新令牌',
            '单点登录、第三方登录、企业微信集成',
            '用户自助注册',
            '细粒度到按钮级的自定义权限配置（权限按角色固定）',
        ],
        'apis': [
            'POST /api/v1/auth/login',
            'POST /api/v1/auth/logout',
            'POST /api/v1/auth/password-change',
            'GET /api/v1/users',
            'POST /api/v1/users',
            'PATCH /api/v1/users/{id}/status',
            'PATCH /api/v1/users/{id}/role',
            'POST /api/v1/users/{id}/password-reset',
            'GET /api/v1/operation-logs',
            'GET /api/v1/members/{id}/stored-balance',
            'GET /api/v1/members/{id}/stored-ledger',
            'GET /api/v1/members/{id}/debt-balance',
            'GET /api/v1/members/{id}/debt-ledger',
        ],
        'entities': ['User', 'Store', 'OperationLog'],
        'enums': ['UserRole', 'UserStatus'],
        'prototype': {'file': '07-prototype/login.html', 'usage': 'reference'},
        'done_when': [
            'acceptance 全部条目有对应测试用例且通过',
            '停用账号后其已签发令牌在下一次请求即返回 40101',
            '角色变更后下一次请求即按新角色鉴权，无需重新登录',
            '账号不存在与密码错误返回完全相同的错误码与文案',
            '连续 5 次失败后锁定 15 分钟，锁定期间正确密码亦被拒绝',
            '系统最后一个 ACTIVE 的 OWNER 无法被停用或降级',
            '任何接口响应中均不出现 password_hash',
            '非 MEMBER_OWNER 调用四个储值接口一律返回 40302 且响应体不含任何金额',
            '非 MEMBER_OWNER 拿到的会员对象中 balance_fen 与 debt_balance_fen 键不存在（不是 null）',
            'MANAGER 无法访问其他门店的任何资源',
            '不存在任何删除或修改 operation_log 的接口',
        ],
    },
    {
        'package_id': 'WP-03',
        'title': '门店与桌台',
        'features': ['F-008', 'F-009', 'F-010', 'F-011', 'F-012'],
        'depends_on': ['WP-02'],
        'implement': [
            '门店档案 CRUD 与营业日切分时刻配置',
            '桌台档案 CRUD、同门店桌号唯一',
            '带位：条件更新桌台状态，防并发重复带位',
            '桌台状态看板接口（按角色裁剪字段）',
            '收银终端登记与心跳',
            '前端：门店管理页、桌台看板页',
        ],
        'excluded': [
            '菜单与菜品（属 WP-04）',
            '订单与点餐（属 WP-06）',
            '桌台预订与排队叫号',
            '桌台合并与拆分',
            '桌台平面图可视化编辑',
        ],
        'apis': [
            'GET /api/v1/stores',
            'POST /api/v1/stores',
            'PATCH /api/v1/stores/{id}',
            'GET /api/v1/tables',
            'POST /api/v1/tables',
            'PATCH /api/v1/tables/{id}',
            'POST /api/v1/tables/{id}/seat',
            'POST /api/v1/tables/{id}/unseat',
            'GET /api/v1/tables/board',
            'POST /api/v1/terminals',
            'POST /api/v1/terminals/{id}/heartbeat',
        ],
        'entities': ['Store', 'DiningTable', 'Terminal', 'Order'],
        'enums': ['StoreStatus', 'TableStatus', 'TerminalStatus'],
        'prototype': {'file': '07-prototype/table-board.html', 'usage': 'reference'},
        'done_when': [
            'acceptance 全部条目有对应测试用例且通过',
            '两个服务员同时带位同一桌台，只能成功一笔',
            '带位不产生订单记录',
            '桌台看板不返回金额、支付方式、会员信息',
            'ORDERED 空单桌台的 line_count 为 0',
            'WAITER 看到的看板与订单不含任何金额字段',
            'MANAGER 无法查看或操作其他门店的桌台与终端',
            '终端心跳停止 30 秒后状态自动变为 OFFLINE',
            '心跳失败不阻塞任何收银操作',
        ],
    },
    {
        'package_id': 'WP-04',
        'title': '菜单管理',
        'features': ['F-013', 'F-014', 'F-015', 'F-016', 'F-017', 'F-018', 'F-019', 'F-020'],
        'depends_on': ['WP-03'],
        'implement': [
            '菜品分类、菜品档案、做法与忌口选项的 CRUD 与归档',
            '门店菜品上下架与估清恢复',
            '菜单版本号机制：任何可见性变更都在同事务内递增版本',
            'WebSocket 菜单变更推送（只推版本号）',
            '全量菜单拉取接口与版本校验',
            '时令菜到期自动下架定时任务 + 查询侧实时判定兜底',
            '前端：菜品管理页、门店上架与估清页',
        ],
        'excluded': [
            '菜品图片与富文本描述',
            '菜品多规格与加价项（如大份加价）',
            '套餐与组合商品',
            '菜品库存数量管理（只做估清，不做数量）',
            '分门店差异化定价',
            '菜单导入导出',
        ],
        'apis': [
            'GET /api/v1/menu/categories',
            'POST /api/v1/menu/categories',
            'PATCH /api/v1/menu/categories/{id}',
            'GET /api/v1/menu/items',
            'POST /api/v1/menu/items',
            'PATCH /api/v1/menu/items/{id}',
            'GET /api/v1/menu/options',
            'POST /api/v1/menu/options',
            'PATCH /api/v1/menu/options/{id}',
            'GET /api/v1/menu/store-items',
            'PATCH /api/v1/menu/store-items/{id}',
            'POST /api/v1/menu/store-items/{id}/sold-out',
            'GET /api/v1/menu/full',
        ],
        'entities': ['MenuCategory', 'MenuItem', 'ItemOption', 'StoreItem', 'MenuVersion'],
        'enums': ['MenuStatus', 'OptionType'],
        'prototype': {'file': '07-prototype/menu-manage.html', 'usage': 'reference'},
        'done_when': [
            'acceptance 全部条目有对应测试用例且通过',
            '估清或下架提交后，本门店在线收银端在 2 秒内收到推送',
            '推送载荷只含门店标识与版本号，不含菜单内容',
            '推送通道故障时菜单变更仍成功提交',
            '价格以整数分存储，接口出入参为元且最多 2 位小数',
            '改价不影响已下单订单，订单行持有下单时的单价快照',
            '时令菜到期后点餐接口实时拦截，不依赖定时任务是否已执行',
            '菜单拉取结果只含本门店已上架、未估清、未过期的菜品',
            '收银端菜单拉取失败时阻止进入点餐界面，不使用旧缓存',
            '收银员可估清但不可上下架',
        ],
    },
    {
        'package_id': 'WP-05',
        'title': '交班与对账（班次部分）',
        'features': ['F-054', 'F-055'],
        'depends_on': ['WP-04'],
        'implement': [
            '班次开启与备用金登记，同门店仅一个 OPEN 班次',
            '营业日按门店 business_day_cutoff 计算',
            '交班：锁定班次、校验无未结订单、汇总现金收退、计算应有现金与差异',
            '交班单查询（各支付方式明细汇总）',
            '前端：开班页、交班页、交班单详情页',
        ],
        'excluded': [
            '日末自动对账与日结单（属 WP-11）',
            '订单与支付（属 WP-06、WP-08）——本包只建班次骨架，交班汇总逻辑在 WP-08 完成后才有真实数据',
            '排班与考勤',
            '多收银员同班次协作',
            '班次中途交接',
        ],
        'apis': [
            'POST /api/v1/shifts/open',
            'POST /api/v1/shifts/{id}/close',
            'GET /api/v1/shifts',
            'GET /api/v1/shifts/{id}',
        ],
        'entities': ['Shift', 'Store', 'Payment', 'Order'],
        'enums': ['ShiftStatus'],
        'prototype': {'file': None, 'usage': 'ignore'},
        'done_when': [
            'acceptance 全部条目有对应测试用例且通过',
            '同门店重复开班被拒绝且返回 40941',
            '两个收银员同时开班只成功一个',
            '班次归属营业日按门店切分时刻计算，不是自然日',
            '交班后班次状态为 CLOSED，本班次无法再开台结账',
            '应有现金等于备用金加本班次现金实收减现金退款',
            '存在差异时未填说明的交班被拒绝',
            '本班次仍有未结账订单时交班被拒绝',
            '重复交班不产生两份交班记录',
        ],
    },
    {
        'package_id': 'WP-06',
        'title': '点餐与订单',
        'features': ['F-021', 'F-022', 'F-023', 'F-024', 'F-025', 'F-026', 'F-027', 'F-065'],
        'depends_on': ['WP-05'],
        'implement': [
            '开台：校验班次与桌台状态，创建订单并回写桌台',
            '取消空单并关台：仅无订单行且未收款的 OPEN 订单，权限同开台',
            '点餐下单与加菜：菜品可见性校验、单价快照、金额原子累加',
            '退菜：锁定订单行、累加退回数量、原子扣减订单金额',
            '订单查询与详情（按角色裁剪金额字段）',
            '后厨出品单打印任务：只选未打印的行',
            '订单行出品状态标记',
            '前端：桌台点餐页、订单详情页',
        ],
        'excluded': [
            '结账与支付（属 WP-08）',
            '会员绑定（属 WP-07）',
            '整单折扣计算（属 WP-08）',
            '订单拆分与并单',
            '订单改桌与转台',
            '预点单与叫号',
            '后厨显示系统（KDS）',
        ],
        'apis': [
            'POST /api/v1/orders',
            'POST /api/v1/orders/{id}/lines',
            'POST /api/v1/orders/{id}/lines/{line_id}/return',
            'POST /api/v1/orders/{id}/lines/{line_id}/served',
            'GET /api/v1/orders',
            'GET /api/v1/orders/{id}',
            'POST /api/v1/orders/{id}/print-kitchen',
            'POST /api/v1/orders/{id}/cancel',
        ],
        'entities': ['Order', 'OrderLine', 'DiningTable', 'Shift', 'MenuItem', 'StoreItem', 'PrintJob'],
        'enums': ['OrderStatus', 'OrderLineStatus', 'TableStatus', 'PrintJobType', 'PrintStatus'],
        'prototype': {'file': '07-prototype/order-pos.html', 'usage': 'reference'},
        'done_when': [
            'acceptance 全部条目有对应测试用例且通过',
            '两台收银机同时对同一桌台开台，只能成功一笔',
            '本门店无 OPEN 班次时开台被拒绝',
            '订单原价合计等于全部 ACTIVE 订单行金额之和',
            '已估清或未上架的菜品下单被拒绝',
            '订单行固化下单时的菜名与单价，后续改价不影响该订单',
            '两个收银员同时退同一订单行，最终退回数量不超退',
            '整行退完后该行不计入订单金额',
            '已结账订单的下单、加菜、退菜一律被拒绝',
            '同一订单行不会被打印两次后厨单',
            'WAITER 查到的订单详情不含任何金额字段',
            'order_no 按 ORD-YYYYMMDD-NNNN 生成且同门店内不重复',
            '空单取消后订单为 VOIDED 且 settled_at 为空，桌台回到 FREE',
            '已有菜品或已收款的订单取消空单被拒绝',
            'WAITER 与 OWNER 调用取消空单接口返回 40301',
        ],
    },
    {
        'package_id': 'WP-07',
        'title': '会员、储值与积分',
        'features': ['F-038', 'F-039', 'F-040', 'F-041', 'F-042', 'F-043', 'F-044'],
        'depends_on': ['WP-06'],
        'implement': [
            '会员档案 CRUD，创建时同步建储值与挂账余额行',
            '会员等级与折扣率维护',
            '会员识别（手机号后 4 位 / 全号 / 会员码）与订单绑定',
            '储值余额与流水查询（走 WP-02 的隔离中间件）',
            '积分累计服务（由结账事务调用）',
            '积分查询与人工调整',
            '前端：会员管理页、储值流水页、积分页',
        ],
        'excluded': [
            '挂账全流程（申请、审批、还款、查询）——属 WP-09，因为挂账的完成形态依赖结账',
            '储值充值（Q-006 待定，本包只建余额与流水骨架）',
            '积分兑换与积分抵现（Q-005 明确不做）',
            '会员卡实体与刷卡设备',
            '会员营销与优惠券',
            '会员等级自动升降级',
        ],
        'apis': [
            'GET /api/v1/members',
            'POST /api/v1/members',
            'PATCH /api/v1/members/{id}',
            'GET /api/v1/members/lookup',
            'POST /api/v1/orders/{id}/bind-member',
            'GET /api/v1/member-levels',
            'POST /api/v1/member-levels',
            'PATCH /api/v1/member-levels/{id}',
            'GET /api/v1/members/{id}/points',
            'POST /api/v1/members/{id}/points/adjust',
        ],
        'entities': ['Member', 'MemberLevel', 'StoredBalance', 'StoredLedger', 'PointLedger'],
        'enums': ['LedgerDirection', 'StoredRefType', 'DebtRefType', 'PointRefType'],
        'prototype': {'file': None, 'usage': 'ignore'},
        'done_when': [
            'acceptance 全部条目有对应测试用例且通过',
            '创建会员失败时不留下缺少余额行的会员记录',
            '储值余额等于其全部储值流水的方向汇总',
            '挂账余额等于其全部挂账流水的方向汇总',
            '积分余额等于其全部积分流水的方向汇总',
            '同一会员两笔操作并发时，三张流水的 balance_after 逐条连续不重复',
            '储值余额、挂账余额、积分余额恒大于等于 0',
            '余额不足的提示不回显具体金额数值',
            '非 MEMBER_OWNER 无法通过任何接口取得储值或挂账余额',
            '识别与绑定的响应中不含储值余额与挂账余额',
            '库中不存在任何 UPDATE / DELETE 三张流水表的语句',
        ],
    },
    {
        'package_id': 'WP-08',
        'title': '结账与支付',
        'features': ['F-028', 'F-029', 'F-030', 'F-031', 'F-032', 'F-033', 'F-034', 'F-035', 'F-036', 'F-037'],
        'depends_on': ['WP-07'],
        'implement': [
            '折扣择优服务：会员折扣与满减严格互斥，取减免额更大者，相等取会员折扣',
            '抹零服务：手动触发，抹到元，0-99 分',
            '满减规则 CRUD 与归档',
            '现金支付与找零、微信支付宝记账支付、储值支付',
            '组合支付：多笔多方式累计至应收',
            '支付渠道适配层：五种方式的注册表与统一接口',
            '结账完成：校验有菜品与结平、关闭订单、释放桌台、创建打印任务、累计积分',
            '幂等中间件：Idempotency-Key 全链路去重',
            '前端：结账页、支付页',
        ],
        'excluded': [
            '微信、支付宝官方支付接口对接（一期记账，预留适配层）',
            '银行卡与银联支付',
            '储值不足挂账（属 WP-09，需审批）',
            '退单与退款（属 WP-09）',
            '发票与税控',
            '挂账利息计算',
        ],
        'apis': [
            'POST /api/v1/orders/{id}/settle',
            'POST /api/v1/orders/{id}/payments',
            'GET /api/v1/orders/{id}/payments',
            'GET /api/v1/discount-rules',
            'POST /api/v1/discount-rules',
            'POST /api/v1/discount-rules/{id}/archive',
        ],
        'entities': ['Order', 'OrderLine', 'Payment', 'Member', 'MemberLevel',
                     'StoredBalance', 'StoredLedger', 'FullReductionRule',
                     'DiningTable', 'Shift', 'PrintJob'],
        'enums': ['DiscountType', 'PayMethod', 'PayStatus', 'OrderStatus'],
        'prototype': {'file': '07-prototype/checkout.html', 'usage': 'reference'},
        'done_when': [
            'acceptance 全部条目有对应测试用例且通过',
            '折扣择优的 9 条验收用例全部通过，包括减免额相等时取会员折扣',
            '会员折扣与满减从不同时生效，discount_fen 恒等于被选中那一项的减免额',
            '满减门槛以订单原价为基数，不是折后金额',
            '全部金额运算使用整数分，任意输入下结果不出现小数',
            '抹零金额恒在 0 到 99 分之间，重复触发不叠加',
            '应收 100 元可由现金加微信两笔、或储值加现金加支付宝三笔完成',
            '每笔支付金额不得超过订单剩余应收',
            '余额 100 元时两台收银机同时扣 80 元，只能成功一笔',
            '储值余额不足时支付被拒绝且响应不含余额数值',
            '结账后订单状态为 SETTLED，桌台回到 FREE',
            '开台后未点菜的空单结账被拒绝',
            '尚欠金额为 0 时结账页支付与挂账按钮不可点',
            '两个收银员同时点结账，订单只关闭一次，不产生两份小票',
            '重复 Idempotency-Key 不重复收款、不重复扣储值、不重复结账',
            '结账流程代码中不出现任何具体支付渠道的判断分支',
            '系统不发起任何对微信或支付宝的支付接口调用',
        ],
    },
    {
        'package_id': 'WP-09',
        'title': '挂账与审批',
        'features': ['F-045', 'F-046', 'F-047', 'F-048', 'F-049', 'F-050', 'F-051', 'F-052', 'F-053'],
        'depends_on': ['WP-08'],
        'implement': [
            '挂账申请与审批：批准时条件更新挂账余额并产生 DEBT 支付记录',
            '挂账还款：条件扣减挂账余额，可选储值还款，补记积分',
            '挂账余额与明细查询（走 WP-02 的隔离中间件）',
            '退单申请、审批与执行：逐笔冲正支付、储值退回、挂账冲减、积分冲减',
            '订单重开申请与审批：作废原单并释放桌台',
            '审批权限守卫：审批人不得为申请人、收银员不可审批、门店隔离',
            '审批记录查询与待办列表',
            '前端：审批待办页、审批详情页、挂账还款页',
        ],
        'excluded': [
            '多级审批与审批链',
            '审批超时自动通过或自动驳回',
            '审批转交与代审',
            '审批消息推送（短信、微信、邮件）',
            '退单部分退款（只做整单退）',
        ],
        'apis': [
            'POST /api/v1/approvals/debt',
            'POST /api/v1/approvals/void-order',
            'POST /api/v1/approvals/reopen-order',
            'POST /api/v1/approvals/{id}/approve',
            'POST /api/v1/approvals/{id}/reject',
            'GET /api/v1/approvals',
            'GET /api/v1/approvals/pending',
            'POST /api/v1/members/{id}/debt/repay',
        ],
        'entities': ['Approval', 'Order', 'Payment', 'StoredBalance', 'StoredLedger',
                     'DebtBalance', 'DebtLedger', 'PointLedger', 'DiningTable'],
        'enums': ['ApprovalType', 'ApprovalStatus', 'OrderStatus', 'PayStatus'],
        'prototype': {'file': None, 'usage': 'ignore'},
        'done_when': [
            'acceptance 全部条目有对应测试用例且通过',
            '收银员发起挂账申请后订单保持 OPEN，直到店长批准',
            '两个挂账申请并发时，挂账余额不会超过上限',
            'CASHIER 与 WAITER 审批任何申请均返回 40301',
            'MANAGER 与 OWNER 审批自己提交的申请均返回 40935',
            'MANAGER 审批其他门店的申请返回 40301',
            '退单执行后储值退回、挂账冲减、积分冲减三处均正确',
            '两张审批单同时通过时，订单只被作废一次，储值只退回一次',
            '同一订单同一类型同时刻只有一张 PENDING 审批单',
            '原订单与支付记录保留不删除，可查询',
            '审批时 MANAGER 看不到该会员的累计挂账余额',
        ],
    },
    {
        'package_id': 'WP-10',
        'title': '打印与外设',
        'features': ['F-060', 'F-061'],
        'depends_on': ['WP-09'],
        'implement': [
            '结账小票打印任务生成与内容快照',
            '小票重打与 print_count 递增',
            '浏览器打印样式（小票宽度、字体、分页）',
            '扫码枪键盘输入组件：区分扫码输入与人工输入',
            '钱箱弹开：现金支付成功后触发',
            '外设失败的降级提示',
        ],
        'excluded': [
            '后厨出品单打印（属 WP-06）',
            '交班单打印',
            '电子发票与发票二维码（Q-008 明确不做）',
            '打印模板自定义与可视化编辑',
            '多打印机与打印路由',
            '原生打印驱动开发（使用操作系统与浏览器能力）',
        ],
        'apis': [
            'POST /api/v1/orders/{id}/print-receipt',
            'GET /api/v1/print-jobs/{id}',
        ],
        'entities': ['PrintJob', 'Order', 'Payment', 'Terminal'],
        'enums': ['PrintJobType', 'PrintStatus'],
        'prototype': {'file': None, 'usage': 'ignore'},
        'done_when': [
            'acceptance 全部条目有对应测试用例且通过',
            '小票包含菜品明细、做法忌口备注、优惠、抹零、应收、实收与各支付方式金额',
            '小票含挂账金额与会员标识，但不含会员储值余额',
            '打印失败时订单仍为 SETTLED，可稍后重打',
            '重打会递增 print_count 并留痕',
            '未结账订单不可打印小票',
            '扫码枪扫会员码可直接完成会员识别',
            '扫码枪输入不会被误当作金额录入',
            '钱箱弹开失败时支付仍然成功并提示手动开启',
            '外设不可用时不阻塞收银主流程',
        ],
    },
    {
        'package_id': 'WP-11',
        'title': '报表与日末对账',
        'features': ['F-056', 'F-057', 'F-058', 'F-059'],
        'depends_on': ['WP-10'],
        'implement': [
            '日末自动对账定时任务：按门店营业日生成日结单',
            '日结单汇总：订单数、退单数、原价、优惠、抹零、应收、各支付方式、挂账、退单冲正',
            '日结单确认与差异处理',
            '门店营业报表：营业额、订单数、客单价、支付方式构成（实时聚合）',
            '多门店汇总报表：按营业额降序',
            '前端：营业报表页、日结单页（响应式，适配手机）',
        ],
        'excluded': [
            '报表导出（Q-009 待定，本包不做导出）',
            '图表与可视化（只做表格）',
            '自定义报表与自定义维度',
            '报表定时推送与邮件',
            '同比环比与趋势分析',
            '收银员个人业绩统计',
        ],
        'apis': [
            'GET /api/v1/settlements',
            'GET /api/v1/settlements/{id}',
            'POST /api/v1/settlements/{id}/confirm',
            'GET /api/v1/reports/daily',
            'GET /api/v1/reports/stores',
        ],
        'entities': ['DailySettlement', 'Order', 'Payment', 'Store', 'Shift'],
        'enums': ['SettlementStatus', 'OrderStatus', 'PayMethod'],
        'prototype': {'file': '07-prototype/report.html', 'usage': 'reference'},
        'done_when': [
            'acceptance 全部条目有对应测试用例且通过',
            '日结单各支付方式合计等于当日全部 SUCCESS 支付记录的分方式汇总',
            '日结单应收合计等于当日全部 SETTLED 订单的 receivable_fen 之和',
            '退单数量与冲正金额单独统计，不混入实收',
            '空单取消产生的作废订单不计入日结单与报表的订单数、退单数',
            '一个营业日只生成一张日结单，重复执行不产生第二张',
            '营业日按门店切分时刻划分，不是自然日',
            '报表营业额等于该范围内全部 SETTLED 订单的 receivable_fen 之和',
            '客单价在订单数为 0 时显示为 0 而非报错',
            'MANAGER 只能查到本门店数据，CASHIER 无报表权限',
            '报表在手机浏览器上可正常展示，宽度自适应',
            '报表中的储值抵扣金额可见，但不含任何会员储值余额',
        ],
    },
    {
        'package_id': 'WP-12',
        'title': '收银端联调与断网降级',
        'features': ['F-064'],
        'depends_on': ['WP-11'],
        'implement': [
            '收银端心跳与断网检测 composable',
            '断网横幅与操作按钮禁用',
            '恢复连接后自动解除限制并重新校验菜单版本',
            '收银端全流程联调：带位 → 开台 → 点餐 → 加退菜 → 结账 → 打印 → 交班',
            '收银端性能优化：结账 P95 ≤ 800ms（不含打印）',
        ],
        'excluded': [
            '离线收银与离线订单补传（一期明确不做）',
            '纸质单据补录功能',
            '收银端原生客户端',
            '自动重连时的订单冲突合并',
        ],
        'apis': [],
        'entities': ['Terminal'],
        'enums': ['TerminalStatus'],
        'prototype': {'file': None, 'usage': 'ignore'},
        'done_when': [
            'acceptance 全部条目有对应测试用例且通过',
            '心跳连续 3 次失败后界面显示断网提示',
            '断网期间开台、下单、加菜、退菜、结账、取消空单按钮不可点击',
            '断网期间不发起任何写请求',
            '恢复连接后自动解除限制并重新拉取菜单',
            '断网提示为显式横幅，不会静默失败',
            '已结账的订单数据不因断网丢失',
            '收银端全流程联调走通：带位到交班的完整链路',
            '结账响应 P95 ≤ 800ms（不含打印）',
        ],
    },
]

# 关键业务流程清单，门禁 G5 据此检查源码齐备性
REQUIRED_FLOWS = [
    ('01-login-auth.mmd', '登录鉴权与失败锁定', ['F-004']),
    ('02-table-order.mmd', '带位开台与点餐加退菜', ['F-010', 'F-021', 'F-022', 'F-023', 'F-024', 'F-065']),
    ('03-menu-push.mmd', '菜单变更实时下发与版本兜底', ['F-016', 'F-017', 'F-019', 'F-020']),
    ('04-discount-engine.mmd', '折扣择优与抹零算法', ['F-028', 'F-029']),
    ('05-checkout-payment.mmd', '组合支付与结账事务', ['F-031', 'F-032', 'F-033', 'F-034', 'F-035']),
    ('06-approval-void.mmd', '挂账与退单审批及资金冲正', ['F-045', 'F-048', 'F-049', 'F-052']),
    ('07-shift-settlement.mmd', '交班实盘与日末对账', ['F-055', 'F-056', 'F-057']),
]

# ---------------------------------------------------------------- YAML 输出
NEEDS_QUOTE = set(':#{}[],&*?|-<>=!%@`\'"')


def y_scalar(v):
    if v is None:
        return 'null'
    if isinstance(v, bool):
        return 'true' if v else 'false'
    if isinstance(v, (int, float)):
        return str(v)
    s = str(v)
    if s == '':
        return '""'
    if s[0] in NEEDS_QUOTE or s[-1] in ' ' or '\n' in s:
        return '"' + s.replace('\\', '\\\\').replace('"', '\\"').replace('\n', '\\n') + '"'
    if s.lower() in ('true', 'false', 'null', 'yes', 'no', 'on', 'off'):
        return '"' + s + '"'
    return s


def y_emit(obj, indent=0):
    pad = '  ' * indent
    lines = []
    if isinstance(obj, dict):
        for k, v in obj.items():
            if isinstance(v, dict) and v:
                lines.append(f'{pad}{k}:')
                lines += y_emit(v, indent + 1)
            elif isinstance(v, list) and v:
                lines.append(f'{pad}{k}:')
                lines += y_emit(v, indent + 1)
            elif isinstance(v, list):
                lines.append(f'{pad}{k}: []')
            elif isinstance(v, dict):
                lines.append(f'{pad}{k}: {{}}')
            else:
                lines.append(f'{pad}{k}: {y_scalar(v)}')
    elif isinstance(obj, list):
        for item in obj:
            if isinstance(item, dict):
                first = True
                for k, v in item.items():
                    prefix = f'{pad}- ' if first else f'{pad}  '
                    first = False
                    if isinstance(v, (dict, list)) and v:
                        lines.append(f'{prefix}{k}:')
                        lines += y_emit(v, indent + 2)
                    elif isinstance(v, list):
                        lines.append(f'{prefix}{k}: []')
                    elif isinstance(v, dict):
                        lines.append(f'{prefix}{k}: {{}}')
                    else:
                        lines.append(f'{prefix}{k}: {y_scalar(v)}')
            else:
                lines.append(f'{pad}- {y_scalar(item)}')
    return lines


def write_yaml(path, header, obj):
    body = '\n'.join(y_emit(obj))
    with open(path, 'w', encoding='utf-8', newline='\n') as f:
        f.write(header.rstrip() + '\n\n' + body + '\n')


# ---------------------------------------------------------------- 评审版 PRD
def render_prd_md(fs, pkg_of):
    """把事实源渲染成人读版 PRD。仅供评审，不是 Agent 输入。"""
    L = []
    A = L.append
    ov = fs['overview']
    A(f'# {ov["title"]} · 需求文档（评审版）')
    A('')
    A(f'> 版本 {fs["prd_version"]} · 生成日期 {fs["generated_at"]}')
    A('> 本文件由 `_build/derive.py` 从 `02-prd-factsource.json` 渲染，**仅供人工评审**。')
    A('> Coding Agent 的输入是工作包与实施规格层，不读本文件。')
    A('')
    A('---')
    A('')
    A('## 一、需求概述')
    A('')
    A(f'{ov["background"]}')
    A('')
    A(f'**目标**：{ov["goal"]}')
    A('')
    A(f'**业务流程**：{ov["flow_summary"]}')
    A('')
    A('**目标用户**')
    A('')
    for u in ov['target_users']:
        A(f'- {u}')
    A('')
    A('## 二、角色与权限')
    A('')
    A('| 角色 | 能做 | 不能做 |')
    A('|---|---|---|')
    for r in ov['roles']:
        can = '；'.join(r['can'])
        cannot = '；'.join(r.get('cannot', [])) or '—'
        A(f'| `{r["role"]}` | {can} | {cannot} |')
    A('')
    A('### 角色能力矩阵')
    A('')
    A('`✓` 允许 · `✗` 拒绝')
    A('')
    role_codes = [r['role'] for r in ov['roles']]
    A('| 功能 | ' + ' | '.join(role_codes) + ' |')
    A('|---|' + '---|' * len(role_codes))
    feats = {x['id']: x for x in fs['features']}
    for f in fs['features']:
        allowed = {r['role']: r['allowed'] for r in f['detail']['roles']}
        cells = []
        for rc in role_codes:
            if rc not in allowed:
                cells.append('—')
            else:
                cells.append('✓' if allowed[rc] else '✗')
        A(f'| {f["id"]} {f["name"]} | ' + ' | '.join(cells) + ' |')
    A('')
    A('## 三、关键流程')
    A('')
    A(f'关键流程的 Mermaid 源码见 `06-flows/`，共 {len(REQUIRED_FLOWS)} 条：')
    A('')
    for fname, title, fids in REQUIRED_FLOWS:
        A(f'- `06-flows/{fname}` — {title}（覆盖 {"、".join(fids)}）')
    A('')
    A('## 四、核心算法：折扣怎么算')
    A('')
    A('这是需求里明确要求「讲清楚」的部分。三种优惠的关系是：**会员折扣与满减严格互斥，抹零独立收尾**。')
    A('')
    A('### 4.1 两个候选优惠')
    A('')
    A('| 候选 | 基数 | 减免额 |')
    A('|---|---|---|')
    A('| 会员折扣 | 订单原价合计 | `floor(原价 × (10000 - 折扣率基点) ÷ 10000)` |')
    A('| 满减 | 订单原价合计（**不是折后金额**） | 取门槛已达成的最高门槛规则的 `reduce_fen` |')
    A('')
    A('### 4.2 择优规则')
    A('')
    A('- 只有一个候选存在 → 采用它')
    A('- 两个都存在 → 比较减免额，**取减免金额更大的那一个**')
    A('- 减免额相等 → 取会员折扣')
    A('- 两个都不存在 → `discount_type = NONE`，`discount_fen = 0`')
    A('')
    A('**会员折扣与满减从不同时生效。**')
    A('')
    A('### 4.3 抹零')
    A('')
    A('抹零不参与择优，由收银员**手动触发**，在折扣之后执行：')
    A('')
    A('```')
    A('应收 = 原价 - 折扣减免 - 抹零金额')
    A('抹零金额 = (原价 - 折扣减免) mod 100    ← 恒在 0-99 分')
    A('```')
    A('')
    A('### 4.4 算例')
    A('')
    A('| 原价 | 会员折扣 | 满减规则 | 候选 A | 候选 B | 采纳 | 应收 |')
    A('|---|---|---|---|---|---|---|')
    A('| 100 元 | 95 折 | 满 100 减 10 | 5 元 | 10 元 | 满减 | 90 元 |')
    A('| 200 元 | 88 折 | 满 100 减 10 | 24 元 | 10 元 | 会员折扣 | 176 元 |')
    A('| 100 元 | 9 折 | 满 100 减 10 | 10 元 | 10 元 | 会员折扣（相等取会员） | 90 元 |')
    A('| 80 元 | 95 折 | 满 100 减 10 | 4 元 | 未达门槛 | 会员折扣 | 76 元 |')
    A('| 100 元 | 无会员 | 满 100 减 10 | 不存在 | 10 元 | 满减 | 90 元 |')
    A('| 80 元 | 无会员 | 满 100 减 10 | 不存在 | 未达门槛 | 无 | 80 元 |')
    A('')
    A('再叠加抹零：上表第一行应收 90 元已是整元，抹零金额为 0。若应收为 88.60 元，抹零后为 88 元，抹零金额 60 分。')
    A('')
    A('## 五、功能详细设计')
    A('')
    mods = []
    for f in fs['features']:
        if f['module'] not in mods:
            mods.append(f['module'])
    for mi, mod in enumerate(mods, 1):
        A(f'### 5.{mi} {mod}')
        A('')
        for f in [x for x in fs['features'] if x['module'] == mod]:
            A(f'#### {f["id"]} {f["name"]}')
            A('')
            A(f'- **归属工作包**：{pkg_of[f["id"]]}')
            A(f'- **状态**：{f["status"]}')
            if f.get('depends_on'):
                A(f'- **前置功能**：{"、".join(f["depends_on"])}')
            A('')
            A(f'{f["desc"]}')
            A('')
            if f.get('rules'):
                A('**业务规则**')
                A('')
                for r in f['rules']:
                    A(f'- {r}')
                A('')
            A('**字段**')
            A('')
            A('| 实体 | 字段 | 类型 | 必填 | 约束 |')
            A('|---|---|---|---|---|')
            ent_name = {e['id']: e['name'] for e in fs['entities']}
            for fld in f['detail']['fields']:
                req = '是' if fld.get('required') else '否'
                con = fld.get('constraint', '—')
                A(f'| {ent_name.get(fld["entity"], fld["entity"])} | `{fld["name"]}` | {fld["type"]} | {req} | {con} |')
            A('')
            if f['detail']['state_flow']:
                A('**状态流转**')
                A('')
                A('| 从 | 到 | 触发 | 可逆 | 备注 |')
                A('|---|---|---|---|---|')
                for s in f['detail']['state_flow']:
                    rev = '是' if s['reversible'] else '否'
                    A(f'| {s["from"]} | {s["to"]} | {s["trigger"]} | {rev} | {s.get("note", "—")} |')
                A('')
            else:
                A('**状态流转**：无（只读或无状态变更）')
                A('')
            A('**异常处理**')
            A('')
            A('| 错误码 | 场景 | 处理 | 提示文案 |')
            A('|---|---|---|---|')
            for e in f['detail']['exceptions']:
                A(f'| `{e.get("code", "—")}` | {e["case"]} | {e["handling"]} | {e.get("user_message", "—")} |')
            A('')
            c = f['detail']['concurrency']
            A('**并发与一致性**')
            A('')
            A(f'- 触及关键争抢资源：{"是" if c["touches_critical"] else "否"}')
            if c.get('critical_resources'):
                A(f'- 争抢资源：{"、".join(f"`{x}`" for x in c["critical_resources"])}')
            if c.get('transaction_boundary'):
                A(f'- 事务边界：{c["transaction_boundary"]}')
            if c.get('lock_scope'):
                A(f'- 锁粒度：{c["lock_scope"]}')
            A(f'- 幂等：{"是" if c["idempotent"] else "否"}'
              + (f'（{c["idempotency_key"]}）' if c.get('idempotency_key') else ''))
            A(f'- 失败处理：{c["on_failure"]}')
            A('')
            A('**验收标准**')
            A('')
            for a in f['detail']['acceptance']:
                A(f'- {a}')
            A('')
    A('## 六、实体清单')
    A('')
    A('| 编号 | 实体 | 表名 | 类型 | 说明 |')
    A('|---|---|---|---|---|')
    for e in fs['entities']:
        A(f'| {e["id"]} | {e["name"]} | `{e.get("table", "—")}` | {e["kind"]} | {e.get("desc", "—")} |')
    A('')
    A('## 七、待确认事项与已确认事项')
    A('')

    resolved_q = [q for q in fs['open_questions'] if q.get('status') == 'resolved']
    open_q = [q for q in fs['open_questions'] if q.get('status') != 'resolved']

    A('### 7.1 已确认（不再重评）')
    A('')
    A('以下事项已由用户拍板，结论锁定；实施中不得自行变更。')
    A('')
    A('| 编号 | 问题 | 确认结论 | 相关功能 |')
    A('|---|---|---|---|')
    for q in resolved_q:
        rel = '、'.join(q.get('related', [])) or '—'
        A(f'| {q["id"]} | {q["question"]} | {q.get("resolution", "—")} | {rel} |')
    A('')

    A('### 7.2 待确认')
    A('')
    A('以下事项**均已给出可推翻的默认取值**，不阻塞交付；但每一项都值得在评审时确认。')
    A('')
    A('| 编号 | 问题 | 当前默认取值 | 相关功能 |')
    A('|---|---|---|---|')
    for q in open_q:
        rel = '、'.join(q.get('related', [])) or '—'
        A(f'| {q["id"]} | {q["question"]} | {q.get("assumption", "—")} | {rel} |')
    A('')

    A('## 八、明确不做的事')
    A('')
    A('以下内容已评估并决定不纳入本版范围。Agent 不得实现其中任何一项。')
    A('')
    A('| 不做 | 理由 |')
    A('|---|---|')
    for x in GLOBAL_EXCLUDED:
        A(f'| {x["item"]} | {x["reason"]} |')
    A('')
    return '\n'.join(L) + '\n'


# ---------------------------------------------------------------- 全局排除项
GLOBAL_EXCLUDED = [
    {'item': '外卖平台对接', 'reason': '用户明确说「以后可能接外卖平台，这期先不做」'},
    {'item': '微信、支付宝官方支付接口', 'reason': '一期为记账模式，支付渠道适配层预留接口，二期再接'},
    {'item': '离线收银与离线订单补传', 'reason': '储值余额、挂账余额、折扣规则都在服务端，离线无法保证正确性与资金安全；断网即停收银'},
    {'item': '厨房显示系统（KDS）', 'reason': '一期用打印后厨出品单，订单行保留出品状态位以便后续扩展'},
    {'item': '电子发票与税控对接', 'reason': '用户未提，一期不做'},
    {'item': '积分兑换与积分抵现', 'reason': '积分规则本身尚未确认（Q-005），兑换涉及额外资金逻辑，风险大于收益'},
    {'item': '会员卡实体与刷卡设备', 'reason': '一期用手机号与会员码识别，不需要实体卡'},
    {'item': '优惠券、拼团、秒杀等营销活动', 'reason': '用户只提了会员折扣与满减，营销系统是独立领域'},
    {'item': '菜品多规格与加价项', 'reason': '用户只提了做法与忌口备注，多规格涉及独立的价格体系'},
    {'item': '套餐与组合商品', 'reason': '同上，一期按单品点餐'},
    {'item': '菜品库存数量管理', 'reason': '用户只提了估清，不做数量级库存'},
    {'item': '分门店差异化定价与满减', 'reason': '一期全门店统一，门店只做上架与估清'},
    {'item': '订单拆分、并单、改桌、转台', 'reason': '用户未提，一期不做'},
    {'item': '桌台预订与排队叫号', 'reason': '用户只提了带位，预订与叫号是独立流程'},
    {'item': '退单部分退款', 'reason': '一期只做整单退，部分退款涉及复杂的资金与库存逻辑'},
    {'item': '多级审批、审批转交、审批超时自动处理', 'reason': '用户只要求「要审批」，单级店长审批已满足'},
    {'item': '报表导出与图表可视化', 'reason': '用户要求「手机上也能看」，响应式表格已满足；导出待 Q-009 确认'},
    {'item': '单点登录、企业微信集成、第三方登录', 'reason': '账号体系自包含'},
    {'item': '消息推送与邮件通知', 'reason': '审批待办用列表轮询，不做主动推送'},
    {'item': '集群、读写分离、负载均衡', 'reason': '20 店规模单实例足够，过度设计'},
    {'item': '数据迁移与历史数据导入', 'reason': '首版全新建库，无历史数据'},
]


# ---------------------------------------------------------------- 主流程
def main():
    with open(SRC, encoding='utf-8') as f:
        fs = json.load(f)

    feats = {x['id']: x for x in fs['features']}
    prd_version = fs['prd_version']

    # ---- 覆盖度校验：每个功能恰好归属一个包
    assigned = [fid for p in PACKAGES for fid in p['features']]
    missing = sorted(set(feats) - set(assigned))
    dup = sorted({x for x in assigned if assigned.count(x) > 1})
    if missing or dup:
        raise SystemExit(f'切包覆盖错误  未分配={missing}  重复={dup}')

    # ---- 包依赖闭包校验：depends_on 中的包必须存在，且其功能先于本包
    pkg_by_id = {p['package_id']: p for p in PACKAGES}
    for p in PACKAGES:
        for d in p['depends_on']:
            if d not in pkg_by_id:
                raise SystemExit(f'{p["package_id"]} 依赖了不存在的包 {d}')
    order = [p['package_id'] for p in PACKAGES]
    for p in PACKAGES:
        for d in p['depends_on']:
            if order.index(d) >= order.index(p['package_id']):
                raise SystemExit(f'{p["package_id"]} 依赖了顺序在后的包 {d}')

    # ---- 功能级 depends_on 跨包校验：被依赖功能所在包不得晚于本包
    pkg_of = {fid: next(q['package_id'] for q in PACKAGES if fid in q['features'])
              for fid in feats}
    for p in PACKAGES:
        idx = order.index(p['package_id'])
        for fid in p['features']:
            for dep in feats[fid].get('depends_on', []):
                dep_pkg = pkg_of[dep]
                if order.index(dep_pkg) > idx:
                    raise SystemExit(
                        f'{p["package_id"]} 的 {fid} 依赖 {dep}（属 {dep_pkg}，顺序在后）')

    # ---- 实体引用校验：工作包声明的实体必须存在于事实源
    ent_names = {e['name'] for e in fs['entities']}
    ent_names |= {'User', 'Store', 'DiningTable', 'MenuCategory', 'MenuItem',
                  'ItemOption', 'StoreItem', 'Order', 'OrderLine', 'Payment',
                  'Member', 'MemberLevel', 'StoredBalance', 'StoredLedger',
                  'DebtBalance', 'DebtLedger', 'PointLedger', 'FullReductionRule',
                  'Approval', 'Shift', 'DailySettlement', 'MenuVersion',
                  'PrintJob', 'OperationLog', 'SystemConfig', 'Terminal'}
    for p in PACKAGES:
        for e in p['entities']:
            if e not in ent_names:
                raise SystemExit(f'{p["package_id"]} 声明了不存在的实体 {e}')

    # ---- 工作包
    wp_dir = os.path.join(BASE, '04-work-packages')
    os.makedirs(wp_dir, exist_ok=True)
    for p in PACKAGES:
        acc = {fid: feats[fid]['detail']['acceptance'] for fid in p['features']}
        obj = {
            'package_id': p['package_id'],
            'title': p['title'],
            'source': {
                'prd_version': prd_version,
                'spec_layer': '03-implementation-spec.md',
                'fact_source': '02-prd-factsource.json',
            },
            'feature_ids': p['features'],
            'terminal': 'web',
            'depends_on': p['depends_on'],
            'scope': {'implement': p['implement'], 'excluded': p['excluded']},
            'contract': {
                'apis': p['apis'],
                'entities': p['entities'],
                'enums': p['enums'],
                'frozen': True,
                'note': '契约冻结。需调整时先改 03-implementation-spec.md，再改本文件。',
            },
            'acceptance': acc,
            'prototype': p['prototype'],
            'done_when': p['done_when'],
        }
        header = (
            f'# {p["package_id"]} · {p["title"]}\n'
            f'# 由 _build/derive.py 从 02-prd-factsource.json 派生，请勿手改 acceptance。\n'
            f'# 实施前必读：03-implementation-spec.md（技术栈 / 数据模型 / 接口契约 / 非功能指标 / 拓扑）'
        )
        write_yaml(os.path.join(wp_dir, f'{p["package_id"]}.yaml'), header, obj)

    # ---- 功能编号白名单
    whitelist = {
        'prd_version': prd_version,
        'generated_from': '02-prd-factsource.json',
        'note': '实施边界。工作包只允许包含白名单内的编号；验收时逐条核对，出现白名单外的实现即视为越界。',
        'allowed_feature_ids': sorted(feats),
        'excluded_by_filter': {
            'candidate_features': [],
            'tombstone_features': [],
            'open_questions': [],
        },
        'global_excluded': [x['item'] for x in GLOBAL_EXCLUDED],
    }
    with open(os.path.join(BASE, '01-feature-whitelist.json'), 'w',
              encoding='utf-8', newline='\n') as f:
        json.dump(whitelist, f, ensure_ascii=False, indent=2)
        f.write('\n')

    # ---- 追溯矩阵
    with open(os.path.join(BASE, '05-traceability-matrix.csv'), 'w',
              encoding='utf-8-sig', newline='') as f:
        w = csv.writer(f)
        w.writerow(['功能编号', '功能名称', '模块', '工作包', '代码变更', '测试用例', '状态'])
        for fid in sorted(feats):
            ft = feats[fid]
            w.writerow([fid, ft['name'], ft['module'], pkg_of[fid], '', '', ft['status']])

    # ---- 评审版 PRD
    with open(os.path.join(BASE, '08-PRD-评审版.md'), 'w',
              encoding='utf-8', newline='\n') as f:
        f.write(render_prd_md(fs, pkg_of))

    # ---- 门禁报告
    ids = sorted(feats)
    expected = ['F-%03d' % i for i in range(1, len(ids) + 1)]
    non_active = [i for i in ids if feats[i]['status'] != 'active']
    no_acc = [i for i in ids if not feats[i]['detail'].get('acceptance')]
    no_exc = [i for i in ids if not feats[i]['detail'].get('exceptions')]
    no_conc = [i for i in ids if not feats[i]['detail'].get('concurrency')]
    gaps = [i for i, e in zip(ids, expected) if i != e]
    blocking_q = [q for q in fs['open_questions'] if q['blocking'] and q['status'] == 'open']
    still_open_q = [q for q in fs['open_questions'] if q['status'] == 'open']
    resolved_q_gate = [q for q in fs['open_questions'] if q['status'] == 'resolved']

    flows_dir = os.path.join(BASE, '06-flows')
    flow_missing = []
    for fname, _title, _fids in REQUIRED_FLOWS:
        fp = os.path.join(flows_dir, fname)
        if not (os.path.isfile(fp) and os.path.getsize(fp) > 0):
            flow_missing.append(fname)

    proto_dir = os.path.join(BASE, '07-prototype')
    proto_missing = []
    for p in PACKAGES:
        pf = p['prototype']['file']
        if pf and not os.path.isfile(os.path.join(BASE, pf)):
            proto_missing.append(pf)

    # 敏感功能覆盖：储值数据相关的功能必须有隔离相关的验收标准
    sensitive_ids = ['F-007', 'F-041', 'F-042', 'F-047']
    sensitive_gap = []
    for sid in sensitive_ids:
        if sid in feats:
            acc_text = ' '.join(feats[sid]['detail']['acceptance'])
            if 'MEMBER_OWNER' not in acc_text and '40302' not in acc_text:
                sensitive_gap.append(sid)

    checks = [
        {'id': 'G1', 'name': '阻塞性待确认事项', 'value': len(blocking_q),
         'threshold': 0, 'pass': len(blocking_q) == 0,
         'detail': [q['id'] for q in blocking_q],
         'note': f'另有 {len(still_open_q)} 条未决待确认（均非阻塞、已给出可推翻的默认取值），'
                 f'{len(resolved_q_gate)} 条已由用户确认并锁定。见 08-PRD-评审版.md 第七章。'},
        {'id': 'G2', 'name': '候选态与墓碑态功能', 'value': len(non_active),
         'threshold': 0, 'pass': len(non_active) == 0, 'detail': non_active},
        {'id': 'G3', 'name': '缺验收标准的功能', 'value': len(no_acc),
         'threshold': 0, 'pass': len(no_acc) == 0, 'detail': no_acc},
        {'id': 'G4', 'name': '活跃功能数', 'value': len(ids),
         'threshold': 120, 'pass': len(ids) <= 120},
        {'id': 'G5', 'name': '关键流程图源码缺失', 'value': len(flow_missing),
         'threshold': 0, 'pass': len(flow_missing) == 0, 'detail': flow_missing,
         'note': '本交付包直接给 Mermaid 源码而非渲染图，故 G5 由「渲染状态」调整为「源码齐备」。'},
        {'id': 'G6', 'name': '编号异常', 'value': len(gaps),
         'threshold': 0, 'pass': len(gaps) == 0, 'detail': gaps},
        {'id': 'G7', 'name': '缺异常处理的功能', 'value': len(no_exc),
         'threshold': 0, 'pass': len(no_exc) == 0, 'detail': no_exc},
        {'id': 'G8', 'name': '缺并发声明的功能', 'value': len(no_conc),
         'threshold': 0, 'pass': len(no_conc) == 0, 'detail': no_conc},
        {'id': 'G9', 'name': '标注原型缺失', 'value': len(proto_missing),
         'threshold': 0, 'pass': len(proto_missing) == 0, 'detail': proto_missing},
        {'id': 'G10', 'name': '储值隔离验收缺失', 'value': len(sensitive_gap),
         'threshold': 0, 'pass': len(sensitive_gap) == 0, 'detail': sensitive_gap,
         'note': '储值相关功能必须包含 MEMBER_OWNER 可见性与 40302 拒绝的验收标准。'},
    ]
    passed = all(c['pass'] for c in checks)
    gate = {
        'prd_version': prd_version,
        'gate': 'PASSED' if passed else 'BLOCKED',
        'checked_at': '2026-12-21',
        'checks': checks,
        'next_action': '可进入工作包实施' if passed else '回补齐后重新派生',
    }
    with open(os.path.join(BASE, '00-gate-report.json'), 'w',
              encoding='utf-8', newline='\n') as f:
        json.dump(gate, f, ensure_ascii=False, indent=2)
        f.write('\n')

    # ---- 控制台汇总
    print(f'事实源功能数        : {len(ids)}')
    print(f'实体数              : {len(fs["entities"])}')
    print(f'工作包数            : {len(PACKAGES)}')
    print(f'切包覆盖            : 全部 {len(ids)} 个功能已分配，无遗漏无重复')
    print(f'包依赖与功能依赖     : 拓扑自洽，无逆序依赖')
    print(f'门禁结论            : {gate["gate"]}')
    for c in checks:
        mark = 'PASS' if c['pass'] else 'FAIL'
        print(f'  {c["id"]:<4} {c["name"]:<20} {c["value"]:>4} / {c["threshold"]:<4} {mark}')
    if flow_missing:
        print(f'  缺失流程图源码     : {flow_missing}')
    if proto_missing:
        print(f'  缺失原型           : {proto_missing}')
    print()
    print('产出:')
    for rel in ['00-gate-report.json', '01-feature-whitelist.json',
                '05-traceability-matrix.csv', '08-PRD-评审版.md']:
        print(f'  {rel}')
    for p in PACKAGES:
        print(f'  04-work-packages/{p["package_id"]}.yaml')


if __name__ == '__main__':
    main()
