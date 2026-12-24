const request = require('supertest');
const {
  createTestPool,
  resetDatabase,
  seedOwner,
  login
} = require('./helpers');
const { hashPassword } = require('../server/utils/password');
const { businessDateFor } = require('../server/utils/store-date');
const { assertOpenShift } = require('../server/services/shift-guard');

describe('WP-05 班次与交班', () => {
  let pool;
  let app;
  let ownerToken;
  let storeA;
  let storeB;
  let cashierAToken;
  let cashierA2Token;
  let managerAToken;
  let cashierBToken;
  let waiterAToken;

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

  async function insertSettledOrder(shiftId, storeId, userId, orderNo) {
    const order = await pool.query(
      `INSERT INTO orders (
         order_no, store_id, shift_id, status, guest_count,
         gross_fen, discount_fen, rounding_fen, receivable_fen, paid_fen, opened_by, settled_by, settled_at
       ) VALUES ($1, $2, $3, 'SETTLED', 1, 10000, 0, 0, 10000, 10000, $4, $4, NOW())
       RETURNING id`,
      [orderNo, storeId, shiftId, userId]
    );
    return order.rows[0].id;
  }

  it('准备门店与角色', async () => {
    const a = await request(app).post('/api/v1/stores').set(auth(ownerToken))
      .send({ code: 'SA05', name: '甲店', business_day_cutoff: '03:00' });
    const b = await request(app).post('/api/v1/stores').set(auth(ownerToken))
      .send({ code: 'SB05', name: '乙店', business_day_cutoff: '03:00' });
    storeA = a.body.data.id;
    storeB = b.body.data.id;
    const passwordHash = await hashPassword('Pass1234');
    await pool.query(
      `INSERT INTO users (username, password_hash, display_name, role, store_id, status) VALUES
        ('cash_sa', $1, '收银甲', 'CASHIER', $2, 'ACTIVE'),
        ('cash_sa2', $1, '收银甲二', 'CASHIER', $2, 'ACTIVE'),
        ('mgr_sa', $1, '店长甲', 'MANAGER', $2, 'ACTIVE'),
        ('cash_sb', $1, '收银乙', 'CASHIER', $3, 'ACTIVE'),
        ('cash_sb2', $1, '收银乙二', 'CASHIER', $3, 'ACTIVE'),
        ('wait_sa', $1, '服务员甲', 'WAITER', $2, 'ACTIVE'),
        ('member_owner', $1, '会员店东', 'MEMBER_OWNER', NULL, 'ACTIVE')`,
      [passwordHash, storeA, storeB]
    );
    cashierAToken = await tokenOf('cash_sa');
    cashierA2Token = await tokenOf('cash_sa2');
    managerAToken = await tokenOf('mgr_sa');
    cashierBToken = await tokenOf('cash_sb');
    waiterAToken = await tokenOf('wait_sa');
  });

  it('OWNER / MEMBER_OWNER / WAITER 开班交班返回 40301', async () => {
    const memberToken = await tokenOf('member_owner');
    for (const token of [ownerToken, memberToken, waiterAToken]) {
      const openDenied = await request(app).post('/api/v1/shifts/open').set(auth(token))
        .send({ opening_cash: 10 });
      expect(openDenied.status).toBe(403);
      expect(openDenied.body.code).toBe(40301);
    }
  });

  it('营业日按切分时刻计算，凌晨 2 点归属前一营业日', () => {
    const twoAm = new Date('2026-12-21T18:00:00.000Z'); // 上海 2026-12-22 02:00
    const fourAm = new Date('2026-12-21T20:00:00.000Z'); // 上海 2026-12-22 04:00
    expect(businessDateFor('03:00', twoAm)).toBe('2026-12-21');
    expect(businessDateFor('03:00', fourAm)).toBe('2026-12-22');
  });

  it('F-054 开班成功、写日志、备用金入账；OWNER/WAITER 403；重复开班 40941', async () => {
    const ownerDenied = await request(app).post('/api/v1/shifts/open').set(auth(ownerToken))
      .send({ opening_cash: 200 });
    expect(ownerDenied.status).toBe(403);
    expect(ownerDenied.body.code).toBe(40301);

    const waiterDenied = await request(app).post('/api/v1/shifts/open').set(auth(waiterAToken))
      .send({ opening_cash: 200 });
    expect(waiterDenied.status).toBe(403);

    const opened = await request(app).post('/api/v1/shifts/open').set(auth(cashierAToken))
      .set('Idempotency-Key', idem('open-1'))
      .send({ opening_cash: 200 });
    expect(opened.status).toBe(200);
    expect(opened.body.data.status).toBe('OPEN');
    expect(opened.body.data.opening_cash).toBe(200);
    expect(opened.body.data.shift_no).toMatch(/^SHF-\d{8}-\d{3}$/);
    expect(opened.body.data.business_date).toBe(businessDateFor('03:00'));
    expect(opened.body.data.shift_no.startsWith(`SHF-${opened.body.data.business_date.replace(/-/g, '')}-`)).toBe(true);
    expect(opened.body.data.opening_cash_fen).toBe(20000);

    const logs = await pool.query(
      `SELECT id FROM operation_log WHERE action = 'SHIFT_OPEN' AND target_id = $1`,
      [String(opened.body.data.id)]
    );
    expect(logs.rows.length).toBe(1);

    await expect(assertOpenShift(storeA, pool)).resolves.toMatchObject({ id: opened.body.data.id });

    const dup = await request(app).post('/api/v1/shifts/open').set(auth(managerAToken))
      .send({ opening_cash: 100 });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe(40941);
    expect(dup.body.message).toBe('本门店已有未交班的班次');

    const negative = await request(app).post('/api/v1/shifts/open').set(auth(cashierBToken))
      .send({ opening_cash: -1 });
    expect(negative.status).toBe(400);
    expect(negative.body.message).toBe('备用金不能为负');

    const clientDate = await request(app).post('/api/v1/shifts/open').set(auth(cashierBToken))
      .send({ opening_cash: 50, business_date: '2020-01-01' });
    expect(clientDate.status).toBe(400);
  });

  it('F-054 两个收银员同时开班只成功一个', async () => {
    const cashierB2Token = await tokenOf('cash_sb2');
    const [first, second] = await Promise.all([
      request(app).post('/api/v1/shifts/open').set(auth(cashierBToken))
        .set('Idempotency-Key', idem('race-b1')).send({ opening_cash: 80 }),
      request(app).post('/api/v1/shifts/open').set(auth(cashierB2Token))
        .set('Idempotency-Key', idem('race-b2')).send({ opening_cash: 90 })
    ]);
    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([200, 409]);
    const loser = first.status === 409 ? first : second;
    expect(loser.body.code).toBe(40941);
    const openCount = await pool.query(
      `SELECT COUNT(*)::int AS n FROM shifts WHERE store_id = $1 AND status = 'OPEN'`,
      [storeB]
    );
    expect(openCount.rows[0].n).toBe(1);
  });

  it('F-055 未结订单拦截；现金公式；差异说明；交班单汇总；关闭后不可再开台', async () => {
    const current = await request(app).get('/api/v1/shifts?status=OPEN&page=1&pageSize=5')
      .set(auth(cashierAToken));
    const shift = current.body.data.items[0];
    const cashierId = (await pool.query(`SELECT id FROM users WHERE username = 'cash_sa'`)).rows[0].id;

    const openOrder = await pool.query(
      `INSERT INTO orders (
         order_no, store_id, shift_id, status, guest_count,
         gross_fen, discount_fen, rounding_fen, receivable_fen, paid_fen, opened_by
       ) VALUES ('ORD-20261222-0501', $1, $2, 'OPEN', 1, 1000, 0, 0, 1000, 0, $3)
       RETURNING id`,
      [storeA, shift.id, cashierId]
    );
    const blocked = await request(app).post(`/api/v1/shifts/${shift.id}/close`).set(auth(cashierAToken))
      .send({ closing_cash: 200 });
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe(40942);

    await pool.query(`UPDATE orders SET status = 'SETTLED', paid_fen = 1000, settled_by = $2, settled_at = NOW() WHERE id = $1`, [
      openOrder.rows[0].id,
      cashierId
    ]);

    const orderCash = await insertSettledOrder(shift.id, storeA, cashierId, 'ORD-20261222-0502');
    const orderWx = await insertSettledOrder(shift.id, storeA, cashierId, 'ORD-20261222-0503');
    const orderAli = await insertSettledOrder(shift.id, storeA, cashierId, 'ORD-20261222-0504');
    await pool.query(
      `INSERT INTO payments (order_id, store_id, shift_id, method, amount_fen, tendered_fen, change_fen, status, created_by)
       VALUES ($1, $2, $3, 'CASH', 5000, 5000, 0, 'SUCCESS', $4)`,
      [orderCash, storeA, shift.id, cashierId]
    );
    await pool.query(
      `INSERT INTO payments (order_id, store_id, shift_id, method, amount_fen, status, created_by)
       VALUES ($1, $2, $3, 'WECHAT', 3000, 'SUCCESS', $4)`,
      [orderWx, storeA, shift.id, cashierId]
    );
    await pool.query(
      `INSERT INTO payments (order_id, store_id, shift_id, method, amount_fen, status, created_by)
       VALUES ($1, $2, $3, 'ALIPAY', 2000, 'SUCCESS', $4)`,
      [orderAli, storeA, shift.id, cashierId]
    );
    await pool.query(
      `INSERT INTO payments (order_id, store_id, shift_id, method, amount_fen, tendered_fen, change_fen, status, refunded_fen, created_by)
       VALUES ($1, $2, $3, 'CASH', 1000, 1000, 0, 'REFUNDED', 1000, $4)`,
      [orderCash, storeA, shift.id, cashierId]
    );

    // 应有 = 20000 + (5000+1000) - 1000 = 25000 分 = 250 元
    const missingReason = await request(app).post(`/api/v1/shifts/${shift.id}/close`).set(auth(cashierAToken))
      .send({ closing_cash: 260 });
    expect(missingReason.status).toBe(400);
    expect(missingReason.body.message).toBe('请填写现金差异说明');

    const stillOpen = await pool.query(`SELECT status FROM shifts WHERE id = $1`, [shift.id]);
    expect(stillOpen.rows[0].status).toBe('OPEN');

    const clientExpected = await request(app).post(`/api/v1/shifts/${shift.id}/close`).set(auth(cashierAToken))
      .send({ closing_cash: 250, expected_cash: 1 });
    expect(clientExpected.status).toBe(400);

    const closed = await request(app).post(`/api/v1/shifts/${shift.id}/close`).set(auth(cashierAToken))
      .set('Idempotency-Key', idem('close-1'))
      .send({ closing_cash: 250 });
    expect(closed.status).toBe(200);
    expect(closed.body.data.status).toBe('CLOSED');
    expect(closed.body.data.expected_cash).toBe(250);
    expect(closed.body.data.cash_diff).toBe(0);
    expect(closed.body.data.payment_summary.CASH.received).toBe(60);
    expect(closed.body.data.payment_summary.CASH.refund).toBe(10);
    expect(closed.body.data.payment_summary.WECHAT.received).toBe(30);
    expect(closed.body.data.payment_summary.ALIPAY.received).toBe(20);
    expect(closed.body.data.payment_summary.STORED.net).toBe(0);

    const detail = await request(app).get(`/api/v1/shifts/${shift.id}`).set(auth(ownerToken));
    expect(detail.status).toBe(200);
    expect(detail.body.data.payment_summary.CASH.net).toBe(50);
    expect(detail.body.data.payment_summary.WECHAT.net).toBe(30);
    expect(detail.body.data.payment_summary.ALIPAY.net).toBe(20);

    await expect(assertOpenShift(storeA, pool)).rejects.toMatchObject({ code: 40915 });

    const closeLogs = await pool.query(
      `SELECT id FROM operation_log WHERE action = 'SHIFT_CLOSE' AND target_id = $1`,
      [String(shift.id)]
    );
    expect(closeLogs.rows.length).toBe(1);
  });

  it('现金差异为正、为负、为零三种公式', async () => {
    async function openAndClose({ opening, cashIn, closing, reason }) {
      const opened = await request(app).post('/api/v1/shifts/open').set(auth(cashierAToken))
        .send({ opening_cash: opening });
      expect(opened.status).toBe(200);
      const cashierId = (await pool.query(`SELECT id FROM users WHERE username = 'cash_sa'`)).rows[0].id;
      if (cashIn > 0) {
        const orderId = await insertSettledOrder(
          opened.body.data.id,
          storeA,
          cashierId,
          `ORD-DIFF-${opened.body.data.id}`
        );
        await pool.query(
          `INSERT INTO payments (order_id, store_id, shift_id, method, amount_fen, tendered_fen, change_fen, status, created_by)
           VALUES ($1, $2, $3, 'CASH', $4, $4, 0, 'SUCCESS', $5)`,
          [orderId, storeA, opened.body.data.id, cashIn, cashierId]
        );
      }
      const body = { closing_cash: closing };
      if (reason) body.diff_reason = reason;
      const closed = await request(app).post(`/api/v1/shifts/${opened.body.data.id}/close`)
        .set(auth(cashierAToken)).send(body);
      return closed;
    }

    const positive = await openAndClose({ opening: 100, cashIn: 5000, closing: 160, reason: '长款' });
    expect(positive.status).toBe(200);
    expect(positive.body.data.expected_cash).toBe(150);
    expect(positive.body.data.cash_diff).toBe(10);

    const negative = await openAndClose({ opening: 100, cashIn: 5000, closing: 140, reason: '短款' });
    expect(negative.status).toBe(200);
    expect(negative.body.data.expected_cash).toBe(150);
    expect(negative.body.data.cash_diff).toBe(-10);
    expect(negative.body.data.cash_diff_fen).toBe(-1000);

    const negClose = await request(app).post('/api/v1/shifts/open').set(auth(cashierAToken))
      .send({ opening_cash: 10 });
    const badClose = await request(app).post(`/api/v1/shifts/${negClose.body.data.id}/close`)
      .set(auth(cashierAToken)).send({ closing_cash: -1 });
    expect(badClose.status).toBe(400);
    expect(badClose.body.message).toBe('实盘现金不能为负');
    await request(app).post(`/api/v1/shifts/${negClose.body.data.id}/close`)
      .set(auth(cashierAToken)).send({ closing_cash: 10 });

    const zero = await openAndClose({ opening: 100, cashIn: 5000, closing: 150 });
    expect(zero.status).toBe(200);
    expect(zero.body.data.expected_cash).toBe(150);
    expect(zero.body.data.cash_diff).toBe(0);
  });

  it('重复交班不产生两份记录；无幂等键对已关闭班次返回 40943', async () => {
    const opened = await request(app).post('/api/v1/shifts/open').set(auth(managerAToken))
      .send({ opening_cash: 10 });
    const key = idem('close-idem');
    const first = await request(app).post(`/api/v1/shifts/${opened.body.data.id}/close`)
      .set(auth(managerAToken)).set('Idempotency-Key', key)
      .send({ closing_cash: 10 });
    expect(first.status).toBe(200);

    const replay = await request(app).post(`/api/v1/shifts/${opened.body.data.id}/close`)
      .set(auth(managerAToken)).set('Idempotency-Key', key)
      .send({ closing_cash: 10 });
    expect(replay.status).toBe(200);
    expect(replay.body.data.id).toBe(first.body.data.id);
    expect(replay.body.data.closed_at).toBe(first.body.data.closed_at);

    const keyedAgain = await request(app).post(`/api/v1/shifts/${opened.body.data.id}/close`)
      .set(auth(managerAToken)).set('Idempotency-Key', idem('close-other'))
      .send({ closing_cash: 10 });
    expect(keyedAgain.status).toBe(200);
    expect(keyedAgain.body.data.status).toBe('CLOSED');

    const noKey = await request(app).post(`/api/v1/shifts/${opened.body.data.id}/close`)
      .set(auth(managerAToken)).send({ closing_cash: 10 });
    expect(noKey.status).toBe(409);
    expect(noKey.body.code).toBe(40943);

    const count = await pool.query(
      `SELECT COUNT(*)::int AS n FROM shifts WHERE id = $1 AND status = 'CLOSED'`,
      [opened.body.data.id]
    );
    expect(count.rows[0].n).toBe(1);
    const logs = await pool.query(
      `SELECT COUNT(*)::int AS n FROM operation_log WHERE action = 'SHIFT_CLOSE' AND target_id = $1`,
      [String(opened.body.data.id)]
    );
    expect(logs.rows[0].n).toBe(1);
  });

  it('跨门店交班 40301；无 OPEN 班次时校验函数返回 40915', async () => {
    const other = await request(app).get('/api/v1/shifts?status=OPEN&page=1&pageSize=5')
      .set(auth(cashierBToken));
    const shiftB = other.body.data.items[0];
    const cross = await request(app).post(`/api/v1/shifts/${shiftB.id}/close`).set(auth(cashierAToken))
      .send({ closing_cash: 80 });
    expect(cross.status).toBe(403);
    expect(cross.body.code).toBe(40301);

    await expect(assertOpenShift(storeA, pool)).rejects.toMatchObject({
      code: 40915,
      message: '本门店没有进行中的班次'
    });
  });

  let tcSeq = 0;
  async function tcSetup() {
    tcSeq += 1;
    let shiftId;
    const existing = await request(app).get('/api/v1/shifts?status=OPEN&page=1&pageSize=5')
      .set(auth(cashierAToken));
    const open = existing.body.data.items.find((r) => Number(r.store_id) === Number(storeA));
    if (open) {
      shiftId = open.id;
    } else {
      const opened = await request(app).post('/api/v1/shifts/open').set(auth(cashierAToken))
        .send({ opening_cash: 200 });
      expect(opened.status).toBe(200);
      shiftId = opened.body.data.id;
    }
    const cat = await request(app).post('/api/v1/menu/categories').set(auth(ownerToken))
      .send({ name: `TC班次菜${tcSeq}`, sort_order: 99 });
    const item = await request(app).post('/api/v1/menu/items').set(auth(ownerToken))
      .send({ category_id: cat.body.data.id, code: `TCS${tcSeq}`, name: '测试菜', unit: '份', price: 50, is_seasonal: false });
    const listed = await request(app).get(`/api/v1/menu/store-items?store_id=${storeA}`).set(auth(managerAToken));
    const row = listed.body.data.items.find((i) => i.item_id === item.body.data.id);
    await request(app).patch(`/api/v1/menu/store-items/${row.id}`).set(auth(managerAToken)).send({ listed: true });
    return { shiftId, itemId: item.body.data.id };
  }

  it('TC-F-054-01 F-054 开班成功后本门店可正常开台点餐结账', async () => {
    const { itemId } = await tcSetup();
    const table = await request(app).post('/api/v1/tables').set(auth(managerAToken))
      .send({ store_id: storeA, area: '大厅', table_no: `TC${tcSeq}`, seat_count: 4 });
    expect(table.status).toBe(200);
    await request(app).post(`/api/v1/tables/${table.body.data.id}/seat`).set(auth(waiterAToken))
      .send({ guest_count: 2 });
    const order = await request(app).post('/api/v1/orders').set(auth(cashierAToken))
      .set('Idempotency-Key', idem('tc-open'))
      .send({ table_id: table.body.data.id });
    expect(order.status).toBe(200);
    const line = await request(app).post(`/api/v1/orders/${order.body.data.id}/lines`).set(auth(cashierAToken))
      .send({ item_id: itemId, quantity: 1 });
    expect(line.status).toBe(200);
    await request(app).post(`/api/v1/orders/${order.body.data.id}/apply-discount`).set(auth(cashierAToken)).send({});
    const pay = await request(app).post(`/api/v1/orders/${order.body.data.id}/payments`).set(auth(cashierAToken))
      .send({ method: 'CASH', amount: 50, tendered: 50 });
    expect(pay.status).toBe(200);
    const settled = await request(app).post(`/api/v1/orders/${order.body.data.id}/settle`).set(auth(cashierAToken)).send({});
    expect(settled.status).toBe(200);
    expect(settled.body.data.status).toBe('SETTLED');
  });

  async function cleanCloseShift(shiftId) {
    const shift = await pool.query('SELECT opening_cash_fen FROM shifts WHERE id = $1', [shiftId]);
    const cash = await pool.query(
      `SELECT COALESCE(SUM(CASE WHEN status = 'SUCCESS' THEN amount_fen
                              WHEN status = 'REFUNDED' THEN -amount_fen ELSE 0 END), 0)::int AS net
         FROM payments WHERE shift_id = $1 AND method = 'CASH'`, [shiftId]
    );
    const closingCash = (Number(shift.rows[0].opening_cash_fen) + cash.rows[0].net) / 100;
    return request(app).post(`/api/v1/shifts/${shiftId}/close`).set(auth(cashierAToken))
      .send({ closing_cash: closingCash, diff_reason: 'TC核对' });
  }

  it('TC-F-055-01 F-055 交班后班次状态为 CLOSED，本班次无法再开台结账', async () => {
    const { shiftId } = await tcSetup();
    const closed = await cleanCloseShift(shiftId);
    expect(closed.status).toBe(200);
    expect(closed.body.data.status).toBe('CLOSED');
    await expect(assertOpenShift(storeA, pool)).rejects.toMatchObject({ code: 40915 });
    const table = await request(app).post('/api/v1/tables').set(auth(managerAToken))
      .send({ store_id: storeA, area: '大厅', table_no: `TCC${tcSeq}`, seat_count: 4 });
    await request(app).post(`/api/v1/tables/${table.body.data.id}/seat`).set(auth(waiterAToken))
      .send({ guest_count: 2 });
    const denied = await request(app).post('/api/v1/orders').set(auth(cashierAToken))
      .set('Idempotency-Key', idem('tc-noshift'))
      .send({ table_id: table.body.data.id });
    expect(denied.status).toBe(409);
    expect(denied.body.code).toBe(40915);
  });

  it('TC-F-055-06 F-055 交班结果可在交班单中查到各支付方式的明细汇总', async () => {
    const { shiftId } = await tcSetup();
    const cashierId = (await pool.query(`SELECT id FROM users WHERE username = 'cash_sa'`)).rows[0].id;
    const orderId = await insertSettledOrder(shiftId, storeA, cashierId, `ORD-TC-${Date.now()}`);
    await pool.query(
      `INSERT INTO payments (order_id, store_id, shift_id, method, amount_fen, tendered_fen, change_fen, status, created_by)
       VALUES ($1, $2, $3, 'CASH', 5000, 5000, 0, 'SUCCESS', $4)`,
      [orderId, storeA, shiftId, cashierId]
    );
    await pool.query(
      `INSERT INTO payments (order_id, store_id, shift_id, method, amount_fen, status, created_by)
       VALUES ($1, $2, $3, 'WECHAT', 3000, 'SUCCESS', $4)`,
      [orderId, storeA, shiftId, cashierId]
    );
    const closed = await cleanCloseShift(shiftId);
    expect(closed.status).toBe(200);
    const detail = await request(app).get(`/api/v1/shifts/${shiftId}`).set(auth(ownerToken));
    expect(detail.status).toBe(200);
    expect(detail.body.data.payment_summary.CASH.net).toBe(50);
    expect(detail.body.data.payment_summary.WECHAT.net).toBe(30);
  });

  describe('TC-F-054/F-055 P1/P2 1:1 拆分', () => {
    let tc2Seq = 0;
    async function freshShiftA(openingCash = 200) {
      tc2Seq += 1;
      const existing = await request(app).get('/api/v1/shifts?status=OPEN&page=1&pageSize=20')
        .set(auth(cashierAToken));
      const open = existing.body.data.items.find((r) => Number(r.store_id) === Number(storeA));
      if (open) {
        const closed = await cleanCloseShift(open.id);
        expect(closed.status).toBe(200);
      }
      const opened = await request(app).post('/api/v1/shifts/open').set(auth(cashierAToken))
        .set('Idempotency-Key', idem(`tc2-open-${tc2Seq}`))
        .send({ opening_cash: openingCash });
      expect(opened.status).toBe(200);
      return opened.body.data;
    }

    it('TC-F-054-02 F-054 同门店重复开班被拒绝且返回 40941', async () => {
      const shift = await freshShiftA(100);
      const dup = await request(app).post('/api/v1/shifts/open').set(auth(cashierA2Token))
        .send({ opening_cash: 150 });
      expect(dup.status).toBe(409);
      expect(dup.body.code).toBe(40941);
      const negative = await request(app).post('/api/v1/shifts/open').set(auth(cashierA2Token))
        .send({ opening_cash: -1 });
      expect(negative.status).toBe(400);
      expect(negative.body.message).toBe('备用金不能为负');
      const count = await pool.query(
        `SELECT COUNT(*)::int AS n FROM shifts WHERE store_id = $1 AND status = 'OPEN'`, [storeA]
      );
      expect(count.rows[0].n).toBe(1);
      expect(shift.status).toBe('OPEN');
    });

    it('TC-F-054-04 F-054 备用金记录在班次上并计入交班应有现金', async () => {
      const shift = await freshShiftA(123);
      expect(Number(shift.opening_cash_fen)).toBe(12300);
      const cashierId = (await pool.query(`SELECT id FROM users WHERE username = 'cash_sa'`)).rows[0].id;
      const orderId = await insertSettledOrder(shift.id, storeA, cashierId, `ORD-TC2-OPEN-${tc2Seq}`);
      await pool.query(
        `INSERT INTO payments (order_id, store_id, shift_id, method, amount_fen, tendered_fen, change_fen, status, created_by)
         VALUES ($1, $2, $3, 'CASH', 5000, 5000, 0, 'SUCCESS', $4)`,
        [orderId, storeA, shift.id, cashierId]
      );
      const closed = await cleanCloseShift(shift.id);
      expect(closed.status).toBe(200);
      expect(closed.body.data.opening_cash_fen).toBe(12300);
      expect(closed.body.data.expected_cash).toBe(173);
      expect(closed.body.data.cash_diff).toBe(0);
    });

    it('TC-F-054-05 F-054 班次归属的营业日按门店切分时刻计算，不是自然日', () => {
      const twoAm = new Date('2026-12-21T18:00:00.000Z');
      const fourAm = new Date('2026-12-21T20:00:00.000Z');
      expect(businessDateFor('03:00', twoAm)).toBe('2026-12-21');
      expect(businessDateFor('03:00', fourAm)).toBe('2026-12-22');
    });

    it('TC-F-054-06 F-054 开班操作产生操作日志', async () => {
      const shift = await freshShiftA(80);
      const logs = await pool.query(
        `SELECT id FROM operation_log WHERE action = 'SHIFT_OPEN' AND target_id = $1`,
        [String(shift.id)]
      );
      expect(logs.rows.length).toBe(1);
    });

    it('TC-F-055-02 F-055 应有现金等于备用金加本班次现金实收减现金退款', async () => {
      const shift = await freshShiftA(200);
      const cashierId = (await pool.query(`SELECT id FROM users WHERE username = 'cash_sa'`)).rows[0].id;
      const orderId = await insertSettledOrder(shift.id, storeA, cashierId, `ORD-TC2-FORM-${tc2Seq}`);
      await pool.query(
        `INSERT INTO payments (order_id, store_id, shift_id, method, amount_fen, tendered_fen, change_fen, status, created_by)
         VALUES ($1, $2, $3, 'CASH', 6000, 6000, 0, 'SUCCESS', $4)`,
        [orderId, storeA, shift.id, cashierId]
      );
      await pool.query(
        `INSERT INTO payments (order_id, store_id, shift_id, method, amount_fen, tendered_fen, change_fen, status, refunded_fen, created_by)
         VALUES ($1, $2, $3, 'CASH', 1000, 1000, 0, 'REFUNDED', 1000, $4)`,
        [orderId, storeA, shift.id, cashierId]
      );
      const closed = await request(app).post(`/api/v1/shifts/${shift.id}/close`)
        .set(auth(cashierAToken)).send({ closing_cash: 260, diff_reason: 'TC现金公式核对' });
      expect(closed.status).toBe(200);
      expect(closed.body.data.expected_cash).toBe(260);
      expect(closed.body.data.expected_cash_fen).toBe(26000);
      expect(closed.body.data.cash_diff).toBe(0);
      expect(closed.body.data.payment_summary.CASH.received).toBe(70);
      expect(closed.body.data.payment_summary.CASH.refund).toBe(10);
    });

    it('TC-F-055-03 F-055 实盘与应有不一致时差异被记录且必须填写说明', async () => {
      const shift = await freshShiftA(100);
      const noReason = await request(app).post(`/api/v1/shifts/${shift.id}/close`)
        .set(auth(cashierAToken)).send({ closing_cash: 110 });
      expect(noReason.status).toBe(400);
      expect(noReason.body.message).toBe('请填写现金差异说明');
      const closed = await request(app).post(`/api/v1/shifts/${shift.id}/close`)
        .set(auth(cashierAToken)).send({ closing_cash: 110, diff_reason: 'TC长款核对' });
      expect(closed.status).toBe(200);
      expect(closed.body.data.expected_cash).toBe(100);
      expect(closed.body.data.cash_diff).toBe(10);
      expect(closed.body.data.cash_diff_fen).toBe(1000);
      const row = await pool.query('SELECT diff_reason FROM shifts WHERE id = $1', [shift.id]);
      expect(row.rows[0].diff_reason).toBe('TC长款核对');
    });

    it('TC-F-055-05 F-055 重复交班不产生两份交班记录', async () => {
      const shift = await freshShiftA(50);
      const first = await request(app).post(`/api/v1/shifts/${shift.id}/close`)
        .set(auth(cashierAToken)).send({ closing_cash: 50 });
      expect(first.status).toBe(200);
      const again = await request(app).post(`/api/v1/shifts/${shift.id}/close`)
        .set(auth(cashierAToken)).send({ closing_cash: 50 });
      expect(again.status).toBe(409);
      expect(again.body.code).toBe(40943);
      const count = await pool.query(
        `SELECT COUNT(*)::int AS n FROM shifts WHERE id = $1 AND status = 'CLOSED'`, [shift.id]
      );
      expect(count.rows[0].n).toBe(1);
      const logs = await pool.query(
        `SELECT COUNT(*)::int AS n FROM operation_log WHERE action = 'SHIFT_CLOSE' AND target_id = $1`,
        [String(shift.id)]
      );
      expect(logs.rows[0].n).toBe(1);
    });

    it('TC-F-054-03 F-054 两个收银员同时开班只成功一个', async () => {
      const existing = await request(app).get('/api/v1/shifts?status=OPEN&page=1&pageSize=20')
        .set(auth(cashierAToken));
      const open = existing.body.data.items.find((r) => Number(r.store_id) === Number(storeA));
      if (open) {
        const closed = await cleanCloseShift(open.id);
        expect(closed.status).toBe(200);
      }
      const [first, second] = await Promise.all([
        request(app).post('/api/v1/shifts/open').set(auth(cashierAToken))
          .set('Idempotency-Key', idem('tc2-race-a')).send({ opening_cash: 100 }),
        request(app).post('/api/v1/shifts/open').set(auth(cashierA2Token))
          .set('Idempotency-Key', idem('tc2-race-b')).send({ opening_cash: 120 })
      ]);
      expect([first.status, second.status].sort()).toEqual([200, 409]);
      const loser = first.status === 409 ? first : second;
      expect(loser.body.code).toBe(40941);
      const count = await pool.query(
        `SELECT COUNT(*)::int AS n FROM shifts WHERE store_id = $1 AND status = 'OPEN'`, [storeA]
      );
      expect(count.rows[0].n).toBe(1);
    });

    it('TC-F-055-04 F-055 本班次仍有未结账订单时交班被拒绝', async () => {
      const shift = await freshShiftA(100);
      const cashierId = (await pool.query(`SELECT id FROM users WHERE username = 'cash_sa'`)).rows[0].id;
      await pool.query(
        `INSERT INTO orders (order_no, store_id, shift_id, status, guest_count,
            gross_fen, discount_fen, rounding_fen, receivable_fen, paid_fen, opened_by)
         VALUES ($1, $2, $3, 'OPEN', 1, 1000, 0, 0, 1000, 0, $4)`,
        [`ORD-TC2-UNSETTLED-${tc2Seq}`, storeA, shift.id, cashierId]
      );
      const blocked = await request(app).post(`/api/v1/shifts/${shift.id}/close`)
        .set(auth(cashierAToken)).send({ closing_cash: 100 });
      expect(blocked.status).toBe(409);
      expect(blocked.body.code).toBe(40942);
      const row = await pool.query('SELECT status FROM shifts WHERE id = $1', [shift.id]);
      expect(row.rows[0].status).toBe('OPEN');
      await pool.query(
        `UPDATE orders SET status = 'SETTLED', paid_fen = 1000, settled_by = $2, settled_at = NOW()
          WHERE order_no = $1`,
        [`ORD-TC2-UNSETTLED-${tc2Seq}`, cashierId]
      );
      const cleaned = await cleanCloseShift(shift.id);
      expect(cleaned.status).toBe(200);
    });
  });
});
