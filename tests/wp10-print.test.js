const fs = require('fs');
const path = require('path');
const request = require('supertest');
const {
  ROOT,
  createTestPool,
  resetDatabase,
  seedOwner,
  login
} = require('./helpers');
const { hashPassword } = require('../server/utils/password');
const { withTransaction } = require('../server/db/pool');
const { appendStoredLedger } = require('../server/services/ledgers');
const { resetIdempotencyStore } = require('../server/middleware/idempotency');
const { setPrintFailForTest } = require('../server/services/printer');
const { setDrawerFailForTest } = require('../server/services/peripherals');
const { classifyScan, isMemberBarcode } = require('../server/utils/scan-detect');

describe('WP-10 打印与外设', () => {
  let pool;
  let app;
  let ownerToken;
  let memberOwnerToken;
  let managerToken;
  let manager2Token;
  let cashierToken;
  let waiterToken;
  let storeA;
  let storeB;
  let item50;
  let item50Id;
  let tableSeq = 1;
  let memberA;
  let memberCode;
  let levelId;

  beforeAll(async () => {
    pool = createTestPool();
    await resetDatabase(pool);
    const { migrate } = require('../server/db/migrate');
    await migrate(pool);
    await seedOwner(pool);
    const { createApp } = require('../server/app');
    app = createApp({ pool });
    ownerToken = (await login(app, 'owner', 'Owner1234')).body.data.token;
  });

  afterAll(async () => {
    setPrintFailForTest(false);
    setDrawerFailForTest(false);
    if (pool) await pool.end();
  });

  afterEach(() => {
    resetIdempotencyStore();
    setPrintFailForTest(false);
    setDrawerFailForTest(false);
  });

  function auth(token) {
    return { Authorization: `Bearer ${token}` };
  }

  function idem(prefix) {
    return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  async function tokenOf(username) {
    const res = await login(app, username, 'Pass1234');
    expect(res.status).toBe(200);
    return res.body.data.token;
  }

  function managerTokenFor(storeId) {
    return Number(storeId) === Number(storeB) ? manager2Token : managerToken;
  }

  async function openReadyOrder(itemId, token = cashierToken, storeId = storeA, notes = {}) {
    const tableNo = `P${String(tableSeq).padStart(2, '0')}`;
    tableSeq += 1;
    const table = await request(app).post('/api/v1/tables').set(auth(managerTokenFor(storeId)))
      .send({ store_id: storeId, area: '大厅', table_no: tableNo, seat_count: 4 });
    await request(app).post(`/api/v1/tables/${table.body.data.id}/seat`).set(auth(token))
      .send({ guest_count: 2 });
    const opened = await request(app).post('/api/v1/orders').set(auth(token))
      .set('Idempotency-Key', idem('open'))
      .send({ table_id: table.body.data.id });
    expect(opened.status).toBe(200);
    const added = await request(app).post(`/api/v1/orders/${opened.body.data.id}/lines`).set(auth(token))
      .send({
        item_id: itemId,
        quantity: 1,
        cooking_note: notes.cooking_note || '少辣',
        avoid_note: notes.avoid_note || '不要香菜'
      });
    expect(added.status).toBe(200);
    await request(app).post(`/api/v1/orders/${opened.body.data.id}/apply-discount`).set(auth(token)).send({});
    return { orderId: opened.body.data.id, tableId: table.body.data.id, tableNo };
  }

  async function bind(orderId, memberId, token = cashierToken) {
    const res = await request(app).post(`/api/v1/orders/${orderId}/bind-member`).set(auth(token))
      .send({ member_id: memberId });
    expect(res.status).toBe(200);
  }

  async function settleCash(orderId, amount, token = cashierToken) {
    const pay = await request(app).post(`/api/v1/orders/${orderId}/payments`).set(auth(token))
      .send({ method: 'CASH', amount, tendered: amount });
    expect(pay.status).toBe(200);
    const settled = await request(app).post(`/api/v1/orders/${orderId}/settle`).set(auth(token)).send({});
    expect(settled.status).toBe(200);
    return settled;
  }

  async function receiptJob(orderId) {
    const row = await pool.query(
      `SELECT * FROM print_jobs WHERE order_id = $1 AND job_type = 'RECEIPT' ORDER BY id DESC LIMIT 1`,
      [orderId]
    );
    return row.rows[0];
  }

  function parsePayload(job) {
    return JSON.parse(job.payload_json);
  }

  it('准备门店、角色、菜品、终端与会员', async () => {
    const store = await request(app).post('/api/v1/stores').set(auth(ownerToken))
      .send({ code: 'PR10', name: '打印店', business_day_cutoff: '03:00' });
    storeA = store.body.data.id;
    const store2 = await request(app).post('/api/v1/stores').set(auth(ownerToken))
      .send({ code: 'PR1B', name: '他店打印', business_day_cutoff: '03:00' });
    storeB = store2.body.data.id;
    const passwordHash = await hashPassword('Pass1234');
    await pool.query(
      `INSERT INTO users (username, password_hash, display_name, role, store_id, status) VALUES
        ('mo10', $1, '老板娘', 'MEMBER_OWNER', NULL, 'ACTIVE'),
        ('mgr10', $1, '店长', 'MANAGER', $2, 'ACTIVE'),
        ('mgr10b', $1, '他店店长', 'MANAGER', $3, 'ACTIVE'),
        ('cash10', $1, '收银', 'CASHIER', $2, 'ACTIVE'),
        ('wait10', $1, '服务员', 'WAITER', $2, 'ACTIVE')`,
      [passwordHash, storeA, storeB]
    );
    memberOwnerToken = await tokenOf('mo10');
    managerToken = await tokenOf('mgr10');
    manager2Token = await tokenOf('mgr10b');
    cashierToken = await tokenOf('cash10');
    waiterToken = await tokenOf('wait10');
    await request(app).post('/api/v1/shifts/open').set(auth(cashierToken)).send({ opening_cash: 200 });
    await request(app).post('/api/v1/shifts/open').set(auth(manager2Token)).send({ opening_cash: 200 });
    await request(app).post('/api/v1/terminals').set(auth(managerToken))
      .send({ store_id: storeA, terminal_code: 'T10', name: '收银台', printer_name: 'EPSON-TM-T10' });

    const cat = await request(app).post('/api/v1/menu/categories').set(auth(ownerToken))
      .send({ name: '打印菜', sort_order: 1 });
    const created = await request(app).post('/api/v1/menu/items').set(auth(ownerToken))
      .send({ category_id: cat.body.data.id, code: 'P50', name: '五十菜', unit: '份', price: 50, is_seasonal: false });
    item50Id = created.body.data.id;
    const listed = await request(app).get(`/api/v1/menu/store-items?store_id=${storeA}`).set(auth(managerToken));
    const row = listed.body.data.items.find((item) => item.item_id === item50Id);
    await request(app).patch(`/api/v1/menu/store-items/${row.id}`).set(auth(managerToken)).send({ listed: true });
    item50 = item50Id;
    const createdB = await request(app).post('/api/v1/menu/items').set(auth(ownerToken))
      .send({ category_id: cat.body.data.id, code: 'P50B', name: '他店五十', unit: '份', price: 50, is_seasonal: false });
    const listedB = await request(app).get(`/api/v1/menu/store-items?store_id=${storeB}`).set(auth(manager2Token));
    const rowB = listedB.body.data.items.find((item) => item.item_id === createdB.body.data.id);
    await request(app).patch(`/api/v1/menu/store-items/${rowB.id}`).set(auth(manager2Token)).send({ listed: true });

    const level = await request(app).post('/api/v1/member-levels').set(auth(memberOwnerToken))
      .send({ name: '普通10', discount_rate_bp: 10000 });
    levelId = level.body.data.id;
    const member = await request(app).post('/api/v1/members').set(auth(memberOwnerToken))
      .send({ phone: '13800010001', name: '打印会员', level_id: levelId });
    expect(member.status).toBe(200);
    memberA = member.body.data.id;
    memberCode = member.body.data.member_code;
    const operatorId = (await pool.query(`SELECT id FROM users WHERE username = 'mo10'`)).rows[0].id;
    await withTransaction(async (client) => {
      await appendStoredLedger({
        memberId: memberA, direction: 'IN', refType: 'RECHARGE', amountFen: 8000, operatorId
      }, client);
    }, pool);
  });

  it('F-060 结账事务内生成完整小票快照，后续改价改等级不影响', async () => {
    const order = await openReadyOrder(item50);
    await bind(order.orderId, memberA);
    await request(app).post(`/api/v1/orders/${order.orderId}/rounding`).set(auth(cashierToken)).send({});
    const paid = await request(app).post(`/api/v1/orders/${order.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'STORED', amount: 50 });
    expect(paid.status).toBe(200);
    const settled = await request(app).post(`/api/v1/orders/${order.orderId}/settle`).set(auth(cashierToken)).send({});
    expect(settled.status).toBe(200);

    const job = await receiptJob(order.orderId);
    expect(job).toBeTruthy();
    const snap = parsePayload(job);
    expect(snap.store_name).toBe('打印店');
    expect(snap.table_no).toBe(order.tableNo);
    expect(snap.order_no).toMatch(/^ORD-/);
    expect(snap.lines[0].item_name).toBe('五十菜');
    expect(snap.lines[0].quantity).toBe(1);
    expect(snap.lines[0].cooking_note).toBe('少辣');
    expect(snap.lines[0].avoid_note).toBe('不要香菜');
    expect(snap.gross).toBe(50);
    expect(snap.discount_type).toBeTruthy();
    expect(snap.discount).toBeGreaterThanOrEqual(0);
    expect(snap.rounding).toBeGreaterThanOrEqual(0);
    expect(snap.receivable).toBeGreaterThan(0);
    expect(snap.paid).toBe(snap.receivable);
    expect(snap.payments.some((row) => row.method === 'STORED' && row.amount === 50)).toBe(true);
    expect(snap.member_code).toBe(memberCode);
    expect(JSON.stringify(snap)).not.toMatch(/stored_balance|balance_fen|debt_balance/);

    await request(app).patch(`/api/v1/menu/items/${item50Id}`).set(auth(ownerToken)).send({ price: 80 });
    await request(app).patch(`/api/v1/member-levels/${levelId}`).set(auth(memberOwnerToken))
      .send({ discount_rate_bp: 9000 });
    const after = parsePayload(await receiptJob(order.orderId));
    expect(after.gross).toBe(50);
    expect(after.lines[0].unit_price).toBe(50);
    expect(after.receivable).toBe(snap.receivable);

    await request(app).patch(`/api/v1/menu/items/${item50Id}`).set(auth(ownerToken)).send({ price: 50 });
    await request(app).patch(`/api/v1/member-levels/${levelId}`).set(auth(memberOwnerToken))
      .send({ discount_rate_bp: 10000 });

    const viewed = await request(app).get(`/api/v1/print-jobs/${job.id}`).set(auth(cashierToken));
    expect(viewed.status).toBe(200);
    expect(viewed.body.data.payload.order_no).toBe(snap.order_no);
    expect(JSON.stringify(viewed.body)).not.toMatch(/stored_balance|balance_fen/);
  });

  it('F-060 挂账小票含挂账金额与会员标识，不含储值余额', async () => {
    const order = await openReadyOrder(item50);
    await bind(order.orderId, memberA);
    const apply = await request(app).post('/api/v1/approvals/debt').set(auth(cashierToken))
      .send({ order_id: order.orderId, amount: 50, reason: '小票挂账' });
    expect(apply.status).toBe(200);
    const approved = await request(app).post(`/api/v1/approvals/${apply.body.data.id}/approve`)
      .set(auth(managerToken)).send({ comment: '同意' });
    expect(approved.status).toBe(200);
    const settled = await request(app).post(`/api/v1/orders/${order.orderId}/settle`).set(auth(cashierToken)).send({});
    expect(settled.status).toBe(200);
    const snap = parsePayload(await receiptJob(order.orderId));
    expect(snap.debt).toBe(50);
    expect(snap.member_code).toBe(memberCode);
    expect(snap.payments.some((row) => row.method === 'DEBT' && row.amount === 50)).toBe(true);
    expect(JSON.stringify(snap)).not.toMatch(/stored_balance|balance_fen|8000|80\.00/);
  });

  it('F-060 打印失败订单仍 SETTLED，重打递增 print_count 并留痕', async () => {
    const openOrder = await openReadyOrder(item50);
    const early = await request(app).post(`/api/v1/orders/${openOrder.orderId}/print-receipt`)
      .set(auth(cashierToken)).send({});
    expect(early.status).toBe(409);
    expect(early.body.code).toBe(40919);
    expect(early.body.message).toBe('订单未结账，不可打印小票');

    const order = await openReadyOrder(item50);
    await request(app).post(`/api/v1/orders/${order.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'CASH', amount: 50, tendered: 50 });
    setPrintFailForTest(true);
    const settled = await request(app).post(`/api/v1/orders/${order.orderId}/settle`).set(auth(cashierToken)).send({});
    expect(settled.status).toBe(200);
    const still = await pool.query('SELECT status FROM orders WHERE id = $1', [order.orderId]);
    expect(still.rows[0].status).toBe('SETTLED');
    const failedJob = await receiptJob(order.orderId);
    expect(failedJob.status).toBe('FAILED');

    const failPrint = await request(app).post(`/api/v1/orders/${order.orderId}/print-receipt`)
      .set(auth(cashierToken)).send({});
    expect(failPrint.status).toBe(500);
    expect(failPrint.body.code).toBe(50006);
    expect(failPrint.body.message).toBe('打印失败，可在订单详情中重打');
    const still2 = await pool.query('SELECT status FROM orders WHERE id = $1', [order.orderId]);
    expect(still2.rows[0].status).toBe('SETTLED');

    setPrintFailForTest(false);
    const before = await receiptJob(order.orderId);
    const reprint = await request(app).post(`/api/v1/orders/${order.orderId}/print-receipt`)
      .set(auth(cashierToken)).send({});
    expect(reprint.status).toBe(200);
    expect(reprint.body.data.status).toBe('DONE');
    expect(reprint.body.data.print_count).toBe(Number(before.print_count) + 1);
    const after = await receiptJob(order.orderId);
    expect(after.status).toBe('DONE');
    expect(Number(after.print_count)).toBe(Number(before.print_count) + 1);
    expect(after.updated_at.getTime()).toBeGreaterThanOrEqual(new Date(before.updated_at).getTime());
    const logs = await pool.query(
      `SELECT COUNT(*)::int AS n FROM operation_log WHERE action = 'ORDER_PRINT_RECEIPT' AND target_id = $1`,
      [String(after.id)]
    );
    expect(logs.rows[0].n).toBeGreaterThanOrEqual(1);

    const again = await request(app).post(`/api/v1/orders/${order.orderId}/print-receipt`)
      .set(auth(managerToken)).send({});
    expect(again.status).toBe(200);
    expect(again.body.data.print_count).toBe(Number(after.print_count) + 1);
  });

  it('F-060 打印权限仅本店 MANAGER/CASHIER', async () => {
    const order = await openReadyOrder(item50);
    await settleCash(order.orderId, 50);
    const job = await receiptJob(order.orderId);

    for (const token of [ownerToken, memberOwnerToken, waiterToken]) {
      const denied = await request(app).post(`/api/v1/orders/${order.orderId}/print-receipt`)
        .set(auth(token)).send({});
      expect(denied.status).toBe(403);
      expect(denied.body.code).toBe(40301);
      const deniedGet = await request(app).get(`/api/v1/print-jobs/${job.id}`).set(auth(token));
      expect(deniedGet.status).toBe(403);
      expect(deniedGet.body.code).toBe(40301);
    }

    const cross = await request(app).post(`/api/v1/orders/${order.orderId}/print-receipt`)
      .set(auth(manager2Token)).send({});
    expect(cross.status).toBe(403);
    expect(cross.body.code).toBe(40301);
  });

  it('F-061 扫码识别会员、无法识别条码、结账扫码不进金额框', async () => {
    const scan = classifyScan({
      chars: memberCode.split(''),
      intervalsMs: memberCode.split('').slice(1).map(() => 12),
      endedWithEnter: true
    });
    expect(scan.kind).toBe('scan');
    expect(scan.value).toBe(memberCode);
    expect(isMemberBarcode(memberCode)).toBe(true);

    const typed = classifyScan({
      chars: ['5', '0'],
      intervalsMs: [180],
      endedWithEnter: true
    });
    expect(typed.kind).toBe('manual');

    const lookup = await request(app).get(`/api/v1/members/lookup?member_code=${memberCode}`)
      .set(auth(cashierToken));
    expect(lookup.status).toBe(200);
    expect(lookup.body.data.member.id).toBe(memberA);

    const bad = await request(app).get('/api/v1/members/lookup?member_code=NOT-A-CODE!!')
      .set(auth(cashierToken));
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe(40001);
    expect(bad.body.message).toMatch(/无法识别的条码|参数校验失败|会员码/);

    const order = await openReadyOrder(item50);
    const identified = await request(app).post(`/api/v1/orders/${order.orderId}/bind-member`)
      .set(auth(cashierToken)).send({ member_id: lookup.body.data.member.id });
    expect(identified.status).toBe(200);

    const checkoutSrc = fs.readFileSync(path.join(ROOT, 'web/src/views/CheckoutView.vue'), 'utf8');
    const scannerSrc = fs.readFileSync(path.join(ROOT, 'web/src/components/ScannerInput.vue'), 'utf8');
    expect(scannerSrc).toMatch(/classifyScan|scan-detect/);
    expect(checkoutSrc).toMatch(/ScannerInput/);
    expect(checkoutSrc).toMatch(/不会被误当作金额|扫码/);
    expect(checkoutSrc).not.toMatch(/payForm\.amount\s*=\s*.*scan/i);
  });

  it('F-061 现金支付成功后弹钱箱，失败不回滚支付', async () => {
    const order = await openReadyOrder(item50);
    const ok = await request(app).post(`/api/v1/orders/${order.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'CASH', amount: 20, tendered: 20 });
    expect(ok.status).toBe(200);
    expect(ok.body.data.drawer_opened).toBe(true);
    expect(ok.body.data.printer_name).toBe('EPSON-TM-T10');

    setDrawerFailForTest(true);
    const failed = await request(app).post(`/api/v1/orders/${order.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'CASH', amount: 30, tendered: 30 });
    expect(failed.status).toBe(200);
    expect(failed.body.data.status).toBe('SUCCESS');
    expect(failed.body.data.drawer_opened).toBe(false);
    expect(failed.body.data.warning_code).toBe(50006);
    expect(failed.body.data.warning).toBe('钱箱未能弹开，请手动开启');
    const paid = await pool.query('SELECT paid_fen, status FROM orders WHERE id = $1', [order.orderId]);
    expect(Number(paid.rows[0].paid_fen)).toBe(5000);
    expect(paid.rows[0].status).toBe('OPEN');
    const pays = await pool.query(
      `SELECT COUNT(*)::int AS n FROM payments WHERE order_id = $1 AND status = 'SUCCESS'`,
      [order.orderId]
    );
    expect(pays.rows[0].n).toBe(2);

    const wechat = await request(app).post(`/api/v1/orders/${order.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'WECHAT', amount: 0.01 });
    expect([200, 409]).toContain(wechat.status);

    const checkoutSrc = fs.readFileSync(path.join(ROOT, 'web/src/views/CheckoutView.vue'), 'utf8');
    expect(checkoutSrc).toMatch(/钱箱未能弹开，请手动开启/);
    const detailSrc = fs.readFileSync(path.join(ROOT, 'web/src/views/OrderDetailView.vue'), 'utf8');
    expect(detailSrc).toMatch(/print-receipt|重打小票/);
    const css = fs.readFileSync(path.join(ROOT, 'web/src/styles.css'), 'utf8');
    expect(css).toMatch(/@media print/);
    expect(css).toMatch(/receipt|小票/);
  });


  it('TC-F-060-04 F-060 小票不含会员储值余额', async () => {
    const order = await openReadyOrder(item50);
    await bind(order.orderId, memberA);
    await settleCash(order.orderId, 50);
    const job = await receiptJob(order.orderId);
    expect(job).toBeTruthy();
    expect(JSON.stringify(parsePayload(job))).not.toMatch(/balance_fen|stored_balance|debt_balance/);
  });

  it('TC-F-060-07 F-060 未结账订单不可打印小票', async () => {
    const order = await openReadyOrder(item50);
    const res = await request(app).post(`/api/v1/orders/${order.orderId}/print-receipt`)
      .set(auth(cashierToken)).send({});
    expect(res.status).toBe(409);
    expect(res.body.code).toBe(40919);
    expect(res.body.message).toBe('订单未结账，不可打印小票');
  });


  it('TC-F-061-03 F-061 现金支付成功后钱箱弹开', async () => {
    const order = await openReadyOrder(item50);
    const ok = await request(app).post(`/api/v1/orders/${order.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'CASH', amount: 20, tendered: 20 });
    expect(ok.status).toBe(200);
    expect(ok.body.data.drawer_opened).toBe(true);
  });

  it('TC-F-061-04 F-061 钱箱弹开失败时支付仍然成功，并提示手动开启', async () => {
    const order = await openReadyOrder(item50);
    setDrawerFailForTest(true);
    const failed = await request(app).post(`/api/v1/orders/${order.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'CASH', amount: 30, tendered: 30 });
    expect(failed.status).toBe(200);
    expect(failed.body.data.status).toBe('SUCCESS');
    expect(failed.body.data.drawer_opened).toBe(false);
    expect(failed.body.data.warning_code).toBe(50006);
    expect(failed.body.data.warning).toBe('钱箱未能弹开，请手动开启');
    const paid = await pool.query('SELECT paid_fen FROM orders WHERE id = $1', [order.orderId]);
    expect(Number(paid.rows[0].paid_fen)).toBe(3000);
  });

  describe('TC-F-060/F-061 P1 1:1 拆分', () => {
    it('TC-F-060-01 F-060 小票包含门店名、桌号、订单号、菜品明细与数量、做法忌口备注', async () => {
      const order = await openReadyOrder(item50, cashierToken, storeA, {
        cooking_note: '微辣', avoid_note: '不放葱'
      });
      await settleCash(order.orderId, 50);
      const snap = parsePayload(await receiptJob(order.orderId));
      expect(snap.store_name).toBe('打印店');
      expect(snap.table_no).toBe(order.tableNo);
      expect(snap.order_no).toMatch(/^ORD-/);
      expect(snap.lines[0].item_name).toBe('五十菜');
      expect(snap.lines[0].quantity).toBe(1);
      expect(snap.lines[0].cooking_note).toBe('微辣');
      expect(snap.lines[0].avoid_note).toBe('不放葱');
    });

    it('TC-F-060-03 F-060 小票包含挂账金额（若有）与会员标识（若有）', async () => {
      const order = await openReadyOrder(item50);
      await bind(order.orderId, memberA);
      const apply = await request(app).post('/api/v1/approvals/debt').set(auth(cashierToken))
        .send({ order_id: order.orderId, amount: 50, reason: 'P1小票挂账' });
      expect(apply.status).toBe(200);
      const approved = await request(app).post(`/api/v1/approvals/${apply.body.data.id}/approve`)
        .set(auth(managerToken)).send({ comment: '同意' });
      expect(approved.status).toBe(200);
      const settled = await request(app).post(`/api/v1/orders/${order.orderId}/settle`)
        .set(auth(cashierToken)).send({});
      expect(settled.status).toBe(200);
      const snap = parsePayload(await receiptJob(order.orderId));
      expect(snap.debt).toBe(50);
      expect(snap.member_code).toBe(memberCode);
      expect(snap.payments.some((row) => row.method === 'DEBT' && row.amount === 50)).toBe(true);
    });

    it('TC-F-060-05 F-060 打印失败时订单仍为 SETTLED，可稍后重打', async () => {
      const order = await openReadyOrder(item50);
      const pay = await request(app).post(`/api/v1/orders/${order.orderId}/payments`)
        .set(auth(cashierToken)).send({ method: 'CASH', amount: 50, tendered: 50 });
      expect(pay.status).toBe(200);
      setPrintFailForTest(true);
      const settled = await request(app).post(`/api/v1/orders/${order.orderId}/settle`)
        .set(auth(cashierToken)).send({});
      expect(settled.status).toBe(200);
      let row = await pool.query('SELECT status FROM orders WHERE id = $1', [order.orderId]);
      expect(row.rows[0].status).toBe('SETTLED');
      const failPrint = await request(app).post(`/api/v1/orders/${order.orderId}/print-receipt`)
        .set(auth(cashierToken)).send({});
      expect(failPrint.status).toBe(500);
      expect(failPrint.body.code).toBe(50006);
      row = await pool.query('SELECT status FROM orders WHERE id = $1', [order.orderId]);
      expect(row.rows[0].status).toBe('SETTLED');
      setPrintFailForTest(false);
      const retry = await request(app).post(`/api/v1/orders/${order.orderId}/print-receipt`)
        .set(auth(cashierToken)).send({});
      expect(retry.status).toBe(200);
      expect(retry.body.data.status).toBe('DONE');
    });

    it('TC-F-060-06 F-060 重打会递增 print_count 并在任务上留痕', async () => {
      const order = await openReadyOrder(item50);
      await settleCash(order.orderId, 50);
      const before = await receiptJob(order.orderId);
      const reprint = await request(app).post(`/api/v1/orders/${order.orderId}/print-receipt`)
        .set(auth(cashierToken)).send({});
      expect(reprint.status).toBe(200);
      expect(reprint.body.data.print_count).toBe(Number(before.print_count) + 1);
      const after = await receiptJob(order.orderId);
      expect(Number(after.print_count)).toBe(Number(before.print_count) + 1);
      const logs = await pool.query(
        `SELECT COUNT(*)::int AS n FROM operation_log WHERE action = 'ORDER_PRINT_RECEIPT' AND target_id = $1`,
        [String(after.id)]
      );
      expect(logs.rows[0].n).toBeGreaterThanOrEqual(1);
    });

    it('TC-F-061-01 F-061 扫码枪扫会员码可直接完成会员识别', async () => {
      const scan = classifyScan({
        chars: memberCode.split(''),
        intervalsMs: memberCode.split('').slice(1).map(() => 12),
        endedWithEnter: true
      });
      expect(scan.kind).toBe('scan');
      expect(scan.value).toBe(memberCode);
      expect(isMemberBarcode(memberCode)).toBe(true);
      const lookup = await request(app).get(`/api/v1/members/lookup?member_code=${memberCode}`)
        .set(auth(cashierToken));
      expect(lookup.status).toBe(200);
      expect(lookup.body.data.member.id).toBe(memberA);
      const order = await openReadyOrder(item50);
      const identified = await request(app).post(`/api/v1/orders/${order.orderId}/bind-member`)
        .set(auth(cashierToken)).send({ member_id: lookup.body.data.member.id });
      expect(identified.status).toBe(200);
    });

    it('TC-F-061-05 F-061 外设不可用时不阻塞收银主流程', async () => {
      const bad = await request(app).get('/api/v1/members/lookup?member_code=NOT-A-CODE!!')
        .set(auth(cashierToken));
      expect(bad.status).toBe(400);
      expect(bad.body.code).toBe(40001);
      const order = await openReadyOrder(item50);
      setDrawerFailForTest(true);
      const pay = await request(app).post(`/api/v1/orders/${order.orderId}/payments`)
        .set(auth(cashierToken)).send({ method: 'CASH', amount: 50, tendered: 50 });
      expect(pay.status).toBe(200);
      expect(pay.body.data.status).toBe('SUCCESS');
      expect(pay.body.data.drawer_opened).toBe(false);
      expect(pay.body.data.warning_code).toBe(50006);
      const settled = await request(app).post(`/api/v1/orders/${order.orderId}/settle`)
        .set(auth(cashierToken)).send({});
      expect(settled.status).toBe(200);
      expect(settled.body.data.status).toBe('SETTLED');
    });
  });
});
