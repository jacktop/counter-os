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
const { generateSettlement } = require('../server/services/settlements');
const { businessDateFor } = require('../server/utils/store-date');

function percentile(samples, p) {
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

describe('WP-12 收银端联调与断网降级', () => {
  let pool;
  let app;
  let ownerToken;
  let memberOwnerToken;
  let managerToken;
  let cashierToken;
  let waiterToken;
  let storeA;
  let item50;
  let item80;
  let memberA;
  let terminalId;
  let tableSeq = 1;
  const chainLog = [];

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
    if (pool) await pool.end();
  });

  afterEach(() => {
    resetIdempotencyStore();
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

  it('准备门店、角色、菜品、终端与会员', async () => {
    const store = await request(app).post('/api/v1/stores').set(auth(ownerToken))
      .send({ code: 'WP12', name: '联调店', business_day_cutoff: '03:00' });
    storeA = store.body.data.id;
    const passwordHash = await hashPassword('Pass1234');
    await pool.query(
      `INSERT INTO users (username, password_hash, display_name, role, store_id, status) VALUES
        ('mo12', $1, '老板娘', 'MEMBER_OWNER', NULL, 'ACTIVE'),
        ('mgr12', $1, '店长', 'MANAGER', $2, 'ACTIVE'),
        ('cash12', $1, '收银', 'CASHIER', $2, 'ACTIVE'),
        ('wait12', $1, '服务员', 'WAITER', $2, 'ACTIVE')`,
      [passwordHash, storeA]
    );
    memberOwnerToken = await tokenOf('mo12');
    managerToken = await tokenOf('mgr12');
    cashierToken = await tokenOf('cash12');
    waiterToken = await tokenOf('wait12');
    await request(app).post('/api/v1/shifts/open').set(auth(cashierToken)).send({ opening_cash: 200 });

    const term = await request(app).post('/api/v1/terminals').set(auth(ownerToken))
      .send({ store_id: storeA, terminal_code: 'T12', name: '收银一号', printer_name: 'EPSON-TM' });
    expect(term.status).toBe(200);
    terminalId = term.body.data.id;

    const cat = await request(app).post('/api/v1/menu/categories').set(auth(ownerToken))
      .send({ name: '联调菜', sort_order: 1 });
    async function makeItem(code, name, price) {
      const created = await request(app).post('/api/v1/menu/items').set(auth(ownerToken))
        .send({ category_id: cat.body.data.id, code, name, unit: '份', price, is_seasonal: false });
      const listed = await request(app).get(`/api/v1/menu/store-items?store_id=${storeA}`).set(auth(managerToken));
      const row = listed.body.data.items.find((item) => item.item_id === created.body.data.id);
      await request(app).patch(`/api/v1/menu/store-items/${row.id}`).set(auth(managerToken)).send({ listed: true });
      return created.body.data.id;
    }
    item50 = await makeItem('W50', '五十菜', 50);
    item80 = await makeItem('W80', '八十菜', 80);

    const rule = await request(app).post('/api/v1/discount-rules').set(auth(ownerToken))
      .send({ name: '满100减10', threshold: 100, reduce: 10 });
    expect(rule.status).toBe(200);

    const level = await request(app).post('/api/v1/member-levels').set(auth(memberOwnerToken))
      .send({ name: '九折12', discount_rate_bp: 9000 });
    const member = await request(app).post('/api/v1/members').set(auth(memberOwnerToken))
      .send({ phone: '13800012001', name: '联调会员', level_id: level.body.data.id });
    memberA = member.body.data.id;
    const operatorId = (await pool.query(`SELECT id FROM users WHERE username = 'mo12'`)).rows[0].id;
    await withTransaction(async (client) => {
      await appendStoredLedger({
        memberId: memberA, direction: 'IN', refType: 'RECHARGE', amountFen: 20000, operatorId
      }, client);
    }, pool);
  });

  it('F-064 连续 3 次心跳失败才断网，写请求被拦截，恢复后校验菜单版本', async () => {
    const store = {};
    global.localStorage = {
      getItem: (key) => (Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null),
      setItem: (key, value) => { store[key] = String(value); },
      removeItem: (key) => { delete store[key]; }
    };
    const conn = await import('../web/src/composables/useConnectivity.js');
    conn.resetConnectivityForTest();

    conn.noteHeartbeatFailure();
    conn.noteHeartbeatFailure();
    expect(conn.isOffline()).toBe(false);
    expect(conn.getFailCount()).toBe(2);

    conn.noteHeartbeatFailure();
    expect(conn.isOffline()).toBe(true);
    expect(conn.OFFLINE_MESSAGE).toBe('网络已断开，暂时无法收银，请检查网络');

    const fetchCalls = [];
    global.fetch = async (url, options = {}) => {
      fetchCalls.push({ url, method: (options.method || 'GET').toUpperCase() });
      return {
        ok: true,
        json: async () => ({ code: 0, message: 'ok', data: { version: 9, items: [] } })
      };
    };
    const { api } = await import('../web/src/api/http.js');
    await expect(api('/api/v1/orders', { method: 'POST', body: { table_id: 1 } }))
      .rejects.toMatchObject({ code: 50010, message: '网络已断开' });
    await expect(api('/api/v1/orders/1/lines', { method: 'POST', body: { item_id: 1, quantity: 1 } }))
      .rejects.toMatchObject({ code: 50010 });
    await expect(api('/api/v1/orders/1/settle', { method: 'POST', body: {} }))
      .rejects.toMatchObject({ code: 50010 });
    expect(fetchCalls.filter((row) => row.method !== 'GET')).toEqual([]);

    const viewed = await api('/api/v1/orders/1');
    expect(viewed.data.version).toBe(9);
    expect(fetchCalls.some((row) => row.method === 'GET')).toBe(true);

    await api(`/api/v1/terminals/${terminalId}/heartbeat`, { method: 'POST', body: {} });
    expect(fetchCalls.some((row) => String(row.url).includes('/heartbeat'))).toBe(true);

    conn.setLocalMenuVersion(3);
    conn.noteHeartbeatSuccess();
    expect(conn.isOffline()).toBe(false);
    expect(conn.consumeRecoveredNotice()).toBe(true);
    expect(conn.RECOVERED_MESSAGE).toBe('网络已恢复');

    const pulled = await conn.recheckMenuVersion(async () => ({ version: 8, items: [{ id: 1 }] }));
    expect(pulled.refreshed).toBe(true);
    expect(conn.getLocalMenuVersion()).toBe(8);
    const same = await conn.recheckMenuVersion(async () => ({ version: 8, items: [{ id: 1 }] }));
    expect(same.refreshed).toBe(false);

    const layout = fs.readFileSync(path.join(ROOT, 'web/src/layouts/MainLayout.vue'), 'utf8');
    const board = fs.readFileSync(path.join(ROOT, 'web/src/views/TableBoardView.vue'), 'utf8');
    const pos = fs.readFileSync(path.join(ROOT, 'web/src/views/OrderPosView.vue'), 'utf8');
    const checkout = fs.readFileSync(path.join(ROOT, 'web/src/views/CheckoutView.vue'), 'utf8');
    const httpSrc = fs.readFileSync(path.join(ROOT, 'web/src/api/http.js'), 'utf8');
    const css = fs.readFileSync(path.join(ROOT, 'web/src/styles.css'), 'utf8');
    expect(layout).toMatch(/网络已断开，暂时无法收银，请检查网络/);
    expect(layout).toMatch(/offline/);
    expect(css).toMatch(/\.offline/);
    expect(board).toMatch(/开台/);
    expect(board).toMatch(/offline|cashierLocked/);
    expect(pos).toMatch(/退菜/);
    expect(pos).toMatch(/offline|cashierLocked/);
    expect(checkout).toMatch(/结账/);
    expect(checkout).toMatch(/offline|cashierLocked/);
    expect(httpSrc).toMatch(/assertCashierWrite|50010/);
  });

  it('F-064 全链路：带位到日结，断网后已结账订单仍可读取', async () => {
    const table = await request(app).post('/api/v1/tables').set(auth(managerToken))
      .send({ store_id: storeA, area: '大厅', table_no: `C${tableSeq}`, seat_count: 4 });
    tableSeq += 1;
    const seated = await request(app).post(`/api/v1/tables/${table.body.data.id}/seat`).set(auth(waiterToken))
      .send({ guest_count: 2 });
    expect(seated.status).toBe(200);
    chainLog.push({ step: '带位', status: seated.status });

    const opened = await request(app).post('/api/v1/orders').set(auth(cashierToken))
      .set('Idempotency-Key', idem('open'))
      .send({ table_id: table.body.data.id });
    expect(opened.status).toBe(200);
    chainLog.push({ step: '开台', status: opened.status, order_id: opened.body.data.id });

    const added = await request(app).post(`/api/v1/orders/${opened.body.data.id}/lines`).set(auth(cashierToken))
      .send({ item_id: item80, quantity: 1, cooking_note: '少辣', avoid_note: '不要香菜' });
    expect(added.status).toBe(200);
    expect(added.body.data.cooking_note).toBe('少辣');
    expect(added.body.data.avoid_note).toBe('不要香菜');
    chainLog.push({ step: '点餐下单', status: added.status });

    const extra = await request(app).post(`/api/v1/orders/${opened.body.data.id}/lines`).set(auth(cashierToken))
      .send({ item_id: item50, quantity: 1, cooking_note: '免葱', avoid_note: '少盐' });
    expect(extra.status).toBe(200);
    chainLog.push({ step: '加菜', status: extra.status });

    const returned = await request(app)
      .post(`/api/v1/orders/${opened.body.data.id}/lines/${extra.body.data.id}/return`)
      .set(auth(cashierToken))
      .send({ returned_quantity: 1, returned_reason: '客人改主意' });
    expect(returned.status).toBe(200);
    chainLog.push({ step: '退菜', status: returned.status });

    const lookup = await request(app).get('/api/v1/members/lookup?phone=13800012001').set(auth(cashierToken));
    expect(lookup.status).toBe(200);
    const bound = await request(app).post(`/api/v1/orders/${opened.body.data.id}/bind-member`).set(auth(cashierToken))
      .send({ member_id: memberA });
    expect(bound.status).toBe(200);
    chainLog.push({ step: '会员识别', status: bound.status });

    const discounted = await request(app).post(`/api/v1/orders/${opened.body.data.id}/apply-discount`)
      .set(auth(cashierToken)).send({});
    expect(discounted.status).toBe(200);
    expect(discounted.body.data.discount_type).toBe('MEMBER');
    chainLog.push({
      step: '折扣择优',
      status: discounted.status,
      discount_type: discounted.body.data.discount_type,
      receivable: discounted.body.data.receivable
    });

    const rounded = await request(app).post(`/api/v1/orders/${opened.body.data.id}/rounding`)
      .set(auth(cashierToken)).send({});
    expect(rounded.status).toBe(200);
    chainLog.push({ step: '抹零', status: rounded.status, receivable: rounded.body.data.receivable });

    const receivable = Number(rounded.body.data.receivable);
    const storedPay = 20;
    const wechatPay = 20;
    const cashPay = Number((receivable - storedPay - wechatPay).toFixed(2));
    expect(cashPay).toBeGreaterThan(0);
    expect((await request(app).post(`/api/v1/orders/${opened.body.data.id}/payments`).set(auth(cashierToken))
      .send({ method: 'STORED', amount: storedPay })).status).toBe(200);
    expect((await request(app).post(`/api/v1/orders/${opened.body.data.id}/payments`).set(auth(cashierToken))
      .send({ method: 'WECHAT', amount: wechatPay, channel_ref: 'WX12' })).status).toBe(200);
    expect((await request(app).post(`/api/v1/orders/${opened.body.data.id}/payments`).set(auth(cashierToken))
      .send({ method: 'CASH', amount: cashPay, tendered: cashPay })).status).toBe(200);
    chainLog.push({ step: '组合支付', cash: cashPay, wechat: wechatPay, stored: storedPay });

    const settled = await request(app).post(`/api/v1/orders/${opened.body.data.id}/settle`)
      .set(auth(cashierToken)).send({});
    expect(settled.status).toBe(200);
    expect(settled.body.data.status).toBe('SETTLED');
    chainLog.push({ step: '结账完成', status: settled.status, order_status: settled.body.data.status });

    const printed = await request(app).post(`/api/v1/orders/${opened.body.data.id}/print-receipt`)
      .set(auth(cashierToken)).send({});
    expect(printed.status).toBe(200);
    chainLog.push({ step: '小票打印', status: printed.status, print_count: printed.body.data.print_count });

    const stillThere = await request(app).get(`/api/v1/orders/${opened.body.data.id}`).set(auth(cashierToken));
    expect(stillThere.status).toBe(200);
    expect(stillThere.body.data.status).toBe('SETTLED');
    expect(stillThere.body.data.receivable).toBe(receivable);
    chainLog.push({ step: '断网后订单仍在', status: stillThere.body.data.status });

    const listed = await request(app).get('/api/v1/shifts?page=1&pageSize=20').set(auth(cashierToken));
    const open = (listed.body.data.items || []).find((row) => row.status === 'OPEN');
    const closed = await request(app).post(`/api/v1/shifts/${open.id}/close`).set(auth(cashierToken))
      .send({ closing_cash: 200 + cashPay });
    expect(closed.status).toBe(200);
    chainLog.push({ step: '交班', status: closed.status });

    const bizDate = businessDateFor('03:00');
    const generated = await generateSettlement(storeA, bizDate, { manual: true, pool });
    expect(generated.skipped).toBe(false);
    expect(generated.settlement.status).toBe('AUTO');
    chainLog.push({
      step: '日末对账',
      settlement_id: generated.settlement.id,
      receivable_fen: Number(generated.settlement.receivable_fen)
    });
    expect(chainLog.map((row) => row.step)).toEqual([
      '带位', '开台', '点餐下单', '加菜', '退菜', '会员识别', '折扣择优', '抹零',
      '组合支付', '结账完成', '小票打印', '断网后订单仍在', '交班', '日末对账'
    ]);
  });

  it('TC-F-064-02 F-064 断网期间开台、下单、结账按钮不可点击', async () => {
    const board = fs.readFileSync(path.join(ROOT, 'web/src/views/TableBoardView.vue'), 'utf8');
    const pos = fs.readFileSync(path.join(ROOT, 'web/src/views/OrderPosView.vue'), 'utf8');
    const checkout = fs.readFileSync(path.join(ROOT, 'web/src/views/CheckoutView.vue'), 'utf8');
    expect(board).toMatch(/:disabled="offline"/);
    expect(pos).toMatch(/:disabled="offline"/);
    expect(checkout).toMatch(/:disabled="offline/);
    const conn = await import('../web/src/composables/useConnectivity.js');
    conn.resetConnectivityForTest();
    conn.noteHeartbeatFailure();
    conn.noteHeartbeatFailure();
    conn.noteHeartbeatFailure();
    expect(conn.isOffline()).toBe(true);
    expect(conn.useConnectivity().cashierLocked.value).toBe(true);
    conn.resetConnectivityForTest();
  });

  it('性能：下单、菜单全量、结账 P95 达标', async () => {
    await request(app).post('/api/v1/shifts/open').set(auth(cashierToken)).send({ opening_cash: 200 });
    const menuSamples = [];
    for (let i = 0; i < 20; i += 1) {
      const t0 = Date.now();
      const res = await request(app).get('/api/v1/menu/full').set(auth(cashierToken));
      menuSamples.push(Date.now() - t0);
      expect(res.status).toBe(200);
    }

    const orderSamples = [];
    const settleSamples = [];
    for (let i = 0; i < 20; i += 1) {
      const table = await request(app).post('/api/v1/tables').set(auth(managerToken))
        .send({ store_id: storeA, area: '大厅', table_no: `P${String(i + 1).padStart(2, '0')}`, seat_count: 4 });
      await request(app).post(`/api/v1/tables/${table.body.data.id}/seat`).set(auth(cashierToken))
        .send({ guest_count: 2 });
      const opened = await request(app).post('/api/v1/orders').set(auth(cashierToken))
        .set('Idempotency-Key', idem('perf-open'))
        .send({ table_id: table.body.data.id });
      const tOrder = Date.now();
      const added = await request(app).post(`/api/v1/orders/${opened.body.data.id}/lines`).set(auth(cashierToken))
        .send({ item_id: item50, quantity: 1 });
      orderSamples.push(Date.now() - tOrder);
      expect(added.status).toBe(200);
      await request(app).post(`/api/v1/orders/${opened.body.data.id}/apply-discount`).set(auth(cashierToken)).send({});
      const detail = await request(app).get(`/api/v1/orders/${opened.body.data.id}`).set(auth(cashierToken));
      await request(app).post(`/api/v1/orders/${opened.body.data.id}/payments`).set(auth(cashierToken))
        .send({ method: 'CASH', amount: detail.body.data.receivable, tendered: detail.body.data.receivable });
      const tSettle = Date.now();
      const settled = await request(app).post(`/api/v1/orders/${opened.body.data.id}/settle`)
        .set(auth(cashierToken)).send({});
      settleSamples.push(Date.now() - tSettle);
      expect(settled.status).toBe(200);
    }

    const concurrent = [];
    for (let i = 0; i < 10; i += 1) {
      concurrent.push((async () => {
        const t0 = Date.now();
        const res = await request(app).get('/api/v1/menu/full').set(auth(cashierToken));
        expect(res.status).toBe(200);
        return Date.now() - t0;
      })());
    }
    const concurrentMenu = await Promise.all(concurrent);

    const report = {
      menu_p95: percentile(menuSamples, 95),
      order_p95: percentile(orderSamples, 95),
      settle_p95: percentile(settleSamples, 95),
      concurrent_menu_p95: percentile(concurrentMenu, 95),
      menuSamples,
      orderSamples,
      settleSamples
    };
    fs.writeFileSync(path.join(ROOT, 'data', 'wp12-perf.json'), JSON.stringify(report, null, 2));
    expect(report.order_p95).toBeLessThanOrEqual(300);
    expect(report.menu_p95).toBeLessThanOrEqual(500);
    expect(report.settle_p95).toBeLessThanOrEqual(800);
    expect(report.concurrent_menu_p95).toBeLessThanOrEqual(500);
  });

  describe('TC-F-064 P1 1:1 拆分', () => {
    let conn;
    let originalFetch;
    let fetchCalls;

    beforeEach(async () => {
      const store = {};
      global.localStorage = {
        getItem: (key) => (Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null),
        setItem: (key, value) => { store[key] = String(value); },
        removeItem: (key) => { delete store[key]; }
      };
      conn = await import('../web/src/composables/useConnectivity.js');
      conn.resetConnectivityForTest();
      originalFetch = global.fetch;
      fetchCalls = [];
      global.fetch = async (url, options = {}) => {
        fetchCalls.push({ url, method: (options.method || 'GET').toUpperCase() });
        return {
          ok: true,
          json: async () => ({ code: 0, message: 'ok', data: { version: 8, items: [] } })
        };
      };
    });

    afterEach(() => {
      conn.resetConnectivityForTest();
      if (originalFetch === undefined) delete global.fetch;
      else global.fetch = originalFetch;
    });

    it('TC-F-064-01 F-064 心跳连续 3 次失败后界面显示断网提示', async () => {
      conn.noteHeartbeatFailure();
      conn.noteHeartbeatFailure();
      expect(conn.isOffline()).toBe(false);
      expect(conn.getFailCount()).toBe(2);
      conn.noteHeartbeatFailure();
      expect(conn.isOffline()).toBe(true);
      expect(conn.OFFLINE_MESSAGE).toBe('网络已断开，暂时无法收银，请检查网络');
      expect(conn.useConnectivity().offline.value).toBe(true);
    });

    it('TC-F-064-03 F-064 断网期间不发起任何写请求', async () => {
      conn.noteHeartbeatFailure();
      conn.noteHeartbeatFailure();
      conn.noteHeartbeatFailure();
      const { api } = await import('../web/src/api/http.js');
      await expect(api('/api/v1/orders', { method: 'POST', body: { table_id: 1 } }))
        .rejects.toMatchObject({ code: 50010 });
      await expect(api('/api/v1/orders/1/lines', { method: 'POST', body: {} }))
        .rejects.toMatchObject({ code: 50010 });
      await expect(api('/api/v1/orders/1/settle', { method: 'POST', body: {} }))
        .rejects.toMatchObject({ code: 50010 });
      expect(fetchCalls.filter((row) => row.method !== 'GET')).toEqual([]);
      await api('/api/v1/orders/1');
      expect(fetchCalls.some((row) => row.method === 'GET')).toBe(true);
    });

    it('TC-F-064-04 F-064 恢复连接后自动解除限制并重新拉取菜单', async () => {
      conn.noteHeartbeatFailure();
      conn.noteHeartbeatFailure();
      conn.noteHeartbeatFailure();
      expect(conn.isOffline()).toBe(true);
      conn.setLocalMenuVersion(3);
      conn.noteHeartbeatSuccess();
      expect(conn.isOffline()).toBe(false);
      expect(conn.useConnectivity().cashierLocked.value).toBe(false);
      expect(conn.consumeRecoveredNotice()).toBe(true);
      expect(conn.RECOVERED_MESSAGE).toBe('网络已恢复');
      const pulled = await conn.recheckMenuVersion(async () => ({ version: 8, items: [{ id: 1 }] }));
      expect(pulled.refreshed).toBe(true);
      expect(conn.getLocalMenuVersion()).toBe(8);
    });

    it('TC-F-064-05 F-064 断网提示为显式横幅，不会静默失败', () => {
      const layout = fs.readFileSync(path.join(ROOT, 'web/src/layouts/MainLayout.vue'), 'utf8');
      const css = fs.readFileSync(path.join(ROOT, 'web/src/styles.css'), 'utf8');
      const httpSrc = fs.readFileSync(path.join(ROOT, 'web/src/api/http.js'), 'utf8');
      expect(layout).toMatch(/网络已断开，暂时无法收银，请检查网络/);
      expect(layout).toMatch(/offline/);
      expect(css).toMatch(/\.offline/);
      expect(httpSrc).toMatch(/assertCashierWrite|50010/);
    });

    it('TC-F-064-06 F-064 已结账的订单数据不因断网丢失', async () => {
      const table = await request(app).post('/api/v1/tables').set(auth(managerToken))
        .send({ store_id: storeA, area: '大厅', table_no: `TC64${tableSeq}`, seat_count: 4 });
      tableSeq += 1;
      expect(table.status).toBe(200);
      await request(app).post(`/api/v1/tables/${table.body.data.id}/seat`)
        .set(auth(waiterToken)).send({ guest_count: 2 });
      const opened = await request(app).post('/api/v1/orders').set(auth(cashierToken))
        .set('Idempotency-Key', idem('tc64-open')).send({ table_id: table.body.data.id });
      expect(opened.status).toBe(200);
      const orderId = opened.body.data.id;
      const added = await request(app).post(`/api/v1/orders/${orderId}/lines`).set(auth(cashierToken))
        .send({ item_id: item50, quantity: 1 });
      expect(added.status).toBe(200);
      await request(app).post(`/api/v1/orders/${orderId}/apply-discount`).set(auth(cashierToken)).send({});
      const detail = await request(app).get(`/api/v1/orders/${orderId}`).set(auth(cashierToken));
      const receivable = detail.body.data.receivable;
      const pay = await request(app).post(`/api/v1/orders/${orderId}/payments`).set(auth(cashierToken))
        .send({ method: 'CASH', amount: receivable, tendered: receivable });
      expect(pay.status).toBe(200);
      const settled = await request(app).post(`/api/v1/orders/${orderId}/settle`)
        .set(auth(cashierToken)).send({});
      expect(settled.status).toBe(200);

      conn.noteHeartbeatFailure();
      conn.noteHeartbeatFailure();
      conn.noteHeartbeatFailure();
      expect(conn.isOffline()).toBe(true);
      expect(conn.useConnectivity().cashierLocked.value).toBe(true);

      const after = await request(app).get(`/api/v1/orders/${orderId}`).set(auth(cashierToken));
      expect(after.status).toBe(200);
      expect(after.body.data.status).toBe('SETTLED');
      expect(after.body.data.receivable).toBe(receivable);
      expect(after.body.data.payments.length).toBeGreaterThan(0);
      const row = await pool.query('SELECT status, receivable_fen, paid_fen FROM orders WHERE id = $1', [orderId]);
      expect(row.rows[0].status).toBe('SETTLED');
      expect(Number(row.rows[0].paid_fen)).toBe(Number(row.rows[0].receivable_fen));
    });
  });
});
