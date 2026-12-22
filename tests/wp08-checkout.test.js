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
});
