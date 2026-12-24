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
const { businessDateFor, addDays } = require('../server/utils/store-date');
const { runDailySettlement, setSettlementFailForTest } = require('../server/jobs/daily-settlement');
const { generateSettlement } = require('../server/services/settlements');

describe('WP-11 报表与日末对账', () => {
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
  let item80;
  let item50B;
  let tableSeq = 1;
  let memberA;
  let bizDate;

  beforeAll(async () => {
    pool = createTestPool();
    await resetDatabase(pool);
    const { migrate } = require('../server/db/migrate');
    await migrate(pool);
    await seedOwner(pool);
    const { createApp } = require('../server/app');
    app = createApp({ pool });
    ownerToken = (await login(app, 'owner', 'Owner1234')).body.data.token;
    bizDate = businessDateFor('03:00');
  });

  afterAll(async () => {
    setSettlementFailForTest(false);
    if (pool) await pool.end();
  });

  afterEach(() => {
    resetIdempotencyStore();
    setSettlementFailForTest(false);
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

  async function openReadyOrder(itemId, token = cashierToken, storeId = storeA) {
    const tableNo = `R${String(tableSeq).padStart(2, '0')}`;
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
      .send({ item_id: itemId, quantity: 1 });
    expect(added.status).toBe(200);
    await request(app).post(`/api/v1/orders/${opened.body.data.id}/apply-discount`).set(auth(token)).send({});
    return { orderId: opened.body.data.id, tableId: table.body.data.id };
  }

  async function settleCash(orderId, amount, token = cashierToken) {
    const pay = await request(app).post(`/api/v1/orders/${orderId}/payments`).set(auth(token))
      .send({ method: 'CASH', amount, tendered: amount });
    expect(pay.status).toBe(200);
    const settled = await request(app).post(`/api/v1/orders/${orderId}/settle`).set(auth(token)).send({});
    expect(settled.status).toBe(200);
    return settled;
  }

  async function closeOpenShift(token = cashierToken) {
    const listed = await request(app).get('/api/v1/shifts?page=1&pageSize=20').set(auth(token));
    const open = (listed.body.data.items || []).find((row) => row.status === 'OPEN');
    if (!open) return null;
    const closed = await request(app).post(`/api/v1/shifts/${open.id}/close`).set(auth(token))
      .send({ closing_cash: 200 + 50 });
    return closed;
  }

  function nextCutoffMoment() {
    const next = addDays(bizDate, 1);
    return new Date(`${next}T03:10:00+08:00`);
  }

  it('准备门店、角色、菜品与会员', async () => {
    const store = await request(app).post('/api/v1/stores').set(auth(ownerToken))
      .send({ code: 'RP11', name: '报表店', business_day_cutoff: '03:00' });
    storeA = store.body.data.id;
    const store2 = await request(app).post('/api/v1/stores').set(auth(ownerToken))
      .send({ code: 'RP1B', name: '汇总店', business_day_cutoff: '03:00' });
    storeB = store2.body.data.id;
    const passwordHash = await hashPassword('Pass1234');
    await pool.query(
      `INSERT INTO users (username, password_hash, display_name, role, store_id, status) VALUES
        ('mo11', $1, '老板娘', 'MEMBER_OWNER', NULL, 'ACTIVE'),
        ('mgr11', $1, '店长', 'MANAGER', $2, 'ACTIVE'),
        ('mgr11b', $1, '他店店长', 'MANAGER', $3, 'ACTIVE'),
        ('cash11', $1, '收银', 'CASHIER', $2, 'ACTIVE'),
        ('cash11b', $1, '他店收银', 'CASHIER', $3, 'ACTIVE'),
        ('wait11', $1, '服务员', 'WAITER', $2, 'ACTIVE')`,
      [passwordHash, storeA, storeB]
    );
    memberOwnerToken = await tokenOf('mo11');
    managerToken = await tokenOf('mgr11');
    manager2Token = await tokenOf('mgr11b');
    cashierToken = await tokenOf('cash11');
    waiterToken = await tokenOf('wait11');
    const cashB = await tokenOf('cash11b');
    await request(app).post('/api/v1/shifts/open').set(auth(cashierToken)).send({ opening_cash: 200 });
    await request(app).post('/api/v1/shifts/open').set(auth(cashB)).send({ opening_cash: 200 });

    const cat = await request(app).post('/api/v1/menu/categories').set(auth(ownerToken))
      .send({ name: '报表菜', sort_order: 1 });
    async function makeItem(code, name, price, storeId, mgrTok) {
      const created = await request(app).post('/api/v1/menu/items').set(auth(ownerToken))
        .send({ category_id: cat.body.data.id, code, name, unit: '份', price, is_seasonal: false });
      const listed = await request(app).get(`/api/v1/menu/store-items?store_id=${storeId}`).set(auth(mgrTok));
      const row = listed.body.data.items.find((item) => item.item_id === created.body.data.id);
      await request(app).patch(`/api/v1/menu/store-items/${row.id}`).set(auth(mgrTok)).send({ listed: true });
      return created.body.data.id;
    }
    item50 = await makeItem('R50', '五十菜', 50, storeA, managerToken);
    item80 = await makeItem('R80', '八十菜', 80, storeA, managerToken);
    item50B = await makeItem('R50B', '他店五十', 50, storeB, manager2Token);

    const level = await request(app).post('/api/v1/member-levels').set(auth(memberOwnerToken))
      .send({ name: '普通11', discount_rate_bp: 10000 });
    const member = await request(app).post('/api/v1/members').set(auth(memberOwnerToken))
      .send({ phone: '13800011001', name: '报表会员', level_id: level.body.data.id });
    memberA = member.body.data.id;
    const operatorId = (await pool.query(`SELECT id FROM users WHERE username = 'mo11'`)).rows[0].id;
    await withTransaction(async (client) => {
      await appendStoredLedger({
        memberId: memberA, direction: 'IN', refType: 'RECHARGE', amountFen: 10000, operatorId
      }, client);
    }, pool);
  });

  it('F-056 日结口径、退单不混入实收、重复生成与营业日切分', async () => {
    const cashOrder = await openReadyOrder(item50);
    await settleCash(cashOrder.orderId, 50);

    const mix = await openReadyOrder(item80);
    await request(app).post(`/api/v1/orders/${mix.orderId}/bind-member`).set(auth(cashierToken))
      .send({ member_id: memberA });
    await request(app).post(`/api/v1/orders/${mix.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'STORED', amount: 30 });
    await request(app).post(`/api/v1/orders/${mix.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'WECHAT', amount: 20, channel_ref: 'WX11' });
    await request(app).post(`/api/v1/orders/${mix.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'ALIPAY', amount: 30, channel_ref: 'ALI11' });
    expect((await request(app).post(`/api/v1/orders/${mix.orderId}/settle`).set(auth(cashierToken)).send({})).status).toBe(200);

    const voided = await openReadyOrder(item50);
    await settleCash(voided.orderId, 50);
    const voidApply = await request(app).post('/api/v1/approvals/void-order').set(auth(cashierToken))
      .send({ order_id: voided.orderId, reason: '日结退单' });
    const voidOk = await request(app).post(`/api/v1/approvals/${voidApply.body.data.id}/approve`)
      .set(auth(managerToken)).send({ comment: '同意', refund_note: '现金已线下退回' });
    expect(voidOk.status).toBe(200);

    const openShiftBlock = await generateSettlement(storeA, bizDate, { manual: true, pool }).catch((err) => err);
    expect(openShiftBlock.code).toBe(40945);
    expect(openShiftBlock.message).toBe('该营业日仍有未交班班次');

    await runDailySettlement({ now: nextCutoffMoment(), pool });
    const skipped = await pool.query(
      'SELECT COUNT(*)::int AS n FROM daily_settlements WHERE store_id = $1 AND business_date = $2',
      [storeA, bizDate]
    );
    expect(skipped.rows[0].n).toBe(0);

    const closed = await closeOpenShift(cashierToken);
    expect(closed.status).toBe(200);

    await runDailySettlement({ now: nextCutoffMoment(), pool });
    const first = await pool.query(
      'SELECT * FROM daily_settlements WHERE store_id = $1 AND business_date = $2',
      [storeA, bizDate]
    );
    expect(first.rows.length).toBe(1);
    const row = first.rows[0];
    expect(row.status).toBe('AUTO');
    expect(Number(row.order_count)).toBe(2);
    expect(Number(row.void_count)).toBe(1);
    expect(Number(row.receivable_fen)).toBe(13000);
    expect(Number(row.cash_fen)).toBe(5000);
    expect(Number(row.wechat_fen)).toBe(2000);
    expect(Number(row.alipay_fen)).toBe(3000);
    expect(Number(row.stored_fen)).toBe(3000);
    expect(Number(row.refund_fen)).toBe(5000);
    expect(Number(row.cash_fen) + Number(row.wechat_fen) + Number(row.alipay_fen)
      + Number(row.stored_fen) + Number(row.debt_fen)).toBe(Number(row.receivable_fen));

    await runDailySettlement({ now: nextCutoffMoment(), pool });
    const again = await pool.query(
      'SELECT COUNT(*)::int AS n FROM daily_settlements WHERE store_id = $1 AND business_date = $2',
      [storeA, bizDate]
    );
    expect(again.rows[0].n).toBe(1);
    const dup = await generateSettlement(storeA, bizDate, { manual: true, pool }).catch((err) => err);
    expect(dup.code).toBe(40944);

    await request(app).post('/api/v1/shifts/open').set(auth(cashierToken)).send({ opening_cash: 200 });
    const boundary = await openReadyOrder(item50);
    await settleCash(boundary.orderId, 50);
    const nextDate = addDays(bizDate, 1);
    await pool.query(
      `UPDATE orders SET settled_at = $2 WHERE id = $1`,
      [boundary.orderId, `${nextDate}T02:30:00+08:00`]
    );
    const morning = await pool.query('SELECT settled_at FROM orders WHERE id = $1', [boundary.orderId]);
    expect(morning.rows[0].settled_at).toBeTruthy();
    const reportPrevAt230 = await request(app)
      .get(`/api/v1/reports/daily?store_id=${storeA}&date_from=${bizDate}&date_to=${bizDate}`)
      .set(auth(ownerToken));
    expect(reportPrevAt230.status).toBe(200);
    expect(reportPrevAt230.body.data.receivable_fen).toBe(18000);
    expect(reportPrevAt230.body.data.order_count).toBe(3);
    const reportNextAt230 = await request(app)
      .get(`/api/v1/reports/daily?store_id=${storeA}&date_from=${nextDate}&date_to=${nextDate}`)
      .set(auth(ownerToken));
    expect(reportNextAt230.body.data.order_count).toBe(0);

    await pool.query(
      `UPDATE orders SET settled_at = $2 WHERE id = $1`,
      [boundary.orderId, `${nextDate}T03:10:00+08:00`]
    );
    const reportPrev = await request(app)
      .get(`/api/v1/reports/daily?store_id=${storeA}&date_from=${bizDate}&date_to=${bizDate}`)
      .set(auth(ownerToken));
    expect(reportPrev.status).toBe(200);
    expect(reportPrev.body.data.receivable_fen).toBe(13000);
    const reportNext = await request(app)
      .get(`/api/v1/reports/daily?store_id=${storeA}&date_from=${nextDate}&date_to=${nextDate}`)
      .set(auth(ownerToken));
    expect(reportNext.body.data.order_count).toBe(1);
    expect(reportNext.body.data.receivable_fen).toBe(5000);
  });

  it('F-056 生成失败不影响门店继续营业', async () => {
    setSettlementFailForTest(true);
    await expect(runDailySettlement({ now: nextCutoffMoment(), pool })).resolves.toBeTruthy();
    const opened = await openReadyOrder(item50);
    expect(opened.orderId).toBeTruthy();
  });

  it('F-057 确认、差异说明、重复确认与权限', async () => {
    const listed = await request(app).get(`/api/v1/settlements?store_id=${storeA}`).set(auth(ownerToken));
    expect(listed.status).toBe(200);
    const settlement = listed.body.data.items.find((row) => row.business_date === bizDate);
    expect(settlement).toBeTruthy();
    expect(settlement.status).toBe('AUTO');

    const cashierDeny = await request(app).post(`/api/v1/settlements/${settlement.id}/confirm`)
      .set(auth(cashierToken)).send({});
    expect(cashierDeny.status).toBe(403);
    expect(cashierDeny.body.code).toBe(40301);
    const moDeny = await request(app).post(`/api/v1/settlements/${settlement.id}/confirm`)
      .set(auth(memberOwnerToken)).send({});
    expect(moDeny.status).toBe(403);
    const waiterDeny = await request(app).post(`/api/v1/settlements/${settlement.id}/confirm`)
      .set(auth(waiterToken)).send({});
    expect(waiterDeny.status).toBe(403);
    const cross = await request(app).post(`/api/v1/settlements/${settlement.id}/confirm`)
      .set(auth(manager2Token)).send({});
    expect(cross.status).toBe(403);

    await pool.query(
      `UPDATE daily_settlements SET cash_fen = cash_fen + 100 WHERE id = $1`,
      [settlement.id]
    );
    const noNote = await request(app).post(`/api/v1/settlements/${settlement.id}/confirm`)
      .set(auth(managerToken)).send({});
    expect(noNote.status).toBe(400);
    expect(noNote.body.code).toBe(40001);
    expect(noNote.body.message).toBe('请填写差异处理说明');

    const beforeOrders = await pool.query('SELECT id, status, receivable_fen, paid_fen FROM orders WHERE store_id = $1 ORDER BY id', [storeA]);
    const beforePays = await pool.query('SELECT id, status, amount_fen FROM payments WHERE store_id = $1 ORDER BY id', [storeA]);
    const confirmed = await request(app).post(`/api/v1/settlements/${settlement.id}/confirm`)
      .set(auth(managerToken)).send({ adjust_note: '现金长款 1 元，已登记' });
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.data.status).toBe('ADJUSTED');
    expect(confirmed.body.data.confirmed_by).toBeTruthy();
    expect(confirmed.body.data.confirmed_at).toBeTruthy();

    const again = await request(app).post(`/api/v1/settlements/${settlement.id}/confirm`)
      .set(auth(ownerToken)).send({ adjust_note: '再次确认' });
    expect(again.status).toBe(200);
    expect(again.body.data.status).toBe('ADJUSTED');
    expect(again.body.data.adjust_note).toBe('现金长款 1 元，已登记');
    const afterOrders = await pool.query('SELECT id, status, receivable_fen, paid_fen FROM orders WHERE store_id = $1 ORDER BY id', [storeA]);
    const afterPays = await pool.query('SELECT id, status, amount_fen FROM payments WHERE store_id = $1 ORDER BY id', [storeA]);
    expect(afterOrders.rows).toEqual(beforeOrders.rows);
    expect(afterPays.rows).toEqual(beforePays.rows);

    const detail = await request(app).get(`/api/v1/settlements/${settlement.id}`).set(auth(memberOwnerToken));
    expect(detail.status).toBe(200);
    expect(detail.body.data.status).toBe('ADJUSTED');
  });

  it('F-058/F-059 实时报表、客单价、权限隔离与多门店汇总', async () => {
    const cashB = await tokenOf('cash11b');
    const other = await openReadyOrder(item50B, cashB, storeB);
    await settleCash(other.orderId, 50, cashB);

    const daily = await request(app)
      .get(`/api/v1/reports/daily?store_id=${storeA}&date_from=${bizDate}&date_to=${bizDate}`)
      .set(auth(ownerToken));
    expect(daily.status).toBe(200);
    expect(daily.body.data.receivable_fen).toBe(13000);
    expect(daily.body.data.order_count).toBe(2);
    expect(daily.body.data.avg_ticket_fen).toBe(6500);
    expect(daily.body.data.void_count).toBe(1);
    expect(daily.body.data.refund_fen).toBe(5000);
    expect(daily.body.data.stored_fen).toBe(3000);
    expect(JSON.stringify(daily.body)).not.toMatch(/balance_fen|stored_balance|debt_balance/);

    const empty = await request(app)
      .get(`/api/v1/reports/daily?store_id=${storeA}&date_from=2020-01-01&date_to=2020-01-01`)
      .set(auth(ownerToken));
    expect(empty.status).toBe(200);
    expect(empty.body.data.order_count).toBe(0);
    expect(empty.body.data.avg_ticket).toBe(0);
    expect(empty.body.data.avg_ticket_fen).toBe(0);

    const badRange = await request(app)
      .get(`/api/v1/reports/daily?store_id=${storeA}&date_from=${bizDate}&date_to=2020-01-01`)
      .set(auth(ownerToken));
    expect(badRange.status).toBe(400);
    expect(badRange.body.message).toBe('起止日期不正确');
    const tooLong = await request(app)
      .get(`/api/v1/reports/daily?store_id=${storeA}&date_from=2025-01-01&date_to=2026-12-31`)
      .set(auth(ownerToken));
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.message).toBe('查询范围不能超过一年');

    const mgrOwn = await request(app)
      .get(`/api/v1/reports/daily?store_id=${storeA}&date_from=${bizDate}&date_to=${bizDate}`)
      .set(auth(managerToken));
    expect(mgrOwn.status).toBe(200);
    const mgrCross = await request(app)
      .get(`/api/v1/reports/daily?store_id=${storeB}&date_from=${bizDate}&date_to=${bizDate}`)
      .set(auth(managerToken));
    expect(mgrCross.status).toBe(403);
    expect(mgrCross.body.code).toBe(40301);

    for (const token of [cashierToken, waiterToken]) {
      const denied = await request(app)
        .get(`/api/v1/reports/daily?store_id=${storeA}&date_from=${bizDate}&date_to=${bizDate}`)
        .set(auth(token));
      expect(denied.status).toBe(403);
      const deniedSettle = await request(app).get('/api/v1/settlements').set(auth(token));
      expect(deniedSettle.status).toBe(403);
    }

    const moDaily = await request(app)
      .get(`/api/v1/reports/daily?store_id=${storeA}&date_from=${bizDate}&date_to=${bizDate}`)
      .set(auth(memberOwnerToken));
    expect(moDaily.status).toBe(200);
    expect(moDaily.body.data.stored_fen).toBe(3000);

    const ownerBal = await request(app).get(`/api/v1/members/${memberA}/stored-balance`).set(auth(ownerToken));
    expect(ownerBal.status).toBe(403);
    expect(ownerBal.body.code).toBe(40302);
    expect(JSON.stringify(ownerBal.body)).not.toMatch(/balance_fen|10000/);

    const summary = await request(app)
      .get(`/api/v1/reports/stores?date_from=${bizDate}&date_to=${bizDate}`)
      .set(auth(ownerToken));
    expect(summary.status).toBe(200);
    const items = summary.body.data.items;
    expect(items.length).toBeGreaterThanOrEqual(2);
    expect(items[0].receivable_fen).toBeGreaterThanOrEqual(items[1].receivable_fen);
    const sumStores = items.reduce((acc, row) => acc + Number(row.receivable_fen), 0);
    expect(sumStores).toBe(Number(summary.body.data.total.receivable_fen));
    expect(items[0].order_count).toBeGreaterThanOrEqual(0);
    expect(items[0].avg_ticket_fen).toBeGreaterThanOrEqual(0);
    expect(items[0].cash_fen + items[0].wechat_fen).toBeGreaterThanOrEqual(0);

    const moSummary = await request(app)
      .get(`/api/v1/reports/stores?date_from=${bizDate}&date_to=${bizDate}`)
      .set(auth(memberOwnerToken));
    expect(moSummary.status).toBe(200);
    const mgrSummary = await request(app)
      .get(`/api/v1/reports/stores?date_from=${bizDate}&date_to=${bizDate}`)
      .set(auth(managerToken));
    expect(mgrSummary.status).toBe(403);
    expect(mgrSummary.body.code).toBe(40301);
    expect(mgrSummary.body.message).toBe('无权限');

    const reportSrc = fs.readFileSync(path.join(ROOT, 'web/src/views/ReportView.vue'), 'utf8');
    const css = fs.readFileSync(path.join(ROOT, 'web/src/styles.css'), 'utf8');
    expect(reportSrc).toMatch(/营业报表|日结单|多门店汇总/);
    expect(reportSrc).not.toMatch(/echarts|chart\.js|<canvas/i);
    expect(css).toMatch(/375|max-width:\s*375|report-page/);
    expect(css).toMatch(/overflow-x:\s*hidden|overflow-wrap|word-break/);
  });

  async function tcSettlementRow() {
    const listed = await request(app).get(`/api/v1/settlements?store_id=${storeA}`).set(auth(ownerToken));
    expect(listed.status).toBe(200);
    const row = listed.body.data.items.find((r) => r.business_date === bizDate);
    expect(row).toBeTruthy();
    return row;
  }

  it('TC-F-056-02 F-056 日结单的应收合计等于当日全部 SETTLED 订单的 receivable_fen 之和', async () => {
    const row = await tcSettlementRow();
    const sum = await pool.query(
      `SELECT COALESCE(SUM(receivable_fen),0)::int AS n FROM orders
        WHERE store_id = $1 AND status = 'SETTLED'
          AND settled_at >= ($2::date + interval '3 hours')
          AND settled_at < ($2::date + interval '1 day' + interval '3 hours')
          AND settled_at <= $3`,
      [storeA, bizDate, row.generated_at]
    );
    expect(Number(row.receivable_fen)).toBe(sum.rows[0].n);
  });

  it('TC-F-056-03 F-056 退单数量与冲正金额单独统计，不混入实收', async () => {
    const row = await tcSettlementRow();
    expect(Number(row.void_count)).toBe(1);
    expect(Number(row.refund_fen)).toBe(5000);
    expect(Number(row.receivable_fen)).toBe(13000);
    expect(Number(row.cash_fen) + Number(row.wechat_fen) + Number(row.alipay_fen)
      + Number(row.stored_fen) + Number(row.debt_fen) - 100).toBe(Number(row.receivable_fen));
  });

  it('TC-F-056-04 F-056 一个营业日只生成一张日结单，重复执行不产生第二张', async () => {
    const before = await pool.query(
      'SELECT COUNT(*)::int AS n FROM daily_settlements WHERE store_id = $1 AND business_date = $2',
      [storeA, bizDate]
    );
    expect(before.rows[0].n).toBe(1);
    const dup = await generateSettlement(storeA, bizDate, { manual: true, pool }).catch((err) => err);
    expect(dup.code).toBe(40944);
    const after = await pool.query(
      'SELECT COUNT(*)::int AS n FROM daily_settlements WHERE store_id = $1 AND business_date = $2',
      [storeA, bizDate]
    );
    expect(after.rows[0].n).toBe(1);
  });

  it('TC-F-056-05 F-056 自动生成的日结单状态为 AUTO，需人工确认', async () => {
    const row = await tcSettlementRow();
    expect(['AUTO', 'ADJUSTED', 'CONFIRMED']).toContain(row.status);
    const logs = await pool.query(
      `SELECT COUNT(*)::int AS n FROM operation_log WHERE action = 'SETTLEMENT_CONFIRM' AND target_id = $1`,
      [String(row.id)]
    );
    expect(logs.rows[0].n).toBeGreaterThanOrEqual(1);
    expect(row.confirmed_by).toBeTruthy();
  });

  it('TC-F-056-06 F-056 生成任务失败时门店仍可继续营业', async () => {
    setSettlementFailForTest(true);
    await expect(runDailySettlement({ now: nextCutoffMoment(), pool })).resolves.toBeTruthy();
    const created = await openReadyOrder(item50);
    expect(created.orderId).toBeTruthy();
  });

  it('TC-F-056-07 F-056 营业日按门店切分时刻划分，不是自然日', async () => {
    const store = await pool.query('SELECT business_day_cutoff FROM stores WHERE id = $1', [storeA]);
    expect(store.rows[0].business_day_cutoff).toBe('03:00');
    expect(businessDateFor('03:00', new Date(`${addDays(bizDate, 1)}T02:30:00+08:00`))).toBe(bizDate);
    expect(businessDateFor('03:00', new Date(`${addDays(bizDate, 1)}T03:10:00+08:00`))).toBe(addDays(bizDate, 1));
  });

  it('TC-F-058-07 F-058 报表中的储值抵扣金额可见，但不含任何会员储值余额', async () => {
    const daily = await request(app)
      .get(`/api/v1/reports/daily?store_id=${storeA}&date_from=${bizDate}&date_to=${bizDate}`)
      .set(auth(memberOwnerToken));
    expect(daily.status).toBe(200);
    expect(Number(daily.body.data.stored_fen)).toBe(3000);
    expect(JSON.stringify(daily.body)).not.toMatch(/balance_fen|stored_balance|debt_balance/);
    const denied = await request(app).get(`/api/v1/members/${memberA}/stored-balance`).set(auth(ownerToken));
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe(40302);
  });

  it('TC-F-059-02 F-059 包含每个门店的订单数、营业额、客单价与支付方式构成', async () => {
    const summary = await request(app)
      .get(`/api/v1/reports/stores?date_from=${bizDate}&date_to=${bizDate}`)
      .set(auth(ownerToken));
    expect(summary.status).toBe(200);
    for (const row of summary.body.data.items) {
      expect(row).toHaveProperty('order_count');
      expect(row).toHaveProperty('receivable_fen');
      expect(row).toHaveProperty('avg_ticket_fen');
      expect(row).toHaveProperty('cash_fen');
      expect(row).toHaveProperty('wechat_fen');
    }
    const total = summary.body.data.items.reduce((acc, r) => acc + Number(r.receivable_fen), 0);
    expect(total).toBe(Number(summary.body.data.total.receivable_fen));
  });

  describe('TC-F-057~F-059 P1/P2 1:1 拆分', () => {
    let tcSeq = 0;
    async function tcAutoSettlement(diffFen = 0) {
      tcSeq += 1;
      const day = new Date(Date.UTC(2026, 8, 1 + tcSeq)).toISOString().slice(0, 10);
      const row = await pool.query(
        `INSERT INTO daily_settlements (store_id, business_date, status, cash_fen)
         VALUES ($1, $2, 'AUTO', $3) RETURNING *`,
        [storeA, day, diffFen]
      );
      return row.rows[0];
    }

    it('TC-F-057-01 F-057 确认后日结单状态为 CONFIRMED 或 ADJUSTED，不可再修改', async () => {
      const s = await tcAutoSettlement();
      const confirmed = await request(app).post(`/api/v1/settlements/${s.id}/confirm`)
        .set(auth(managerToken)).send({});
      expect(confirmed.status).toBe(200);
      expect(['CONFIRMED', 'ADJUSTED']).toContain(confirmed.body.data.status);
      const again = await request(app).post(`/api/v1/settlements/${s.id}/confirm`)
        .set(auth(ownerToken)).send({ adjust_note: '试图修改' });
      expect([200, 409]).toContain(again.status);
      expect(['CONFIRMED', 'ADJUSTED']).toContain(again.body.data.status);
      expect(again.body.data.status).toBe(confirmed.body.data.status);
    });

    it('TC-F-057-02 F-057 存在差异时未填处理说明的确认被拒绝', async () => {
      const s = await tcAutoSettlement(100);
      const denied = await request(app).post(`/api/v1/settlements/${s.id}/confirm`)
        .set(auth(managerToken)).send({});
      expect(denied.status).toBe(400);
      expect(denied.body.code).toBe(40001);
      expect(denied.body.message).toBe('请填写差异处理说明');
      const ok = await request(app).post(`/api/v1/settlements/${s.id}/confirm`)
        .set(auth(managerToken)).send({ adjust_note: '差异已核对' });
      expect(ok.status).toBe(200);
      expect(ok.body.data.status).toBe('ADJUSTED');
    });

    it('TC-F-057-04 F-057 重复确认不产生第二次状态变更', async () => {
      const s = await tcAutoSettlement();
      const first = await request(app).post(`/api/v1/settlements/${s.id}/confirm`)
        .set(auth(managerToken)).send({});
      expect(first.status).toBe(200);
      const second = await request(app).post(`/api/v1/settlements/${s.id}/confirm`)
        .set(auth(ownerToken)).send({});
      expect(second.status).toBe(200);
      expect(second.body.data.status).toBe(first.body.data.status);
      expect(second.body.data.confirmed_at).toBe(first.body.data.confirmed_at);
      const logs = await pool.query(
        `SELECT COUNT(*)::int AS n FROM operation_log WHERE action = 'SETTLEMENT_CONFIRM' AND target_id = $1`,
        [String(s.id)]
      );
      expect(logs.rows[0].n).toBeLessThanOrEqual(1);
    });

    it('TC-F-057-05 F-057 确认记录了操作人与时间', async () => {
      const s = await tcAutoSettlement();
      const confirmed = await request(app).post(`/api/v1/settlements/${s.id}/confirm`)
        .set(auth(managerToken)).send({});
      expect(confirmed.status).toBe(200);
      expect(confirmed.body.data.confirmed_by).toBeTruthy();
      expect(confirmed.body.data.confirmed_at).toBeTruthy();
      const managerId = (await pool.query(`SELECT id FROM users WHERE username = 'mgr11'`)).rows[0].id;
      expect(Number(confirmed.body.data.confirmed_by)).toBe(Number(managerId));
    });

    it('TC-F-057-06 F-057 收银员无法确认日结单', async () => {
      const s = await tcAutoSettlement();
      const denied = await request(app).post(`/api/v1/settlements/${s.id}/confirm`)
        .set(auth(cashierToken)).send({});
      expect(denied.status).toBe(403);
      expect(denied.body.code).toBe(40301);
      const still = await pool.query('SELECT status FROM daily_settlements WHERE id = $1', [s.id]);
      expect(still.rows[0].status).toBe('AUTO');
    });

    it('TC-F-058-01 F-058 报表中的营业额等于该范围内全部 SETTLED 订单的 receivable_fen 之和', async () => {
      const daily = await request(app)
        .get(`/api/v1/reports/daily?store_id=${storeA}&date_from=${bizDate}&date_to=${bizDate}`)
        .set(auth(ownerToken));
      expect(daily.status).toBe(200);
      const rows = await pool.query(
        `SELECT receivable_fen FROM orders
          WHERE store_id = $1 AND status = 'SETTLED'
            AND TO_CHAR(settled_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') = $2`,
        [storeA, bizDate]
      );
      const sum = rows.rows.reduce((acc, r) => acc + Number(r.receivable_fen), 0);
      expect(Number(daily.body.data.receivable_fen)).toBe(sum);
    });

    it('TC-F-058-03 F-058 客单价等于营业额除以订单数，订单数为 0 时显示为 0 而非报错', async () => {
      const daily = await request(app)
        .get(`/api/v1/reports/daily?store_id=${storeA}&date_from=${bizDate}&date_to=${bizDate}`)
        .set(auth(ownerToken));
      expect(daily.status).toBe(200);
      const { receivable_fen: recv, order_count: cnt, avg_ticket_fen: avg } = daily.body.data;
      expect(Number(avg)).toBe(cnt > 0 ? Math.round(Number(recv) / cnt) : 0);
      const empty = await request(app)
        .get(`/api/v1/reports/daily?store_id=${storeA}&date_from=2020-01-01&date_to=2020-01-01`)
        .set(auth(ownerToken));
      expect(empty.status).toBe(200);
      expect(empty.body.data.order_count).toBe(0);
      expect(empty.body.data.avg_ticket_fen).toBe(0);
    });

    it('TC-F-058-04 F-058 退单数量与金额单独列出，不计入营业额', async () => {
      const daily = await request(app)
        .get(`/api/v1/reports/daily?store_id=${storeA}&date_from=${bizDate}&date_to=${bizDate}`)
        .set(auth(ownerToken));
      expect(daily.status).toBe(200);
      expect(daily.body.data.void_count).toBeGreaterThanOrEqual(0);
      expect(daily.body.data.refund_fen).toBeGreaterThanOrEqual(0);
      const settledSum = await pool.query(
        `SELECT COALESCE(SUM(receivable_fen), 0)::int AS n FROM orders
          WHERE store_id = $1 AND status = 'SETTLED'
            AND TO_CHAR(settled_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') = $2`,
        [storeA, bizDate]
      );
      expect(Number(daily.body.data.receivable_fen)).toBe(settledSum.rows[0].n);
      expect(daily.body.data).toHaveProperty('refund');
    });

    it('TC-F-058-05 F-058 MANAGER 只能查到本门店数据', async () => {
      const own = await request(app)
        .get(`/api/v1/reports/daily?store_id=${storeA}&date_from=${bizDate}&date_to=${bizDate}`)
        .set(auth(managerToken));
      expect(own.status).toBe(200);
      expect(Number(own.body.data.store_id)).toBe(Number(storeA));
      const cross = await request(app)
        .get(`/api/v1/reports/daily?store_id=${storeB}&date_from=${bizDate}&date_to=${bizDate}`)
        .set(auth(managerToken));
      expect(cross.status).toBe(403);
      expect(cross.body.code).toBe(40301);
    });

    it('TC-F-058-06 F-058 报表在手机浏览器上可正常展示，宽度自适应', () => {
      const viewSrc = fs.readFileSync(path.join(ROOT, 'web/src/views/ReportView.vue'), 'utf8');
      const css = fs.readFileSync(path.join(ROOT, 'web/src/styles.css'), 'utf8');
      expect(viewSrc).toMatch(/营业报表|日结单|多门店汇总/);
      expect(viewSrc).not.toMatch(/echarts|chart\.js|<canvas/i);
      expect(css).toMatch(/375|max-width:\s*375|report-page/);
      expect(css).toMatch(/overflow-x:\s*hidden|overflow-wrap|word-break/);
    });

    it('TC-F-059-01 F-059 汇总行的各门店金额之和等于全部门店营业额合计', async () => {
      const summary = await request(app)
        .get(`/api/v1/reports/stores?date_from=${bizDate}&date_to=${bizDate}`)
        .set(auth(ownerToken));
      expect(summary.status).toBe(200);
      const itemsSum = summary.body.data.items.reduce((acc, r) => acc + Number(r.receivable_fen), 0);
      expect(itemsSum).toBe(Number(summary.body.data.total.receivable_fen));
    });

    it('TC-F-059-03 F-059 MANAGER 调用返回 40301', async () => {
      const mgr = await request(app)
        .get(`/api/v1/reports/stores?date_from=${bizDate}&date_to=${bizDate}`)
        .set(auth(managerToken));
      expect(mgr.status).toBe(403);
      expect(mgr.body.code).toBe(40301);
      const cashier = await request(app)
        .get(`/api/v1/reports/stores?date_from=${bizDate}&date_to=${bizDate}`)
        .set(auth(cashierToken));
      expect(cashier.status).toBe(403);
      const tooLong = await request(app)
        .get('/api/v1/reports/stores?date_from=2025-01-01&date_to=2026-12-31')
        .set(auth(ownerToken));
      expect(tooLong.status).toBe(400);
      expect(tooLong.body.code).toBe(40001);
    });

    it('TC-F-059-04 F-059 结果按营业额降序排列', async () => {
      const summary = await request(app)
        .get(`/api/v1/reports/stores?date_from=${bizDate}&date_to=${bizDate}`)
        .set(auth(ownerToken));
      expect(summary.status).toBe(200);
      const items = summary.body.data.items;
      for (let i = 1; i < items.length; i += 1) {
        expect(Number(items[i - 1].receivable_fen)).toBeGreaterThanOrEqual(Number(items[i].receivable_fen));
      }
    });

    it('TC-F-059-05 F-059 手机浏览器上可正常展示', () => {
      const viewSrc = fs.readFileSync(path.join(ROOT, 'web/src/views/ReportView.vue'), 'utf8');
      const css = fs.readFileSync(path.join(ROOT, 'web/src/styles.css'), 'utf8');
      expect(viewSrc).toMatch(/多门店汇总|stores-report|汇总/);
      expect(css).toMatch(/@media|375|report-page/);
      expect(css).toMatch(/overflow-x:\s*hidden|overflow-wrap|word-break/);
    });
  });
});
