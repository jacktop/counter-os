const request = require('supertest');
const {
  createTestPool,
  resetDatabase,
  seedOwner,
  login
} = require('./helpers');
const { hashPassword } = require('../server/utils/password');
const { withTransaction } = require('../server/db/pool');
const { appendStoredLedger } = require('../server/services/ledgers');
const { resetIdempotencyStore } = require('../server/middleware/idempotency');
const { assertCanReview } = require('../server/services/approval-guard');

describe('WP-09 挂账与审批', () => {
  let pool;
  let app;
  let ownerToken;
  let memberOwnerToken;
  let managerToken;
  let manager2Token;
  let cashierToken;
  let cashier2Token;
  let waiterToken;
  let storeA;
  let storeB;
  let item50;
  let item80;
  let tableSeq = 1;
  let memberA;
  let memberB;
  let memberC;
  let ownerId;
  let managerId;
  let cashierId;

  beforeAll(async () => {
    pool = createTestPool();
    await resetDatabase(pool);
    const { migrate } = require('../server/db/migrate');
    await migrate(pool);
    await seedOwner(pool);
    const { createApp } = require('../server/app');
    app = createApp({ pool });
    ownerToken = (await login(app, 'owner', 'Owner1234')).body.data.token;
    ownerId = (await pool.query(`SELECT id FROM users WHERE username = 'owner'`)).rows[0].id;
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

  async function openReadyOrder(itemId, token = cashierToken, storeId = storeA) {
    const tableNo = `D${String(tableSeq).padStart(2, '0')}`;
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

  function managerTokenFor(storeId) {
    return Number(storeId) === Number(storeB) ? manager2Token : managerToken;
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

  async function recharge(memberId, amountFen) {
    const operatorId = (await pool.query(`SELECT id FROM users WHERE username = 'mo09'`)).rows[0].id;
    await withTransaction(async (client) => {
      await appendStoredLedger({
        memberId, direction: 'IN', refType: 'RECHARGE', amountFen, operatorId
      }, client);
    }, pool);
  }

  it('准备门店、角色、菜品与会员', async () => {
    const store = await request(app).post('/api/v1/stores').set(auth(ownerToken))
      .send({ code: 'AP09', name: '审批店', business_day_cutoff: '03:00' });
    storeA = store.body.data.id;
    const store2 = await request(app).post('/api/v1/stores').set(auth(ownerToken))
      .send({ code: 'AP9B', name: '他店', business_day_cutoff: '03:00' });
    storeB = store2.body.data.id;
    const passwordHash = await hashPassword('Pass1234');
    await pool.query(
      `INSERT INTO users (username, password_hash, display_name, role, store_id, status) VALUES
        ('mo09', $1, '老板娘', 'MEMBER_OWNER', NULL, 'ACTIVE'),
        ('mgr09', $1, '店长', 'MANAGER', $2, 'ACTIVE'),
        ('mgr09b', $1, '他店店长', 'MANAGER', $3, 'ACTIVE'),
        ('cash09', $1, '收银', 'CASHIER', $2, 'ACTIVE'),
        ('cash09b', $1, '收银乙', 'CASHIER', $2, 'ACTIVE'),
        ('wait09', $1, '服务员', 'WAITER', $2, 'ACTIVE')`,
      [passwordHash, storeA, storeB]
    );
    memberOwnerToken = await tokenOf('mo09');
    managerToken = await tokenOf('mgr09');
    manager2Token = await tokenOf('mgr09b');
    cashierToken = await tokenOf('cash09');
    cashier2Token = await tokenOf('cash09b');
    waiterToken = await tokenOf('wait09');
    managerId = (await pool.query(`SELECT id FROM users WHERE username = 'mgr09'`)).rows[0].id;
    cashierId = (await pool.query(`SELECT id FROM users WHERE username = 'cash09'`)).rows[0].id;
    await request(app).post('/api/v1/shifts/open').set(auth(cashierToken)).send({ opening_cash: 200 });
    await request(app).post('/api/v1/shifts/open').set(auth(manager2Token)).send({ opening_cash: 200 });

    const cat = await request(app).post('/api/v1/menu/categories').set(auth(ownerToken))
      .send({ name: '审批菜', sort_order: 1 });
    async function makeItem(code, name, price, storeId, mgrTok) {
      const created = await request(app).post('/api/v1/menu/items').set(auth(ownerToken))
        .send({ category_id: cat.body.data.id, code, name, unit: '份', price, is_seasonal: false });
      const listed = await request(app).get(`/api/v1/menu/store-items?store_id=${storeId}`).set(auth(mgrTok));
      const row = listed.body.data.items.find((item) => item.item_id === created.body.data.id);
      await request(app).patch(`/api/v1/menu/store-items/${row.id}`).set(auth(mgrTok)).send({ listed: true });
      return created.body.data.id;
    }
    item50 = await makeItem('D50', '五十菜', 50, storeA, managerToken);
    item80 = await makeItem('D80', '八十菜', 80, storeA, managerToken);
    await makeItem('D50B', '他店五十', 50, storeB, manager2Token);

    const level = await request(app).post('/api/v1/member-levels').set(auth(memberOwnerToken))
      .send({ name: '普通09', discount_rate_bp: 10000 });
    async function makeMember(phone) {
      const res = await request(app).post('/api/v1/members').set(auth(memberOwnerToken))
        .send({ phone, name: phone.slice(-4), level_id: level.body.data.id });
      expect(res.status).toBe(200);
      return res.body.data.id;
    }
    memberA = await makeMember('13800009001');
    memberB = await makeMember('13800009002');
    memberC = await makeMember('13800009003');
  });

  it('F-052 审批守卫对三类申请一致，禁止自批与跨店', async () => {
    expect(() => assertCanReview({ role: 'CASHIER', id: 1, store_id: storeA }, { requested_by: 2, store_id: storeA }))
      .toThrow(/无权限/);
    expect(() => assertCanReview({ role: 'WAITER', id: 1, store_id: storeA }, { requested_by: 2, store_id: storeA }))
      .toThrow(/无权限/);
    expect(() => assertCanReview({ role: 'MANAGER', id: managerId, store_id: storeA }, { requested_by: managerId, store_id: storeA }))
      .toThrow(/不可审批自己提交的申请/);
    expect(() => assertCanReview({ role: 'OWNER', id: ownerId, store_id: null }, { requested_by: ownerId, store_id: storeA }))
      .toThrow(/不可审批自己提交的申请/);
    expect(() => assertCanReview({ role: 'MANAGER', id: managerId, store_id: storeA }, { requested_by: cashierId, store_id: storeB }))
      .toThrow(/无权限/);
    expect(() => assertCanReview({ role: 'OWNER', id: ownerId, store_id: null }, { requested_by: cashierId, store_id: storeB }))
      .not.toThrow();

    const debtOrder = await openReadyOrder(item50);
    await bind(debtOrder.orderId, memberA);
    const debtApply = await request(app).post('/api/v1/approvals/debt').set(auth(cashierToken))
      .set('Idempotency-Key', idem('debt-guard'))
      .send({ order_id: debtOrder.orderId, amount: 50, reason: '储值不足挂账' });
    expect(debtApply.status).toBe(200);
    expect(debtApply.body.data.approval_no).toMatch(/^APV-\d{8}-\d{4}$/);

    const settled = await openReadyOrder(item50);
    await settleCash(settled.orderId, 50);
    const voidApply = await request(app).post('/api/v1/approvals/void-order').set(auth(cashierToken))
      .send({ order_id: settled.orderId, reason: '顾客退单' });
    const reopenApply = await request(app).post('/api/v1/approvals/reopen-order').set(auth(cashierToken))
      .send({ order_id: settled.orderId, reason: '结错重开' });
    expect(voidApply.status).toBe(200);
    expect(reopenApply.status).toBe(200);

    for (const id of [debtApply.body.data.id, voidApply.body.data.id, reopenApply.body.data.id]) {
      const cashierDeny = await request(app).post(`/api/v1/approvals/${id}/approve`).set(auth(cashierToken))
        .send({ comment: '自批' });
      expect(cashierDeny.status).toBe(403);
      expect(cashierDeny.body.code).toBe(40301);
      const waiterDeny = await request(app).post(`/api/v1/approvals/${id}/approve`).set(auth(waiterToken))
        .send({ comment: '服务员批' });
      expect(waiterDeny.status).toBe(403);
      expect(waiterDeny.body.code).toBe(40301);
    }

    const mgrApply = await request(app).post('/api/v1/approvals/void-order').set(auth(managerToken))
      .send({ order_id: settled.orderId, reason: '店长自己申请' });
    expect(mgrApply.status).toBe(409);
    expect(mgrApply.body.code).toBe(40939);

    const other = await openReadyOrder(item50);
    await settleCash(other.orderId, 50);
    const mgrOwn = await request(app).post('/api/v1/approvals/void-order').set(auth(managerToken))
      .send({ order_id: other.orderId, reason: '店长发起退单' });
    expect(mgrOwn.status).toBe(200);
    const selfApprove = await request(app).post(`/api/v1/approvals/${mgrOwn.body.data.id}/approve`)
      .set(auth(managerToken)).send({ comment: '自批' });
    expect(selfApprove.status).toBe(409);
    expect(selfApprove.body.code).toBe(40935);

    const ownerTarget = await openReadyOrder(item50);
    await settleCash(ownerTarget.orderId, 50);
    await pool.query(
      `INSERT INTO approvals (approval_no, type, store_id, target_id, reason, status, requested_by)
       VALUES ('APV-20990101-0001', 'VOID_ORDER', $1, $2, '老板自提', 'PENDING', $3)`,
      [storeA, ownerTarget.orderId, ownerId]
    );
    const ownerSelfId = (await pool.query(`SELECT id FROM approvals WHERE approval_no = 'APV-20990101-0001'`)).rows[0].id;
    const ownerSelf = await request(app).post(`/api/v1/approvals/${ownerSelfId}/approve`)
      .set(auth(ownerToken)).send({ comment: '自批' });
    expect(ownerSelf.status).toBe(409);
    expect(ownerSelf.body.code).toBe(40935);

    const cross = await request(app).post(`/api/v1/approvals/${debtApply.body.data.id}/approve`)
      .set(auth(manager2Token)).send({ comment: '跨店' });
    expect(cross.status).toBe(403);
    expect(cross.body.code).toBe(40301);

    const ownerOk = await request(app).post(`/api/v1/approvals/${debtApply.body.data.id}/approve`)
      .set(auth(ownerToken)).send({ comment: '老板代批' });
    expect(ownerOk.status).toBe(200);
    expect(ownerOk.body.data.status).toBe('APPROVED');
    expect(JSON.stringify(ownerOk.body)).not.toMatch(/debt_balance|balance_fen/);
  });

  it('F-045 挂账申请保持 OPEN，批准结平，驳回不改余额，超限不泄露', async () => {
    const unbound = await openReadyOrder(item50);
    const noMember = await request(app).post('/api/v1/approvals/debt').set(auth(cashierToken))
      .send({ order_id: unbound.orderId, amount: 50, reason: '未绑定' });
    expect(noMember.status).toBe(409);
    expect(noMember.body.code).toBe(40924);

    const over = await openReadyOrder(item50);
    await bind(over.orderId, memberB);
    const overApply = await request(app).post('/api/v1/approvals/debt').set(auth(cashierToken))
      .send({ order_id: over.orderId, amount: 80, reason: '超额' });
    expect(overApply.status).toBe(409);
    expect(overApply.body.code).toBe(40923);

    const closed = await openReadyOrder(item50);
    await bind(closed.orderId, memberB);
    await settleCash(closed.orderId, 50);
    const closedApply = await request(app).post('/api/v1/approvals/debt').set(auth(cashierToken))
      .send({ order_id: closed.orderId, amount: 10, reason: '已结账' });
    expect(closedApply.status).toBe(409);
    expect(closedApply.body.code).toBe(40919);

    const order = await openReadyOrder(item50);
    await bind(order.orderId, memberB);
    const apply = await request(app).post('/api/v1/approvals/debt').set(auth(cashierToken))
      .set('Idempotency-Key', idem('debt-ok'))
      .send({ order_id: order.orderId, amount: 50, reason: '会员要求挂账' });
    expect(apply.status).toBe(200);
    const stillOpen = await pool.query('SELECT status, paid_fen FROM orders WHERE id = $1', [order.orderId]);
    expect(stillOpen.rows[0].status).toBe('OPEN');
    expect(Number(stillOpen.rows[0].paid_fen)).toBe(0);

    const pendingView = await request(app).get(`/api/v1/approvals/${apply.body.data.id}`).set(auth(managerToken));
    expect(pendingView.status).toBe(200);
    expect(pendingView.body.data.amount_fen).toBe(5000);
    expect(pendingView.body.data.amount).toBe(50);
    expect(JSON.stringify(pendingView.body)).not.toMatch(/debt_balance|balance_fen/);

    const approved = await request(app).post(`/api/v1/approvals/${apply.body.data.id}/approve`)
      .set(auth(managerToken)).send({ comment: '同意挂账' });
    expect(approved.status).toBe(200);
    expect(JSON.stringify(approved.body)).not.toMatch(/debt_balance|balance_fen/);
    const debt = await pool.query('SELECT balance_fen FROM debt_balance WHERE member_id = $1', [memberB]);
    expect(Number(debt.rows[0].balance_fen)).toBe(5000);
    const paid = await pool.query('SELECT paid_fen, debt_fen, status FROM orders WHERE id = $1', [order.orderId]);
    expect(Number(paid.rows[0].paid_fen)).toBe(5000);
    expect(Number(paid.rows[0].debt_fen)).toBe(5000);
    expect(paid.rows[0].status).toBe('OPEN');
    const pays = await request(app).get(`/api/v1/orders/${order.orderId}/payments`).set(auth(cashierToken));
    expect(pays.body.data.items.some((row) => row.method === 'DEBT' && row.amount_fen === 5000)).toBe(true);
    const ledger = await pool.query(
      `SELECT approval_id, direction, amount_fen FROM debt_ledger WHERE member_id = $1 AND direction = 'IN'`,
      [memberB]
    );
    expect(ledger.rows[0].approval_id).toBe(apply.body.data.id);
    const settled = await request(app).post(`/api/v1/orders/${order.orderId}/settle`).set(auth(cashierToken)).send({});
    expect(settled.status).toBe(200);

    const rejectOrder = await openReadyOrder(item50);
    await bind(rejectOrder.orderId, memberC);
    const rejectApply = await request(app).post('/api/v1/approvals/debt').set(auth(cashierToken))
      .send({ order_id: rejectOrder.orderId, amount: 50, reason: '先申请再驳回' });
    const rejected = await request(app).post(`/api/v1/approvals/${rejectApply.body.data.id}/reject`)
      .set(auth(managerToken)).send({ comment: '请改现金' });
    expect(rejected.status).toBe(200);
    const afterReject = await pool.query('SELECT status FROM orders WHERE id = $1', [rejectOrder.orderId]);
    expect(afterReject.rows[0].status).toBe('OPEN');
    const debtC = await pool.query('SELECT balance_fen FROM debt_balance WHERE member_id = $1', [memberC]);
    expect(Number(debtC.rows[0].balance_fen)).toBe(0);

    await pool.query(`UPDATE system_config SET value = '6000' WHERE key = 'debt.limit_fen'`);
    const raceA = await openReadyOrder(item50);
    const raceB = await openReadyOrder(item50);
    await bind(raceA.orderId, memberC);
    await bind(raceB.orderId, memberC);
    const a1 = await request(app).post('/api/v1/approvals/debt').set(auth(cashierToken))
      .send({ order_id: raceA.orderId, amount: 50, reason: '并发甲' });
    const a2 = await request(app).post('/api/v1/approvals/debt').set(auth(cashier2Token))
      .send({ order_id: raceB.orderId, amount: 50, reason: '并发乙' });
    const [r1, r2] = await Promise.all([
      request(app).post(`/api/v1/approvals/${a1.body.data.id}/approve`).set(auth(managerToken)).send({ comment: '批甲' }),
      request(app).post(`/api/v1/approvals/${a2.body.data.id}/approve`).set(auth(ownerToken)).send({ comment: '批乙' })
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    const loser = r1.status === 409 ? r1 : r2;
    expect(loser.body.code).toBe(40934);
    expect(loser.body.message).toBe('该会员挂账已达上限，请先还款');
    expect(JSON.stringify(loser.body)).not.toMatch(/5000|50\.00|6000|balance/);
    const afterRace = await pool.query('SELECT balance_fen FROM debt_balance WHERE member_id = $1', [memberC]);
    expect(Number(afterRace.rows[0].balance_fen)).toBe(5000);
    expect(Number(afterRace.rows[0].balance_fen)).toBeLessThanOrEqual(6000);
    await pool.query(`UPDATE system_config SET value = '50000' WHERE key = 'debt.limit_fen'`);
  });

  it('F-046/F-047 还款条件扣减、储值还款、积分、隔离与流水连续', async () => {
    const levelId = (await pool.query(`SELECT id FROM member_levels WHERE name = '普通09'`)).rows[0].id;
    const fresh = await request(app).post('/api/v1/members').set(auth(memberOwnerToken))
      .send({ phone: '13800009099', name: '无挂账', level_id: levelId });
    const none = await request(app).post(`/api/v1/members/${fresh.body.data.id}/debt/repay`).set(auth(cashierToken))
      .send({ amount: 10, method: 'CASH' });
    expect(none.status).toBe(409);
    expect(none.body.code).toBe(40937);

    const zero = await request(app).post(`/api/v1/members/${memberB}/debt/repay`).set(auth(cashierToken))
      .send({ amount: 0, method: 'CASH' });
    expect(zero.status).toBe(400);
    expect(zero.body.code).toBe(40001);

    const over = await request(app).post(`/api/v1/members/${memberB}/debt/repay`).set(auth(managerToken))
      .send({ amount: 80, method: 'CASH' });
    expect(over.status).toBe(409);
    expect(over.body.code).toBe(40936);
    expect(over.body.message).toBe('还款金额超过挂账余额');
    expect(JSON.stringify(over.body)).not.toMatch(/5000|50\.00|balance/);

    const waiterDeny = await request(app).post(`/api/v1/members/${memberB}/debt/repay`).set(auth(waiterToken))
      .send({ amount: 10, method: 'CASH' });
    expect(waiterDeny.status).toBe(403);

    const repay = await request(app).post(`/api/v1/members/${memberB}/debt/repay`).set(auth(cashierToken))
      .set('Idempotency-Key', idem('repay-1'))
      .send({ amount: 20, method: 'CASH' });
    expect(repay.status).toBe(200);
    expect(JSON.stringify(repay.body)).not.toMatch(/balance_fen|debt_balance/);
    const after = await pool.query('SELECT balance_fen FROM debt_balance WHERE member_id = $1', [memberB]);
    expect(Number(after.rows[0].balance_fen)).toBe(3000);
    const points = await pool.query(
      `SELECT points, operator_id FROM point_ledger WHERE member_id = $1 AND ref_type = 'DEBT_REPAY' ORDER BY id DESC LIMIT 1`,
      [memberB]
    );
    expect(Number(points.rows[0].points)).toBe(20);
    expect(points.rows[0].operator_id).toBeTruthy();

    await recharge(memberB, 4000);
    const storedRepay = await request(app).post(`/api/v1/members/${memberB}/debt/repay`)
      .set(auth(memberOwnerToken)).send({ amount: 30, method: 'STORED' });
    expect(storedRepay.status).toBe(200);
    const stored = await pool.query('SELECT balance_fen FROM stored_balance WHERE member_id = $1', [memberB]);
    expect(Number(stored.rows[0].balance_fen)).toBe(1000);
    const debtLeft = await pool.query('SELECT balance_fen FROM debt_balance WHERE member_id = $1', [memberB]);
    expect(Number(debtLeft.rows[0].balance_fen)).toBe(0);

    await pool.query('UPDATE debt_balance SET balance_fen = 5000 WHERE member_id = $1', [memberC]);
    await pool.query(
      `INSERT INTO debt_ledger (member_id, direction, ref_type, amount_fen, balance_after_fen, approval_id, operator_id)
       VALUES ($1, 'IN', 'ORDER', 5000, 5000, (SELECT id FROM approvals WHERE type = 'DEBT' AND status = 'APPROVED' LIMIT 1), $2)`,
      [memberC, cashierId]
    );
    const [p1, p2] = await Promise.all([
      request(app).post(`/api/v1/members/${memberC}/debt/repay`).set(auth(cashierToken)).send({ amount: 40, method: 'WECHAT' }),
      request(app).post(`/api/v1/members/${memberC}/debt/repay`).set(auth(cashier2Token)).send({ amount: 40, method: 'ALIPAY' })
    ]);
    expect([p1.status, p2.status].sort()).toEqual([200, 409]);
    const raceDebt = await pool.query('SELECT balance_fen FROM debt_balance WHERE member_id = $1', [memberC]);
    expect(Number(raceDebt.rows[0].balance_fen)).toBe(1000);
    expect(Number(raceDebt.rows[0].balance_fen)).toBeGreaterThanOrEqual(0);

    await pool.query('UPDATE stored_balance SET balance_fen = 500 WHERE member_id = $1', [memberC]);
    const storedShort = await request(app).post(`/api/v1/members/${memberC}/debt/repay`)
      .set(auth(cashierToken)).send({ amount: 10, method: 'STORED' });
    expect(storedShort.status).toBe(409);
    expect(storedShort.body.code).toBe(40925);
    expect(JSON.stringify(storedShort.body)).not.toMatch(/500|5\.00|balance/);

    const bal = await request(app).get(`/api/v1/members/${memberB}/debt-balance`).set(auth(memberOwnerToken));
    expect(bal.status).toBe(200);
    const sum = await pool.query(
      `SELECT COALESCE(SUM(CASE WHEN direction = 'IN' THEN amount_fen ELSE -amount_fen END),0)::bigint AS n
         FROM debt_ledger WHERE member_id = $1`,
      [memberB]
    );
    expect(Number(bal.body.data.balance_fen)).toBe(Number(sum.rows[0].n));
    const ledger = await request(app).get(`/api/v1/members/${memberB}/debt-ledger?page=1&pageSize=50`)
      .set(auth(memberOwnerToken));
    const asc = [...ledger.body.data.items].sort((a, b) => a.id - b.id);
    expect(asc.filter((row) => row.direction === 'IN').every((row) => row.approval_id)).toBe(true);
    for (let i = 1; i < asc.length; i += 1) {
      const prev = Number(asc[i - 1].balance_after_fen);
      const delta = asc[i].direction === 'IN' ? Number(asc[i].amount_fen) : -Number(asc[i].amount_fen);
      expect(Number(asc[i].balance_after_fen)).toBe(prev + delta);
    }
    for (const token of [ownerToken, managerToken, cashierToken, waiterToken]) {
      const denied = await request(app).get(`/api/v1/members/${memberB}/debt-balance`).set(auth(token));
      expect(denied.status).toBe(403);
      expect(denied.body.code).toBe(40302);
      expect(JSON.stringify(denied.body)).not.toMatch(/balance_fen|"amount"|debt/);
    }
  });

  it('F-048/F-049/F-050 退单重开申请、整单冲正与并发只作废一次', async () => {
    const openOrder = await openReadyOrder(item50);
    const openApply = await request(app).post('/api/v1/approvals/void-order').set(auth(cashierToken))
      .send({ order_id: openOrder.orderId, reason: '未结账' });
    expect(openApply.status).toBe(409);
    expect(openApply.body.code).toBe(40938);

    const noReason = await request(app).post('/api/v1/approvals/void-order').set(auth(cashierToken))
      .send({ order_id: openOrder.orderId, reason: '' });
    expect(noReason.status).toBe(400);

    const combo = await openReadyOrder(item80);
    await bind(combo.orderId, memberA);
    await recharge(memberA, 3000);
    await request(app).post(`/api/v1/orders/${combo.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'STORED', amount: 30 });
    const debtApply = await request(app).post('/api/v1/approvals/debt').set(auth(cashierToken))
      .send({ order_id: combo.orderId, amount: 20, reason: '组合挂账' });
    await request(app).post(`/api/v1/approvals/${debtApply.body.data.id}/approve`)
      .set(auth(managerToken)).send({ comment: '挂账通过' });
    await request(app).post(`/api/v1/orders/${combo.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'CASH', amount: 10, tendered: 10 });
    await request(app).post(`/api/v1/orders/${combo.orderId}/payments`).set(auth(cashierToken))
      .send({ method: 'WECHAT', amount: 20, channel_ref: 'WX09' });
    const settled = await request(app).post(`/api/v1/orders/${combo.orderId}/settle`).set(auth(cashierToken)).send({});
    expect(settled.status).toBe(200);
    const pointsBefore = await pool.query(
      `SELECT COALESCE(SUM(CASE WHEN direction = 'IN' THEN points ELSE -points END),0)::int AS n
         FROM point_ledger WHERE member_id = $1`,
      [memberA]
    );

    const voidApply = await request(app).post('/api/v1/approvals/void-order').set(auth(cashierToken))
      .set('Idempotency-Key', idem('void-1'))
      .send({ order_id: combo.orderId, reason: '整单退' });
    expect(voidApply.status).toBe(200);
    const stillSettled = await pool.query('SELECT status FROM orders WHERE id = $1', [combo.orderId]);
    expect(stillSettled.rows[0].status).toBe('SETTLED');
    const dup = await request(app).post('/api/v1/approvals/void-order').set(auth(cashierToken))
      .send({ order_id: combo.orderId, reason: '再申请一次' });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe(40939);

    const listed = await request(app).get('/api/v1/approvals?status=PENDING').set(auth(managerToken));
    expect(listed.body.data.items.some((row) => row.id === voidApply.body.data.id)).toBe(true);

    const reopenApply = await request(app).post('/api/v1/approvals/reopen-order').set(auth(cashierToken))
      .send({ order_id: combo.orderId, reason: '同时申请重开' });
    expect(reopenApply.status).toBe(200);

    const storedBefore = await pool.query('SELECT balance_fen FROM stored_balance WHERE member_id = $1', [memberA]);
    const debtBefore = await pool.query('SELECT balance_fen FROM debt_balance WHERE member_id = $1', [memberA]);
    const [c1, c2] = await Promise.all([
      request(app).post(`/api/v1/approvals/${voidApply.body.data.id}/approve`).set(auth(managerToken))
        .send({ comment: '同意退单', refund_note: '现金已线下退回' }),
      request(app).post(`/api/v1/approvals/${reopenApply.body.data.id}/approve`).set(auth(ownerToken))
        .send({ comment: '同意重开', refund_note: '扫码已线下退回' })
    ]);
    expect([c1.status, c2.status].filter((s) => s === 200).length).toBe(1);
    const voided = await pool.query('SELECT status, void_reason FROM orders WHERE id = $1', [combo.orderId]);
    expect(voided.rows[0].status).toBe('VOIDED');
    const detail = await request(app).get(`/api/v1/orders/${combo.orderId}`).set(auth(cashierToken));
    expect(detail.status).toBe(200);
    expect(detail.body.data.status).toBe('VOIDED');
    expect(detail.body.data.payments.length).toBe(4);
    expect(detail.body.data.payments.every((row) => row.status === 'REFUNDED')).toBe(true);
    const cashPay = detail.body.data.payments.find((row) => row.method === 'CASH');
    expect(cashPay.refund_note).toBeTruthy();

    const storedAfter = await pool.query('SELECT balance_fen FROM stored_balance WHERE member_id = $1', [memberA]);
    expect(Number(storedAfter.rows[0].balance_fen)).toBe(Number(storedBefore.rows[0].balance_fen) + 3000);
    const storedIn = await pool.query(
      `SELECT COUNT(*)::int AS n FROM stored_ledger WHERE member_id = $1 AND direction = 'IN' AND ref_type = 'REFUND'`,
      [memberA]
    );
    expect(storedIn.rows[0].n).toBe(1);
    const debtAfter = await pool.query('SELECT balance_fen FROM debt_balance WHERE member_id = $1', [memberA]);
    expect(Number(debtAfter.rows[0].balance_fen)).toBe(Number(debtBefore.rows[0].balance_fen) - 2000);
    const debtOut = await pool.query(
      `SELECT COUNT(*)::int AS n FROM debt_ledger WHERE member_id = $1 AND direction = 'OUT' AND ref_type = 'VOID'`,
      [memberA]
    );
    expect(debtOut.rows[0].n).toBe(1);
    const pointsAfter = await pool.query(
      `SELECT COALESCE(SUM(CASE WHEN direction = 'IN' THEN points ELSE -points END),0)::int AS n
         FROM point_ledger WHERE member_id = $1`,
      [memberA]
    );
    expect(pointsAfter.rows[0].n).toBe(pointsBefore.rows[0].n - 80);

    const addAfter = await request(app).post(`/api/v1/orders/${combo.orderId}/lines`).set(auth(cashierToken))
      .send({ item_id: item50, quantity: 1 });
    expect(addAfter.status).toBe(409);

    const repayThenVoid = await openReadyOrder(item50);
    await bind(repayThenVoid.orderId, memberB);
    const repayDebtApply = await request(app).post('/api/v1/approvals/debt').set(auth(cashierToken))
      .send({ order_id: repayThenVoid.orderId, amount: 50, reason: '先挂账再还款' });
    await request(app).post(`/api/v1/approvals/${repayDebtApply.body.data.id}/approve`)
      .set(auth(managerToken)).send({ comment: '挂账' });
    await request(app).post(`/api/v1/orders/${repayThenVoid.orderId}/settle`).set(auth(cashierToken)).send({});
    await request(app).post(`/api/v1/members/${memberB}/debt/repay`).set(auth(cashierToken))
      .send({ amount: 20, method: 'CASH' });
    const repayVoid = await request(app).post('/api/v1/approvals/void-order').set(auth(cashierToken))
      .send({ order_id: repayThenVoid.orderId, reason: '还款后退单' });
    const repayVoidOk = await request(app).post(`/api/v1/approvals/${repayVoid.body.data.id}/approve`)
      .set(auth(managerToken)).send({ comment: '同意', refund_note: '余款线下处理' });
    expect(repayVoidOk.status).toBe(200);
    const debtAfterRepayVoid = await pool.query('SELECT balance_fen FROM debt_balance WHERE member_id = $1', [memberB]);
    expect(Number(debtAfterRepayVoid.rows[0].balance_fen)).toBe(0);

    const reopenOnly = await openReadyOrder(item50);
    await settleCash(reopenOnly.orderId, 50);
    const tableBefore = await pool.query('SELECT status FROM dining_tables WHERE id = $1', [reopenOnly.tableId]);
    expect(tableBefore.rows[0].status).toBe('FREE');
    const reopen = await request(app).post('/api/v1/approvals/reopen-order').set(auth(cashierToken))
      .send({ order_id: reopenOnly.orderId, reason: '重开点餐' });
    const cashierApprove = await request(app).post(`/api/v1/approvals/${reopen.body.data.id}/approve`)
      .set(auth(cashierToken)).send({ comment: '收银自批' });
    expect(cashierApprove.status).toBe(403);
    const reopenOk = await request(app).post(`/api/v1/approvals/${reopen.body.data.id}/approve`)
      .set(auth(managerToken)).send({ comment: '同意重开' });
    expect(reopenOk.status).toBe(200);
    const reopenOrder = await pool.query('SELECT status FROM orders WHERE id = $1', [reopenOnly.orderId]);
    expect(reopenOrder.rows[0].status).toBe('VOIDED');
    const tableAfter = await pool.query('SELECT status, current_order_id FROM dining_tables WHERE id = $1', [reopenOnly.tableId]);
    expect(tableAfter.rows[0].status).toBe('FREE');
    const again = await request(app).get(`/api/v1/orders/${reopenOnly.orderId}`).set(auth(cashierToken));
    expect(again.body.data.status).toBe('VOIDED');
  });

  it('F-051/F-053 审批列表权限、分页、待办正序且无改删接口', async () => {
    const cashierList = await request(app).get('/api/v1/approvals?page=1&pageSize=50').set(auth(cashierToken));
    expect(cashierList.status).toBe(200);
    expect(cashierList.body.data.items.every((row) => row.requested_by === cashierId)).toBe(true);
    expect(cashierList.body.data.total).toBe(cashierList.body.data.items.length);

    const mgrList = await request(app).get('/api/v1/approvals?page=1&pageSize=100').set(auth(managerToken));
    expect(mgrList.body.data.items.every((row) => Number(row.store_id) === Number(storeA))).toBe(true);
    const ownerList = await request(app).get('/api/v1/approvals?page=1&pageSize=100').set(auth(ownerToken));
    expect(ownerList.body.data.total).toBeGreaterThanOrEqual(mgrList.body.data.total);
    const processed = ownerList.body.data.items.find((row) => row.status !== 'PENDING');
    expect(processed.reviewed_by).toBeTruthy();
    expect(processed.reviewed_at).toBeTruthy();
    expect(processed.review_comment).toBeTruthy();
    expect(processed.type).toBeTruthy();
    expect(processed.target_id).toBeTruthy();
    expect(processed.requested_at).toBeTruthy();

    const waiterList = await request(app).get('/api/v1/approvals').set(auth(waiterToken));
    expect(waiterList.status).toBe(403);
    const moList = await request(app).get('/api/v1/approvals').set(auth(memberOwnerToken));
    expect(moList.status).toBe(403);

    const pendingCashier = await request(app).get('/api/v1/approvals/pending').set(auth(cashierToken));
    expect(pendingCashier.status).toBe(403);
    const pending = await request(app).get('/api/v1/approvals/pending').set(auth(managerToken));
    expect(pending.status).toBe(200);
    expect(pending.body.data.items.every((row) => row.status === 'PENDING')).toBe(true);
    const times = pending.body.data.items.map((row) => new Date(row.requested_at).getTime());
    expect(times).toEqual([...times].sort((a, b) => a - b));

    const patch = await request(app).patch(`/api/v1/approvals/${processed.id}`).set(auth(ownerToken)).send({ reason: '改' });
    expect([404, 405]).toContain(patch.status);
    const del = await request(app).delete(`/api/v1/approvals/${processed.id}`).set(auth(ownerToken));
    expect([404, 405]).toContain(del.status);

    const page = await request(app).get('/api/v1/approvals?page=1&pageSize=2').set(auth(ownerToken));
    expect(page.body.data.items.length).toBeLessThanOrEqual(2);
    const count = await pool.query('SELECT COUNT(*)::int AS n FROM approvals');
    expect(page.body.data.total).toBe(count.rows[0].n);
  });
});
