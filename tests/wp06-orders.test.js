const request = require('supertest');
const {
  createTestPool,
  resetDatabase,
  seedOwner,
  login
} = require('./helpers');
const { hashPassword } = require('../server/utils/password');
const { storeLocalDate } = require('../server/utils/store-date');
const { setPrintFailForTest } = require('../server/services/printer');

describe('WP-06 点餐与订单', () => {
  let pool;
  let app;
  let ownerToken;
  let storeA;
  let storeB;
  let managerAToken;
  let cashierAToken;
  let cashierA2Token;
  let waiterAToken;
  let managerBToken;
  let memberToken;
  let tableA1;
  let tableA2;
  let tableA3;
  let tableB1;
  let itemMain;
  let itemSold;
  let itemUnlisted;
  let storeItemSold;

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
    if (pool) await pool.end();
  });

  afterEach(() => {
    setPrintFailForTest(false);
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

  async function seat(tableId, token) {
    const res = await request(app).post(`/api/v1/tables/${tableId}/seat`).set(auth(token))
      .send({ guest_count: 2 });
    expect(res.status).toBe(200);
  }

  async function openOrder(tableId, token, key) {
    return request(app).post('/api/v1/orders').set(auth(token))
      .set('Idempotency-Key', key || idem('open'))
      .send({ table_id: tableId });
  }

  it('准备门店、班次、桌台与菜品', async () => {
    const a = await request(app).post('/api/v1/stores').set(auth(ownerToken))
      .send({ code: 'OA06', name: '甲店', business_day_cutoff: '03:00' });
    const b = await request(app).post('/api/v1/stores').set(auth(ownerToken))
      .send({ code: 'OB06', name: '乙店', business_day_cutoff: '03:00' });
    storeA = a.body.data.id;
    storeB = b.body.data.id;
    const passwordHash = await hashPassword('Pass1234');
    await pool.query(
      `INSERT INTO users (username, password_hash, display_name, role, store_id, status) VALUES
        ('mgr_oa', $1, '店长甲', 'MANAGER', $2, 'ACTIVE'),
        ('cash_oa', $1, '收银甲', 'CASHIER', $2, 'ACTIVE'),
        ('cash_oa2', $1, '收银甲二', 'CASHIER', $2, 'ACTIVE'),
        ('wait_oa', $1, '服务员甲', 'WAITER', $2, 'ACTIVE'),
        ('mgr_ob', $1, '店长乙', 'MANAGER', $3, 'ACTIVE'),
        ('mem_oa', $1, '会员店东', 'MEMBER_OWNER', NULL, 'ACTIVE')`,
      [passwordHash, storeA, storeB]
    );
    managerAToken = await tokenOf('mgr_oa');
    cashierAToken = await tokenOf('cash_oa');
    cashierA2Token = await tokenOf('cash_oa2');
    waiterAToken = await tokenOf('wait_oa');
    managerBToken = await tokenOf('mgr_ob');
    memberToken = await tokenOf('mem_oa');

    const t1 = await request(app).post('/api/v1/tables').set(auth(managerAToken))
      .send({ store_id: storeA, area: '大厅', table_no: 'A01', seat_count: 4 });
    const t2 = await request(app).post('/api/v1/tables').set(auth(managerAToken))
      .send({ store_id: storeA, area: '大厅', table_no: 'A02', seat_count: 4 });
    const t3 = await request(app).post('/api/v1/tables').set(auth(managerAToken))
      .send({ store_id: storeA, area: '大厅', table_no: 'A03', seat_count: 4 });
    const tb = await request(app).post('/api/v1/tables').set(auth(managerBToken))
      .send({ store_id: storeB, area: '大厅', table_no: 'B01', seat_count: 4 });
    tableA1 = t1.body.data.id;
    tableA2 = t2.body.data.id;
    tableA3 = t3.body.data.id;
    tableB1 = tb.body.data.id;

    const cat = await request(app).post('/api/v1/menu/categories').set(auth(ownerToken))
      .send({ name: '热菜', sort_order: 1 });
    const main = await request(app).post('/api/v1/menu/items').set(auth(ownerToken))
      .send({ category_id: cat.body.data.id, code: 'GBJD6', name: '宫保鸡丁', unit: '份', price: 38, is_seasonal: false });
    const sold = await request(app).post('/api/v1/menu/items').set(auth(ownerToken))
      .send({ category_id: cat.body.data.id, code: 'QZLY6', name: '清蒸鲈鱼', unit: '份', price: 68, is_seasonal: false });
    const unlisted = await request(app).post('/api/v1/menu/items').set(auth(ownerToken))
      .send({ category_id: cat.body.data.id, code: 'WJSJ6', name: '未上架菜', unit: '份', price: 20, is_seasonal: false });
    itemMain = main.body.data.id;
    itemSold = sold.body.data.id;
    itemUnlisted = unlisted.body.data.id;

    const listed = await request(app).get(`/api/v1/menu/store-items?store_id=${storeA}`)
      .set(auth(managerAToken));
    const mainRow = listed.body.data.items.find((row) => row.item_id === itemMain);
    storeItemSold = listed.body.data.items.find((row) => row.item_id === itemSold).id;
    await request(app).patch(`/api/v1/menu/store-items/${mainRow.id}`).set(auth(managerAToken))
      .send({ listed: true });
    await request(app).patch(`/api/v1/menu/store-items/${storeItemSold}`).set(auth(managerAToken))
      .send({ listed: true });
    const soldOut = await request(app).post(`/api/v1/menu/store-items/${storeItemSold}/sold-out`).set(auth(managerAToken))
      .send({ sold_out: true, sold_out_reason: '今日进货未到' });
    expect(soldOut.status).toBe(200);
  });

  it('F-021 无 OPEN 班次开台 40915；WAITER 开台 40301', async () => {
    await seat(tableA1, cashierAToken);
    const noShift = await openOrder(tableA1, cashierAToken);
    expect(noShift.status).toBe(409);
    expect(noShift.body.code).toBe(40915);

    const openedShift = await request(app).post('/api/v1/shifts/open').set(auth(cashierAToken))
      .send({ opening_cash: 200 });
    expect(openedShift.status).toBe(200);
    await request(app).post('/api/v1/shifts/open').set(auth(managerBToken)).send({ opening_cash: 50 });

    const waiterDenied = await openOrder(tableA1, waiterAToken);
    expect(waiterDenied.status).toBe(403);
    expect(waiterDenied.body.code).toBe(40301);
  });

  it('F-021 开台成功、订单号、看板订单号、幂等与客户端不得指定单号', async () => {
    const key = idem('open-a1');
    const opened = await openOrder(tableA1, cashierAToken, key);
    expect(opened.status).toBe(200);
    expect(opened.body.data.status).toBe('OPEN');
    expect(opened.body.data.gross).toBe(0);
    expect(opened.body.data.order_no).toMatch(/^ORD-\d{8}-\d{4}$/);
    expect(opened.body.data.order_no.startsWith(`ORD-${storeLocalDate().replace(/-/g, '')}-`)).toBe(true);

    const table = await pool.query('SELECT status, current_order_id FROM dining_tables WHERE id = $1', [tableA1]);
    expect(table.rows[0].status).toBe('ORDERED');
    expect(Number(table.rows[0].current_order_id)).toBe(opened.body.data.id);

    const board = await request(app).get('/api/v1/tables/board').set(auth(cashierAToken));
    const row = board.body.data.items.find((item) => item.id === tableA1);
    expect(row.status).toBe('ORDERED');
    expect(row.order_no).toBe(opened.body.data.order_no);

    const replay = await openOrder(tableA1, cashierAToken, key);
    expect(replay.status).toBe(200);
    expect(replay.body.data.id).toBe(opened.body.data.id);

    const count = await pool.query('SELECT COUNT(*)::int AS n FROM orders WHERE table_id = $1', [tableA1]);
    expect(count.rows[0].n).toBe(1);

    await seat(tableA2, cashierAToken);
    const clientNo = await request(app).post('/api/v1/orders').set(auth(cashierAToken))
      .send({ table_id: tableA2, order_no: 'ORD-19990101-0001' });
    expect(clientNo.status).toBe(400);
    expect(clientNo.body.code).toBe(40001);

    const logs = await pool.query(
      `SELECT id FROM operation_log WHERE action = 'ORDER_OPEN' AND target_id = $1`,
      [String(opened.body.data.id)]
    );
    expect(logs.rows.length).toBe(1);
  });

  it('F-021 两台收银机同时对同一桌台开台只成功一笔', async () => {
    await seat(tableA3, cashierAToken);
    const [first, second] = await Promise.all([
      openOrder(tableA3, cashierAToken, idem('race-open-1')),
      openOrder(tableA3, cashierA2Token, idem('race-open-2'))
    ]);
    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([200, 409]);
    const loser = first.status === 409 ? first : second;
    expect([40913, 40914]).toContain(loser.body.code);
    const openCount = await pool.query(
      `SELECT COUNT(*)::int AS n FROM orders WHERE table_id = $1 AND status = 'OPEN'`,
      [tableA3]
    );
    expect(openCount.rows[0].n).toBe(1);
  });

  it('F-022/F-023 下单加菜、可见性、快照、备注、并发累加', async () => {
    const orderId = (await pool.query(
      `SELECT current_order_id FROM dining_tables WHERE id = $1`,
      [tableA1]
    )).rows[0].current_order_id;

    const sold = await request(app).post(`/api/v1/orders/${orderId}/lines`).set(auth(cashierAToken))
      .send({ item_id: itemSold, quantity: 1 });
    expect(sold.status).toBe(409);
    expect(sold.body.code).toBe(40917);

    const unlisted = await request(app).post(`/api/v1/orders/${orderId}/lines`).set(auth(cashierAToken))
      .send({ item_id: itemUnlisted, quantity: 1 });
    expect(unlisted.status).toBe(409);
    expect(unlisted.body.code).toBe(40916);

    const badQty = await request(app).post(`/api/v1/orders/${orderId}/lines`).set(auth(cashierAToken))
      .send({ item_id: itemMain, quantity: 0 });
    expect(badQty.status).toBe(400);
    expect(badQty.body.message).toBe('数量需在 1-99 之间');

    const longNote = await request(app).post(`/api/v1/orders/${orderId}/lines`).set(auth(cashierAToken))
      .send({ item_id: itemMain, quantity: 1, cooking_note: 'x'.repeat(101) });
    expect(longNote.status).toBe(400);
    expect(longNote.body.message).toBe('备注不能超过 100 字');

    const clientPrice = await request(app).post(`/api/v1/orders/${orderId}/lines`).set(auth(cashierAToken))
      .send({ item_id: itemMain, quantity: 1, unit_price: 1 });
    expect(clientPrice.status).toBe(400);

    const line = await request(app).post(`/api/v1/orders/${orderId}/lines`).set(auth(cashierAToken))
      .set('Idempotency-Key', idem('line-1'))
      .send({ item_id: itemMain, quantity: 2, cooking_note: '少油', avoid_note: '不要花生' });
    expect(line.status).toBe(200);
    expect(line.body.data.line_amount).toBe(76);
    expect(line.body.data.item_name_snapshot).toBe('宫保鸡丁');
    expect(line.body.data.cooking_note).toBe('少油');
    expect(line.body.data.avoid_note).toBe('不要花生');
    expect(line.body.data.kitchen_printed).toBe(false);

    await request(app).patch(`/api/v1/menu/items/${itemMain}`).set(auth(ownerToken))
      .send({ price: 48, name: '宫保鸡丁改名' });

    const [add1, add2] = await Promise.all([
      request(app).post(`/api/v1/orders/${orderId}/lines`).set(auth(cashierAToken))
        .set('Idempotency-Key', idem('add-1')).send({ item_id: itemMain, quantity: 1 }),
      request(app).post(`/api/v1/orders/${orderId}/lines`).set(auth(cashierA2Token))
        .set('Idempotency-Key', idem('add-2')).send({ item_id: itemMain, quantity: 1 })
    ]);
    expect(add1.status).toBe(200);
    expect(add2.status).toBe(200);

    const detail = await request(app).get(`/api/v1/orders/${orderId}`).set(auth(cashierAToken));
    expect(detail.body.data.lines.length).toBe(3);
    expect(detail.body.data.lines[0].unit_price).toBe(38);
    expect(detail.body.data.lines[0].item_name_snapshot).toBe('宫保鸡丁');
    const activeSum = detail.body.data.lines
      .filter((row) => row.status === 'ACTIVE')
      .reduce((sum, row) => sum + row.line_amount, 0);
    expect(detail.body.data.gross).toBe(activeSum);
    expect(detail.body.data.gross).toBe(76 + 48 + 48);
  });

  it('F-026 后厨单只打未打印行；加菜后只打新增；失败回滚可重打；打印不阻塞下单', async () => {
    const orderId = (await pool.query(
      `SELECT current_order_id FROM dining_tables WHERE id = $1`,
      [tableA1]
    )).rows[0].current_order_id;

    const printed = await request(app).post(`/api/v1/orders/${orderId}/print-kitchen`).set(auth(cashierAToken))
      .set('Idempotency-Key', idem('print-1'));
    expect(printed.status).toBe(200);
    const payload = printed.body.data.payload;
    expect(payload.table_no).toBe('A01');
    expect(payload.order_no).toMatch(/^ORD-/);
    expect(payload.lines.length).toBe(3);
    expect(payload.lines[0].cooking_note).toBe('少油');
    expect(payload.lines[0].avoid_note).toBe('不要花生');

    const again = await request(app).post(`/api/v1/orders/${orderId}/print-kitchen`).set(auth(cashierAToken));
    expect(again.status).toBe(400);
    expect(again.body.code).toBe(40001);
    expect(again.body.message).toBe('没有需要打印的菜品');

    const added = await request(app).post(`/api/v1/orders/${orderId}/lines`).set(auth(cashierAToken))
      .send({ item_id: itemMain, quantity: 1, cooking_note: '微辣' });
    expect(added.status).toBe(200);
    expect(added.body.data.kitchen_printed).toBe(false);

    setPrintFailForTest(true);
    const failed = await request(app).post(`/api/v1/orders/${orderId}/print-kitchen`).set(auth(cashierAToken));
    expect(failed.status).toBe(500);
    expect(failed.body.code).toBe(50006);
    const job = await pool.query(
      `SELECT status FROM print_jobs WHERE order_id = $1 ORDER BY id DESC LIMIT 1`,
      [orderId]
    );
    expect(job.rows[0].status).toBe('FAILED');
    const stillUnprinted = await pool.query(
      `SELECT kitchen_printed FROM order_lines WHERE id = $1`,
      [added.body.data.id]
    );
    expect(stillUnprinted.rows[0].kitchen_printed).toBe(false);

    const orderWhilePrintDown = await request(app).post(`/api/v1/orders/${orderId}/lines`).set(auth(cashierAToken))
      .send({ item_id: itemMain, quantity: 1 });
    expect(orderWhilePrintDown.status).toBe(200);

    setPrintFailForTest(false);
    const reprint = await request(app).post(`/api/v1/orders/${orderId}/print-kitchen`).set(auth(cashierAToken));
    expect(reprint.status).toBe(200);
    expect(reprint.body.data.payload.lines.length).toBe(2);
    const printedIds = reprint.body.data.payload.lines.map((row) => row.line_id);
    expect(printedIds).toEqual(expect.arrayContaining([added.body.data.id, orderWhilePrintDown.body.data.id]));
  });

  it('F-024 退菜金额、原因、并发不超退、整行 RETURNED', async () => {
    const orderId = (await pool.query(
      `SELECT current_order_id FROM dining_tables WHERE id = $1`,
      [tableA1]
    )).rows[0].current_order_id;
    const detail = await request(app).get(`/api/v1/orders/${orderId}`).set(auth(cashierAToken));
    const firstLine = detail.body.data.lines.find((row) => row.quantity === 2);
    const beforeGross = detail.body.data.gross;

    const zero = await request(app).post(`/api/v1/orders/${orderId}/lines/${firstLine.id}/return`)
      .set(auth(cashierAToken)).send({ returned_quantity: 0, returned_reason: '顾客改主意' });
    expect(zero.status).toBe(400);

    const noReason = await request(app).post(`/api/v1/orders/${orderId}/lines/${firstLine.id}/return`)
      .set(auth(cashierAToken)).send({ returned_quantity: 1 });
    expect(noReason.status).toBe(400);
    expect(noReason.body.message).toBe('请填写退菜原因');

    const [r1, r2] = await Promise.all([
      request(app).post(`/api/v1/orders/${orderId}/lines/${firstLine.id}/return`)
        .set(auth(cashierAToken)).set('Idempotency-Key', idem('ret-1'))
        .send({ returned_quantity: 1, returned_reason: '顾客改主意' }),
      request(app).post(`/api/v1/orders/${orderId}/lines/${firstLine.id}/return`)
        .set(auth(cashierA2Token)).set('Idempotency-Key', idem('ret-2'))
        .send({ returned_quantity: 1, returned_reason: '上错菜' })
    ]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);

    const lineDb = await pool.query(
      `SELECT returned_quantity, status, returned_reason, returned_by, returned_at
         FROM order_lines WHERE id = $1`,
      [firstLine.id]
    );
    expect(lineDb.rows[0].returned_quantity).toBe(2);
    expect(lineDb.rows[0].status).toBe('RETURNED');
    expect(lineDb.rows[0].returned_reason).toBeTruthy();
    expect(lineDb.rows[0].returned_by).toBeTruthy();
    expect(lineDb.rows[0].returned_at).toBeTruthy();

    const after = await request(app).get(`/api/v1/orders/${orderId}`).set(auth(cashierAToken));
    expect(after.body.data.gross).toBe(beforeGross - 76);
    const returned = after.body.data.lines.find((row) => row.id === firstLine.id);
    expect(returned.status).toBe('RETURNED');

    const over = await request(app).post(`/api/v1/orders/${orderId}/lines/${firstLine.id}/return`)
      .set(auth(cashierAToken)).send({ returned_quantity: 1, returned_reason: '再退' });
    expect(over.status).toBe(409);
    expect(over.body.code).toBe(40921);
  });

  it('F-025 列表筛选、倒序、详情金额、作废可查、WAITER 无金额、跨店 403', async () => {
    const orderId = (await pool.query(
      `SELECT current_order_id FROM dining_tables WHERE id = $1`,
      [tableA1]
    )).rows[0].current_order_id;

    const listed = await request(app).get('/api/v1/orders?page=1&pageSize=20&status=OPEN')
      .set(auth(cashierAToken));
    expect(listed.status).toBe(200);
    expect(listed.body.data.total).toBe(listed.body.data.items.length);
    const times = listed.body.data.items.map((row) => new Date(row.created_at).getTime());
    const sorted = [...times].sort((a, b) => b - a);
    expect(times).toEqual(sorted);

    const detail = await request(app).get(`/api/v1/orders/${orderId}`).set(auth(managerAToken));
    expect(detail.body.data.lines.some((row) => row.status === 'RETURNED')).toBe(true);
    expect(detail.body.data).toEqual(expect.objectContaining({
      gross: expect.any(Number),
      discount_type: 'NONE',
      discount: 0,
      rounding: 0,
      receivable: expect.any(Number),
      paid: 0,
      debt: 0
    }));
    expect(detail.body.data.lines[0].cooking_note !== undefined).toBe(true);

    await pool.query(`UPDATE orders SET status = 'VOIDED', void_reason = '测试作废' WHERE id = $1`, [
      (await pool.query(`SELECT current_order_id FROM dining_tables WHERE id = $1`, [tableA3])).rows[0].current_order_id
    ]);
    const voidedId = (await pool.query(`SELECT current_order_id FROM dining_tables WHERE id = $1`, [tableA3])).rows[0].current_order_id;
    const voided = await request(app).get(`/api/v1/orders/${voidedId}`).set(auth(cashierAToken));
    expect(voided.body.data.status).toBe('VOIDED');

    const waiterDetail = await request(app).get(`/api/v1/orders/${orderId}`).set(auth(waiterAToken));
    expect(waiterDetail.status).toBe(200);
    const moneyKeys = ['gross', 'gross_fen', 'discount', 'discount_fen', 'discount_type', 'rounding', 'rounding_fen',
      'receivable', 'receivable_fen', 'paid', 'paid_fen', 'debt', 'debt_fen'];
    for (const key of moneyKeys) {
      expect(Object.prototype.hasOwnProperty.call(waiterDetail.body.data, key)).toBe(false);
    }
    for (const line of waiterDetail.body.data.lines) {
      expect(Object.prototype.hasOwnProperty.call(line, 'unit_price')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(line, 'line_amount')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(line, 'unit_price_fen')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(line, 'line_amount_fen')).toBe(false);
    }

    await seat(tableB1, managerBToken);
    const orderB = await openOrder(tableB1, managerBToken);
    expect(orderB.status).toBe(200);
    const cross = await request(app).get(`/api/v1/orders/${orderB.body.data.id}`).set(auth(managerAToken));
    expect(cross.status).toBe(403);
    expect(cross.body.code).toBe(40301);

    const memberDenied = await request(app).get('/api/v1/orders?page=1&pageSize=10').set(auth(memberToken));
    expect(memberDenied.status).toBe(403);
  });

  it('F-027 未打印不可出品；打印后可标记；重复标记 200 不重复日志；WAITER 可标记', async () => {
    const orderA2 = await openOrder(tableA2, cashierAToken);
    const line = await request(app).post(`/api/v1/orders/${orderA2.body.data.id}/lines`).set(auth(cashierAToken))
      .send({ item_id: itemMain, quantity: 1 });
    const early = await request(app).post(`/api/v1/orders/${orderA2.body.data.id}/lines/${line.body.data.id}/served`)
      .set(auth(waiterAToken)).send({});
    expect(early.status).toBe(409);
    expect(early.body.code).toBe(40922);

    await request(app).post(`/api/v1/orders/${orderA2.body.data.id}/print-kitchen`).set(auth(cashierAToken));
    const served = await request(app).post(`/api/v1/orders/${orderA2.body.data.id}/lines/${line.body.data.id}/served`)
      .set(auth(waiterAToken)).send({});
    expect(served.status).toBe(200);
    expect(served.body.data.served).toBe(true);

    const detail = await request(app).get(`/api/v1/orders/${orderA2.body.data.id}`).set(auth(cashierAToken));
    expect(detail.body.data.lines[0].served).toBe(true);
    const gross = detail.body.data.gross;

    const again = await request(app).post(`/api/v1/orders/${orderA2.body.data.id}/lines/${line.body.data.id}/served`)
      .set(auth(cashierAToken)).send({});
    expect(again.status).toBe(200);
    const logs = await pool.query(
      `SELECT COUNT(*)::int AS n FROM operation_log WHERE action = 'ORDER_LINE_SERVED' AND target_id = $1`,
      [String(line.body.data.id)]
    );
    expect(logs.rows[0].n).toBe(1);
    const after = await request(app).get(`/api/v1/orders/${orderA2.body.data.id}`).set(auth(cashierAToken));
    expect(after.body.data.gross).toBe(gross);
  });

  it('已结账订单下单、加菜、退菜一律 40919', async () => {
    const orderId = (await pool.query(
      `SELECT current_order_id FROM dining_tables WHERE id = $1`,
      [tableA2]
    )).rows[0].current_order_id;
    const lineId = (await pool.query(
      `SELECT id FROM order_lines WHERE order_id = $1 LIMIT 1`,
      [orderId]
    )).rows[0].id;
    await pool.query(`UPDATE orders SET status = 'SETTLED', settled_at = NOW() WHERE id = $1`, [orderId]);

    const add = await request(app).post(`/api/v1/orders/${orderId}/lines`).set(auth(cashierAToken))
      .send({ item_id: itemMain, quantity: 1 });
    expect(add.status).toBe(409);
    expect(add.body.code).toBe(40919);

    const ret = await request(app).post(`/api/v1/orders/${orderId}/lines/${lineId}/return`)
      .set(auth(cashierAToken)).send({ returned_quantity: 1, returned_reason: '结账后退' });
    expect(ret.status).toBe(409);
    expect(ret.body.code).toBe(40919);
    expect(ret.body.message).toBe('订单已结账，退菜需走退单审批');
  });

  it('取消空单并关台：收银员/店长可操作，服务员和老板不可操作', async () => {
    const created = await request(app).post('/api/v1/tables').set(auth(managerAToken))
      .send({ store_id: storeA, area: '大厅', table_no: 'A09', seat_count: 4 });
    const tableId = created.body.data.id;
    await seat(tableId, cashierAToken);
    const opened = await openOrder(tableId, cashierAToken);
    expect(opened.status).toBe(200);
    const orderId = opened.body.data.id;

    const waiterDenied = await request(app).post(`/api/v1/orders/${orderId}/cancel`)
      .set(auth(waiterAToken)).send({});
    expect(waiterDenied.status).toBe(403);
    expect(waiterDenied.body.code).toBe(40301);

    const ownerDenied = await request(app).post(`/api/v1/orders/${orderId}/cancel`)
      .set(auth(ownerToken)).send({});
    expect(ownerDenied.status).toBe(403);
    expect(ownerDenied.body.code).toBe(40301);

    const memberDenied = await request(app).post(`/api/v1/orders/${orderId}/cancel`)
      .set(auth(memberToken)).send({});
    expect(memberDenied.status).toBe(403);
    expect(memberDenied.body.code).toBe(40301);

    const crossDenied = await request(app).post(`/api/v1/orders/${orderId}/cancel`)
      .set(auth(managerBToken)).send({});
    expect(crossDenied.status).toBe(403);
    expect(crossDenied.body.code).toBe(40301);

    const stillOpen = await pool.query('SELECT status FROM orders WHERE id = $1', [orderId]);
    expect(stillOpen.rows[0].status).toBe('OPEN');

    const key = idem('cancel-empty');
    const cancelled = await request(app).post(`/api/v1/orders/${orderId}/cancel`)
      .set(auth(cashierAToken))
      .set('Idempotency-Key', key)
      .send({});
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.status).toBe('VOIDED');
    expect(cancelled.body.data.void_reason).toBe('空单取消');

    const replay = await request(app).post(`/api/v1/orders/${orderId}/cancel`)
      .set(auth(cashierAToken))
      .set('Idempotency-Key', key)
      .send({});
    expect(replay.status).toBe(200);
    expect(replay.body.data.id).toBe(orderId);

    const table = await pool.query(
      'SELECT status, current_order_id FROM dining_tables WHERE id = $1',
      [tableId]
    );
    expect(table.rows[0].status).toBe('FREE');
    expect(table.rows[0].current_order_id).toBeNull();

    const logs = await pool.query(
      `SELECT COUNT(*)::int AS n FROM operation_log WHERE action = 'ORDER_CANCEL' AND target_id = $1`,
      [String(orderId)]
    );
    expect(logs.rows[0].n).toBe(1);

    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
    const report = await request(app)
      .get(`/api/v1/reports/daily?store_id=${storeA}&date_from=${today}&date_to=${today}`)
      .set(auth(ownerToken));
    expect(report.status).toBe(200);
    expect(Number(report.body.data.void_count)).toBe(0);
    const cancelledInReport = await pool.query(
      `SELECT status, settled_at FROM orders WHERE id = $1`,
      [orderId]
    );
    expect(cancelledInReport.rows[0].status).toBe('VOIDED');
    expect(cancelledInReport.rows[0].settled_at).toBeNull();

    const managerTable = await request(app).post('/api/v1/tables').set(auth(managerAToken))
      .send({ store_id: storeA, area: '大厅', table_no: 'A10', seat_count: 2 });
    await seat(managerTable.body.data.id, managerAToken);
    const managerOpen = await openOrder(managerTable.body.data.id, managerAToken);
    const managerCancel = await request(app).post(`/api/v1/orders/${managerOpen.body.data.id}/cancel`)
      .set(auth(managerAToken)).send({});
    expect(managerCancel.status).toBe(200);

    const linedTable = await request(app).post('/api/v1/tables').set(auth(managerAToken))
      .send({ store_id: storeA, area: '大厅', table_no: 'A11', seat_count: 2 });
    await seat(linedTable.body.data.id, cashierAToken);
    const linedOpen = await openOrder(linedTable.body.data.id, cashierAToken);
    const added = await request(app).post(`/api/v1/orders/${linedOpen.body.data.id}/lines`)
      .set(auth(cashierAToken)).send({ item_id: itemMain, quantity: 1 });
    expect(added.status).toBe(200);
    const linedCancel = await request(app).post(`/api/v1/orders/${linedOpen.body.data.id}/cancel`)
      .set(auth(cashierAToken)).send({});
    expect(linedCancel.status).toBe(409);
    expect(linedCancel.body.message).toMatch(/已有菜品|不可取消/);
  });
});
