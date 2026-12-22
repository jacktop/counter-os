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
});
