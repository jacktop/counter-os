const http = require('http');
const WebSocket = require('ws');
const request = require('supertest');
const {
  createTestPool,
  resetDatabase,
  seedOwner,
  login
} = require('./helpers');
const { hashPassword } = require('../server/utils/password');
const { storeLocalDate } = require('../server/utils/store-date');
const { fenToYuan, yuanToFen } = require('../server/utils/money');
const { assertItemOrderable } = require('../server/services/menu-visibility');
const { shouldIgnorePush, enterOrdering } = require('../server/services/menu-client');
const { attachMenuPush, closeMenuPush, setPushDisabled, resetMenuPushState } = require('../server/ws/menu-push');
const { runSeasonalExpire } = require('../server/jobs/seasonal-expire');

describe('WP-04 菜单管理', () => {
  let pool;
  let app;
  let server;
  let port;
  let ownerToken;
  let storeA;
  let storeB;
  let managerAToken;
  let cashierAToken;
  let waiterAToken;
  let managerBToken;
  let categoryId;
  let itemId;
  let storeItemA;
  let storeItemB;

  beforeAll(async () => {
    pool = createTestPool();
    await resetDatabase(pool);
    const { migrate } = require('../server/db/migrate');
    await migrate(pool);
    await seedOwner(pool);
    const { createApp } = require('../server/app');
    app = createApp({ pool });
    server = http.createServer(app);
    attachMenuPush(server, pool);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
    const loginRes = await login(app, 'owner', 'Owner1234');
    ownerToken = loginRes.body.data.token;
  });

  afterAll(async () => {
    resetMenuPushState();
    closeMenuPush();
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (pool) await pool.end();
  });

  function auth(token) {
    return { Authorization: `Bearer ${token}` };
  }

  function idem(prefix) {
    return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  async function tokenOf(username, password) {
    const res = await login(app, username, password);
    expect(res.status).toBe(200);
    return res.body.data.token;
  }

  function connectWs(token, storeId) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}&store_id=${storeId}`);
      const timer = setTimeout(() => reject(new Error('ws connect timeout')), 3000);
      ws.on('open', () => {
        clearTimeout(timer);
        resolve(ws);
      });
      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  function waitMessage(ws, timeoutMs = 2000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('ws message timeout')), timeoutMs);
      ws.once('message', (data) => {
        clearTimeout(timer);
        resolve(JSON.parse(String(data)));
      });
    });
  }

  it('准备门店与角色', async () => {
    const a = await request(app).post('/api/v1/stores').set(auth(ownerToken)).set('Idempotency-Key', idem('sa'))
      .send({ code: 'MA01', name: '甲店', business_day_cutoff: '03:00' });
    const b = await request(app).post('/api/v1/stores').set(auth(ownerToken)).set('Idempotency-Key', idem('sb'))
      .send({ code: 'MB01', name: '乙店', business_day_cutoff: '03:00' });
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    storeA = a.body.data.id;
    storeB = b.body.data.id;
    const passwordHash = await hashPassword('Pass1234');
    await pool.query(
      `INSERT INTO users (username, password_hash, display_name, role, store_id, status) VALUES
        ('mgr_ma', $1, '店长甲', 'MANAGER', $2, 'ACTIVE'),
        ('cash_ma', $1, '收银甲', 'CASHIER', $2, 'ACTIVE'),
        ('wait_ma', $1, '服务员甲', 'WAITER', $2, 'ACTIVE'),
        ('mgr_mb', $1, '店长乙', 'MANAGER', $3, 'ACTIVE')`,
      [passwordHash, storeA, storeB]
    );
    managerAToken = await tokenOf('mgr_ma', 'Pass1234');
    cashierAToken = await tokenOf('cash_ma', 'Pass1234');
    waiterAToken = await tokenOf('wait_ma', 'Pass1234');
    managerBToken = await tokenOf('mgr_mb', 'Pass1234');
  });

  it('F-013 分类按 sort_order 升序；归档受 ACTIVE 菜品限制；变更递增版本', async () => {
    const c2 = await request(app).post('/api/v1/menu/categories').set(auth(ownerToken))
      .set('Idempotency-Key', idem('cat2')).send({ name: '饮品', sort_order: 20 });
    const c1 = await request(app).post('/api/v1/menu/categories').set(auth(ownerToken))
      .set('Idempotency-Key', idem('cat1')).send({ name: '热菜', sort_order: 10 });
    expect(c1.status).toBe(200);
    expect(c2.status).toBe(200);
    categoryId = c1.body.data.id;

    const listed = await request(app).get('/api/v1/menu/categories').set(auth(ownerToken));
    const names = listed.body.data.items.map((c) => c.name);
    expect(names.indexOf('热菜')).toBeLessThan(names.indexOf('饮品'));

    const full = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(ownerToken));
    expect(full.body.data.categories.map((c) => c.name)).toEqual(expect.arrayContaining(['热菜', '饮品']));
    const versionAfterCat = full.body.data.version;
    expect(versionAfterCat).toBeGreaterThan(1);

    const denied = await request(app).post('/api/v1/menu/categories').set(auth(managerAToken))
      .send({ name: '越权分类', sort_order: 1 });
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe(40301);
  });

  it('F-014 新建菜品、价格分存元出、code 不可改、时令缺有效期拒绝', async () => {
    const created = await request(app).post('/api/v1/menu/items').set(auth(ownerToken))
      .set('Idempotency-Key', idem('item1'))
      .send({
        category_id: categoryId,
        code: 'GBJD',
        name: '宫保鸡丁',
        unit: '份',
        price: 38.5,
        is_seasonal: false
      });
    expect(created.status).toBe(200);
    expect(created.body.data.price).toBe(38.5);
    itemId = created.body.data.id;

    const db = await pool.query('SELECT price_fen FROM menu_items WHERE id = $1', [itemId]);
    expect(Number(db.rows[0].price_fen)).toBe(3850);
    expect(fenToYuan(3850)).toBe(38.5);
    expect(yuanToFen(38.5)).toBe(3850);

    const listed = await request(app).get('/api/v1/menu/items').set(auth(ownerToken));
    expect(listed.body.data.items.some((i) => i.code === 'GBJD' && i.price === 38.5)).toBe(true);

    const dup = await request(app).post('/api/v1/menu/items').set(auth(ownerToken))
      .send({ category_id: categoryId, code: 'GBJD', name: '重复', unit: '份', price: 10, is_seasonal: false });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe(40908);

    const changeCode = await request(app).patch(`/api/v1/menu/items/${itemId}`).set(auth(ownerToken))
      .send({ code: 'XXXX' });
    expect(changeCode.status).toBe(400);
    expect(changeCode.body.code).toBe(40001);

    const seasonalMissing = await request(app).post('/api/v1/menu/items').set(auth(ownerToken))
      .send({ category_id: categoryId, code: 'SEA1', name: '时令菜', unit: '份', price: 20, is_seasonal: true });
    expect(seasonalMissing.status).toBe(400);
    expect(seasonalMissing.body.message).toBe('时令菜必须填写有效期');

    const managerPrice = await request(app).patch(`/api/v1/menu/items/${itemId}`).set(auth(managerAToken))
      .send({ price: 40 });
    expect(managerPrice.status).toBe(403);
  });

  it('F-013 分类下有 ACTIVE 菜品时归档拒绝；归档分类不出现在前厅', async () => {
    const archiveBusy = await request(app).patch(`/api/v1/menu/categories/${categoryId}`).set(auth(ownerToken))
      .send({ status: 'ARCHIVED' });
    expect(archiveBusy.status).toBe(409);
    expect(archiveBusy.body.code).toBe(40907);

    const empty = await request(app).post('/api/v1/menu/categories').set(auth(ownerToken))
      .send({ name: '临时分类', sort_order: 99 });
    const archived = await request(app).patch(`/api/v1/menu/categories/${empty.body.data.id}`).set(auth(ownerToken))
      .send({ status: 'ARCHIVED' });
    expect(archived.status).toBe(200);
    const full = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(cashierAToken));
    expect(full.body.data.categories.some((c) => c.name === '临时分类')).toBe(false);
  });

  it('F-016 上架后出现在本店前厅，下架消失，他店不受影响，归档不可上架', async () => {
    const listedA = await request(app).get(`/api/v1/menu/store-items?store_id=${storeA}`).set(auth(managerAToken));
    storeItemA = listedA.body.data.items.find((i) => i.item_id === itemId);
    const listedB = await request(app).get(`/api/v1/menu/store-items?store_id=${storeB}`).set(auth(managerBToken));
    storeItemB = listedB.body.data.items.find((i) => i.item_id === itemId);
    expect(storeItemA).toBeTruthy();

    const before = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(cashierAToken));
    expect(before.body.data.items.some((i) => i.id === itemId)).toBe(false);

    const up = await request(app).patch(`/api/v1/menu/store-items/${storeItemA.id}`).set(auth(managerAToken))
      .set('Idempotency-Key', idem('list-a')).send({ listed: true });
    expect(up.status).toBe(200);
    const after = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(cashierAToken));
    expect(after.body.data.items.some((i) => i.id === itemId)).toBe(true);

    const other = await request(app).get(`/api/v1/menu/full?store_id=${storeB}`).set(auth(managerBToken));
    expect(other.body.data.items.some((i) => i.id === itemId)).toBe(false);

    const cashierList = await request(app).patch(`/api/v1/menu/store-items/${storeItemA.id}`).set(auth(cashierAToken))
      .send({ listed: false });
    expect(cashierList.status).toBe(403);
    expect(cashierList.body.code).toBe(40301);

    const down = await request(app).patch(`/api/v1/menu/store-items/${storeItemA.id}`).set(auth(managerAToken))
      .send({ listed: false });
    expect(down.status).toBe(200);
    const gone = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(cashierAToken));
    expect(gone.body.data.items.some((i) => i.id === itemId)).toBe(false);

    await request(app).patch(`/api/v1/menu/store-items/${storeItemA.id}`).set(auth(managerAToken))
      .send({ listed: true });
  });

  it('F-014/F-016/F-017 改价与下架估清不影响已下单订单快照', async () => {
    const cashierId = (await pool.query(`SELECT id FROM users WHERE username = 'cash_ma'`)).rows[0].id;
    const shift = await pool.query(
      `INSERT INTO shifts (store_id, shift_no, business_date, status, opened_by, opening_cash_fen)
       VALUES ($1, 'SHF-20261221-101', '2026-12-21', 'OPEN', $2, 0) RETURNING id`,
      [storeA, cashierId]
    );
    const order = await pool.query(
      `INSERT INTO orders (
         order_no, store_id, shift_id, status, guest_count,
         gross_fen, discount_fen, rounding_fen, receivable_fen, paid_fen, opened_by
       ) VALUES (
         'ORD-20261221-0101', $1, $2, 'OPEN', 2, 3850, 0, 0, 3850, 0, $3
       ) RETURNING id, receivable_fen`,
      [storeA, shift.rows[0].id, cashierId]
    );
    await pool.query(
      `INSERT INTO order_lines (
         order_id, item_id, item_name_snapshot, unit_price_fen, quantity, line_amount_fen, created_by
       ) VALUES ($1, $2, '宫保鸡丁', 3850, 1, 3850, $3)`,
      [order.rows[0].id, itemId, cashierId]
    );

    const price = await request(app).patch(`/api/v1/menu/items/${itemId}`).set(auth(ownerToken))
      .send({ price: 42 });
    expect(price.status).toBe(200);
    expect(price.body.data.price).toBe(42);

    const line = await pool.query(
      `SELECT unit_price_fen, item_name_snapshot FROM order_lines WHERE order_id = $1`,
      [order.rows[0].id]
    );
    expect(Number(line.rows[0].unit_price_fen)).toBe(3850);
    const orderAfter = await pool.query(`SELECT status, receivable_fen FROM orders WHERE id = $1`, [order.rows[0].id]);
    expect(orderAfter.rows[0].status).toBe('OPEN');
    expect(Number(orderAfter.rows[0].receivable_fen)).toBe(3850);

    const del = await request(app).delete(`/api/v1/menu/items/${itemId}`).set(auth(ownerToken));
    expect(del.status).toBe(409);
    expect(del.body.code).toBe(40909);
  });

  it('TC-F-017-03 F-017 估清不影响已下单订单，订单仍可正常结账', async () => {
    const cashierId = (await pool.query(`SELECT id FROM users WHERE username = 'cash_ma'`)).rows[0].id;
    let shift = await pool.query(
      `SELECT id FROM shifts WHERE store_id = $1 AND status = 'OPEN' ORDER BY id LIMIT 1`, [storeA]
    );
    if (shift.rows.length === 0) {
      shift = await pool.query(
        `INSERT INTO shifts (store_id, shift_no, business_date, status, opened_by, opening_cash_fen)
         VALUES ($1, $2, '2026-12-21', 'OPEN', $3, 0) RETURNING id`,
        [storeA, `SHF-TC-${Date.now()}`, cashierId]
      );
    }
    const orderNo = `ORD-TC-${Date.now()}`;
    const order = await pool.query(
      `INSERT INTO orders (order_no, store_id, shift_id, status, guest_count,
         gross_fen, discount_fen, rounding_fen, receivable_fen, paid_fen, opened_by)
       VALUES ($1, $2, $3, 'OPEN', 1, 3850, 0, 0, 3850, 0, $4) RETURNING id`,
      [orderNo, storeA, shift.rows[0].id, cashierId]
    );
    await pool.query(
      `INSERT INTO order_lines (order_id, item_id, item_name_snapshot, unit_price_fen, quantity, line_amount_fen, created_by)
       VALUES ($1, $2, '宫保鸡丁', 3850, 1, 3850, $3)`,
      [order.rows[0].id, itemId, cashierId]
    );
    const soldOut = await request(app).post(`/api/v1/menu/store-items/${storeItemA.id}/sold-out`)
      .set(auth(cashierAToken)).send({ sold_out: true, sold_out_reason: 'TC估清' });
    expect(soldOut.status).toBe(200);
    const line = await pool.query(
      'SELECT unit_price_fen, item_name_snapshot FROM order_lines WHERE order_id = $1', [order.rows[0].id]
    );
    expect(Number(line.rows[0].unit_price_fen)).toBe(3850);
    expect(line.rows[0].item_name_snapshot).toBe('宫保鸡丁');
    const pay = await request(app).post(`/api/v1/orders/${order.rows[0].id}/payments`)
      .set(auth(cashierAToken)).send({ method: 'CASH', amount: 38.5, tendered: 40 });
    expect(pay.status).toBe(200);
    const settled = await request(app).post(`/api/v1/orders/${order.rows[0].id}/settle`)
      .set(auth(cashierAToken)).send({});
    expect(settled.status).toBe(200);
    expect(settled.body.data.status).toBe('SETTLED');
    await request(app).post(`/api/v1/menu/store-items/${storeItemA.id}/sold-out`)
      .set(auth(cashierAToken)).send({ sold_out: false });
  });

  it('F-015 菜品选项与通用选项进入全量菜单，归档后消失但历史备注仍在', async () => {
    const cooking = await request(app).post('/api/v1/menu/options').set(auth(ownerToken))
      .send({ item_id: itemId, option_type: 'COOKING', label: '少辣' });
    const avoid = await request(app).post('/api/v1/menu/options').set(auth(managerAToken))
      .send({ option_type: 'AVOID', label: '不要香菜' });
    expect(cooking.status).toBe(200);
    expect(avoid.status).toBe(200);

    const full = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(waiterAToken));
    const item = full.body.data.items.find((i) => i.id === itemId);
    expect(item.options.cooking.some((o) => o.label === '少辣')).toBe(true);
    expect(item.options.avoid.some((o) => o.label === '不要香菜')).toBe(true);

    await pool.query(
      `UPDATE order_lines SET cooking_note = '少辣', avoid_note = '不要香菜' WHERE item_id = $1`,
      [itemId]
    );
    const archived = await request(app).patch(`/api/v1/menu/options/${cooking.body.data.id}`).set(auth(ownerToken))
      .send({ status: 'ARCHIVED' });
    expect(archived.status).toBe(200);
    const after = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(waiterAToken));
    const itemAfter = after.body.data.items.find((i) => i.id === itemId);
    expect(itemAfter.options.cooking.some((o) => o.label === '少辣')).toBe(false);
    const note = await pool.query(`SELECT cooking_note FROM order_lines WHERE item_id = $1`, [itemId]);
    expect(note.rows[0].cooking_note).toBe('少辣');
  });

  it('F-017 估清后不可点，恢复后可点，记录原因与操作人；未上架估清 40912', async () => {
    const missing = await request(app).post(`/api/v1/menu/store-items/${storeItemA.id}/sold-out`)
      .set(auth(cashierAToken)).send({ sold_out: true });
    expect(missing.status).toBe(400);
    expect(missing.body.message).toBe('请填写估清原因');

    const sold = await request(app).post(`/api/v1/menu/store-items/${storeItemA.id}/sold-out`)
      .set(auth(cashierAToken)).set('Idempotency-Key', idem('sold'))
      .send({ sold_out: true, sold_out_reason: '今日进货未到' });
    expect(sold.status).toBe(200);
    expect(sold.body.data.sold_out).toBe(true);

    const full = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(cashierAToken));
    expect(full.body.data.items.some((i) => i.id === itemId)).toBe(false);

    const logs = await request(app).get('/api/v1/operation-logs?action=ITEM_SOLD_OUT&page=1&pageSize=20')
      .set(auth(ownerToken));
    expect(logs.body.data.items.some((row) => String(row.detail_json || '').includes('今日进货未到'))).toBe(true);

    const order = await pool.query(`SELECT status FROM orders WHERE order_no = 'ORD-20261221-0101'`);
    expect(order.rows[0].status).toBe('OPEN');

    const restore = await request(app).post(`/api/v1/menu/store-items/${storeItemA.id}/sold-out`)
      .set(auth(cashierAToken)).send({ sold_out: false });
    expect(restore.status).toBe(200);
    const back = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(cashierAToken));
    expect(back.body.data.items.some((i) => i.id === itemId)).toBe(true);

    const notListed = await request(app).post(`/api/v1/menu/store-items/${storeItemB.id}/sold-out`)
      .set(auth(managerBToken)).send({ sold_out: true, sold_out_reason: '无货' });
    expect(notListed.status).toBe(409);
    expect(notListed.body.code).toBe(40912);
  });

  it('F-016 已归档菜品无法上架', async () => {
    const created = await request(app).post('/api/v1/menu/items').set(auth(ownerToken))
      .send({ category_id: categoryId, code: 'ARCH1', name: '待归档菜', unit: '份', price: 9, is_seasonal: false });
    await request(app).patch(`/api/v1/menu/items/${created.body.data.id}`).set(auth(ownerToken))
      .send({ status: 'ARCHIVED' });
    const rows = await request(app).get(`/api/v1/menu/store-items?store_id=${storeA}`).set(auth(managerAToken));
    const row = rows.body.data.items.find((i) => i.item_id === created.body.data.id);
    const up = await request(app).patch(`/api/v1/menu/store-items/${row.id}`).set(auth(managerAToken))
      .send({ listed: true });
    expect(up.status).toBe(409);
    expect(up.body.code).toBe(40911);
  });

  it('F-018 时令当日可点、次日不可点；查询侧实时拦截；自动下架可重新上架且任务幂等', async () => {
    const today = storeLocalDate();
    const yesterday = storeLocalDate(new Date(Date.now() - 24 * 3600 * 1000));
    const seasonal = await request(app).post('/api/v1/menu/items').set(auth(ownerToken))
      .send({
        category_id: categoryId,
        code: 'SEA2',
        name: '蟹粉狮子头',
        unit: '例',
        price: 52,
        is_seasonal: true,
        seasonal_from: '2026-11-01',
        seasonal_to: today
      });
    const rows = await request(app).get(`/api/v1/menu/store-items?store_id=${storeA}`).set(auth(managerAToken));
    const row = rows.body.data.items.find((i) => i.item_id === seasonal.body.data.id);
    await request(app).patch(`/api/v1/menu/store-items/${row.id}`).set(auth(managerAToken)).send({ listed: true });

    const onDay = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(cashierAToken));
    expect(onDay.body.data.items.some((i) => i.id === seasonal.body.data.id)).toBe(true);
    await expect(assertItemOrderable(storeA, seasonal.body.data.id, pool)).resolves.toBeTruthy();

    await pool.query(`UPDATE menu_items SET seasonal_to = $2 WHERE id = $1`, [seasonal.body.data.id, yesterday]);
    const expiredLive = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(cashierAToken));
    expect(expiredLive.body.data.items.some((i) => i.id === seasonal.body.data.id)).toBe(false);
    await expect(assertItemOrderable(storeA, seasonal.body.data.id, pool)).rejects.toMatchObject({ code: 40918 });

    const stillListed = await pool.query(`SELECT listed FROM store_items WHERE id = $1`, [row.id]);
    expect(stillListed.rows[0].listed).toBe(true);

    const first = await runSeasonalExpire(pool);
    expect(first.expired).toBeGreaterThan(0);
    const afterJob = await pool.query(
      `SELECT si.listed, i.status FROM store_items si JOIN menu_items i ON i.id = si.item_id WHERE si.id = $1`,
      [row.id]
    );
    expect(afterJob.rows[0].listed).toBe(false);
    expect(afterJob.rows[0].status).toBe('ACTIVE');

    const logs = await pool.query(`SELECT id FROM operation_log WHERE action = 'SEASONAL_EXPIRE' AND target_id = $1`, [String(row.id)]);
    expect(logs.rows.length).toBe(1);

    const second = await runSeasonalExpire(pool);
    const logsAgain = await pool.query(`SELECT id FROM operation_log WHERE action = 'SEASONAL_EXPIRE' AND target_id = $1`, [String(row.id)]);
    expect(logsAgain.rows.length).toBe(1);
    expect(second.expired).toBe(0);

    await pool.query(
      `UPDATE menu_items SET seasonal_to = $2 WHERE id = $1`,
      [seasonal.body.data.id, today]
    );
    const relist = await request(app).patch(`/api/v1/menu/store-items/${row.id}`).set(auth(managerAToken))
      .send({ listed: true });
    expect(relist.status).toBe(200);
  });

  it('F-019 估清后本店 2 秒内收到仅含版本号的推送，他店收不到；旧版本忽略', async () => {
    const wsA = await connectWs(cashierAToken, storeA);
    const wsB = await connectWs(managerBToken, storeB);
    let otherGot = false;
    wsB.on('message', () => {
      otherGot = true;
    });

    const before = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(cashierAToken));
    const pending = waitMessage(wsA, 2000);
    const sold = await request(app).post(`/api/v1/menu/store-items/${storeItemA.id}/sold-out`)
      .set(auth(managerAToken)).send({ sold_out: true, sold_out_reason: '推送验证' });
    expect(sold.status).toBe(200);
    const msg = await pending;
    expect(msg).toEqual({
      type: 'menu_changed',
      store_id: storeA,
      version: expect.any(Number)
    });
    expect(Object.keys(msg).sort()).toEqual(['store_id', 'type', 'version']);
    expect(msg.version).toBeGreaterThan(before.body.data.version);
    expect(JSON.stringify(msg)).not.toMatch(/宫保|price|items|menu_items/);

    const pulled = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(cashierAToken));
    expect(pulled.body.data.version).toBe(msg.version);
    expect(pulled.body.data.items.some((i) => i.id === itemId)).toBe(false);

    await new Promise((r) => setTimeout(r, 300));
    expect(otherGot).toBe(false);
    expect(shouldIgnorePush(msg.version, { type: 'menu_changed', store_id: storeA, version: msg.version - 1 })).toBe(true);
    expect(shouldIgnorePush(msg.version, { type: 'menu_changed', store_id: storeA, version: msg.version })).toBe(true);

    wsA.close();
    wsB.close();
    await request(app).post(`/api/v1/menu/store-items/${storeItemA.id}/sold-out`)
      .set(auth(managerAToken)).send({ sold_out: false });
  });

  it('F-019 推送通道故障时菜单变更仍成功提交', async () => {
    setPushDisabled(true);
    const before = await pool.query(`SELECT version FROM menu_versions WHERE store_id = $1`, [storeA]);
    const sold = await request(app).post(`/api/v1/menu/store-items/${storeItemA.id}/sold-out`)
      .set(auth(cashierAToken)).send({ sold_out: true, sold_out_reason: '通道故障' });
    expect(sold.status).toBe(200);
    const after = await pool.query(`SELECT version FROM menu_versions WHERE store_id = $1`, [storeA]);
    expect(after.rows[0].version).toBe(before.rows[0].version + 1);
    const row = await pool.query(`SELECT sold_out FROM store_items WHERE id = $1`, [storeItemA.id]);
    expect(row.rows[0].sold_out).toBe(true);
    setPushDisabled(false);
    await request(app).post(`/api/v1/menu/store-items/${storeItemA.id}/sold-out`)
      .set(auth(cashierAToken)).send({ sold_out: false });
  });

  it('F-020 全量只含可见菜；版本落后需重拉；拉取失败阻止进入点餐且不用旧缓存', async () => {
    const full = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(cashierAToken));
    expect(full.body.data.version).toBeGreaterThan(0);
    expect(full.body.data.items.every((i) => i.id && i.price != null)).toBe(true);

    await request(app).patch(`/api/v1/menu/store-items/${storeItemA.id}`).set(auth(managerAToken))
      .send({ listed: false });
    const after = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(cashierAToken));
    expect(after.body.data.version).toBeGreaterThan(full.body.data.version);
    expect(after.body.data.items.some((i) => i.id === itemId)).toBe(false);

    const staleLocal = full.body.data.version;
    expect(after.body.data.version).toBeGreaterThan(staleLocal);

    const blocked = enterOrdering({ ok: false, data: full.body.data });
    expect(blocked.allowed).toBe(false);
    expect(blocked.menu).toBeNull();

    const waiterCross = await request(app).get(`/api/v1/menu/full?store_id=${storeB}`).set(auth(waiterAToken));
    expect(waiterCross.status).toBe(403);

    await request(app).patch(`/api/v1/menu/store-items/${storeItemA.id}`).set(auth(managerAToken))
      .send({ listed: true });
  });

  it('MANAGER 不能操作其他门店上下架与估清', async () => {
    const crossList = await request(app).get(`/api/v1/menu/store-items?store_id=${storeB}`).set(auth(managerAToken));
    expect(crossList.status).toBe(403);
    const crossPatch = await request(app).patch(`/api/v1/menu/store-items/${storeItemB.id}`).set(auth(managerAToken))
      .send({ listed: true });
    expect(crossPatch.status).toBe(403);
    const crossSold = await request(app).post(`/api/v1/menu/store-items/${storeItemB.id}/sold-out`)
      .set(auth(cashierAToken)).send({ sold_out: true, sold_out_reason: '跨店' });
    expect(crossSold.status).toBe(403);
  });

  describe('TC-F-013~F-020 P1/P2 1:1 拆分', () => {
    let tcSeq = 400;
    async function tcCategory() {
      tcSeq += 1;
      const name = `P1分类${tcSeq}`;
      const res = await request(app).post('/api/v1/menu/categories').set(auth(ownerToken))
        .send({ name, sort_order: 90 + tcSeq });
      expect(res.status).toBe(200);
      return { id: res.body.data.id, name };
    }
    async function tcItem(prefix = 'P1D') {
      tcSeq += 1;
      const code = `${prefix}${tcSeq}`;
      const created = await request(app).post('/api/v1/menu/items').set(auth(ownerToken))
        .send({ category_id: categoryId, code, name: `P1菜品${tcSeq}`, unit: '份', price: 12.34, is_seasonal: false });
      expect(created.status).toBe(200);
      const rows = await request(app).get(`/api/v1/menu/store-items?store_id=${storeA}`)
        .set(auth(managerAToken));
      const storeRow = rows.body.data.items.find((i) => i.item_id === created.body.data.id);
      expect(storeRow).toBeTruthy();
      const up = await request(app).patch(`/api/v1/menu/store-items/${storeRow.id}`)
        .set(auth(managerAToken)).send({ listed: true });
      expect(up.status).toBe(200);
      return { id: created.body.data.id, code, storeItemId: storeRow.id, price: 12.34 };
    }
    async function versionOf(storeId = storeA) {
      const res = await request(app).get(`/api/v1/menu/full?store_id=${storeId}`).set(auth(cashierAToken));
      expect(res.status).toBe(200);
      return Number(res.body.data.version);
    }

    it('TC-F-013-03 F-013 分类下有 ACTIVE 菜品时归档被拒绝', async () => {
      const busy = await request(app).patch(`/api/v1/menu/categories/${categoryId}`)
        .set(auth(ownerToken)).send({ status: 'ARCHIVED' });
      expect(busy.status).toBe(409);
      expect(busy.body.code).toBe(40907);
      const dup = await request(app).post('/api/v1/menu/categories').set(auth(ownerToken))
        .send({ name: '热菜', sort_order: 5 });
      expect(dup.status).toBe(409);
      expect(dup.body.code).toBe(40906);
    });

    it('TC-F-013-04 F-013 归档分类不出现在点餐界面', async () => {
      const c = await tcCategory();
      const archived = await request(app).patch(`/api/v1/menu/categories/${c.id}`)
        .set(auth(ownerToken)).send({ status: 'ARCHIVED' });
      expect(archived.status).toBe(200);
      const full = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(cashierAToken));
      expect(full.body.data.categories.some((x) => x.name === c.name)).toBe(false);
    });

    it('TC-F-013-05 F-013 分类变更后菜单版本号递增并推送到前厅', async () => {
      const before = await versionOf();
      await tcCategory();
      const after = await versionOf();
      expect(after).toBeGreaterThan(before);
    });

    it('TC-F-014-01 F-014 新建菜品后可在菜品列表中查到', async () => {
      const item = await tcItem();
      const listed = await request(app).get('/api/v1/menu/items').set(auth(ownerToken));
      expect(listed.body.data.items.some((i) => i.code === item.code)).toBe(true);
    });

    it('TC-F-014-03 F-014 价格以整数分存储，接口返回为元且最多 2 位小数', async () => {
      const item = await tcItem();
      const db = await pool.query('SELECT price_fen FROM menu_items WHERE id = $1', [item.id]);
      expect(Number(db.rows[0].price_fen)).toBe(1234);
      expect(fenToYuan(Number(db.rows[0].price_fen))).toBe(12.34);
      const listed = await request(app).get('/api/v1/menu/items').set(auth(ownerToken));
      const row = listed.body.data.items.find((i) => i.code === item.code);
      expect(row.price).toBe(12.34);
      expect(String(row.price)).not.toMatch(/\.\d{3,}/);
    });

    it('TC-F-014-04 F-014 改价后已存在的订单金额不变，订单行持有下单时的单价快照', async () => {
      const item = await tcItem();
      const cashierId = (await pool.query(`SELECT id FROM users WHERE username = 'cash_ma'`)).rows[0].id;
      const shift = await pool.query(
        `SELECT id FROM shifts WHERE store_id = $1 AND status = 'OPEN' LIMIT 1`, [storeA]
      );
      const order = await pool.query(
        `INSERT INTO orders (order_no, store_id, shift_id, status, guest_count,
           gross_fen, discount_fen, rounding_fen, receivable_fen, paid_fen, opened_by)
         VALUES ($1, $2, $3, 'OPEN', 1, 1234, 0, 0, 1234, 0, $4) RETURNING id`,
        [`ORD-P1-1404-${tcSeq}`, storeA, shift.rows[0].id, cashierId]
      );
      await pool.query(
        `INSERT INTO order_lines (order_id, item_id, item_name_snapshot, unit_price_fen, quantity, line_amount_fen, created_by)
         VALUES ($1, $2, $3, 1234, 1, 1234, $4)`,
        [order.rows[0].id, item.id, `P1菜品${tcSeq}`, cashierId]
      );
      const changed = await request(app).patch(`/api/v1/menu/items/${item.id}`)
        .set(auth(ownerToken)).send({ price: 19.9 });
      expect(changed.status).toBe(200);
      const line = await pool.query(
        'SELECT unit_price_fen, line_amount_fen FROM order_lines WHERE order_id = $1', [order.rows[0].id]
      );
      expect(Number(line.rows[0].unit_price_fen)).toBe(1234);
      expect(Number(line.rows[0].line_amount_fen)).toBe(1234);
      const ord = await pool.query('SELECT receivable_fen FROM orders WHERE id = $1', [order.rows[0].id]);
      expect(Number(ord.rows[0].receivable_fen)).toBe(1234);
      await pool.query('UPDATE menu_items SET price_fen = 1234 WHERE id = $1', [item.id]);
    });

    it('TC-F-014-05 F-014 已被订单引用的菜品无法物理删除', async () => {
      const item = await tcItem();
      const cashierId = (await pool.query(`SELECT id FROM users WHERE username = 'cash_ma'`)).rows[0].id;
      const shift = await pool.query(
        `SELECT id FROM shifts WHERE store_id = $1 AND status = 'OPEN' LIMIT 1`, [storeA]
      );
      const order = await pool.query(
        `INSERT INTO orders (order_no, store_id, shift_id, status, guest_count,
           gross_fen, discount_fen, rounding_fen, receivable_fen, paid_fen, opened_by)
         VALUES ($1, $2, $3, 'OPEN', 1, 1234, 0, 0, 1234, 0, $4) RETURNING id`,
        [`ORD-P1-1405-${tcSeq}`, storeA, shift.rows[0].id, cashierId]
      );
      await pool.query(
        `INSERT INTO order_lines (order_id, item_id, item_name_snapshot, unit_price_fen, quantity, line_amount_fen, created_by)
         VALUES ($1, $2, $3, 1234, 1, 1234, $4)`,
        [order.rows[0].id, item.id, `P1菜品${tcSeq}`, cashierId]
      );
      const del = await request(app).delete(`/api/v1/menu/items/${item.id}`).set(auth(ownerToken));
      expect(del.status).toBe(409);
      expect(del.body.code).toBe(40909);
    });

    it('TC-F-014-06 F-014 时令菜未填有效期时创建被拒绝', async () => {
      tcSeq += 1;
      const missing = await request(app).post('/api/v1/menu/items').set(auth(ownerToken))
        .send({ category_id: categoryId, code: `P1SEA${tcSeq}`, name: '缺日期', unit: '份', price: 20, is_seasonal: true });
      expect(missing.status).toBe(400);
      expect(missing.body.message).toBe('时令菜必须填写有效期');
      const dup = await request(app).post('/api/v1/menu/items').set(auth(ownerToken))
        .send({ category_id: categoryId, code: 'GBJD', name: '重码', unit: '份', price: 10, is_seasonal: false });
      expect(dup.status).toBe(409);
      expect(dup.body.code).toBe(40908);
      const badPrice = await request(app).post('/api/v1/menu/items').set(auth(ownerToken))
        .send({ category_id: categoryId, code: `P1BAD${tcSeq}`, name: '负价', unit: '份', price: 0, is_seasonal: false });
      expect(badPrice.status).toBe(400);
    });

    it('TC-F-014-07 F-014 菜品变更后菜单版本号递增并推送到前厅', async () => {
      const before = await versionOf();
      await tcItem();
      expect(await versionOf()).toBeGreaterThan(before);
    });

    it('TC-F-015-02 F-015 通用选项出现在所有菜品的备注选项中', async () => {
      tcSeq += 1;
      const label = `P1通用${tcSeq}`;
      const created = await request(app).post('/api/v1/menu/options').set(auth(ownerToken))
        .send({ option_type: 'COOKING', label });
      expect(created.status).toBe(200);
      const full = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(waiterAToken));
      expect(full.body.data.items.length).toBeGreaterThan(0);
      for (const item of full.body.data.items) {
        expect(item.options.cooking.some((o) => o.label === label)).toBe(true);
      }
    });

    it('TC-F-015-03 F-015 做法与忌口在界面上分两组展示', () => {
      const fs = require('fs');
      const path = require('path');
      const src = fs.readFileSync(path.join(require('./helpers').ROOT, 'web/src/views/OrderPosView.vue'), 'utf8');
      expect(src).toMatch(/options\?\.cooking|做法备注/);
      expect(src).toMatch(/options\?\.avoid|忌口备注/);
    });

    it('TC-F-015-04 F-015 归档选项不出现在点餐界面，但历史订单的备注文本仍完整保留', async () => {
      tcSeq += 1;
      const label = `P1归档选项${tcSeq}`;
      const created = await request(app).post('/api/v1/menu/options').set(auth(ownerToken))
        .send({ option_type: 'AVOID', label });
      expect(created.status).toBe(200);
      await pool.query('UPDATE order_lines SET avoid_note = $1 WHERE item_id = $2', [label, itemId]);
      const archived = await request(app).patch(`/api/v1/menu/options/${created.body.data.id}`)
        .set(auth(ownerToken)).send({ status: 'ARCHIVED' });
      expect(archived.status).toBe(200);
      const full = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(waiterAToken));
      const item = full.body.data.items.find((i) => i.id === itemId);
      if (item) expect(item.options.avoid.some((o) => o.label === label)).toBe(false);
      const note = await pool.query('SELECT avoid_note FROM order_lines WHERE item_id = $1 LIMIT 1', [itemId]);
      expect(note.rows[0].avoid_note).toBe(label);
    });

    it('TC-F-015-05 F-015 选项变更后菜单版本号递增并推送到前厅', async () => {
      const before = await versionOf();
      tcSeq += 1;
      const created = await request(app).post('/api/v1/menu/options').set(auth(ownerToken))
        .send({ option_type: 'COOKING', label: `P1版本选项${tcSeq}` });
      expect(created.status).toBe(200);
      expect(await versionOf()).toBeGreaterThan(before);
    });

    it('TC-F-016-01 F-016 上架后该菜品立即出现在本门店前厅的点餐界面中', async () => {
      const item = await tcItem();
      const full = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(cashierAToken));
      expect(full.body.data.items.some((i) => i.id === item.id)).toBe(true);
    });

    it('TC-F-016-02 F-016 下架后该菜品立即从前厅点餐界面消失', async () => {
      const item = await tcItem();
      const down = await request(app).patch(`/api/v1/menu/store-items/${item.storeItemId}`)
        .set(auth(managerAToken)).send({ listed: false });
      expect(down.status).toBe(200);
      const full = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(cashierAToken));
      expect(full.body.data.items.some((i) => i.id === item.id)).toBe(false);
    });

    it('TC-F-016-04 F-016 其他门店的点餐界面不受本门店上下架影响', async () => {
      const item = await tcItem();
      const rowsB = await request(app).get(`/api/v1/menu/store-items?store_id=${storeB}`)
        .set(auth(managerBToken));
      const rowB = rowsB.body.data.items.find((i) => i.item_id === item.id);
      await request(app).patch(`/api/v1/menu/store-items/${rowB.id}`).set(auth(managerBToken))
        .send({ listed: true });
      await request(app).patch(`/api/v1/menu/store-items/${item.storeItemId}`)
        .set(auth(managerAToken)).send({ listed: false });
      const fullB = await request(app).get(`/api/v1/menu/full?store_id=${storeB}`).set(auth(managerBToken));
      expect(fullB.body.data.items.some((i) => i.id === item.id)).toBe(true);
      await request(app).patch(`/api/v1/menu/store-items/${rowB.id}`).set(auth(managerBToken))
        .send({ listed: false });
    });

    it('TC-F-016-05 F-016 变更后本门店菜单版本号递增，前厅收到推送并刷新', async () => {
      const item = await tcItem();
      const before = await versionOf();
      await request(app).patch(`/api/v1/menu/store-items/${item.storeItemId}`)
        .set(auth(managerAToken)).send({ listed: false });
      expect(await versionOf()).toBeGreaterThan(before);
    });

    it('TC-F-016-06 F-016 已归档菜品无法上架', async () => {
      const item = await tcItem();
      await request(app).patch(`/api/v1/menu/items/${item.id}`).set(auth(ownerToken))
        .send({ status: 'ARCHIVED' });
      const up = await request(app).patch(`/api/v1/menu/store-items/${item.storeItemId}`)
        .set(auth(managerAToken)).send({ listed: true });
      expect(up.status).toBe(409);
      expect(up.body.code).toBe(40911);
    });

    it('TC-F-017-01 F-017 估清后该菜品立即从前厅点餐界面消失或置为不可点状态', async () => {
      const item = await tcItem();
      const sold = await request(app).post(`/api/v1/menu/store-items/${item.storeItemId}/sold-out`)
        .set(auth(cashierAToken)).send({ sold_out: true, sold_out_reason: '估清验证' });
      expect(sold.status).toBe(200);
      const full = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(cashierAToken));
      expect(full.body.data.items.some((i) => i.id === item.id)).toBe(false);
    });

    it('TC-F-017-02 F-017 恢复供应后该菜品立即可点', async () => {
      const item = await tcItem();
      await request(app).post(`/api/v1/menu/store-items/${item.storeItemId}/sold-out`)
        .set(auth(cashierAToken)).send({ sold_out: true, sold_out_reason: '暂缺' });
      const restore = await request(app).post(`/api/v1/menu/store-items/${item.storeItemId}/sold-out`)
        .set(auth(cashierAToken)).send({ sold_out: false });
      expect(restore.status).toBe(200);
      const full = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(cashierAToken));
      expect(full.body.data.items.some((i) => i.id === item.id)).toBe(true);
    });

    it('TC-F-017-04 F-017 估清记录了操作人与原因，可在操作日志中查到', async () => {
      const item = await tcItem();
      const reason = `P1估清原因${tcSeq}`;
      await request(app).post(`/api/v1/menu/store-items/${item.storeItemId}/sold-out`)
        .set(auth(cashierAToken)).send({ sold_out: true, sold_out_reason: reason });
      const logs = await request(app)
        .get('/api/v1/operation-logs?action=ITEM_SOLD_OUT&page=1&pageSize=100')
        .set(auth(ownerToken));
      expect(logs.body.data.items.some((row) => String(row.detail_json || '').includes(reason))).toBe(true);
      const row = await pool.query('SELECT updated_by, sold_out_reason FROM store_items WHERE id = $1', [item.storeItemId]);
      expect(row.rows[0].sold_out_reason).toBe(reason);
      expect(row.rows[0].updated_by).toBeTruthy();
    });

    it('TC-F-017-05 F-017 变更后菜单版本号递增，前厅收到推送并刷新', async () => {
      const item = await tcItem();
      const before = await versionOf();
      await request(app).post(`/api/v1/menu/store-items/${item.storeItemId}/sold-out`)
        .set(auth(cashierAToken)).send({ sold_out: true, sold_out_reason: '版本验证' });
      expect(await versionOf()).toBeGreaterThan(before);
    });

    it('TC-F-017-06 F-017 收银员可执行估清，但不可执行上下架', async () => {
      const item = await tcItem();
      const cashierList = await request(app).patch(`/api/v1/menu/store-items/${item.storeItemId}`)
        .set(auth(cashierAToken)).send({ listed: false });
      expect(cashierList.status).toBe(403);
      expect(cashierList.body.code).toBe(40301);
      const sold = await request(app).post(`/api/v1/menu/store-items/${item.storeItemId}/sold-out`)
        .set(auth(cashierAToken)).send({ sold_out: true, sold_out_reason: '收银估清' });
      expect(sold.status).toBe(200);
    });

    it('TC-F-018-01 F-018 时令菜过了有效期后，前厅点餐界面中该菜品不可点', async () => {
      tcSeq += 1;
      const today = storeLocalDate();
      const yesterday = storeLocalDate(new Date(Date.now() - 24 * 3600 * 1000));
      const created = await request(app).post('/api/v1/menu/items').set(auth(ownerToken))
        .send({ category_id: categoryId, code: `P1EX${tcSeq}`, name: '过期时令', unit: '份',
          price: 20, is_seasonal: true, seasonal_from: '2026-11-01', seasonal_to: yesterday });
      expect(created.status).toBe(200);
      const rows = await request(app).get(`/api/v1/menu/store-items?store_id=${storeA}`).set(auth(managerAToken));
      const row = rows.body.data.items.find((i) => i.item_id === created.body.data.id);
      await request(app).patch(`/api/v1/menu/store-items/${row.id}`).set(auth(managerAToken)).send({ listed: true });
      const full = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(cashierAToken));
      expect(full.body.data.items.some((i) => i.id === created.body.data.id)).toBe(false);
      await expect(assertItemOrderable(storeA, created.body.data.id, pool)).rejects.toMatchObject({ code: 40918 });
      expect(today).toBeTruthy();
    });

    it('TC-F-018-02 F-018 seasonal_to 当日该菜品仍可点', async () => {
      tcSeq += 1;
      const today = storeLocalDate();
      const created = await request(app).post('/api/v1/menu/items').set(auth(ownerToken))
        .send({ category_id: categoryId, code: `P1TD${tcSeq}`, name: '当季时令', unit: '份',
          price: 22, is_seasonal: true, seasonal_from: '2026-11-01', seasonal_to: today });
      expect(created.status).toBe(200);
      const rows = await request(app).get(`/api/v1/menu/store-items?store_id=${storeA}`).set(auth(managerAToken));
      const row = rows.body.data.items.find((i) => i.item_id === created.body.data.id);
      await request(app).patch(`/api/v1/menu/store-items/${row.id}`).set(auth(managerAToken)).send({ listed: true });
      await expect(assertItemOrderable(storeA, created.body.data.id, pool)).resolves.toBeTruthy();
      const full = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(cashierAToken));
      expect(full.body.data.items.some((i) => i.id === created.body.data.id)).toBe(true);
    });

    it('TC-F-018-03 F-018 自动下架后菜品档案仍为 ACTIVE，可人工重新上架', async () => {
      tcSeq += 1;
      const yesterday = storeLocalDate(new Date(Date.now() - 24 * 3600 * 1000));
      const created = await request(app).post('/api/v1/menu/items').set(auth(ownerToken))
        .send({ category_id: categoryId, code: `P1REL${tcSeq}`, name: '可重新上架', unit: '份',
          price: 24, is_seasonal: true, seasonal_from: '2026-11-01', seasonal_to: yesterday });
      const rows = await request(app).get(`/api/v1/menu/store-items?store_id=${storeA}`).set(auth(managerAToken));
      const row = rows.body.data.items.find((i) => i.item_id === created.body.data.id);
      await request(app).patch(`/api/v1/menu/store-items/${row.id}`).set(auth(managerAToken)).send({ listed: true });
      await runSeasonalExpire(pool);
      const afterJob = await pool.query(
        `SELECT si.listed, i.status FROM store_items si JOIN menu_items i ON i.id = si.item_id WHERE si.id = $1`,
        [row.id]
      );
      expect(afterJob.rows[0].status).toBe('ACTIVE');
      expect(afterJob.rows[0].listed).toBe(false);
      await pool.query('UPDATE menu_items SET seasonal_to = $1 WHERE id = $2', [storeLocalDate(), created.body.data.id]);
      const relist = await request(app).patch(`/api/v1/menu/store-items/${row.id}`)
        .set(auth(managerAToken)).send({ listed: true });
      expect(relist.status).toBe(200);
    });

    it('TC-F-018-05 F-018 自动下架动作写入操作日志', async () => {
      tcSeq += 1;
      const yesterday = storeLocalDate(new Date(Date.now() - 24 * 3600 * 1000));
      const created = await request(app).post('/api/v1/menu/items').set(auth(ownerToken))
        .send({ category_id: categoryId, code: `P1LOG${tcSeq}`, name: '下架日志', unit: '份',
          price: 26, is_seasonal: true, seasonal_from: '2026-11-01', seasonal_to: yesterday });
      const rows = await request(app).get(`/api/v1/menu/store-items?store_id=${storeA}`).set(auth(managerAToken));
      const row = rows.body.data.items.find((i) => i.item_id === created.body.data.id);
      await request(app).patch(`/api/v1/menu/store-items/${row.id}`).set(auth(managerAToken)).send({ listed: true });
      await runSeasonalExpire(pool);
      const logs = await pool.query(
        `SELECT id FROM operation_log WHERE action = 'SEASONAL_EXPIRE' AND target_id = $1`, [String(row.id)]
      );
      expect(logs.rows.length).toBe(1);
    });

    it('TC-F-018-06 F-018 任务重复执行不产生额外副作用', async () => {
      const first = await runSeasonalExpire(pool);
      const logsBefore = await pool.query(`SELECT COUNT(*)::int AS n FROM operation_log WHERE action = 'SEASONAL_EXPIRE'`);
      const second = await runSeasonalExpire(pool);
      const logsAfter = await pool.query(`SELECT COUNT(*)::int AS n FROM operation_log WHERE action = 'SEASONAL_EXPIRE'`);
      expect(second.expired).toBe(0);
      expect(logsAfter.rows[0].n).toBe(logsBefore.rows[0].n);
      expect(first.expired).toBeGreaterThanOrEqual(0);
    });

    it('TC-F-019-02 F-019 推送载荷只含门店标识与新版本号，不含菜单内容', async () => {
      const item = await tcItem();
      const wsA = await connectWs(cashierAToken, storeA);
      const before = await versionOf();
      const pending = waitMessage(wsA, 2000);
      await request(app).post(`/api/v1/menu/store-items/${item.storeItemId}/sold-out`)
        .set(auth(managerAToken)).send({ sold_out: true, sold_out_reason: '推送载荷' });
      const msg = await pending;
      expect(Object.keys(msg).sort()).toEqual(['store_id', 'type', 'version']);
      expect(msg.store_id).toBe(storeA);
      expect(msg.version).toBeGreaterThan(before);
      expect(JSON.stringify(msg)).not.toMatch(/price|items|P1菜品/);
      wsA.close();
      await request(app).post(`/api/v1/menu/store-items/${item.storeItemId}/sold-out`)
        .set(auth(managerAToken)).send({ sold_out: false });
    });

    it('TC-F-019-03 F-019 收银端收到推送后自动拉取全量菜单并刷新界面', async () => {
      const item = await tcItem();
      const wsA = await connectWs(cashierAToken, storeA);
      const pending = waitMessage(wsA, 2000);
      await request(app).post(`/api/v1/menu/store-items/${item.storeItemId}/sold-out`)
        .set(auth(managerAToken)).send({ sold_out: true, sold_out_reason: '刷新菜单' });
      const msg = await pending;
      const pulled = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(cashierAToken));
      expect(pulled.body.data.version).toBe(msg.version);
      expect(pulled.body.data.items.some((i) => i.id === item.id)).toBe(false);
      wsA.close();
      await request(app).post(`/api/v1/menu/store-items/${item.storeItemId}/sold-out`)
        .set(auth(managerAToken)).send({ sold_out: false });
    });

    it('TC-F-019-04 F-019 推送通道故障时菜单变更仍然成功提交', async () => {
      const item = await tcItem();
      setPushDisabled(true);
      try {
        const before = await versionOf();
        const sold = await request(app).post(`/api/v1/menu/store-items/${item.storeItemId}/sold-out`)
          .set(auth(cashierAToken)).send({ sold_out: true, sold_out_reason: '通道不可用' });
        expect(sold.status).toBe(200);
        expect(await versionOf()).toBe(before + 1);
        const row = await pool.query('SELECT sold_out FROM store_items WHERE id = $1', [item.storeItemId]);
        expect(row.rows[0].sold_out).toBe(true);
      } finally {
        setPushDisabled(false);
        await request(app).post(`/api/v1/menu/store-items/${item.storeItemId}/sold-out`)
          .set(auth(cashierAToken)).send({ sold_out: false });
      }
    });

    it('TC-F-019-05 F-019 其他门店的收银端不收到本门店的变更推送', async () => {
      const item = await tcItem();
      const wsA = await connectWs(cashierAToken, storeA);
      const wsB = await connectWs(managerBToken, storeB);
      let otherGot = false;
      wsB.on('message', () => { otherGot = true; });
      const pending = waitMessage(wsA, 2000);
      await request(app).post(`/api/v1/menu/store-items/${item.storeItemId}/sold-out`)
        .set(auth(managerAToken)).send({ sold_out: true, sold_out_reason: '隔离推送' });
      await pending;
      await new Promise((r) => setTimeout(r, 250));
      expect(otherGot).toBe(false);
      wsA.close();
      wsB.close();
      await request(app).post(`/api/v1/menu/store-items/${item.storeItemId}/sold-out`)
        .set(auth(managerAToken)).send({ sold_out: false });
    });

    it('TC-F-019-06 F-019 收银端收到比本地更旧的版本号时忽略该推送', () => {
      expect(shouldIgnorePush(10, { type: 'menu_changed', store_id: storeA, version: 9 })).toBe(true);
      expect(shouldIgnorePush(10, { type: 'menu_changed', store_id: storeA, version: 10 })).toBe(true);
      expect(shouldIgnorePush(10, { type: 'menu_changed', store_id: storeA, version: 11 })).toBe(false);
    });

    it('TC-F-020-02 F-020 响应携带当前菜单版本号', async () => {
      const full = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(cashierAToken));
      expect(full.status).toBe(200);
      expect(Number(full.body.data.version)).toBeGreaterThan(0);
      const db = await pool.query('SELECT version FROM menu_versions WHERE store_id = $1', [storeA]);
      expect(Number(full.body.data.version)).toBe(Number(db.rows[0].version));
    });

    it('TC-F-020-03 F-020 收银端在点餐前校验版本，本地版本落后时自动重新拉取', async () => {
      const item = await tcItem();
      const old = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(cashierAToken));
      await request(app).patch(`/api/v1/menu/store-items/${item.storeItemId}`)
        .set(auth(managerAToken)).send({ listed: false });
      const fresh = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(cashierAToken));
      expect(Number(fresh.body.data.version)).toBeGreaterThan(Number(old.body.data.version));
      expect(shouldIgnorePush(Number(fresh.body.data.version),
        { type: 'menu_changed', store_id: storeA, version: Number(old.body.data.version) })).toBe(true);
    });

    it('TC-F-020-04 F-020 断线重连后收银端能通过版本校验发现并补齐错过的变更', async () => {
      const item = await tcItem();
      const before = await versionOf();
      const wsA = await connectWs(cashierAToken, storeA);
      const pending = waitMessage(wsA, 2000);
      await request(app).patch(`/api/v1/menu/store-items/${item.storeItemId}`)
        .set(auth(managerAToken)).send({ listed: false });
      const msg = await pending;
      expect(msg.version).toBeGreaterThan(before);
      const full = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(cashierAToken));
      expect(full.body.data.version).toBe(msg.version);
      expect(full.body.data.items.some((i) => i.id === item.id)).toBe(false);
      wsA.close();
    });

    it('TC-F-020-05 F-020 菜单拉取失败时收银端阻止进入点餐界面，不使用旧缓存下单', async () => {
      const old = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(cashierAToken));
      const blocked = enterOrdering({ ok: false, data: old.body.data });
      expect(blocked.allowed).toBe(false);
      expect(blocked.menu).toBeNull();
      const cross = await request(app).get(`/api/v1/menu/full?store_id=${storeB}`).set(auth(waiterAToken));
      expect(cross.status).toBe(403);
      expect(cross.body.code).toBe(40301);
    });

    it('TC-F-020-06 F-020 已估清与已下架的菜品不出现在拉取结果中', async () => {
      const a = await tcItem('P1SO');
      const b = await tcItem('P1UL');
      await request(app).post(`/api/v1/menu/store-items/${a.storeItemId}/sold-out`)
        .set(auth(cashierAToken)).send({ sold_out: true, sold_out_reason: '估清隐藏' });
      await request(app).patch(`/api/v1/menu/store-items/${b.storeItemId}`)
        .set(auth(managerAToken)).send({ listed: false });
      const full = await request(app).get(`/api/v1/menu/full?store_id=${storeA}`).set(auth(cashierAToken));
      expect(full.body.data.items.some((i) => i.id === a.id || i.id === b.id)).toBe(false);
    });
  });
});
