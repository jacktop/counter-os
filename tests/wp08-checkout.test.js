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
const { chooseDiscount } = require('../server/services/discount');
const { computeRounding } = require('../server/services/rounding');
const channels = require('../server/services/payment-channels');
const { setPrintFailForTest } = require('../server/services/printer');
const { resetIdempotencyStore } = require('../server/middleware/idempotency');
const { withTransaction } = require('../server/db/pool');
const { appendStoredLedger } = require('../server/services/ledgers');

describe('WP-08 结账与支付', () => {
  let pool;
  let app;
  let ownerToken;
  let memberOwnerToken;
  let managerToken;
  let cashierToken;
  let cashier2Token;
  let waiterToken;
  let storeA;
  let item100;
  let item200;
  let item80;
  let item8860;
  let item8800;
  let item250;
  let item50;
  let tableSeq = 1;
  let level95;
  let level88;
  let level90;
  let levelNone;
  let member95;
  let member88;
  let member90;
  let memberNone;
  let memberStored;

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

  async function openReadyOrder(itemId, qty = 1) {
    const tableNo = `T${String(tableSeq).padStart(2, '0')}`;
    tableSeq += 1;
    const table = await request(app).post('/api/v1/tables').set(auth(managerToken))
      .send({ store_id: storeA, area: '大厅', table_no: tableNo, seat_count: 4 });
    await request(app).post(`/api/v1/tables/${table.body.data.id}/seat`).set(auth(cashierToken))
      .send({ guest_count: 2 });
    const opened = await request(app).post('/api/v1/orders').set(auth(cashierToken))
      .set('Idempotency-Key', idem('open'))
      .send({ table_id: table.body.data.id });
    expect(opened.status).toBe(200);
    const added = await request(app).post(`/api/v1/orders/${opened.body.data.id}/lines`).set(auth(cashierToken))
      .send({ item_id: itemId, quantity: qty });
    expect(added.status).toBe(200);
    return { orderId: opened.body.data.id, tableId: table.body.data.id };
  }

  async function bind(orderId, memberId) {
    const res = await request(app).post(`/api/v1/orders/${orderId}/bind-member`).set(auth(cashierToken))
      .send({ member_id: memberId });
    expect(res.status).toBe(200);
  }

  async function prepare(orderId) {
    return request(app).post(`/api/v1/orders/${orderId}/apply-discount`).set(auth(cashierToken)).send({});
  }

  it('准备门店、角色、菜品、等级与会员', async () => {
    const store = await request(app).post('/api/v1/stores').set(auth(ownerToken))
      .send({ code: 'CK08', name: '结账店', business_day_cutoff: '03:00' });
    storeA = store.body.data.id;
    const passwordHash = await hashPassword('Pass1234');
    await pool.query(
      `INSERT INTO users (username, password_hash, display_name, role, store_id, status) VALUES
        ('mo08', $1, '老板娘', 'MEMBER_OWNER', NULL, 'ACTIVE'),
        ('mgr08', $1, '店长', 'MANAGER', $2, 'ACTIVE'),
        ('cash08', $1, '收银', 'CASHIER', $2, 'ACTIVE'),
        ('cash08b', $1, '收银乙', 'CASHIER', $2, 'ACTIVE'),
        ('wait08', $1, '服务员', 'WAITER', $2, 'ACTIVE')`,
      [passwordHash, storeA]
    );
    memberOwnerToken = await tokenOf('mo08');
    managerToken = await tokenOf('mgr08');
    cashierToken = await tokenOf('cash08');
    cashier2Token = await tokenOf('cash08b');
    waiterToken = await tokenOf('wait08');
    await request(app).post('/api/v1/shifts/open').set(auth(cashierToken)).send({ opening_cash: 200 });

    const cat = await request(app).post('/api/v1/menu/categories').set(auth(ownerToken))
      .send({ name: '结账菜', sort_order: 1 });
    async function makeItem(code, name, price) {
      const created = await request(app).post('/api/v1/menu/items').set(auth(ownerToken))
        .send({ category_id: cat.body.data.id, code, name, unit: '份', price, is_seasonal: false });
      const listed = await request(app).get(`/api/v1/menu/store-items?store_id=${storeA}`).set(auth(managerToken));
      const row = listed.body.data.items.find((item) => item.item_id === created.body.data.id);
      await request(app).patch(`/api/v1/menu/store-items/${row.id}`).set(auth(managerToken)).send({ listed: true });
      return created.body.data.id;
    }
    item100 = await makeItem('P100', '百元菜', 100);
    item200 = await makeItem('P200', '两百菜', 200);
    item80 = await makeItem('P80', '八十菜', 80);
    item8860 = await makeItem('P886', '八八六', 88.6);
    item8800 = await makeItem('P880', '八八零', 88);
    item250 = await makeItem('P250', '两百五', 250);
    item50 = await makeItem('P50', '五十菜', 50);

    async function makeLevel(name, rate) {
      const res = await request(app).post('/api/v1/member-levels').set(auth(memberOwnerToken))
        .send({ name, discount_rate_bp: rate });
      expect(res.status).toBe(200);
      return res.body.data.id;
    }
    level95 = await makeLevel('银卡', 9500);
    level88 = await makeLevel('金卡', 8800);
    level90 = await makeLevel('九折卡', 9000);
    levelNone = await makeLevel('普通', 10000);

    async function makeMember(phone, levelId) {
      const res = await request(app).post('/api/v1/members').set(auth(memberOwnerToken))
        .send({ phone, name: phone.slice(-4), level_id: levelId });
      expect(res.status).toBe(200);
      return res.body.data.id;
    }
    member95 = await makeMember('13800008001', level95);
    member88 = await makeMember('13800008002', level88);
    member90 = await makeMember('13800008003', level90);
    memberNone = await makeMember('13800008004', levelNone);
    memberStored = await makeMember('13800008005', levelNone);
  });

  it('F-028 九条折扣算例：整数分、互斥、相等取会员、抹零不参与', () => {
    const rule100 = [{ id: 1, threshold_fen: 10000, reduce_fen: 1000, status: 'ACTIVE' }];
    const both = [
      { id: 1, threshold_fen: 10000, reduce_fen: 1000, status: 'ACTIVE' },
      { id: 2, threshold_fen: 20000, reduce_fen: 2500, status: 'ACTIVE' }
    ];

    const c1 = chooseDiscount({ grossFen: 10000, member: { discount_rate_bp: 9500 }, rules: rule100 });
    expect(c1).toMatchObject({ discount_type: 'FULL_REDUCTION', discount_fen: 1000, candidate_a_fen: 500, candidate_b_fen: 1000 });

    const c2 = chooseDiscount({ grossFen: 20000, member: { discount_rate_bp: 8800 }, rules: rule100 });
    expect(c2).toMatchObject({ discount_type: 'MEMBER', discount_fen: 2400 });

    const c3 = chooseDiscount({ grossFen: 10000, member: { discount_rate_bp: 9000 }, rules: rule100 });
    expect(c3).toMatchObject({ discount_type: 'MEMBER', discount_fen: 1000 });

    const c4 = chooseDiscount({ grossFen: 8000, member: { discount_rate_bp: 9500 }, rules: rule100 });
    expect(c4).toMatchObject({ discount_type: 'MEMBER', discount_fen: 400 });

    const c5 = chooseDiscount({ grossFen: 5000, member: null, rules: rule100 });
    expect(c5).toMatchObject({ discount_type: 'NONE', discount_fen: 0 });

    const c6 = chooseDiscount({ grossFen: 10000, member: { discount_rate_bp: 9500 }, rules: rule100 });
    expect(c6.discount_fen).toBe(c6.candidate_b_fen);
    expect(c6.discount_fen).not.toBe(c6.candidate_a_fen + c6.candidate_b_fen);

    const c7 = chooseDiscount({ grossFen: 25000, member: null, rules: both });
    expect(c7).toMatchObject({ discount_type: 'FULL_REDUCTION', discount_fen: 2500 });

    const c8 = chooseDiscount({ grossFen: 15550, member: { discount_rate_bp: 9500 }, rules: rule100 });
    expect(Number.isInteger(c8.discount_fen)).toBe(true);
    expect(c8.candidate_a_fen).toBe(777);
    expect(String(c8.discount_fen)).not.toMatch(/\./);

    const rounded = computeRounding(8860);
    expect(rounded.rounding_fen).toBe(60);
    expect(c4.discount_fen).toBe(400);
  });

  it('F-030 满减规则维护、门槛取最大、归档与日志', async () => {
    const cashierDenied = await request(app).post('/api/v1/discount-rules').set(auth(cashierToken))
      .send({ name: '满100减10', threshold: 100, reduce: 10 });
    expect(cashierDenied.status).toBe(403);

    const bad = await request(app).post('/api/v1/discount-rules').set(auth(ownerToken))
      .send({ name: '非法', threshold: 10, reduce: 10 });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toBe('减免金额必须小于门槛金额');

    const r1 = await request(app).post('/api/v1/discount-rules').set(auth(ownerToken))
      .set('Idempotency-Key', idem('rule1'))
      .send({ name: '满100减10', threshold: 100, reduce: 10 });
    const r2 = await request(app).post('/api/v1/discount-rules').set(auth(ownerToken))
      .send({ name: '满200减25', threshold: 200, reduce: 25 });
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);

    const { orderId } = await openReadyOrder(item250);
    const applied = await prepare(orderId);
    expect(applied.body.data.discount_type).toBe('FULL_REDUCTION');
    expect(applied.body.data.discount_fen).toBe(2500);

    const archived = await request(app).post(`/api/v1/discount-rules/${r2.body.data.id}/archive`)
      .set(auth(ownerToken)).send({});
    expect(archived.status).toBe(200);
    const { orderId: orderB } = await openReadyOrder(item250);
    const afterArchive = await prepare(orderB);
    expect(afterArchive.body.data.discount_fen).toBe(1000);

    const logs = await pool.query(`SELECT id FROM operation_log WHERE action IN ('DISCOUNT_RULE_CREATE','DISCOUNT_RULE_ARCHIVE')`);
    expect(logs.rows.length).toBeGreaterThanOrEqual(3);
  });

  it('F-028/F-029 结账落库折扣，抹零手动触发且不叠加', async () => {
    const a = await openReadyOrder(item100);
    await bind(a.orderId, member95);
    const applied = await prepare(a.orderId);
    expect(applied.body.data.discount_type).toBe('FULL_REDUCTION');
    expect(applied.body.data.discount_fen).toBe(1000);
    expect(applied.body.data.rounding_fen).toBe(0);
    expect(applied.body.data.receivable_fen).toBe(9000);

    const b = await openReadyOrder(item200);
    await bind(b.orderId, member88);
    const memberWin = await prepare(b.orderId);
    expect(memberWin.body.data.discount_type).toBe('MEMBER');
    expect(memberWin.body.data.discount_fen).toBe(2400);

    const c = await openReadyOrder(item100);
    await bind(c.orderId, member90);
    const tie = await prepare(c.orderId);
    expect(tie.body.data.discount_type).toBe('MEMBER');
    expect(tie.body.data.discount_fen).toBe(1000);

    const d = await openReadyOrder(item80);
    await bind(d.orderId, member95);
    const below = await prepare(d.orderId);
    expect(below.body.data.discount_fen).toBe(400);

    const e = await openReadyOrder(item50);
    const none = await prepare(e.orderId);
    expect(none.body.data.discount_type).toBe('NONE');
    expect(none.body.data.discount_fen).toBe(0);

    const f = await openReadyOrder(item8860);
    await prepare(f.orderId);
    const rounded = await request(app).post(`/api/v1/orders/${f.orderId}/rounding`).set(auth(cashierToken)).send({});
    expect(rounded.body.data.rounding_fen).toBe(60);
    expect(rounded.body.data.receivable_fen).toBe(8800);
    expect(rounded.body.data.discount_fen).toBe(0);
    const again = await request(app).post(`/api/v1/orders/${f.orderId}/rounding`).set(auth(cashierToken)).send({});
    expect(again.body.data.rounding_fen).toBe(60);
    expect(again.body.data.receivable_fen).toBe(8800);

    const g = await openReadyOrder(item8800);
    await prepare(g.orderId);
    const zeroRound = await request(app).post(`/api/v1/orders/${g.orderId}/rounding`).set(auth(cashierToken)).send({});
    expect(zeroRound.body.data.rounding_fen).toBe(0);
    expect(zeroRound.body.data.receivable_fen).toBe(8800);

    const waiterRound = await request(app).post(`/api/v1/orders/${g.orderId}/rounding`).set(auth(waiterToken)).send({});
    expect(waiterRound.status).toBe(403);

    const rules = await request(app).get('/api/v1/discount-rules?status=ACTIVE').set(auth(ownerToken));
    for (const rule of rules.body.data.items || []) {
      await request(app).post(`/api/v1/discount-rules/${rule.id}/archive`).set(auth(ownerToken)).send({});
    }
  });

  it('F-031/F-032 现金找零、扫码记账、超额与并发收款', async () => {
    const { orderId } = await openReadyOrder(item8800);
    await prepare(orderId);
    const cash = await request(app).post(`/api/v1/orders/${orderId}/payments`).set(auth(cashierToken))
      .set('Idempotency-Key', idem('cash1'))
      .send({ method: 'CASH', amount: 88, tendered: 100 });
    expect(cash.status).toBe(200);
    expect(cash.body.data.amount_fen).toBe(8800);
    expect(cash.body.data.change_fen).toBe(1200);

    const pays = await pool.query('SELECT COUNT(*)::int AS n FROM payments WHERE order_id = $1', [orderId]);
    expect(pays.rows[0].n).toBe(1);

    const shortOrder = await openReadyOrder(item50);
    await prepare(shortOrder.orderId);
    const short = await request(app).post(`/api/v1/orders/${shortOrder.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'CASH', amount: 1, tendered: 0.5 });
    expect(short.status).toBe(400);
    expect(short.body.message).toBe('实收金额不足');

    const over = await request(app).post(`/api/v1/orders/${orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'WECHAT', amount: 1 });
    expect(over.status).toBe(409);
    expect(over.body.code).toBe(40923);

    const wxOrder = await openReadyOrder(item50);
    await prepare(wxOrder.orderId);
    const wx = await request(app).post(`/api/v1/orders/${wxOrder.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'WECHAT', amount: 20, channel_ref: 'WX123' });
    const ali = await request(app).post(`/api/v1/orders/${wxOrder.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'ALIPAY', amount: 30 });
    expect(wx.status).toBe(200);
    expect(ali.status).toBe(200);
    expect(wx.body.data.method).toBe('WECHAT');
    expect(ali.body.data.channel_ref).toBeNull();

    const race = await openReadyOrder(item100);
    await prepare(race.orderId);
    const [p1, p2] = await Promise.all([
      request(app).post(`/api/v1/orders/${race.orderId}/payments`).set(auth(cashierToken))
        .send({ method: 'WECHAT', amount: 80 }),
      request(app).post(`/api/v1/orders/${race.orderId}/payments`).set(auth(cashier2Token))
        .send({ method: 'ALIPAY', amount: 80 })
    ]);
    const statuses = [p1.status, p2.status].sort();
    expect(statuses).toEqual([200, 409]);
    const paid = await pool.query('SELECT paid_fen, receivable_fen FROM orders WHERE id = $1', [race.orderId]);
    expect(Number(paid.rows[0].paid_fen)).toBeLessThanOrEqual(Number(paid.rows[0].receivable_fen));
    expect(Number(paid.rows[0].paid_fen)).toBe(8000);
  });

  it('F-033 储值条件扣减、不足无余额、未绑定、停用、并发只成功一笔', async () => {
    const operatorId = (await pool.query(`SELECT id FROM users WHERE username = 'mo08'`)).rows[0].id;
    await withTransaction(async (client) => {
      await appendStoredLedger({
        memberId: memberStored, direction: 'IN', refType: 'RECHARGE', amountFen: 10000, operatorId
      }, client);
    }, pool);

    const unbound = await openReadyOrder(item50);
    await prepare(unbound.orderId);
    const noMember = await request(app).post(`/api/v1/orders/${unbound.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'STORED', amount: 10 });
    expect(noMember.status).toBe(409);
    expect(noMember.body.code).toBe(40924);

    const storedOrder = await openReadyOrder(item50);
    await bind(storedOrder.orderId, memberStored);
    await prepare(storedOrder.orderId);
    const ok = await request(app).post(`/api/v1/orders/${storedOrder.orderId}/payments`).set(auth(cashierToken))
      .set('Idempotency-Key', idem('stored1'))
      .send({ method: 'STORED', amount: 20 });
    expect(ok.status).toBe(200);
    const bal = await pool.query('SELECT balance_fen FROM stored_balance WHERE member_id = $1', [memberStored]);
    expect(Number(bal.rows[0].balance_fen)).toBe(8000);
    const ledger = await pool.query(
      `SELECT direction, amount_fen, balance_after_fen FROM stored_ledger
        WHERE member_id = $1 AND direction = 'OUT' ORDER BY id DESC LIMIT 1`,
      [memberStored]
    );
    expect(ledger.rows[0].direction).toBe('OUT');
    expect(Number(ledger.rows[0].balance_after_fen)).toBe(8000);

    await pool.query('UPDATE stored_balance SET balance_fen = 1000 WHERE member_id = $1', [memberStored]);
    const insufficient = await request(app).post(`/api/v1/orders/${storedOrder.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'STORED', amount: 30 });
    expect(insufficient.status).toBe(409);
    expect(insufficient.body.code).toBe(40925);
    expect(insufficient.body.message).toBe('储值余额不足');
    expect(JSON.stringify(insufficient.body)).not.toMatch(/8000|80\.00|balance/);

    await request(app).patch(`/api/v1/members/${member95}`).set(auth(memberOwnerToken)).send({ status: 'DISABLED' });
    const disabledOrder = await openReadyOrder(item50);
    await pool.query('UPDATE orders SET member_id = $2 WHERE id = $1', [disabledOrder.orderId, member95]);
    await prepare(disabledOrder.orderId);
    const disabledPay = await request(app).post(`/api/v1/orders/${disabledOrder.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'STORED', amount: 10 });
    expect(disabledPay.status).toBe(409);
    expect(disabledPay.body.code).toBe(40926);
    await request(app).patch(`/api/v1/members/${member95}`).set(auth(memberOwnerToken)).send({ status: 'ACTIVE' });

    await pool.query('UPDATE stored_balance SET balance_fen = 10000 WHERE member_id = $1', [memberStored]);
    const raceA = await openReadyOrder(item80);
    const raceB = await openReadyOrder(item80);
    await bind(raceA.orderId, memberStored);
    await bind(raceB.orderId, memberStored);
    await prepare(raceA.orderId);
    await prepare(raceB.orderId);
    const [s1, s2] = await Promise.all([
      request(app).post(`/api/v1/orders/${raceA.orderId}/payments`).set(auth(cashierToken))
        .send({ method: 'STORED', amount: 80 }),
      request(app).post(`/api/v1/orders/${raceB.orderId}/payments`).set(auth(cashier2Token))
        .send({ method: 'STORED', amount: 80 })
    ]);
    expect([s1.status, s2.status].sort()).toEqual([200, 409]);
    const after = await pool.query('SELECT balance_fen FROM stored_balance WHERE member_id = $1', [memberStored]);
    expect(Number(after.rows[0].balance_fen)).toBe(2000);
    expect(Number(after.rows[0].balance_fen)).toBeGreaterThanOrEqual(0);

    const storedSrc = fs.readFileSync(path.join(ROOT, 'server/services/payment-channels/stored.js'), 'utf8');
    expect(storedSrc).toMatch(/UPDATE stored_balance[\s\S]*balance_fen = balance_fen -[\s\S]*balance_fen >=/);
    expect(storedSrc).not.toMatch(/SELECT[\s\S]*balance_fen[\s\S]*FROM stored_balance/);
  });

  it('F-034 组合支付两笔与三笔，详情列出支付，paid_fen 等于 SUCCESS 之和', async () => {
    const two = await openReadyOrder(item100);
    await prepare(two.orderId);
    await request(app).post(`/api/v1/orders/${two.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'CASH', amount: 40, tendered: 40 });
    await request(app).post(`/api/v1/orders/${two.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'WECHAT', amount: 60 });
    const listed = await request(app).get(`/api/v1/orders/${two.orderId}/payments`).set(auth(ownerToken));
    expect(listed.status).toBe(200);
    expect(listed.body.data.items).toHaveLength(2);
    const paid = await pool.query(
      `SELECT o.paid_fen, COALESCE(SUM(p.amount_fen),0)::bigint AS sum
         FROM orders o LEFT JOIN payments p ON p.order_id = o.id AND p.status = 'SUCCESS'
        WHERE o.id = $1 GROUP BY o.paid_fen`,
      [two.orderId]
    );
    expect(Number(paid.rows[0].paid_fen)).toBe(Number(paid.rows[0].sum));
    expect(Number(paid.rows[0].paid_fen)).toBe(10000);

    const operatorId = (await pool.query(`SELECT id FROM users WHERE username = 'mo08'`)).rows[0].id;
    await withTransaction(async (client) => {
      await appendStoredLedger({
        memberId: memberNone, direction: 'IN', refType: 'RECHARGE', amountFen: 5000, operatorId
      }, client);
    }, pool);
    const three = await openReadyOrder(item100);
    await bind(three.orderId, memberNone);
    await prepare(three.orderId);
    await request(app).post(`/api/v1/orders/${three.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'STORED', amount: 30 });
    await request(app).post(`/api/v1/orders/${three.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'CASH', amount: 20, tendered: 20 });
    await request(app).post(`/api/v1/orders/${three.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'ALIPAY', amount: 50 });
    const threePays = await request(app).get(`/api/v1/orders/${three.orderId}/payments`).set(auth(cashierToken));
    expect(threePays.body.data.items.map((row) => row.method).sort()).toEqual(['ALIPAY', 'CASH', 'STORED']);

    const detail = await request(app).get(`/api/v1/orders/${three.orderId}`).set(auth(cashierToken));
    expect(detail.body.data.payments.length).toBe(3);
  });

  it('F-035 结平关单、未结平 40927、并发结账一次、积分、打印失败仍 SETTLED', async () => {
    const unpaid = await openReadyOrder(item50);
    await prepare(unpaid.orderId);
    const early = await request(app).post(`/api/v1/orders/${unpaid.orderId}/settle`).set(auth(cashierToken)).send({});
    expect(early.status).toBe(409);
    expect(early.body.code).toBe(40927);
    expect(JSON.stringify(early.body)).toMatch(/50|5000/);

    const ready = await openReadyOrder(item100);
    await bind(ready.orderId, memberNone);
    await prepare(ready.orderId);
    await request(app).post(`/api/v1/orders/${ready.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'CASH', amount: 100, tendered: 100 });
    const settled = await request(app).post(`/api/v1/orders/${ready.orderId}/settle`).set(auth(cashierToken))
      .set('Idempotency-Key', idem('settle1'))
      .send({});
    expect(settled.status).toBe(200);
    expect(settled.body.data.status).toBe('SETTLED');
    expect(settled.body.data.warning_code).toBe(40928);
    expect(settled.body.data.warning).toBe('有菜品尚未下发后厨');
    const table = await pool.query('SELECT status, current_order_id FROM dining_tables WHERE id = $1', [ready.tableId]);
    expect(table.rows[0].status).toBe('FREE');
    expect(table.rows[0].current_order_id).toBeNull();

    const addAfter = await request(app).post(`/api/v1/orders/${ready.orderId}/lines`).set(auth(cashierToken))
      .send({ item_id: item50, quantity: 1 });
    expect(addAfter.status).toBe(409);
    expect(addAfter.body.code).toBe(40919);

    const points = await pool.query(
      `SELECT points FROM point_ledger WHERE member_id = $1 AND ref_type = 'ORDER' AND ref_id = $2`,
      [memberNone, ready.orderId]
    );
    expect(Number(points.rows[0].points)).toBe(100);

    const receipt = await pool.query(
      `SELECT COUNT(*)::int AS n FROM print_jobs WHERE order_id = $1 AND job_type = 'RECEIPT'`,
      [ready.orderId]
    );
    expect(receipt.rows[0].n).toBe(1);
    const logs = await pool.query(
      `SELECT COUNT(*)::int AS n FROM operation_log WHERE action = 'ORDER_SETTLE' AND target_id = $1`,
      [String(ready.orderId)]
    );
    expect(logs.rows[0].n).toBe(1);

    const race = await openReadyOrder(item50);
    await prepare(race.orderId);
    await request(app).post(`/api/v1/orders/${race.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'WECHAT', amount: 50 });
    const [c1, c2] = await Promise.all([
      request(app).post(`/api/v1/orders/${race.orderId}/settle`).set(auth(cashierToken)).send({}),
      request(app).post(`/api/v1/orders/${race.orderId}/settle`).set(auth(cashier2Token)).send({})
    ]);
    expect([c1.status, c2.status].filter((s) => s === 200).length).toBe(1);
    const receipts = await pool.query(
      `SELECT COUNT(*)::int AS n FROM print_jobs WHERE order_id = $1 AND job_type = 'RECEIPT'`,
      [race.orderId]
    );
    expect(receipts.rows[0].n).toBe(1);

    const failPrint = await openReadyOrder(item50);
    await prepare(failPrint.orderId);
    await request(app).post(`/api/v1/orders/${failPrint.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'CASH', amount: 50, tendered: 50 });
    setPrintFailForTest(true);
    const printed = await request(app).post(`/api/v1/orders/${failPrint.orderId}/settle`).set(auth(cashierToken)).send({});
    expect(printed.status).toBe(200);
    const still = await pool.query('SELECT status FROM orders WHERE id = $1', [failPrint.orderId]);
    expect(still.rows[0].status).toBe('SETTLED');
    const job = await pool.query(
      `SELECT status FROM print_jobs WHERE order_id = $1 AND job_type = 'RECEIPT'`,
      [failPrint.orderId]
    );
    expect(job.rows[0].status).toBe('FAILED');
  });

  it('F-036 五渠道注册、结账流程无渠道分支、无外部调用、缺实现启动失败', async () => {
    expect(channels.listRegistered().sort()).toEqual(['ALIPAY', 'CASH', 'DEBT', 'STORED', 'WECHAT']);
    expect(() => channels.assertRegistryComplete()).not.toThrow();

    const checkoutSrc = fs.readFileSync(path.join(ROOT, 'server/services/checkout.js'), 'utf8');
    const paymentsSrc = fs.readFileSync(path.join(ROOT, 'server/services/payments.js'), 'utf8');
    for (const src of [checkoutSrc, paymentsSrc]) {
      expect(src).not.toMatch(/\bCASH\b|\bWECHAT\b|\bALIPAY\b|\bSTORED\b|\bDEBT\b/);
    }

    const channelDir = path.join(ROOT, 'server/services/payment-channels');
    for (const file of fs.readdirSync(channelDir)) {
      const text = fs.readFileSync(path.join(channelDir, file), 'utf8');
      expect(text).not.toMatch(/https?:\/\/|api\.mch\.weixin|alipay\.com|axios|fetch\(/);
    }

    const original = channels.getChannel('WECHAT');
    channels.registerChannel('WECHAT', {
      method: 'WECHAT',
      async charge(ctx) {
        return original.charge(ctx);
      }
    });
    const mockOrder = await openReadyOrder(item50);
    await prepare(mockOrder.orderId);
    const paid = await request(app).post(`/api/v1/orders/${mockOrder.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'WECHAT', amount: 50 });
    expect(paid.status).toBe(200);
    channels.registerChannel('WECHAT', original);

    channels.unregisterChannel('DEBT');
    expect(() => channels.assertRegistryComplete()).toThrow(/支付渠道未就绪/);
    channels.registerChannel('DEBT', require('../server/services/payment-channels/debt'));
    channels.assertRegistryComplete();
  });

  it('F-037 支付/储值/结账幂等，不同体重 40006，无 key 不去重，回滚后可重提', async () => {
    const order = await openReadyOrder(item100);
    await prepare(order.orderId);
    const key = idem('pay-same');
    const first = await request(app).post(`/api/v1/orders/${order.orderId}/payments`).set(auth(cashierToken))
      .set('Idempotency-Key', key)
      .send({ method: 'WECHAT', amount: 40 });
    const second = await request(app).post(`/api/v1/orders/${order.orderId}/payments`).set(auth(cashierToken))
      .set('Idempotency-Key', key)
      .send({ method: 'WECHAT', amount: 40 });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body.data.id).toBe(first.body.data.id);
    const count = await pool.query('SELECT COUNT(*)::int AS n FROM payments WHERE order_id = $1', [order.orderId]);
    expect(count.rows[0].n).toBe(1);

    const conflict = await request(app).post(`/api/v1/orders/${order.orderId}/payments`).set(auth(cashierToken))
      .set('Idempotency-Key', key)
      .send({ method: 'WECHAT', amount: 41 });
    expect(conflict.status).toBe(400);
    expect(conflict.body.code).toBe(40006);

    const noKeyOrder = await openReadyOrder(item100);
    await prepare(noKeyOrder.orderId);
    await request(app).post(`/api/v1/orders/${noKeyOrder.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'WECHAT', amount: 10 });
    await request(app).post(`/api/v1/orders/${noKeyOrder.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'WECHAT', amount: 10 });
    const noKeyCount = await pool.query('SELECT COUNT(*)::int AS n FROM payments WHERE order_id = $1', [noKeyOrder.orderId]);
    expect(noKeyCount.rows[0].n).toBe(2);

    const operatorId = (await pool.query(`SELECT id FROM users WHERE username = 'mo08'`)).rows[0].id;
    await pool.query('UPDATE stored_balance SET balance_fen = 0 WHERE member_id = $1', [memberStored]);
    await withTransaction(async (client) => {
      await appendStoredLedger({
        memberId: memberStored, direction: 'IN', refType: 'ADJUST', amountFen: 5000, operatorId
      }, client);
    }, pool);
    const storedOrder = await openReadyOrder(item50);
    await bind(storedOrder.orderId, memberStored);
    await prepare(storedOrder.orderId);
    const storedKey = idem('stored-same');
    const s1 = await request(app).post(`/api/v1/orders/${storedOrder.orderId}/payments`).set(auth(cashierToken))
      .set('Idempotency-Key', storedKey)
      .send({ method: 'STORED', amount: 20 });
    const s2 = await request(app).post(`/api/v1/orders/${storedOrder.orderId}/payments`).set(auth(cashierToken))
      .set('Idempotency-Key', storedKey)
      .send({ method: 'STORED', amount: 20 });
    expect(s1.body.data.id).toBe(s2.body.data.id);
    const storedBal = await pool.query('SELECT balance_fen FROM stored_balance WHERE member_id = $1', [memberStored]);
    expect(Number(storedBal.rows[0].balance_fen)).toBe(3000);

    const settleOrder = await openReadyOrder(item50);
    await prepare(settleOrder.orderId);
    await request(app).post(`/api/v1/orders/${settleOrder.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'CASH', amount: 50, tendered: 50 });
    const settleKey = idem('settle-same');
    const st1 = await request(app).post(`/api/v1/orders/${settleOrder.orderId}/settle`).set(auth(cashierToken))
      .set('Idempotency-Key', settleKey).send({});
    const st2 = await request(app).post(`/api/v1/orders/${settleOrder.orderId}/settle`).set(auth(cashierToken))
      .set('Idempotency-Key', settleKey).send({});
    expect(st1.status).toBe(200);
    expect(st2.status).toBe(200);
    expect(st2.body.data.status).toBe('SETTLED');
    const receiptCount = await pool.query(
      `SELECT COUNT(*)::int AS n FROM print_jobs WHERE order_id = $1 AND job_type = 'RECEIPT'`,
      [settleOrder.orderId]
    );
    expect(receiptCount.rows[0].n).toBe(1);

    const rollbackOrder = await openReadyOrder(item50);
    await prepare(rollbackOrder.orderId);
    const retryKey = idem('retry-after-rollback');
    const failed = await request(app).post(`/api/v1/orders/${rollbackOrder.orderId}/payments`).set(auth(cashierToken))
      .set('Idempotency-Key', retryKey)
      .send({ method: 'WECHAT', amount: 80 });
    expect(failed.status).toBe(409);
    const retried = await request(app).post(`/api/v1/orders/${rollbackOrder.orderId}/payments`).set(auth(cashierToken))
      .set('Idempotency-Key', retryKey)
      .send({ method: 'WECHAT', amount: 80 });
    expect(retried.status).toBe(409);
    const okRetry = await request(app).post(`/api/v1/orders/${rollbackOrder.orderId}/payments`).set(auth(cashierToken))
      .set('Idempotency-Key', retryKey)
      .send({ method: 'WECHAT', amount: 50 });
    expect(okRetry.status).toBe(200);
  });

  it('规则变更不影响已结账 discount_fen，WAITER 不可支付结账', async () => {
    const settled = await openReadyOrder(item100);
    await prepare(settled.orderId);
    const due = await pool.query('SELECT receivable_fen FROM orders WHERE id = $1', [settled.orderId]);
    const dueYuan = Number(due.rows[0].receivable_fen) / 100;
    await request(app).post(`/api/v1/orders/${settled.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'CASH', amount: dueYuan, tendered: dueYuan });
    const closed = await request(app).post(`/api/v1/orders/${settled.orderId}/settle`).set(auth(cashierToken)).send({});
    expect(closed.status).toBe(200);
    const before = await pool.query('SELECT discount_fen, status FROM orders WHERE id = $1', [settled.orderId]);
    expect(before.rows[0].status).toBe('SETTLED');
    await request(app).post('/api/v1/discount-rules').set(auth(ownerToken))
      .send({ name: '满50减5', threshold: 50, reduce: 5 });
    const after = await pool.query('SELECT discount_fen FROM orders WHERE id = $1', [settled.orderId]);
    expect(Number(after.rows[0].discount_fen)).toBe(Number(before.rows[0].discount_fen));

    const waiterPay = await request(app).post(`/api/v1/orders/${settled.orderId}/payments`).set(auth(waiterToken))
      .send({ method: 'CASH', amount: 1, tendered: 1 });
    expect(waiterPay.status).toBe(403);
    const waiterSettle = await request(app).post(`/api/v1/orders/${settled.orderId}/settle`).set(auth(waiterToken)).send({});
    expect(waiterSettle.status).toBe(403);
  });

  it('无明细订单不可结账，空单不进入营业报表', async () => {
    const tableNo = `T${String(tableSeq).padStart(2, '0')}`;
    tableSeq += 1;
    const table = await request(app).post('/api/v1/tables').set(auth(managerToken))
      .send({ store_id: storeA, area: '大厅', table_no: tableNo, seat_count: 4 });
    await request(app).post(`/api/v1/tables/${table.body.data.id}/seat`).set(auth(cashierToken))
      .send({ guest_count: 2 });
    const opened = await request(app).post('/api/v1/orders').set(auth(cashierToken))
      .set('Idempotency-Key', idem('empty-open'))
      .send({ table_id: table.body.data.id });
    expect(opened.status).toBe(200);
    expect(opened.body.data.receivable_fen).toBe(0);

    const emptySettle = await request(app).post(`/api/v1/orders/${opened.body.data.id}/settle`)
      .set(auth(cashierToken))
      .set('Idempotency-Key', idem('empty-settle'))
      .send({});
    expect(emptySettle.status).toBe(409);
    expect(emptySettle.body.message).toMatch(/没有菜品|不可结账/);

    const still = await pool.query('SELECT status FROM orders WHERE id = $1', [opened.body.data.id]);
    expect(still.rows[0].status).toBe('OPEN');
    const tableAfter = await pool.query(
      'SELECT status, current_order_id FROM dining_tables WHERE id = $1',
      [table.body.data.id]
    );
    expect(tableAfter.rows[0].status).toBe('ORDERED');
    expect(Number(tableAfter.rows[0].current_order_id)).toBe(opened.body.data.id);

    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
    const report = await request(app)
      .get(`/api/v1/reports/daily?store_id=${storeA}&date_from=${today}&date_to=${today}`)
      .set(auth(ownerToken));
    expect(report.status).toBe(200);
    const emptyCounted = await pool.query(
      `SELECT COUNT(*)::int AS n FROM orders WHERE id = $1 AND status = 'SETTLED'`,
      [opened.body.data.id]
    );
    expect(emptyCounted.rows[0].n).toBe(0);
    expect(Number(report.body.data.order_count)).toBeGreaterThan(0);
    const settledEmpty = await pool.query(
      `SELECT COUNT(*)::int AS n FROM orders
        WHERE store_id = $1 AND status = 'SETTLED' AND receivable_fen = 0
          AND NOT EXISTS (SELECT 1 FROM order_lines WHERE order_id = orders.id)`,
      [storeA]
    );
    expect(settledEmpty.rows[0].n).toBe(0);
  });

  it('结账页在尚欠为 0 时禁用收款，无明细时禁用结账', () => {
    const checkout = fs.readFileSync(path.join(ROOT, 'web/src/views/CheckoutView.vue'), 'utf8');
    const pos = fs.readFileSync(path.join(ROOT, 'web/src/views/OrderPosView.vue'), 'utf8');
    expect(checkout).toMatch(/:disabled="offline \|\| owed <= 0"/);
    expect(checkout).toMatch(/if \(owed\.value <= 0\)/);
    expect(checkout).toMatch(/hasLines/);
    expect(checkout).toMatch(/:disabled="owed > 0 \|\| offline \|\| !hasLines"/);
    expect(pos).toMatch(/:disabled="offline \|\| !hasLines"/);
  });

  describe('TC-F-028~F-037 P0 1:1 拆分', () => {
    beforeEach(async () => {
      const rules = await request(app).get('/api/v1/discount-rules?status=ACTIVE').set(auth(ownerToken));
      for (const rule of rules.body.data.items || []) {
        await request(app).post(`/api/v1/discount-rules/${rule.id}/archive`).set(auth(ownerToken)).send({});
      }
    });

  it('TC-F-028-02 F-028 原价 200 元、会员 88 折、满 100 减 10 时：采纳会员折扣，discount_fen 为 2400', () => {
    const rules = [{ id: 1, threshold_fen: 10000, reduce_fen: 1000, status: 'ACTIVE' }];
    const c = chooseDiscount({ grossFen: 20000, member: { discount_rate_bp: 8800 }, rules });
    expect(c).toMatchObject({ discount_type: 'MEMBER', discount_fen: 2400, candidate_a_fen: 2400, candidate_b_fen: 1000 });
  });

  it('TC-F-028-03 F-028 原价 100 元、会员 9 折、满 100 减 10 时：两者减免均为 10 元，采纳会员折扣', () => {
    const rules = [{ id: 1, threshold_fen: 10000, reduce_fen: 1000, status: 'ACTIVE' }];
    const c = chooseDiscount({ grossFen: 10000, member: { discount_rate_bp: 9000 }, rules });
    expect(c).toMatchObject({ discount_type: 'MEMBER', discount_fen: 1000, candidate_a_fen: 1000, candidate_b_fen: 1000 });
  });

  it('TC-F-028-04 F-028 原价 80 元、会员 95 折、满 100 减 10 时：满减未达门槛，discount_fen 为 400', () => {
    const rules = [{ id: 1, threshold_fen: 10000, reduce_fen: 1000, status: 'ACTIVE' }];
    const c = chooseDiscount({ grossFen: 8000, member: { discount_rate_bp: 9500 }, rules });
    expect(c).toMatchObject({ discount_type: 'MEMBER', discount_fen: 400, candidate_b_fen: null });
  });

  it('TC-F-028-05 F-028 未绑定会员且未达满减门槛时，discount_type 为 NONE 且 discount_fen 为 0', () => {
    const rules = [{ id: 1, threshold_fen: 10000, reduce_fen: 1000, status: 'ACTIVE' }];
    expect(chooseDiscount({ grossFen: 5000, member: null, rules })).toMatchObject({ discount_type: 'NONE', discount_fen: 0 });
  });

  it('TC-F-028-06 F-028 会员折扣与满减从不同时生效，discount_fen 恒等于被选中那一项的减免额', () => {
    const rules = [{ id: 1, threshold_fen: 10000, reduce_fen: 1000, status: 'ACTIVE' }];
    const c = chooseDiscount({ grossFen: 10000, member: { discount_rate_bp: 9500 }, rules });
    expect(c.discount_fen).toBe(c.candidate_b_fen);
    expect(c.discount_fen).not.toBe(c.candidate_a_fen + c.candidate_b_fen);
  });

  it('TC-F-028-07 F-028 订单上记录了 discount_type，事后可判读当时采纳了哪一项', async () => {
    const o = await openReadyOrder(item200);
    await bind(o.orderId, member88);
    const res = await prepare(o.orderId);
    expect(res.body.data.discount_type).toBe('MEMBER');
    const row = await pool.query('SELECT discount_type FROM orders WHERE id = $1', [o.orderId]);
    expect(row.rows[0].discount_type).toBe('MEMBER');
  });

  it('TC-F-028-08 F-028 全部计算使用整数分，任意输入下结果不出现小数', () => {
    const rules = [{ id: 1, threshold_fen: 10000, reduce_fen: 1000, status: 'ACTIVE' }];
    for (const gross of [15550, 8860, 3333, 9999, 12345]) {
      const c = chooseDiscount({ grossFen: gross, member: { discount_rate_bp: 9500 }, rules });
      expect(Number.isInteger(c.discount_fen)).toBe(true);
      expect(Number.isInteger(c.candidate_a_fen)).toBe(true);
      expect(String(c.discount_fen)).not.toMatch(/\./);
    }
  });

  it('TC-F-028-09 F-028 抹零不参与本项择优，discount_fen 不含抹零金额', () => {
    const rules = [{ id: 1, threshold_fen: 10000, reduce_fen: 1000, status: 'ACTIVE' }];
    const c = chooseDiscount({ grossFen: 8860, member: { discount_rate_bp: 9500 }, rules });
    const rounded = computeRounding(8860);
    expect(rounded.rounding_fen).toBe(60);
    expect(c.discount_fen).toBe(443);
    expect(c.discount_fen).not.toBe(443 + 60);
  });

  it('TC-F-031-02 F-031 实收小于应收时支付被拒绝', async () => {
    const o = await openReadyOrder(item50);
    await prepare(o.orderId);
    const res = await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'CASH', amount: 1, tendered: 0.5 });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('实收金额不足');
  });

  it('TC-F-031-03 F-031 支付金额超过订单剩余应收时被拒绝', async () => {
    const o = await openReadyOrder(item8800);
    await prepare(o.orderId);
    await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'CASH', amount: 88, tendered: 88 });
    const over = await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'WECHAT', amount: 1 });
    expect(over.status).toBe(409);
    expect(over.body.code).toBe(40923);
  });

  it('TC-F-031-04 F-031 两台收银机对同一订单同时收款，paid_fen 不会超过 receivable_fen', async () => {
    const o = await openReadyOrder(item100);
    await prepare(o.orderId);
    const [p1, p2] = await Promise.all([
      request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
        .send({ method: 'WECHAT', amount: 80 }),
      request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashier2Token))
        .send({ method: 'ALIPAY', amount: 80 })
    ]);
    expect([p1.status, p2.status].sort()).toEqual([200, 409]);
    const row = await pool.query('SELECT paid_fen, receivable_fen FROM orders WHERE id = $1', [o.orderId]);
    expect(Number(row.rows[0].paid_fen)).toBeLessThanOrEqual(Number(row.rows[0].receivable_fen));
    expect(Number(row.rows[0].paid_fen)).toBe(8000);
  });

  it('TC-F-031-05 F-031 重复 Idempotency-Key 返回首次支付结果，不重复累加已收金额', async () => {
    const o = await openReadyOrder(item8800);
    await prepare(o.orderId);
    const key = idem('tc-cash-idem');
    const first = await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .set('Idempotency-Key', key).send({ method: 'CASH', amount: 88, tendered: 100 });
    const again = await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .set('Idempotency-Key', key).send({ method: 'CASH', amount: 88, tendered: 100 });
    expect(first.status).toBe(200);
    expect(again.status).toBe(200);
    expect(again.body.data.id).toBe(first.body.data.id);
    const count = await pool.query('SELECT COUNT(*)::int AS n FROM payments WHERE order_id = $1', [o.orderId]);
    expect(count.rows[0].n).toBe(1);
  });

  it('TC-F-031-06 F-031 找零金额不产生独立的支付记录', async () => {
    const o = await openReadyOrder(item8800);
    await prepare(o.orderId);
    const res = await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'CASH', amount: 88, tendered: 100 });
    expect(res.body.data.change_fen).toBe(1200);
    const pays = await pool.query('SELECT COUNT(*)::int AS n FROM payments WHERE order_id = $1', [o.orderId]);
    expect(pays.rows[0].n).toBe(1);
  });

  it('TC-F-032-01 F-032 登记后订单已收金额增加，支付方式记录为 WECHAT 或 ALIPAY', async () => {
    const o = await openReadyOrder(item50);
    await prepare(o.orderId);
    const wx = await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'WECHAT', amount: 20, channel_ref: 'WXT1' });
    const ali = await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'ALIPAY', amount: 30 });
    expect(wx.status).toBe(200);
    expect(ali.status).toBe(200);
    expect(wx.body.data.method).toBe('WECHAT');
    expect(ali.body.data.method).toBe('ALIPAY');
    const row = await pool.query('SELECT paid_fen FROM orders WHERE id = $1', [o.orderId]);
    expect(Number(row.rows[0].paid_fen)).toBe(5000);
  });

  it('TC-F-032-02 F-032 商户单号可登记也可留空', async () => {
    const o = await openReadyOrder(item50);
    await prepare(o.orderId);
    const wx = await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'WECHAT', amount: 20, channel_ref: 'WXTC' });
    const ali = await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'ALIPAY', amount: 30 });
    expect(wx.body.data.channel_ref).toBe('WXTC');
    expect(ali.body.data.channel_ref).toBeNull();
  });

  it('TC-F-032-03 F-032 支付金额超过剩余应收时被拒绝', async () => {
    const o = await openReadyOrder(item50);
    await prepare(o.orderId);
    await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'WECHAT', amount: 40 });
    const over = await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'ALIPAY', amount: 20 });
    expect(over.status).toBe(409);
    expect(over.body.code).toBe(40923);
  });

  it('TC-F-032-04 F-032 重复 Idempotency-Key 返回首次支付结果', async () => {
    const o = await openReadyOrder(item50);
    await prepare(o.orderId);
    const key = idem('tc-scan-idem');
    const f = await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .set('Idempotency-Key', key).send({ method: 'WECHAT', amount: 20 });
    const s = await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .set('Idempotency-Key', key).send({ method: 'WECHAT', amount: 20 });
    expect(f.status).toBe(200);
    expect(s.status).toBe(200);
    expect(s.body.data.id).toBe(f.body.data.id);
  });

  it('TC-F-032-05 F-032 系统不发起任何对微信或支付宝的支付接口调用', () => {
    const dir = path.join(ROOT, 'server/services/payment-channels');
    for (const file of fs.readdirSync(dir)) {
      const text = fs.readFileSync(path.join(dir, file), 'utf8');
      expect(text).not.toMatch(/https?:\/\/|api\.mch\.weixin|alipay\.com|axios|fetch\(/);
    }
  });

  it('TC-F-032-06 F-032 二期接入官方接口时仅需替换支付渠道适配层实现，结账流程代码不变', () => {
    const checkoutSrc = fs.readFileSync(path.join(ROOT, 'server/services/checkout.js'), 'utf8');
    const paymentsSrc = fs.readFileSync(path.join(ROOT, 'server/services/payments.js'), 'utf8');
    for (const src of [checkoutSrc, paymentsSrc]) {
      expect(src).not.toMatch(/\bCASH\b|\bWECHAT\b|\bALIPAY\b|\bSTORED\b|\bDEBT\b/);
    }
    expect(channels.listRegistered().sort()).toEqual(['ALIPAY', 'CASH', 'DEBT', 'STORED', 'WECHAT']);
  });

  async function tcPayFull(orderId, method = 'CASH') {
    await prepare(orderId);
    const row = await pool.query('SELECT receivable_fen FROM orders WHERE id = $1', [orderId]);
    const amount = Number(row.rows[0].receivable_fen) / 100;
    const res = await request(app).post(`/api/v1/orders/${orderId}/payments`).set(auth(cashierToken))
      .send({ method, amount, ...(method === 'CASH' ? { tendered: amount } : {}) });
    expect(res.status).toBe(200);
    return amount;
  }

  it('TC-F-035-02 F-035 金额未结平时结账被拒绝且返回尚欠金额', async () => {
    const o = await openReadyOrder(item50);
    await prepare(o.orderId);
    const res = await request(app).post(`/api/v1/orders/${o.orderId}/settle`).set(auth(cashierToken)).send({});
    expect(res.status).toBe(409);
    expect(res.body.code).toBe(40927);
    expect(JSON.stringify(res.body)).toMatch(/50|5000/);
  });

  it('TC-F-035-03 F-035 两个收银员同时点结账，订单只被关闭一次，不产生两份小票', async () => {
    const o = await openReadyOrder(item50);
    await tcPayFull(o.orderId, 'WECHAT');
    const [c1, c2] = await Promise.all([
      request(app).post(`/api/v1/orders/${o.orderId}/settle`).set(auth(cashierToken)).send({}),
      request(app).post(`/api/v1/orders/${o.orderId}/settle`).set(auth(cashier2Token)).send({})
    ]);
    expect([c1.status, c2.status].filter((s) => s === 200).length).toBe(1);
    const receipts = await pool.query(
      `SELECT COUNT(*)::int AS n FROM print_jobs WHERE order_id = $1 AND job_type = 'RECEIPT'`, [o.orderId]
    );
    expect(receipts.rows[0].n).toBe(1);
  });

  it('TC-F-035-04 F-035 结账成功后订单不可再下单、加菜、退菜', async () => {
    const o = await openReadyOrder(item100);
    await tcPayFull(o.orderId);
    const settled = await request(app).post(`/api/v1/orders/${o.orderId}/settle`).set(auth(cashierToken)).send({});
    expect(settled.status).toBe(200);
    const add = await request(app).post(`/api/v1/orders/${o.orderId}/lines`).set(auth(cashierToken))
      .send({ item_id: item50, quantity: 1 });
    expect(add.status).toBe(409);
    expect(add.body.code).toBe(40919);
    const detail = await request(app).get(`/api/v1/orders/${o.orderId}`).set(auth(cashierToken));
    const lineId = detail.body.data.lines[0].id;
    const ret = await request(app).post(`/api/v1/orders/${o.orderId}/lines/${lineId}/return`)
      .set(auth(cashierToken)).send({ returned_quantity: 1, returned_reason: '结账后退' });
    expect(ret.status).toBe(409);
    expect(ret.body.code).toBe(40919);
  });

  it('TC-F-035-05 F-035 结账成功后会员积分按本单实收金额累计', async () => {
    const o = await openReadyOrder(item100);
    await bind(o.orderId, memberNone);
    await tcPayFull(o.orderId);
    const settled = await request(app).post(`/api/v1/orders/${o.orderId}/settle`).set(auth(cashierToken)).send({});
    expect(settled.status).toBe(200);
    const pts = await pool.query(
      `SELECT points FROM point_ledger WHERE member_id = $1 AND ref_type = 'ORDER' AND ref_id = $2`,
      [memberNone, o.orderId]
    );
    expect(Number(pts.rows[0].points)).toBe(100);
  });

  it('TC-F-035-06 F-035 结账成功后生成小票打印任务', async () => {
    const o = await openReadyOrder(item50);
    await tcPayFull(o.orderId);
    const settled = await request(app).post(`/api/v1/orders/${o.orderId}/settle`).set(auth(cashierToken)).send({});
    expect(settled.status).toBe(200);
    const job = await pool.query(
      `SELECT COUNT(*)::int AS n FROM print_jobs WHERE order_id = $1 AND job_type = 'RECEIPT'`, [o.orderId]
    );
    expect(job.rows[0].n).toBe(1);
  });

  it('TC-F-035-07 F-035 小票打印失败不影响结账事务，订单仍为 SETTLED', async () => {
    const o = await openReadyOrder(item50);
    await tcPayFull(o.orderId);
    setPrintFailForTest(true);
    const settled = await request(app).post(`/api/v1/orders/${o.orderId}/settle`).set(auth(cashierToken)).send({});
    expect(settled.status).toBe(200);
    const row = await pool.query('SELECT status FROM orders WHERE id = $1', [o.orderId]);
    expect(row.rows[0].status).toBe('SETTLED');
    const job = await pool.query(
      `SELECT status FROM print_jobs WHERE order_id = $1 AND job_type = 'RECEIPT'`, [o.orderId]
    );
    expect(job.rows[0].status).toBe('FAILED');
  });

  it('TC-F-035-08 F-035 结账操作产生一条操作日志', async () => {
    const o = await openReadyOrder(item50);
    await tcPayFull(o.orderId);
    const settled = await request(app).post(`/api/v1/orders/${o.orderId}/settle`).set(auth(cashierToken)).send({});
    expect(settled.status).toBe(200);
    const logs = await pool.query(
      `SELECT COUNT(*)::int AS n FROM operation_log WHERE action = 'ORDER_SETTLE' AND target_id = $1`,
      [String(o.orderId)]
    );
    expect(logs.rows[0].n).toBe(1);
  });

  it('TC-F-029-02 F-029 应收 88.00 元时触发抹零，rounding_fen 为 0，receivable_fen 保持 8800', async () => {
    const o = await openReadyOrder(item8800);
    await prepare(o.orderId);
    const res = await request(app).post(`/api/v1/orders/${o.orderId}/rounding`).set(auth(cashierToken)).send({});
    expect(res.body.data.rounding_fen).toBe(0);
    expect(res.body.data.receivable_fen).toBe(8800);
  });

  it('TC-F-029-03 F-029 抹零金额恒在 0 到 99 分之间，不会出现 100 分及以上', () => {
    for (let fen = 0; fen <= 10000; fen += 37) {
      const r = computeRounding(fen);
      expect(r.rounding_fen).toBeGreaterThanOrEqual(0);
      expect(r.rounding_fen).toBeLessThanOrEqual(99);
    }
  });

  it('TC-F-029-04 F-029 不触发抹零时 rounding_fen 为 0，应收等于原价减折扣', async () => {
    const o = await openReadyOrder(item8860);
    const res = await prepare(o.orderId);
    expect(res.body.data.rounding_fen).toBe(0);
    expect(Number(res.body.data.receivable_fen)).toBe(8860 - Number(res.body.data.discount_fen));
  });

  it('TC-F-029-05 F-029 重复触发抹零不叠加，金额不会二次减少', async () => {
    const o = await openReadyOrder(item8860);
    await prepare(o.orderId);
    const r1 = await request(app).post(`/api/v1/orders/${o.orderId}/rounding`).set(auth(cashierToken)).send({});
    const r2 = await request(app).post(`/api/v1/orders/${o.orderId}/rounding`).set(auth(cashierToken)).send({});
    expect(r1.body.data.rounding_fen).toBe(60);
    expect(r2.body.data.rounding_fen).toBe(60);
    expect(r2.body.data.receivable_fen).toBe(8800);
  });

  it('TC-F-029-06 F-029 抹零金额记录在订单上并可在订单详情与报表中查到', async () => {
    const o = await openReadyOrder(item8860);
    await prepare(o.orderId);
    await request(app).post(`/api/v1/orders/${o.orderId}/rounding`).set(auth(cashierToken)).send({});
    const detail = await request(app).get(`/api/v1/orders/${o.orderId}`).set(auth(cashierToken));
    expect(detail.body.data.rounding_fen ?? detail.body.data.rounding).toBeTruthy();
    const row = await pool.query('SELECT rounding_fen FROM orders WHERE id = $1', [o.orderId]);
    expect(Number(row.rows[0].rounding_fen)).toBe(60);
  });

  it('TC-F-029-07 F-029 抹零不影响 discount_type 与 discount_fen', async () => {
    const o = await openReadyOrder(item8860);
    await prepare(o.orderId);
    const before = await pool.query('SELECT discount_type, discount_fen FROM orders WHERE id = $1', [o.orderId]);
    await request(app).post(`/api/v1/orders/${o.orderId}/rounding`).set(auth(cashierToken)).send({});
    const after = await pool.query('SELECT discount_type, discount_fen FROM orders WHERE id = $1', [o.orderId]);
    expect(after.rows[0]).toEqual(before.rows[0]);
  });

  it('TC-F-033-02 F-033 储值流水新增一条 OUT 记录，balance_after_fen 与实际余额一致', async () => {
    const operatorId = (await pool.query(`SELECT id FROM users WHERE username = 'mo08'`)).rows[0].id;
    await pool.query('UPDATE stored_balance SET balance_fen = 10000 WHERE member_id = $1', [memberStored]);
    const o = await openReadyOrder(item50);
    await bind(o.orderId, memberStored);
    await prepare(o.orderId);
    const paid = await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'STORED', amount: 20 });
    expect(paid.status).toBe(200);
    const bal = await pool.query('SELECT balance_fen FROM stored_balance WHERE member_id = $1', [memberStored]);
    const ledger = await pool.query(
      `SELECT direction, balance_after_fen FROM stored_ledger WHERE member_id = $1 AND direction = 'OUT' ORDER BY id DESC LIMIT 1`,
      [memberStored]
    );
    expect(ledger.rows[0].direction).toBe('OUT');
    expect(Number(ledger.rows[0].balance_after_fen)).toBe(Number(bal.rows[0].balance_fen));
    expect(operatorId).toBeTruthy();
  });

  it('TC-F-033-03 F-033 余额不足时支付被拒绝，且响应中不包含当前余额数值', async () => {
    await pool.query('UPDATE stored_balance SET balance_fen = 1000 WHERE member_id = $1', [memberStored]);
    const o = await openReadyOrder(item50);
    await bind(o.orderId, memberStored);
    await prepare(o.orderId);
    const res = await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'STORED', amount: 30 });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe(40925);
    expect(res.body.message).toBe('储值余额不足');
    expect(JSON.stringify(res.body)).not.toMatch(/8000|80\.00|balance/);
  });

  it('TC-F-033-04 F-033 余额 100 元时两台收银机同时各扣 80 元，只能成功一笔，余额不会变成负数', async () => {
    await pool.query('UPDATE stored_balance SET balance_fen = 10000 WHERE member_id = $1', [memberStored]);
    const a = await openReadyOrder(item80);
    const b = await openReadyOrder(item80);
    await bind(a.orderId, memberStored);
    await bind(b.orderId, memberStored);
    await prepare(a.orderId);
    await prepare(b.orderId);
    const [s1, s2] = await Promise.all([
      request(app).post(`/api/v1/orders/${a.orderId}/payments`).set(auth(cashierToken))
        .send({ method: 'STORED', amount: 80 }),
      request(app).post(`/api/v1/orders/${b.orderId}/payments`).set(auth(cashier2Token))
        .send({ method: 'STORED', amount: 80 })
    ]);
    expect([s1.status, s2.status].sort()).toEqual([200, 409]);
    const bal = await pool.query('SELECT balance_fen FROM stored_balance WHERE member_id = $1', [memberStored]);
    expect(Number(bal.rows[0].balance_fen)).toBe(2000);
    expect(Number(bal.rows[0].balance_fen)).toBeGreaterThanOrEqual(0);
  });

  it('TC-F-033-05 F-033 未绑定会员的订单使用储值支付被拒绝', async () => {
    const o = await openReadyOrder(item50);
    await prepare(o.orderId);
    const res = await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'STORED', amount: 10 });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe(40924);
  });

  it('TC-F-033-06 F-033 余额扣减使用条件更新，代码中不存在先查询后扣减的写法', () => {
    const src = fs.readFileSync(path.join(ROOT, 'server/services/payment-channels/stored.js'), 'utf8');
    expect(src).toMatch(/UPDATE stored_balance[\s\S]*balance_fen = balance_fen -[\s\S]*balance_fen >=/);
    expect(src).not.toMatch(/SELECT[\s\S]*balance_fen[\s\S]*FROM stored_balance/);
  });

  it('TC-F-033-07 F-033 重复 Idempotency-Key 返回首次支付结果，不重复扣减储值', async () => {
    await pool.query('UPDATE stored_balance SET balance_fen = 10000 WHERE member_id = $1', [memberStored]);
    const o = await openReadyOrder(item50);
    await bind(o.orderId, memberStored);
    await prepare(o.orderId);
    const key = idem('tc-stored-idem');
    const f = await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .set('Idempotency-Key', key).send({ method: 'STORED', amount: 20 });
    const s = await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .set('Idempotency-Key', key).send({ method: 'STORED', amount: 20 });
    expect(f.status).toBe(200);
    expect(s.status).toBe(200);
    expect(s.body.data.id).toBe(f.body.data.id);
    const bal = await pool.query('SELECT balance_fen FROM stored_balance WHERE member_id = $1', [memberStored]);
    expect(Number(bal.rows[0].balance_fen)).toBe(8000);
  });

  it('TC-F-030-02 F-030 同时存在满 100 减 10 与满 200 减 25 时，原价 250 元采用满 200 减 25', async () => {
    const r = await request(app).post('/api/v1/discount-rules').set(auth(ownerToken))
      .send({ name: 'TC满200减25', threshold: 200, reduce: 25 });
    expect(r.status).toBe(200);
    const o = await openReadyOrder(item250);
    const applied = await prepare(o.orderId);
    expect(applied.body.data.discount_type).toBe('FULL_REDUCTION');
    expect(applied.body.data.discount_fen).toBe(2500);
    await request(app).post(`/api/v1/discount-rules/${r.body.data.id}/archive`).set(auth(ownerToken)).send({});
  });

  it('TC-F-030-05 F-030 规则变更不影响已结账订单的 discount_fen', async () => {
    const o = await openReadyOrder(item100);
    await prepare(o.orderId);
    const due = await pool.query('SELECT receivable_fen FROM orders WHERE id = $1', [o.orderId]);
    const amount = Number(due.rows[0].receivable_fen) / 100;
    await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'CASH', amount, tendered: amount });
    expect((await request(app).post(`/api/v1/orders/${o.orderId}/settle`).set(auth(cashierToken)).send({})).status).toBe(200);
    const before = await pool.query('SELECT discount_fen FROM orders WHERE id = $1', [o.orderId]);
    const r = await request(app).post('/api/v1/discount-rules').set(auth(ownerToken))
      .send({ name: 'TC满50减5', threshold: 50, reduce: 5 });
    expect(r.status).toBe(200);
    const after = await pool.query('SELECT discount_fen FROM orders WHERE id = $1', [o.orderId]);
    expect(after.rows[0].discount_fen).toBe(before.rows[0].discount_fen);
    await request(app).post(`/api/v1/discount-rules/${r.body.data.id}/archive`).set(auth(ownerToken)).send({});
  });

  it('TC-F-034-03 F-034 每笔支付金额不得超过订单剩余应收', async () => {
    const o = await openReadyOrder(item100);
    await prepare(o.orderId);
    await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'CASH', amount: 40, tendered: 40 });
    const over = await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'WECHAT', amount: 70 });
    expect(over.status).toBe(409);
    expect(over.body.code).toBe(40923);
  });

  it('TC-F-034-04 F-034 累计支付金额等于应收时订单才允许关闭', async () => {
    const o = await openReadyOrder(item100);
    await prepare(o.orderId);
    await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'CASH', amount: 40, tendered: 40 });
    const early = await request(app).post(`/api/v1/orders/${o.orderId}/settle`).set(auth(cashierToken)).send({});
    expect(early.status).toBe(409);
    expect(early.body.code).toBe(40927);
    await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'WECHAT', amount: 60 });
    const ok = await request(app).post(`/api/v1/orders/${o.orderId}/settle`).set(auth(cashierToken)).send({});
    expect(ok.status).toBe(200);
    expect(ok.body.data.status).toBe('SETTLED');
  });

  it('TC-F-034-05 F-034 订单详情列出全部支付记录及其方式与金额', async () => {
    const o = await openReadyOrder(item100);
    await prepare(o.orderId);
    await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'CASH', amount: 40, tendered: 40 });
    await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'WECHAT', amount: 60 });
    const detail = await request(app).get(`/api/v1/orders/${o.orderId}`).set(auth(cashierToken));
    expect(detail.body.data.payments.length).toBe(2);
    expect(detail.body.data.payments.map((p) => p.method).sort()).toEqual(['CASH', 'WECHAT']);
    expect(detail.body.data.payments.reduce((s, p) => s + Number(p.amount_fen), 0)).toBe(10000);
  });

  it('TC-F-034-06 F-034 orders.paid_fen 恒等于该订单全部 SUCCESS 支付记录的 amount_fen 之和', async () => {
    const o = await openReadyOrder(item100);
    await tcPayFull(o.orderId);
    const row = await pool.query(
      `SELECT o.paid_fen, COALESCE(SUM(p.amount_fen),0)::bigint AS sum
         FROM orders o LEFT JOIN payments p ON p.order_id = o.id AND p.status = 'SUCCESS'
        WHERE o.id = $1 GROUP BY o.paid_fen`, [o.orderId]
    );
    expect(Number(row.rows[0].paid_fen)).toBe(Number(row.rows[0].sum));
  });

  it('TC-F-037-02 F-037 同一 Idempotency-Key 重复提交储值支付，只扣减一次余额', async () => {
    await pool.query('UPDATE stored_balance SET balance_fen = 10000 WHERE member_id = $1', [memberStored]);
    const o = await openReadyOrder(item50);
    await bind(o.orderId, memberStored);
    await prepare(o.orderId);
    const key = idem('tc-stored-pay-idem');
    const f = await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .set('Idempotency-Key', key).send({ method: 'STORED', amount: 20 });
    const s = await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .set('Idempotency-Key', key).send({ method: 'STORED', amount: 20 });
    expect(f.status).toBe(200);
    expect(s.status).toBe(200);
    expect(s.body.data.id).toBe(f.body.data.id);
    const bal = await pool.query('SELECT balance_fen FROM stored_balance WHERE member_id = $1', [memberStored]);
    expect(Number(bal.rows[0].balance_fen)).toBe(8000);
  });

  it('TC-F-037-03 F-037 同一 Idempotency-Key 重复提交结账，订单只关闭一次', async () => {
    const o = await openReadyOrder(item50);
    await tcPayFull(o.orderId);
    const key = idem('tc-settle-idem');
    const f = await request(app).post(`/api/v1/orders/${o.orderId}/settle`).set(auth(cashierToken))
      .set('Idempotency-Key', key).send({});
    const s = await request(app).post(`/api/v1/orders/${o.orderId}/settle`).set(auth(cashierToken))
      .set('Idempotency-Key', key).send({});
    expect(f.status).toBe(200);
    expect(s.status).toBe(200);
    expect(s.body.data.status).toBe('SETTLED');
    const receipts = await pool.query(
      `SELECT COUNT(*)::int AS n FROM print_jobs WHERE order_id = $1 AND job_type = 'RECEIPT'`, [o.orderId]
    );
    expect(receipts.rows[0].n).toBe(1);
  });

  it('TC-F-037-04 F-037 同一 key 携带不同请求体时被拒绝', async () => {
    const o = await openReadyOrder(item100);
    await prepare(o.orderId);
    const key = idem('tc-body-conflict');
    const f = await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .set('Idempotency-Key', key).send({ method: 'WECHAT', amount: 40 });
    expect(f.status).toBe(200);
    const s = await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .set('Idempotency-Key', key).send({ method: 'WECHAT', amount: 41 });
    expect(s.status).toBe(400);
    expect(s.body.code).toBe(40006);
  });

  it('TC-F-037-05 F-037 未传幂等键时接口照常执行且不做去重', async () => {
    const o = await openReadyOrder(item100);
    await prepare(o.orderId);
    const a = await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'WECHAT', amount: 10 });
    const b = await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'WECHAT', amount: 10 });
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    const count = await pool.query('SELECT COUNT(*)::int AS n FROM payments WHERE order_id = $1', [o.orderId]);
    expect(count.rows[0].n).toBe(2);
  });

  it('TC-F-037-06 F-037 业务事务回滚后同一 key 可重新提交', async () => {
    const o = await openReadyOrder(item50);
    await prepare(o.orderId);
    const key = idem('tc-retry-rollback');
    const fail = await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .set('Idempotency-Key', key).send({ method: 'WECHAT', amount: 80 });
    expect(fail.status).toBe(409);
    const ok = await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .set('Idempotency-Key', key).send({ method: 'WECHAT', amount: 50 });
    expect(ok.status).toBe(200);
  });

  it('TC-F-036-02 F-036 结账流程代码中不出现任何具体渠道的判断分支', () => {
    for (const f of ['server/services/checkout.js', 'server/services/payments.js']) {
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
      expect(src).not.toMatch(/\bCASH\b|\bWECHAT\b|\bALIPAY\b|\bSTORED\b|\bDEBT\b/);
    }
  });

  it('TC-F-036-03 F-036 一期全部实现为记账模式，不发起任何外部支付接口调用', () => {
    const dir = path.join(ROOT, 'server/services/payment-channels');
    for (const file of fs.readdirSync(dir)) {
      const text = fs.readFileSync(path.join(dir, file), 'utf8');
      expect(text).not.toMatch(/https?:\/\/|api\.mch\.weixin|alipay\.com|axios|fetch\(/);
    }
  });

  it('TC-F-036-04 F-036 新增一个模拟渠道实现时，结账流程代码无需修改即可跑通', async () => {
    expect(channels.listRegistered().sort()).toEqual(['ALIPAY', 'CASH', 'DEBT', 'STORED', 'WECHAT']);
    const original = channels.getChannel('WECHAT');
    channels.registerChannel('WECHAT', {
      method: 'WECHAT',
      async charge(ctx) { return original.charge(ctx); }
    });
    const o = await openReadyOrder(item50);
    await prepare(o.orderId);
    const paid = await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'WECHAT', amount: 50 });
    expect(paid.status).toBe(200);
    channels.registerChannel('WECHAT', original);
  });
  });

  describe('TC-F-030/F-034/F-036 P1/P2 1:1 拆分', () => {
    beforeEach(async () => {
      const rules = await request(app).get('/api/v1/discount-rules?status=ACTIVE').set(auth(ownerToken));
      for (const rule of rules.body.data.items || []) {
        await request(app).post(`/api/v1/discount-rules/${rule.id}/archive`).set(auth(ownerToken)).send({});
      }
    });

    it('TC-F-030-03 F-030 reduce_fen 大于等于 threshold_fen 的规则创建被拒绝', async () => {
      const equal = await request(app).post('/api/v1/discount-rules').set(auth(ownerToken))
        .send({ name: '非法等额', threshold: 50, reduce: 50 });
      expect(equal.status).toBe(400);
      expect(equal.body.code).toBe(40001);
      const greater = await request(app).post('/api/v1/discount-rules').set(auth(ownerToken))
        .send({ name: '非法超额', threshold: 50, reduce: 60 });
      expect(greater.status).toBe(400);
      expect(greater.body.code).toBe(40001);
      const zero = await request(app).post('/api/v1/discount-rules').set(auth(ownerToken))
        .send({ name: '非法零门槛', threshold: 0, reduce: 0 });
      expect(zero.status).toBe(400);
    });

    it('TC-F-030-04 F-030 归档规则不参与新订单折扣计算', async () => {
      const r = await request(app).post('/api/v1/discount-rules').set(auth(ownerToken))
        .send({ name: 'TC归档满100减10', threshold: 100, reduce: 10 });
      expect(r.status).toBe(200);
      const before = await openReadyOrder(item100);
      expect((await prepare(before.orderId)).body.data.discount_fen).toBe(1000);
      const archived = await request(app).post(`/api/v1/discount-rules/${r.body.data.id}/archive`)
        .set(auth(ownerToken)).send({});
      expect(archived.status).toBe(200);
      const after = await openReadyOrder(item100);
      expect((await prepare(after.orderId)).body.data.discount_fen).toBe(0);
      expect((await prepare(after.orderId)).body.data.discount_type).toBe('NONE');
    });

    it('TC-F-030-06 F-030 规则维护操作产生操作日志', async () => {
      const r = await request(app).post('/api/v1/discount-rules').set(auth(ownerToken))
        .set('Idempotency-Key', idem('tc2-rule'))
        .send({ name: 'TC日志满100减10', threshold: 100, reduce: 10 });
      expect(r.status).toBe(200);
      await request(app).post(`/api/v1/discount-rules/${r.body.data.id}/archive`)
        .set(auth(ownerToken)).send({});
      const logs = await pool.query(
        `SELECT action FROM operation_log WHERE target_id = $1 AND action IN ('DISCOUNT_RULE_CREATE','DISCOUNT_RULE_ARCHIVE')`,
        [String(r.body.data.id)]
      );
      expect(logs.rows.map((x) => x.action).sort()).toEqual(['DISCOUNT_RULE_ARCHIVE', 'DISCOUNT_RULE_CREATE']);
    });

    it('TC-F-034-01 F-034 应收 100 元可由现金 40 元加微信 60 元两笔完成', async () => {
      const o = await openReadyOrder(item100);
      await prepare(o.orderId);
      const p1 = await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
        .send({ method: 'CASH', amount: 40, tendered: 40 });
      const p2 = await request(app).post(`/api/v1/orders/${o.orderId}/payments`).set(auth(cashierToken))
        .send({ method: 'WECHAT', amount: 60 });
      expect(p1.status).toBe(200);
      expect(p2.status).toBe(200);
      const detail = await request(app).get(`/api/v1/orders/${o.orderId}`).set(auth(cashierToken));
      expect(detail.body.data.payments.length).toBe(2);
      expect(detail.body.data.payments.map((p) => p.method).sort()).toEqual(['CASH', 'WECHAT']);
      const row = await pool.query('SELECT paid_fen, receivable_fen FROM orders WHERE id = $1', [o.orderId]);
      expect(Number(row.rows[0].paid_fen)).toBe(10000);
      expect(Number(row.rows[0].paid_fen)).toBe(Number(row.rows[0].receivable_fen));
    });

    it('TC-F-036-05 F-036 进程启动时校验渠道注册表完整性，缺实现即启动失败', () => {
      expect(channels.listRegistered().sort()).toEqual(['ALIPAY', 'CASH', 'DEBT', 'STORED', 'WECHAT']);
      expect(() => channels.assertRegistryComplete()).not.toThrow();
      const original = channels.getChannel('DEBT');
      try {
        channels.unregisterChannel('DEBT');
        expect(() => channels.assertRegistryComplete()).toThrow(/支付渠道未就绪/);
      } finally {
        channels.registerChannel('DEBT', original);
      }
      expect(() => channels.assertRegistryComplete()).not.toThrow();
    });
  });
});
