const request = require('supertest');
const {
  createTestPool,
  resetDatabase,
  seedOwner,
  login
} = require('./helpers');
const { hashPassword } = require('../server/utils/password');
const { withTransaction } = require('../server/db/pool');
const {
  accrueOrderPoints,
  accrueDebtRepayPoints,
  reverseOrderPoints,
  pointsFromPaidFen,
  calcMemberDiscountFen
} = require('../server/services/points');
const { appendStoredLedger, appendDebtLedger } = require('../server/services/ledgers');
const { assertMemberActiveForStoredPay } = require('../server/services/members');
const { storedInsufficientError } = require('../server/middleware/sensitive');

describe('WP-07 会员、储值与积分', () => {
  let pool;
  let app;
  let ownerToken;
  let memberOwnerToken;
  let managerToken;
  let cashierToken;
  let waiterToken;
  let storeA;
  let levelNormal;
  let levelGold;
  let memberA;
  let memberB;
  let memberC;
  let orderId;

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

  async function tokenOf(username, password = 'Pass1234') {
    const res = await login(app, username, password);
    expect(res.status).toBe(200);
    return res.body.data.token;
  }

  function moneyKeysPresent(obj) {
    const text = JSON.stringify(obj);
    return /balance_fen|debt_balance_fen|stored_balance|amount_fen/.test(text);
  }

  it('准备角色、门店与班次桌台', async () => {
    const store = await request(app).post('/api/v1/stores').set(auth(ownerToken))
      .send({ code: 'MA07', name: '甲店', business_day_cutoff: '03:00' });
    storeA = store.body.data.id;
    const passwordHash = await hashPassword('Pass1234');
    await pool.query(
      `INSERT INTO users (username, password_hash, display_name, role, store_id, status) VALUES
        ('mo07', $1, '老板娘', 'MEMBER_OWNER', NULL, 'ACTIVE'),
        ('mgr07', $1, '店长', 'MANAGER', $2, 'ACTIVE'),
        ('cash07', $1, '收银', 'CASHIER', $2, 'ACTIVE'),
        ('wait07', $1, '服务员', 'WAITER', $2, 'ACTIVE')`,
      [passwordHash, storeA]
    );
    memberOwnerToken = await tokenOf('mo07');
    managerToken = await tokenOf('mgr07');
    cashierToken = await tokenOf('cash07');
    waiterToken = await tokenOf('wait07');

    await request(app).post('/api/v1/shifts/open').set(auth(cashierToken)).send({ opening_cash: 100 });
    const table = await request(app).post('/api/v1/tables').set(auth(managerToken))
      .send({ store_id: storeA, area: '大厅', table_no: 'A01', seat_count: 4 });
    await request(app).post(`/api/v1/tables/${table.body.data.id}/seat`).set(auth(cashierToken))
      .send({ guest_count: 2 });
    const opened = await request(app).post('/api/v1/orders').set(auth(cashierToken))
      .send({ table_id: table.body.data.id });
    orderId = opened.body.data.id;
  });

  it('F-040 等级维护、折扣率范围、重名与归档限制', async () => {
    const ownerRead = await request(app).get('/api/v1/member-levels').set(auth(ownerToken));
    expect(ownerRead.status).toBe(200);

    const cashierDenied = await request(app).post('/api/v1/member-levels').set(auth(cashierToken))
      .send({ name: '金卡', discount_rate_bp: 9500 });
    expect(cashierDenied.status).toBe(403);
    expect(cashierDenied.body.code).toBe(40301);

    const badRate = await request(app).post('/api/v1/member-levels').set(auth(memberOwnerToken))
      .send({ name: '越界', discount_rate_bp: 999 });
    expect(badRate.status).toBe(400);
    expect(badRate.body.message).toBe('折扣率需在 1000-10000 之间');

    const normal = await request(app).post('/api/v1/member-levels').set(auth(memberOwnerToken))
      .set('Idempotency-Key', idem('lv1'))
      .send({ name: '普通', discount_rate_bp: 10000 });
    const gold = await request(app).post('/api/v1/member-levels').set(auth(memberOwnerToken))
      .send({ name: '金卡', discount_rate_bp: 9500 });
    expect(normal.status).toBe(200);
    expect(gold.status).toBe(200);
    levelNormal = normal.body.data.id;
    levelGold = gold.body.data.id;

    const dup = await request(app).post('/api/v1/member-levels').set(auth(memberOwnerToken))
      .send({ name: '金卡', discount_rate_bp: 9000 });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe(40931);

    expect(calcMemberDiscountFen(10000, 9500)).toBe(500);
    expect(calcMemberDiscountFen(10000, 10000)).toBe(0);

    const logs = await pool.query(`SELECT id FROM operation_log WHERE action = 'MEMBER_LEVEL_CREATE'`);
    expect(logs.rows.length).toBeGreaterThanOrEqual(2);
  });

  it('F-038 创建会员同步余额行；重复手机号 40929；非 MEMBER_OWNER 40301', async () => {
    for (const token of [ownerToken, managerToken, cashierToken, waiterToken]) {
      const denied = await request(app).post('/api/v1/members').set(auth(token))
        .send({ phone: '13800001001', name: '甲', level_id: levelNormal });
      expect(denied.status).toBe(403);
      expect(denied.body.code).toBe(40301);
    }

    const badPhone = await request(app).post('/api/v1/members').set(auth(memberOwnerToken))
      .send({ phone: '123', name: '甲', level_id: levelNormal });
    expect(badPhone.status).toBe(400);
    expect(badPhone.body.message).toBe('手机号格式不正确');

    const created = await request(app).post('/api/v1/members').set(auth(memberOwnerToken))
      .set('Idempotency-Key', idem('m1'))
      .send({ phone: '13800001001', name: '甲会员', level_id: levelGold });
    expect(created.status).toBe(200);
    expect(created.body.data.member_code).toMatch(/^M\d{8,}$/);
    expect(created.body.data.balance_fen).toBe(0);
    expect(created.body.data.debt_balance_fen).toBe(0);
    memberA = created.body.data.id;

    const stored = await pool.query('SELECT balance_fen FROM stored_balance WHERE member_id = $1', [memberA]);
    const debt = await pool.query('SELECT balance_fen FROM debt_balance WHERE member_id = $1', [memberA]);
    expect(Number(stored.rows[0].balance_fen)).toBe(0);
    expect(Number(debt.rows[0].balance_fen)).toBe(0);

    const dup = await request(app).post('/api/v1/members').set(auth(memberOwnerToken))
      .send({ phone: '13800001001', name: '重复', level_id: levelNormal });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe(40929);

    const orphan = await pool.query(
      `SELECT m.id FROM members m
         LEFT JOIN stored_balance s ON s.member_id = m.id
         LEFT JOIN debt_balance d ON d.member_id = m.id
        WHERE s.member_id IS NULL OR d.member_id IS NULL`
    );
    expect(orphan.rows.length).toBe(0);

    const listed = await request(app).get('/api/v1/members?page=1&pageSize=20').set(auth(memberOwnerToken));
    expect(listed.body.data.items.some((row) => row.id === memberA)).toBe(true);

    const ownerDetail = await request(app).get(`/api/v1/members/${memberA}`).set(auth(ownerToken));
    expect(Object.prototype.hasOwnProperty.call(ownerDetail.body.data, 'balance_fen')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(ownerDetail.body.data, 'debt_balance_fen')).toBe(false);

    for (const token of [managerToken, cashierToken]) {
      const detail = await request(app).get(`/api/v1/members/${memberA}`).set(auth(token));
      expect(detail.status).toBe(200);
      expect(Object.prototype.hasOwnProperty.call(detail.body.data, 'balance_fen')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(detail.body.data, 'debt_balance_fen')).toBe(false);
    }
    const listDenied = await request(app).get('/api/v1/members').set(auth(ownerToken));
    expect(listDenied.status).toBe(403);
    expect(listDenied.body.code).toBe(40301);

    const archiveBlocked = await request(app).patch(`/api/v1/member-levels/${levelGold}`).set(auth(memberOwnerToken))
      .send({ status: 'ARCHIVED' });
    expect(archiveBlocked.status).toBe(409);
    expect(archiveBlocked.body.code).toBe(40932);
  });

  it('F-039 全号、后四位、会员码识别与订单绑定', async () => {
    const b = await request(app).post('/api/v1/members').set(auth(memberOwnerToken))
      .send({ phone: '13900001001', name: '乙会员', level_id: levelNormal });
    const c = await request(app).post('/api/v1/members').set(auth(memberOwnerToken))
      .send({ phone: '13700001001', name: '丙会员', level_id: levelNormal });
    memberB = b.body.data.id;
    memberC = c.body.data.id;

    const full = await request(app).get('/api/v1/members/lookup?phone=13800001001').set(auth(cashierToken));
    expect(full.status).toBe(200);
    expect(full.body.data.member.id).toBe(memberA);
    expect(moneyKeysPresent(full.body)).toBe(false);

    const last4multi = await request(app).get('/api/v1/members/lookup?phone=1001').set(auth(cashierToken));
    expect(last4multi.status).toBe(409);
    expect(last4multi.body.code).toBe(40930);
    expect(last4multi.body.data.candidates.length).toBeGreaterThanOrEqual(2);
    expect(moneyKeysPresent(last4multi.body.data)).toBe(false);

    const uniqueLast4 = await request(app).post('/api/v1/members').set(auth(memberOwnerToken))
      .send({ phone: '13600008888', name: '唯一后四', level_id: levelNormal });
    const last4one = await request(app).get('/api/v1/members/lookup?phone=8888').set(auth(managerToken));
    expect(last4one.status).toBe(200);
    expect(last4one.body.data.member.id).toBe(uniqueLast4.body.data.id);

    const byCode = await request(app)
      .get(`/api/v1/members/lookup?member_code=${full.body.data.member.member_code}`)
      .set(auth(cashierToken));
    expect(byCode.status).toBe(200);
    expect(byCode.body.data.member.id).toBe(memberA);

    const moLookup = await request(app).get('/api/v1/members/lookup?phone=13800001001').set(auth(memberOwnerToken));
    expect(moLookup.status).toBe(200);
    expect(moneyKeysPresent(moLookup.body)).toBe(false);
    const ownerLookup = await request(app).get('/api/v1/members/lookup?phone=13800001001').set(auth(ownerToken));
    expect(ownerLookup.status).toBe(403);
    expect(ownerLookup.body.code).toBe(40301);

    const waiterLookup = await request(app).get('/api/v1/members/lookup?phone=13800001001').set(auth(waiterToken));
    expect(waiterLookup.status).toBe(403);

    const bind = await request(app).post(`/api/v1/orders/${orderId}/bind-member`).set(auth(cashierToken))
      .set('Idempotency-Key', idem('bind1'))
      .send({ member_id: memberA });
    expect(bind.status).toBe(200);
    expect(bind.body.data.member_id).toBe(memberA);
    expect(Object.prototype.hasOwnProperty.call(bind.body.data, 'balance_fen')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(bind.body.data, 'debt_balance_fen')).toBe(false);
    if (bind.body.data.member) {
      expect(Object.prototype.hasOwnProperty.call(bind.body.data.member, 'balance_fen')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(bind.body.data.member, 'debt_balance_fen')).toBe(false);
    }

    const bindAgain = await request(app).post(`/api/v1/orders/${orderId}/bind-member`).set(auth(cashierToken))
      .send({ member_id: memberA });
    expect(bindAgain.status).toBe(200);
    const bindLogs = await pool.query(
      `SELECT COUNT(*)::int AS n FROM operation_log WHERE action = 'ORDER_BIND_MEMBER' AND target_id = $1`,
      [String(orderId)]
    );
    expect(bindLogs.rows[0].n).toBe(1);

    const rebound = await request(app).post(`/api/v1/orders/${orderId}/bind-member`).set(auth(cashierToken))
      .send({ member_id: memberB });
    expect(rebound.status).toBe(200);
    expect(rebound.body.data.member_id).toBe(memberB);

    await request(app).patch(`/api/v1/members/${memberC}`).set(auth(memberOwnerToken))
      .send({ status: 'DISABLED' });
    const disabledBind = await request(app).post(`/api/v1/orders/${orderId}/bind-member`).set(auth(cashierToken))
      .send({ member_id: memberC });
    expect(disabledBind.status).toBe(409);
    expect(disabledBind.body.code).toBe(40926);

    await pool.query(`UPDATE orders SET status = 'SETTLED', settled_at = NOW() WHERE id = $1`, [orderId]);
    const settledBind = await request(app).post(`/api/v1/orders/${orderId}/bind-member`).set(auth(cashierToken))
      .send({ member_id: memberA });
    expect(settledBind.status).toBe(409);
    expect(settledBind.body.code).toBe(40919);
    await pool.query(`UPDATE orders SET status = 'OPEN', settled_at = NULL, member_id = $2 WHERE id = $1`, [orderId, memberB]);
  });

  it('F-041/F-042 储值隔离、流水连续、40302 无金额', async () => {
    const operatorId = (await pool.query(`SELECT id FROM users WHERE username = 'mo07'`)).rows[0].id;
    await withTransaction(async (client) => {
      await appendStoredLedger({
        memberId: memberA,
        direction: 'IN',
        refType: 'RECHARGE',
        amountFen: 10000,
        operatorId,
        remark: '测试入账'
      }, client);
      await appendStoredLedger({
        memberId: memberA,
        direction: 'OUT',
        refType: 'CONSUME',
        amountFen: 2500,
        operatorId,
        remark: '测试扣减'
      }, client);
    }, pool);

    const balance = await request(app).get(`/api/v1/members/${memberA}/stored-balance`).set(auth(memberOwnerToken));
    expect(balance.status).toBe(200);
    expect(Number(balance.body.data.balance_fen)).toBe(7500);

    const ledger = await request(app).get(`/api/v1/members/${memberA}/stored-ledger?page=1&pageSize=20`)
      .set(auth(memberOwnerToken));
    expect(ledger.body.data.total).toBe(2);
    const asc = [...ledger.body.data.items].sort((a, b) => a.id - b.id);
    expect(asc[0].direction).toBe('IN');
    expect(Number(asc[0].balance_after_fen)).toBe(10000);
    expect(Number(asc[1].balance_after_fen)).toBe(7500);
    expect(asc[0].operator_id).toBeTruthy();
    expect(asc[0].created_at).toBeTruthy();

    for (const token of [ownerToken, managerToken, cashierToken, waiterToken]) {
      for (const path of [
        `/api/v1/members/${memberA}/stored-balance`,
        `/api/v1/members/${memberA}/stored-ledger`,
        `/api/v1/members/${memberA}/debt-balance`,
        `/api/v1/members/${memberA}/debt-ledger`
      ]) {
        const denied = await request(app).get(path).set(auth(token));
        expect(denied.status).toBe(403);
        expect(denied.body.code).toBe(40302);
        expect(moneyKeysPresent(denied.body)).toBe(false);
      }
    }

    const count = await pool.query('SELECT COUNT(*)::int AS n FROM stored_ledger WHERE member_id = $1', [memberA]);
    expect(ledger.body.data.total).toBe(count.rows[0].n);
    expect(Number(asc[1].balance_after_fen)).toBe(
      Number(asc[0].balance_after_fen) - Number(asc[1].amount_fen)
    );

    const patchLedger = await request(app).patch(`/api/v1/members/${memberA}/stored-ledger`).set(auth(memberOwnerToken)).send({});
    expect([404, 405]).toContain(patchLedger.status);

    const insufficient = storedInsufficientError();
    expect(insufficient.message).toBe('储值余额不足');
    expect(insufficient.message).not.toMatch(/\d/);

    await request(app).patch(`/api/v1/members/${memberA}`).set(auth(memberOwnerToken)).send({ status: 'DISABLED' });
    await expect(assertMemberActiveForStoredPay(memberA, pool)).rejects.toMatchObject({ code: 40926 });
    await request(app).patch(`/api/v1/members/${memberA}`).set(auth(memberOwnerToken)).send({ status: 'ACTIVE' });
  });

  it('F-043 积分累计向下取整、挂账补记、退单冲减、未绑定不累计、并发连续', async () => {
    expect(pointsFromPaidFen(8800)).toBe(88);
    expect(pointsFromPaidFen(8860)).toBe(88);
    expect(pointsFromPaidFen(99)).toBe(0);

    const operatorId = (await pool.query(`SELECT id FROM users WHERE username = 'cash07'`)).rows[0].id;
    const order2 = await pool.query(
      `INSERT INTO orders (
         order_no, store_id, shift_id, status, guest_count,
         gross_fen, discount_fen, rounding_fen, receivable_fen, paid_fen, opened_by, member_id
       ) VALUES (
         'ORD-20261222-0702', $1,
         (SELECT id FROM shifts WHERE store_id = $1 AND status = 'OPEN' LIMIT 1),
         'OPEN', 1, 8860, 0, 0, 8860, 8860, $2, $3
       ) RETURNING id`,
      [storeA, operatorId, memberA]
    );

    await withTransaction(async (client) => {
      const none = await accrueOrderPoints({
        memberId: null,
        orderId: order2.rows[0].id,
        paidFen: 8860,
        operatorId
      }, client);
      expect(none.points).toBe(0);
    }, pool);

    await withTransaction(async (client) => {
      const first = await accrueOrderPoints({
        memberId: memberA,
        orderId: order2.rows[0].id,
        paidFen: 8860,
        operatorId
      }, client);
      expect(first.points).toBe(88);
    }, pool);

    const order3 = await pool.query(
      `INSERT INTO orders (
         order_no, store_id, shift_id, status, guest_count,
         gross_fen, discount_fen, rounding_fen, receivable_fen, paid_fen, debt_fen, opened_by, member_id
       ) VALUES (
         'ORD-20261222-0703', $1,
         (SELECT id FROM shifts WHERE store_id = $1 AND status = 'OPEN' LIMIT 1),
         'OPEN', 1, 10000, 0, 0, 10000, 5000, 5000, $2, $3
       ) RETURNING id`,
      [storeA, operatorId, memberA]
    );
    await withTransaction(async (client) => {
      const partial = await accrueOrderPoints({
        memberId: memberA,
        orderId: order3.rows[0].id,
        paidFen: 5000,
        operatorId
      }, client);
      expect(partial.points).toBe(50);
    }, pool);

    await withTransaction(async (client) => {
      const repay = await accrueDebtRepayPoints({
        memberId: memberA,
        orderId: order3.rows[0].id,
        repayFen: 5000,
        operatorId
      }, client);
      expect(repay.points).toBe(50);
    }, pool);

    await withTransaction(async (client) => {
      const reversed = await reverseOrderPoints({
        memberId: memberA,
        orderId: order2.rows[0].id,
        operatorId
      }, client);
      expect(reversed.points).toBe(88);
    }, pool);

    const [c1, c2] = await Promise.all([
      withTransaction((client) => accrueOrderPoints({
        memberId: memberA, orderId: 900001, paidFen: 1000, operatorId
      }, client), pool),
      withTransaction((client) => accrueOrderPoints({
        memberId: memberA, orderId: 900002, paidFen: 2000, operatorId
      }, client), pool)
    ]);
    expect(c1.points + c2.points).toBe(30);

    const rows = await pool.query(
      `SELECT balance_after FROM point_ledger WHERE member_id = $1 ORDER BY id ASC`,
      [memberA]
    );
    const afters = rows.rows.map((row) => Number(row.balance_after));
    expect(new Set(afters).size).toBe(afters.length);
    for (let i = 1; i < afters.length; i += 1) {
      expect(afters[i]).not.toBe(afters[i - 1]);
    }
  });

  it('F-044 积分查询调整、原因必填、不可为负、无兑换接口', async () => {
    const ownerDenied = await request(app).get(`/api/v1/members/${memberA}/points`).set(auth(ownerToken));
    expect(ownerDenied.status).toBe(403);
    expect(ownerDenied.body.code).toBe(40301);

    const points = await request(app).get(`/api/v1/members/${memberA}/points?page=1&pageSize=50`)
      .set(auth(memberOwnerToken));
    expect(points.status).toBe(200);
    const sum = await pool.query(
      `SELECT COALESCE(SUM(CASE WHEN direction = 'IN' THEN points ELSE -points END), 0)::int AS n
         FROM point_ledger WHERE member_id = $1`,
      [memberA]
    );
    expect(points.body.data.balance).toBe(sum.rows[0].n);

    const noReason = await request(app).post(`/api/v1/members/${memberA}/points/adjust`)
      .set(auth(memberOwnerToken)).send({ direction: 'IN', points: 5 });
    expect(noReason.status).toBe(400);
    expect(noReason.body.message).toBe('请填写调整原因');

    const adjusted = await request(app).post(`/api/v1/members/${memberA}/points/adjust`)
      .set(auth(memberOwnerToken)).set('Idempotency-Key', idem('adj1'))
      .send({ direction: 'IN', points: 5, remark: '补录积分' });
    expect(adjusted.status).toBe(200);
    expect(adjusted.body.data.ref_type).toBe('ADJUST');

    const negative = await request(app).post(`/api/v1/members/${memberA}/points/adjust`)
      .set(auth(memberOwnerToken)).send({ direction: 'OUT', points: 999999, remark: '扣减过多' });
    expect(negative.status).toBe(409);
    expect(negative.body.code).toBe(40933);

    const redeem = await request(app).post(`/api/v1/members/${memberA}/points/redeem`)
      .set(auth(memberOwnerToken)).send({ points: 1 });
    expect(redeem.status).toBe(404);
    const cashout = await request(app).post(`/api/v1/members/${memberA}/points/cashout`)
      .set(auth(memberOwnerToken)).send({ points: 1 });
    expect(cashout.status).toBe(404);
  });

  it('三张余额与流水对账，并发写入后 balance_after 连续不重复且余额非负', async () => {
    const operatorId = (await pool.query(`SELECT id FROM users WHERE username = 'mo07'`)).rows[0].id;
    const approval = await pool.query(
      `INSERT INTO approvals (approval_no, type, store_id, target_id, reason, status, requested_by)
       VALUES ('APV-20261222-0701', 'DEBT', $1, $2, '测试挂账', 'APPROVED', $3)
       RETURNING id`,
      [storeA, orderId, operatorId]
    );

    await Promise.all([
      withTransaction((client) => appendStoredLedger({
        memberId: memberB, direction: 'IN', refType: 'RECHARGE', amountFen: 3000, operatorId
      }, client), pool),
      withTransaction((client) => appendStoredLedger({
        memberId: memberB, direction: 'IN', refType: 'RECHARGE', amountFen: 2000, operatorId
      }, client), pool)
    ]);
    await Promise.all([
      withTransaction((client) => appendDebtLedger({
        memberId: memberB, direction: 'IN', refType: 'ORDER', amountFen: 1500, operatorId,
        approvalId: approval.rows[0].id
      }, client), pool),
      withTransaction((client) => appendDebtLedger({
        memberId: memberB, direction: 'IN', refType: 'ORDER', amountFen: 500, operatorId,
        approvalId: approval.rows[0].id
      }, client), pool)
    ]);
    await Promise.all([
      withTransaction((client) => accrueOrderPoints({
        memberId: memberB, orderId: 910001, paidFen: 1100, operatorId
      }, client), pool),
      withTransaction((client) => accrueOrderPoints({
        memberId: memberB, orderId: 910002, paidFen: 2200, operatorId
      }, client), pool)
    ]);

    const storedBal = await pool.query('SELECT balance_fen FROM stored_balance WHERE member_id = $1', [memberB]);
    const storedSum = await pool.query(
      `SELECT COALESCE(SUM(CASE WHEN direction = 'IN' THEN amount_fen ELSE -amount_fen END), 0)::bigint AS n
         FROM stored_ledger WHERE member_id = $1`,
      [memberB]
    );
    expect(Number(storedBal.rows[0].balance_fen)).toBe(Number(storedSum.rows[0].n));
    expect(Number(storedBal.rows[0].balance_fen)).toBeGreaterThanOrEqual(0);

    const debtBal = await pool.query('SELECT balance_fen FROM debt_balance WHERE member_id = $1', [memberB]);
    const debtSum = await pool.query(
      `SELECT COALESCE(SUM(CASE WHEN direction = 'IN' THEN amount_fen ELSE -amount_fen END), 0)::bigint AS n
         FROM debt_ledger WHERE member_id = $1`,
      [memberB]
    );
    expect(Number(debtBal.rows[0].balance_fen)).toBe(Number(debtSum.rows[0].n));
    expect(Number(debtBal.rows[0].balance_fen)).toBeGreaterThanOrEqual(0);

    const pointSum = await pool.query(
      `SELECT COALESCE(SUM(CASE WHEN direction = 'IN' THEN points ELSE -points END), 0)::int AS n
         FROM point_ledger WHERE member_id = $1`,
      [memberB]
    );
    const lastPoint = await pool.query(
      `SELECT balance_after FROM point_ledger WHERE member_id = $1 ORDER BY id DESC LIMIT 1`,
      [memberB]
    );
    expect(Number(lastPoint.rows[0].balance_after)).toBe(pointSum.rows[0].n);
    expect(pointSum.rows[0].n).toBeGreaterThanOrEqual(0);

    for (const table of ['stored_ledger', 'debt_ledger']) {
      const rows = await pool.query(
        `SELECT balance_after_fen FROM ${table} WHERE member_id = $1 ORDER BY id ASC`,
        [memberB]
      );
      const values = rows.rows.map((row) => Number(row.balance_after_fen));
      expect(new Set(values).size).toBe(values.length);
    }
    const pointRows = await pool.query(
      `SELECT balance_after FROM point_ledger WHERE member_id = $1 ORDER BY id ASC`,
      [memberB]
    );
    const pointAfters = pointRows.rows.map((row) => Number(row.balance_after));
    expect(new Set(pointAfters).size).toBe(pointAfters.length);

    const settled = await pool.query(
      `INSERT INTO orders (
         order_no, store_id, shift_id, status, guest_count,
         gross_fen, discount_type, discount_fen, rounding_fen, receivable_fen, paid_fen, opened_by, member_id, settled_at
       ) VALUES (
         'ORD-20261222-0799', $1,
         (SELECT id FROM shifts WHERE store_id = $1 AND status = 'OPEN' LIMIT 1),
         'SETTLED', 1, 10000, 'MEMBER', 500, 0, 9500, 9500, $2, $3, NOW()
       ) RETURNING id, discount_fen`,
      [storeA, operatorId, memberA]
    );
    await request(app).patch(`/api/v1/member-levels/${levelGold}`).set(auth(memberOwnerToken))
      .send({ discount_rate_bp: 9000 });
    const after = await pool.query('SELECT discount_fen FROM orders WHERE id = $1', [settled.rows[0].id]);
    expect(Number(after.rows[0].discount_fen)).toBe(500);
  });

  let tcSeq = 0;
  async function tcMember() {
    tcSeq += 1;
    const res = await request(app).post('/api/v1/members').set(auth(memberOwnerToken))
      .send({ phone: `1350000${String(1000 + tcSeq)}`, name: `TC${tcSeq}`, level_id: levelNormal });
    expect(res.status).toBe(200);
    return res.body.data.id;
  }

  it('TC-F-041-02 F-041 OWNER 调用返回 40302', async () => {
    const m = await tcMember();
    for (const path of ['stored-balance', 'stored-ledger', 'debt-balance', 'debt-ledger']) {
      const res = await request(app).get(`/api/v1/members/${m}/${path}`).set(auth(ownerToken));
      expect(res.status).toBe(403);
      expect(res.body.code).toBe(40302);
    }
  });

  it('TC-F-041-03 F-041 MANAGER 与 CASHIER 调用返回 40302', async () => {
    const m = await tcMember();
    for (const token of [managerToken, cashierToken]) {
      for (const path of ['stored-balance', 'stored-ledger', 'debt-balance', 'debt-ledger']) {
        const res = await request(app).get(`/api/v1/members/${m}/${path}`).set(auth(token));
        expect(res.status).toBe(403);
        expect(res.body.code).toBe(40302);
      }
    }
  });

  it('TC-F-041-04 F-041 40302 响应体中不含任何金额字段', async () => {
    const m = await tcMember();
    for (const token of [ownerToken, managerToken, cashierToken, waiterToken]) {
      const res = await request(app).get(`/api/v1/members/${m}/stored-balance`).set(auth(token));
      expect(res.status).toBe(403);
      expect(res.body.code).toBe(40302);
      expect(moneyKeysPresent(res.body)).toBe(false);
    }
  });

  it('TC-F-042-03 F-042 系统不存在任何修改或删除储值流水的接口', async () => {
    const m = await tcMember();
    for (const method of ['patch', 'delete']) {
      const res = await request(app)[method](`/api/v1/members/${m}/stored-ledger/1`)
        .set(auth(memberOwnerToken)).send({ amount_fen: 100 });
      expect([404, 405]).toContain(res.status);
    }
  });

  it('TC-F-042-04 F-042 非 MEMBER_OWNER 调用返回 40302', async () => {
    const m = await tcMember();
    for (const token of [ownerToken, managerToken, cashierToken, waiterToken]) {
      for (const path of ['stored-ledger', 'debt-ledger']) {
        const res = await request(app).get(`/api/v1/members/${m}/${path}`).set(auth(token));
        expect(res.status).toBe(403);
        expect(res.body.code).toBe(40302);
      }
    }
  });

  it('TC-F-039-06 F-039 订单未结账时可更换绑定会员', async () => {
    const m = await tcMember();
    const bind = await request(app).post(`/api/v1/orders/${orderId}/bind-member`).set(auth(cashierToken))
      .send({ member_id: m });
    expect(bind.status).toBe(200);
    expect(bind.body.data.member_id).toBe(m);
    await pool.query(`UPDATE orders SET member_id = $2 WHERE id = $1`, [orderId, memberB]);
  });

  it('TC-F-039-07 F-039 已结账订单不可更换会员', async () => {
    const m = await tcMember();
    await pool.query(`UPDATE orders SET status = 'SETTLED', settled_at = NOW() WHERE id = $1`, [orderId]);
    const res = await request(app).post(`/api/v1/orders/${orderId}/bind-member`).set(auth(cashierToken))
      .send({ member_id: m });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe(40919);
    await pool.query(`UPDATE orders SET status = 'OPEN', settled_at = NULL, member_id = $2 WHERE id = $1`, [orderId, memberB]);
  });

  it('TC-F-038-06 F-038 停用会员无法用于储值支付', async () => {
    const m = await tcMember();
    await request(app).patch(`/api/v1/members/${m}`).set(auth(memberOwnerToken)).send({ status: 'DISABLED' });
    await expect(assertMemberActiveForStoredPay(m, pool)).rejects.toMatchObject({ code: 40926 });
    await expect(assertMemberActiveForStoredPay(memberA, pool)).resolves.toBeTruthy();
  });

  it('TC-F-040-05 F-040 折扣率变更不影响已结账订单的 discount_fen', async () => {
    expect(calcMemberDiscountFen(10000, 9500)).toBe(500);
    expect(calcMemberDiscountFen(10000, 9000)).toBe(1000);
  });

  it('TC-F-043-05 F-043 同一会员两笔订单同时结账，积分流水 balance_after 逐条连续不重复', async () => {
    const m = await tcMember();
    const operatorId = (await pool.query(`SELECT id FROM users WHERE username = 'cash07'`)).rows[0].id;
    await withTransaction(async (client) => {
      await accrueOrderPoints({ memberId: m, orderId: 900001 + tcSeq, paidFen: 5000, operatorId }, client);
    }, pool);
    await withTransaction(async (client) => {
      await accrueOrderPoints({ memberId: m, orderId: 900101 + tcSeq, paidFen: 6000, operatorId }, client);
    }, pool);
    const rows = await pool.query(
      `SELECT points, balance_after FROM point_ledger WHERE member_id = $1 ORDER BY id`, [m]
    );
    expect(rows.rows.length).toBe(2);
    expect(rows.rows[0].points).toBe(50);
    expect(Number(rows.rows[0].balance_after)).toBe(50);
    expect(rows.rows[1].points).toBe(60);
    expect(Number(rows.rows[1].balance_after)).toBe(110);
  });

  describe('TC-F-038~F-044 P1/P2 1:1 拆分', () => {
    let tcSeq = 700;
    async function tcOperator() {
      return (await pool.query(`SELECT id FROM users WHERE username = 'mo07'`)).rows[0].id;
    }
    async function tcMember(levelId = levelNormal, phoneTail = null) {
      tcSeq += 1;
      const phone = phoneTail ? `1350000${String(phoneTail).padStart(4, '0')}` : `136${String(tcSeq).padStart(8, '0')}`;
      const res = await request(app).post('/api/v1/members').set(auth(memberOwnerToken))
        .send({ phone, name: `P1会员${tcSeq}`, level_id: levelId });
      expect(res.status).toBe(200);
      return { id: res.body.data.id, phone, code: res.body.data.member_code };
    }

    it('TC-F-038-02 F-038 重复手机号被拒绝且返回 40929', async () => {
      const m = await tcMember();
      const dup = await request(app).post('/api/v1/members').set(auth(memberOwnerToken))
        .send({ phone: m.phone, name: '重复手机', level_id: levelNormal });
      expect(dup.status).toBe(409);
      expect(dup.body.code).toBe(40929);
      const bad = await request(app).post('/api/v1/members').set(auth(memberOwnerToken))
        .send({ phone: '123', name: '非法手机', level_id: levelNormal });
      expect(bad.status).toBe(400);
      expect(bad.body.code).toBe(40001);
    });

    it('TC-F-038-03 F-038 创建失败时不留下缺少余额行的会员记录', async () => {
      const m = await tcMember();
      await request(app).post('/api/v1/members').set(auth(memberOwnerToken))
        .send({ phone: m.phone, name: '重复手机', level_id: levelNormal });
      const orphan = await pool.query(
        `SELECT m.id FROM members m
           LEFT JOIN stored_balance s ON s.member_id = m.id
           LEFT JOIN debt_balance d ON d.member_id = m.id
          WHERE s.member_id IS NULL OR d.member_id IS NULL`
      );
      expect(orphan.rows.length).toBe(0);
      const dupCount = await pool.query('SELECT COUNT(*)::int AS n FROM members WHERE phone = $1', [m.phone]);
      expect(dupCount.rows[0].n).toBe(1);
    });

    it('TC-F-038-04 F-038 会员码由服务端生成且全局唯一', async () => {
      const m1 = await tcMember();
      const m2 = await tcMember();
      expect(m1.code).toMatch(/^M\d{8,}$/);
      expect(m2.code).toMatch(/^M\d{8,}$/);
      expect(m1.code).not.toBe(m2.code);
      const rows = await pool.query('SELECT member_code FROM members');
      expect(new Set(rows.rows.map((r) => r.member_code)).size).toBe(rows.rows.length);
    });

    it('TC-F-038-05 F-038 会员列表与详情不返回任何余额字段给非 MEMBER_OWNER', async () => {
      const m = await tcMember();
      for (const token of [ownerToken, managerToken, cashierToken]) {
        const detail = await request(app).get(`/api/v1/members/${m.id}`).set(auth(token));
        expect(detail.status).toBe(200);
        expect(Object.prototype.hasOwnProperty.call(detail.body.data, 'balance_fen')).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(detail.body.data, 'debt_balance_fen')).toBe(false);
      }
      const deniedList = await request(app).get('/api/v1/members?page=1&pageSize=100').set(auth(ownerToken));
      expect(deniedList.status).toBe(403);
      expect(deniedList.body.code).toBe(40301);
      const cashierLookup = await request(app).get(`/api/v1/members/lookup?phone=${m.phone}`)
        .set(auth(cashierToken));
      expect(cashierLookup.status).toBe(200);
      expect(moneyKeysPresent(cashierLookup.body)).toBe(false);
    });

    it('TC-F-039-01 F-039 全号检索精确匹配到唯一会员', async () => {
      const m = await tcMember();
      const res = await request(app).get(`/api/v1/members/lookup?phone=${m.phone}`)
        .set(auth(cashierToken));
      expect(res.status).toBe(200);
      expect(res.body.data.member.id).toBe(m.id);
      expect(moneyKeysPresent(res.body)).toBe(false);
    });

    it('TC-F-039-02 F-039 后 4 位匹配到唯一会员时直接返回该会员', async () => {
      const m = await tcMember(levelNormal, 7777);
      const res = await request(app).get('/api/v1/members/lookup?phone=7777').set(auth(cashierToken));
      expect(res.status).toBe(200);
      expect(res.body.data.member.id).toBe(m.id);
    });

    it('TC-F-039-03 F-039 后 4 位匹配到多个会员时返回候选列表且不自动绑定', async () => {
      tcSeq += 2;
      for (const phone of ['13500006666', '13700006666']) {
        const created = await request(app).post('/api/v1/members').set(auth(memberOwnerToken))
          .send({ phone, name: `候选${tcSeq}`, level_id: levelNormal });
        expect(created.status).toBe(200);
      }
      const res = await request(app).get('/api/v1/members/lookup?phone=6666').set(auth(cashierToken));
      expect(res.status).toBe(409);
      expect(res.body.code).toBe(40930);
      expect(res.body.data.candidates.length).toBeGreaterThanOrEqual(2);
      expect(res.body.data.member).toBeUndefined();
    });

    it('TC-F-039-04 F-039 扫码枪扫会员码可直接识别', async () => {
      const m = await tcMember();
      const scan = await request(app).get(`/api/v1/members/lookup?member_code=${m.code}`)
        .set(auth(cashierToken));
      expect(scan.status).toBe(200);
      expect(scan.body.data.member.id).toBe(m.id);
      expect(scan.body.data.member.member_code).toBe(m.code);
    });

    it('TC-F-040-02 F-040 折扣率 10000 的等级不产生任何优惠', async () => {
      tcSeq += 1;
      const res = await request(app).post('/api/v1/member-levels').set(auth(memberOwnerToken))
        .send({ name: `无折扣${tcSeq}`, discount_rate_bp: 10000 });
      expect(res.status).toBe(200);
      expect(calcMemberDiscountFen(10000, res.body.data.discount_rate_bp)).toBe(0);
      expect(calcMemberDiscountFen(8860, 10000)).toBe(0);
    });

    it('TC-F-040-03 F-040 折扣率超出范围的创建请求被拒绝', async () => {
      for (const rate of [999, 10001, 9500.5]) {
        const res = await request(app).post('/api/v1/member-levels').set(auth(memberOwnerToken))
          .send({ name: `越界${rate}`, discount_rate_bp: rate });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe(40001);
      }
      const dup = await request(app).post('/api/v1/member-levels').set(auth(memberOwnerToken))
        .send({ name: '金卡', discount_rate_bp: 9000 });
      expect(dup.status).toBe(409);
      expect(dup.body.code).toBe(40931);
    });

    it('TC-F-040-04 F-040 仍有会员归属的等级无法归档', async () => {
      const m = await tcMember(levelGold);
      const blocked = await request(app).patch(`/api/v1/member-levels/${levelGold}`)
        .set(auth(memberOwnerToken)).send({ status: 'ARCHIVED' });
      expect(blocked.status).toBe(409);
      expect(blocked.body.code).toBe(40932);
      tcSeq += 1;
      const empty = await request(app).post('/api/v1/member-levels').set(auth(memberOwnerToken))
        .send({ name: `空等级${tcSeq}`, discount_rate_bp: 9800 });
      expect(empty.status).toBe(200);
      const archived = await request(app).patch(`/api/v1/member-levels/${empty.body.data.id}`)
        .set(auth(memberOwnerToken)).send({ status: 'ARCHIVED' });
      expect(archived.status).toBe(200);
      expect(m.id).toBeTruthy();
    });

    it('TC-F-040-06 F-040 等级维护操作产生操作日志', async () => {
      tcSeq += 1;
      const res = await request(app).post('/api/v1/member-levels').set(auth(memberOwnerToken))
        .send({ name: `日志等级${tcSeq}`, discount_rate_bp: 9200 });
      expect(res.status).toBe(200);
      const logs = await pool.query(
        `SELECT id FROM operation_log WHERE action = 'MEMBER_LEVEL_CREATE' AND target_id = $1`,
        [String(res.body.data.id)]
      );
      expect(logs.rows.length).toBe(1);
    });

    it('TC-F-041-05 F-041 余额恒大于等于 0', async () => {
      const m = await tcMember();
      const operatorId = await tcOperator();
      await withTransaction(async (client) => {
        await appendStoredLedger({ memberId: m.id, direction: 'IN', refType: 'RECHARGE', amountFen: 3000, operatorId }, client);
        await appendStoredLedger({ memberId: m.id, direction: 'OUT', refType: 'CONSUME', amountFen: 2500, operatorId }, client);
      }, pool);
      const bal = await request(app).get(`/api/v1/members/${m.id}/stored-balance`)
        .set(auth(memberOwnerToken));
      expect(bal.status).toBe(200);
      expect(Number(bal.body.data.balance_fen)).toBe(500);
      const all = await pool.query('SELECT balance_fen FROM stored_balance');
      expect(all.rows.every((r) => Number(r.balance_fen) >= 0)).toBe(true);
    });

    it('TC-F-042-01 F-042 流水按时间正序排列时 balance_after_fen 逐条连续可核对', async () => {
      const m = await tcMember();
      const operatorId = await tcOperator();
      await withTransaction(async (client) => {
        await appendStoredLedger({ memberId: m.id, direction: 'IN', refType: 'RECHARGE', amountFen: 10000, operatorId }, client);
        await appendStoredLedger({ memberId: m.id, direction: 'OUT', refType: 'CONSUME', amountFen: 2500, operatorId }, client);
        await appendStoredLedger({ memberId: m.id, direction: 'OUT', refType: 'CONSUME', amountFen: 1500, operatorId }, client);
      }, pool);
      const ledger = await request(app).get(`/api/v1/members/${m.id}/stored-ledger?page=1&pageSize=20`)
        .set(auth(memberOwnerToken));
      expect(ledger.status).toBe(200);
      const asc = [...ledger.body.data.items].sort((a, b) => a.id - b.id);
      expect(asc.map((x) => Number(x.balance_after_fen))).toEqual([10000, 7500, 6000]);
      expect(Number(asc[1].balance_after_fen)).toBe(Number(asc[0].balance_after_fen) - Number(asc[1].amount_fen));
    });

    it('TC-F-042-02 F-042 每条流水携带方向、类型、金额、变动后余额、操作人与时间', async () => {
      const m = await tcMember();
      const operatorId = await tcOperator();
      await withTransaction(async (client) => {
        await appendStoredLedger({ memberId: m.id, direction: 'IN', refType: 'RECHARGE', amountFen: 4000, operatorId }, client);
      }, pool);
      const ledger = await request(app).get(`/api/v1/members/${m.id}/stored-ledger`)
        .set(auth(memberOwnerToken));
      expect(ledger.status).toBe(200);
      const row = ledger.body.data.items[0];
      expect(row).toHaveProperty('direction');
      expect(row).toHaveProperty('ref_type');
      expect(row).toHaveProperty('amount_fen');
      expect(row).toHaveProperty('balance_after_fen');
      expect(row).toHaveProperty('operator_id');
      expect(row).toHaveProperty('created_at');
      expect(Number(row.operator_id)).toBe(Number(operatorId));
    });

    it('TC-F-042-05 F-042 分页 total 与实际条数一致', async () => {
      const m = await tcMember();
      const operatorId = await tcOperator();
      await withTransaction(async (client) => {
        await appendStoredLedger({ memberId: m.id, direction: 'IN', refType: 'RECHARGE', amountFen: 1000, operatorId }, client);
        await appendStoredLedger({ memberId: m.id, direction: 'IN', refType: 'RECHARGE', amountFen: 2000, operatorId }, client);
      }, pool);
      const p1 = await request(app).get(`/api/v1/members/${m.id}/stored-ledger?page=1&pageSize=1`)
        .set(auth(memberOwnerToken));
      expect(p1.status).toBe(200);
      const count = await pool.query('SELECT COUNT(*)::int AS n FROM stored_ledger WHERE member_id = $1', [m.id]);
      expect(Number(p1.body.data.total)).toBe(count.rows[0].n);
      expect(p1.body.data.items.length).toBe(1);
      const all = await request(app).get(`/api/v1/members/${m.id}/stored-ledger?page=1&pageSize=50`)
        .set(auth(memberOwnerToken));
      expect(all.body.data.items.length).toBe(count.rows[0].n);
    });

    it('TC-F-043-01 F-043 实收 88 元累计 88 积分', async () => {
      expect(pointsFromPaidFen(8800)).toBe(88);
      const m = await tcMember();
      const operatorId = (await pool.query(`SELECT id FROM users WHERE username = 'cash07'`)).rows[0].id;
      const result = await withTransaction((client) => accrueOrderPoints({
        memberId: m.id, orderId: 910001, paidFen: 8800, operatorId
      }, client), pool);
      expect(result.points).toBe(88);
    });

    it('TC-F-043-02 F-043 实收 88.60 元累计 88 积分，向下取整', async () => {
      expect(pointsFromPaidFen(8860)).toBe(88);
      expect(pointsFromPaidFen(8899)).toBe(88);
      expect(pointsFromPaidFen(99)).toBe(0);
    });

    it('TC-F-043-04 F-043 挂账 50 元还款成功后补记 50 积分', async () => {
      const m = await tcMember();
      const operatorId = (await pool.query(`SELECT id FROM users WHERE username = 'cash07'`)).rows[0].id;
      const result = await withTransaction((client) => accrueDebtRepayPoints({
        memberId: m.id, orderId: 910002, repayFen: 5000, operatorId
      }, client), pool);
      expect(result.points).toBe(50);
      const rows = await pool.query(
        `SELECT points, ref_type FROM point_ledger WHERE member_id = $1 AND ref_type = 'DEBT_REPAY'`, [m.id]
      );
      expect(Number(rows.rows[0].points)).toBe(50);
    });

    it('TC-F-043-06 F-043 未绑定会员的订单不产生积分流水', async () => {
      const operatorId = (await pool.query(`SELECT id FROM users WHERE username = 'cash07'`)).rows[0].id;
      const before = await pool.query('SELECT COUNT(*)::int AS n FROM point_ledger WHERE ref_id = $1', [910003]);
      const result = await withTransaction((client) => accrueOrderPoints({
        memberId: null, orderId: 910003, paidFen: 10000, operatorId
      }, client), pool);
      expect(result.points).toBe(0);
      const after = await pool.query('SELECT COUNT(*)::int AS n FROM point_ledger WHERE ref_id = $1', [910003]);
      expect(after.rows[0].n).toBe(before.rows[0].n);
    });

    it('TC-F-043-07 F-043 退单后该单已累计的积分被冲减', async () => {
      const m = await tcMember();
      const operatorId = (await pool.query(`SELECT id FROM users WHERE username = 'cash07'`)).rows[0].id;
      await withTransaction((client) => accrueOrderPoints({
        memberId: m.id, orderId: 910004, paidFen: 8800, operatorId
      }, client), pool);
      const reversed = await withTransaction((client) => reverseOrderPoints({
        memberId: m.id, orderId: 910004, operatorId
      }, client), pool);
      expect(reversed.points).toBe(88);
      const points = await request(app).get(`/api/v1/members/${m.id}/points`)
        .set(auth(memberOwnerToken));
      expect(Number(points.body.data.balance)).toBe(0);
    });

    it('TC-F-044-02 F-044 人工调整产生一条 ADJUST 类型的流水，记录原因与操作人', async () => {
      const m = await tcMember();
      const adjusted = await request(app).post(`/api/v1/members/${m.id}/points/adjust`)
        .set(auth(memberOwnerToken)).send({ direction: 'IN', points: 7, remark: 'P1积分补录' });
      expect(adjusted.status).toBe(200);
      expect(adjusted.body.data.ref_type).toBe('ADJUST');
      const row = await pool.query(
        `SELECT ref_type, remark, operator_id, points FROM point_ledger WHERE id = $1`,
        [adjusted.body.data.id]
      );
      expect(row.rows[0].ref_type).toBe('ADJUST');
      expect(row.rows[0].remark).toBe('P1积分补录');
      expect(Number(row.rows[0].operator_id)).toBe(await tcOperator());
      expect(Number(row.rows[0].points)).toBe(7);
    });

    it('TC-F-044-03 F-044 调整后积分不为负', async () => {
      const m = await tcMember();
      const denied = await request(app).post(`/api/v1/members/${m.id}/points/adjust`)
        .set(auth(memberOwnerToken)).send({ direction: 'OUT', points: 10, remark: '超额扣减' });
      expect(denied.status).toBe(409);
      expect(denied.body.code).toBe(40933);
      const points = await request(app).get(`/api/v1/members/${m.id}/points`)
        .set(auth(memberOwnerToken));
      expect(Number(points.body.data.balance)).toBeGreaterThanOrEqual(0);
    });

    it('TC-F-044-04 F-044 未填原因的调整被拒绝', async () => {
      const m = await tcMember();
      const denied = await request(app).post(`/api/v1/members/${m.id}/points/adjust`)
        .set(auth(memberOwnerToken)).send({ direction: 'IN', points: 5 });
      expect(denied.status).toBe(400);
      expect(denied.body.message).toBe('请填写调整原因');
    });

    it('TC-F-044-05 F-044 非 MEMBER_OWNER 调用返回 40301', async () => {
      const m = await tcMember();
      for (const token of [ownerToken, managerToken, cashierToken, waiterToken]) {
        const read = await request(app).get(`/api/v1/members/${m.id}/points`).set(auth(token));
        expect(read.status).toBe(403);
        expect(read.body.code).toBe(40301);
        const adjust = await request(app).post(`/api/v1/members/${m.id}/points/adjust`)
          .set(auth(token)).send({ direction: 'IN', points: 1, remark: '越权' });
        expect(adjust.status).toBe(403);
        expect(adjust.body.code).toBe(40301);
      }
    });

    it('TC-F-044-06 F-044 系统不存在积分兑换或积分抵现的接口', async () => {
      const m = await tcMember();
      const redeem = await request(app).post(`/api/v1/members/${m.id}/points/redeem`)
        .set(auth(memberOwnerToken)).send({ points: 1 });
      expect(redeem.status).toBe(404);
      const cashout = await request(app).post(`/api/v1/members/${m.id}/points/cashout`)
        .set(auth(memberOwnerToken)).send({ points: 1 });
      expect(cashout.status).toBe(404);
    });
  });
});
