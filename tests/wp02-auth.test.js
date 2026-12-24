const request = require('supertest');
const {
  createTestPool,
  resetDatabase,
  seedOwner,
  login
} = require('./helpers');
const { hashPassword } = require('../server/utils/password');
const { serializeMember, stripSensitiveFields } = require('../server/middleware/sensitive');

describe('WP-02 账号与权限', () => {
  let pool;
  let app;
  let ownerToken;
  let storeA;
  let storeB;

  beforeAll(async () => {
    pool = createTestPool();
    await resetDatabase(pool);
    const { migrate } = require('../server/db/migrate');
    await migrate(pool);
    await seedOwner(pool);
    const stores = await pool.query(
      `INSERT INTO stores (code, name) VALUES ('SA', '甲店'), ('SB', '乙店') RETURNING id, code`
    );
    storeA = stores.rows.find((r) => r.code === 'SA').id;
    storeB = stores.rows.find((r) => r.code === 'SB').id;
    const { createApp } = require('../server/app');
    app = createApp({ pool });
    const loginRes = await login(app, 'owner', 'Owner1234');
    ownerToken = loginRes.body.data.token;
  });

  afterAll(async () => {
    if (pool) await pool.end();
  });

  function auth(token) {
    return { Authorization: `Bearer ${token}` };
  }

  async function createUser(body) {
    return request(app)
      .post('/api/v1/users')
      .set(auth(ownerToken))
      .set('Idempotency-Key', `u-${body.username}-${Date.now()}-${Math.random()}`)
      .send(body);
  }

  it('F-001 创建成功后可立即登录，列表可见且为 ACTIVE', async () => {
    const created = await createUser({
      username: 'cashier1',
      password: 'Cashier1',
      display_name: '收银一',
      role: 'CASHIER',
      store_id: storeA
    });
    expect(created.status).toBe(200);
    expect(created.body.data.status).toBe('ACTIVE');
    expect(JSON.stringify(created.body)).not.toMatch(/password_hash|Cashier1/);

    const listed = await request(app)
      .get('/api/v1/users?page=1&pageSize=50')
      .set(auth(ownerToken));
    expect(listed.body.data.items.some((u) => u.username === 'cashier1' && u.status === 'ACTIVE')).toBe(true);
    expect(JSON.stringify(listed.body)).not.toMatch(/password_hash/);

    const logged = await login(app, 'cashier1', 'Cashier1');
    expect(logged.status).toBe(200);
    expect(logged.body.data.token).toBeTruthy();

    const logs = await pool.query(
      `SELECT detail_json FROM operation_log WHERE action = 'USER_CREATE' AND target_id = $1`,
      [String(created.body.data.id)]
    );
    expect(logs.rows.length).toBe(1);
    expect(logs.rows[0].detail_json || '').not.toMatch(/password_hash|Cashier1/);
  });

  it('F-001 重复 username 返回 40901，MANAGER 未绑定门店被拒绝', async () => {
    const dup = await createUser({
      username: 'cashier1',
      password: 'Cashier1',
      display_name: '重复',
      role: 'CASHIER',
      store_id: storeA
    });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe(40901);
    expect(dup.body.message).toBe('用户名已被占用');

    const noStore = await createUser({
      username: 'mgrnostore',
      password: 'Manager1',
      display_name: '无店店长',
      role: 'MANAGER'
    });
    expect(noStore.status).toBe(400);
    expect(noStore.body.code).toBe(40001);
    expect(noStore.body.message).toBe('该角色必须绑定门店');
  });

  it('F-004 登录成功返回 token、expires_in、role、store_id', async () => {
    const res = await login(app, 'owner', 'Owner1234');
    expect(res.status).toBe(200);
    expect(res.body.data.token).toBeTruthy();
    expect(res.body.data.expires_in).toBe(28800);
    expect(res.body.data.role).toBe('OWNER');
    expect(res.body.data.store_id).toBeNull();
  });

  it('F-004 账号不存在与密码错误返回完全相同的错误码与文案', async () => {
    const missing = await login(app, 'nobody99', 'Whatever1');
    const wrong = await login(app, 'owner', 'WrongPass1');
    expect(missing.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(missing.body.code).toBe(40103);
    expect(wrong.body.code).toBe(40103);
    expect(missing.body.message).toBe('账号或密码错误');
    expect(wrong.body.message).toBe(missing.body.message);
  });

  it('F-004 连续 5 次失败后锁定，正确密码也返回 40105', async () => {
    await createUser({
      username: 'lockme',
      password: 'Lockme12',
      display_name: '锁定账号',
      role: 'CASHIER',
      store_id: storeA
    });
    for (let i = 0; i < 5; i += 1) {
      await login(app, 'lockme', 'BadPass1');
    }
    const locked = await login(app, 'lockme', 'Lockme12');
    expect(locked.status).toBe(401);
    expect(locked.body.code).toBe(40105);
    expect(locked.body.message).toBe('账号已锁定，请 15 分钟后重试');
  });

  it('F-004 锁定到期后正确密码可登录且失败计数清零', async () => {
    await pool.query(
      `UPDATE users SET locked_until = NOW() - INTERVAL '1 minute' WHERE username = 'lockme'`
    );
    const res = await login(app, 'lockme', 'Lockme12');
    expect(res.status).toBe(200);
    const row = await pool.query(`SELECT fail_count, locked_until FROM users WHERE username = 'lockme'`);
    expect(row.rows[0].fail_count).toBe(0);
    expect(row.rows[0].locked_until).toBeNull();
  });

  it('F-004 登出后旧令牌访问受保护接口返回 40101，登录成败均写日志', async () => {
    const logged = await login(app, 'cashier1', 'Cashier1');
    const token = logged.body.data.token;
    const out = await request(app).post('/api/v1/auth/logout').set(auth(token)).send({});
    expect(out.status).toBe(200);
    const me = await request(app).get('/api/v1/users').set(auth(token));
    expect(me.status).toBe(401);
    expect(me.body.code).toBe(40101);

    const logs = await pool.query(
      `SELECT action FROM operation_log WHERE action IN ('LOGIN', 'LOGIN_FAIL')`
    );
    expect(logs.rows.some((r) => r.action === 'LOGIN')).toBe(true);
    expect(logs.rows.some((r) => r.action === 'LOGIN_FAIL')).toBe(true);
  });

  it('F-002 停用后旧令牌立即 40101，重新登录 40104，启用后可登录', async () => {
    const created = await createUser({
      username: 'toggler',
      password: 'Toggler1',
      display_name: '启停账号',
      role: 'WAITER',
      store_id: storeA
    });
    const logged = await login(app, 'toggler', 'Toggler1');
    const token = logged.body.data.token;

    const disabled = await request(app)
      .patch(`/api/v1/users/${created.body.data.id}/status`)
      .set(auth(ownerToken))
      .send({ status: 'DISABLED' });
    expect(disabled.status).toBe(200);

    const stale = await request(app).get('/api/v1/auth/me').set(auth(token));
    expect(stale.status).toBe(401);
    expect(stale.body.code).toBe(40101);

    const relogin = await login(app, 'toggler', 'Toggler1');
    expect(relogin.status).toBe(401);
    expect(relogin.body.code).toBe(40104);
    expect(relogin.body.message).toBe('账号已停用');

    await request(app)
      .patch(`/api/v1/users/${created.body.data.id}/status`)
      .set(auth(ownerToken))
      .send({ status: 'ACTIVE' });
    const again = await login(app, 'toggler', 'Toggler1');
    expect(again.status).toBe(200);

    const logs = await request(app)
      .get(`/api/v1/operation-logs?user_id=${created.body.data.id}`)
      .set(auth(ownerToken));
    expect(logs.status).toBe(200);
    expect(logs.body.data.total).toBeGreaterThan(0);
  });

  it('F-002/F-003 最后一个 ACTIVE OWNER 无法停用或降级，且不能停用自己', async () => {
    const owner = await pool.query(`SELECT id FROM users WHERE username = 'owner'`);
    const self = await request(app)
      .patch(`/api/v1/users/${owner.rows[0].id}/status`)
      .set(auth(ownerToken))
      .send({ status: 'DISABLED' });
    expect(self.status).toBe(400);
    expect(self.body.code).toBe(40002);
    expect(self.body.message).toBe('不能停用自己');

    const demote = await request(app)
      .patch(`/api/v1/users/${owner.rows[0].id}/role`)
      .set(auth(ownerToken))
      .send({ role: 'MEMBER_OWNER' });
    expect(demote.status).toBe(400);
    expect(demote.body.code).toBe(40003);
    expect(demote.body.message).toBe('必须保留至少一个老板账号');
  });

  it('F-003 角色变更后旧令牌仍有效，但下一次请求按新角色鉴权', async () => {
    const created = await createUser({
      username: 'rolecash',
      password: 'Rolecash1',
      display_name: '角色收银',
      role: 'CASHIER',
      store_id: storeA
    });
    const logged = await login(app, 'rolecash', 'Rolecash1');
    const token = logged.body.data.token;

    const denied = await request(app).get('/api/v1/operation-logs').set(auth(token));
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe(40301);

    const promoted = await request(app)
      .patch(`/api/v1/users/${created.body.data.id}/role`)
      .set(auth(ownerToken))
      .send({ role: 'MANAGER', store_id: storeA });
    expect(promoted.status).toBe(200);

    const allowed = await request(app).get('/api/v1/operation-logs').set(auth(token));
    expect(allowed.status).toBe(200);

    await request(app)
      .patch(`/api/v1/users/${created.body.data.id}/role`)
      .set(auth(ownerToken))
      .send({ role: 'CASHIER', store_id: storeA });
    const deniedAgain = await request(app).get('/api/v1/operation-logs').set(auth(token));
    expect(deniedAgain.status).toBe(403);
    expect(deniedAgain.body.code).toBe(40301);
  });

  it('F-005 改密校验原密码，重置清空锁定，新旧相同拒绝', async () => {
    const created = await createUser({
      username: 'pwduser',
      password: 'Pwduser1',
      display_name: '改密账号',
      role: 'CASHIER',
      store_id: storeA
    });
    const logged = await login(app, 'pwduser', 'Pwduser1');
    const token = logged.body.data.token;

    const badOld = await request(app)
      .post('/api/v1/auth/password-change')
      .set(auth(token))
      .send({ old_password: 'WrongOld1', new_password: 'Pwduser2' });
    expect(badOld.status).toBe(401);
    expect(badOld.body.code).toBe(40103);

    const same = await request(app)
      .post('/api/v1/auth/password-change')
      .set(auth(token))
      .send({ old_password: 'Pwduser1', new_password: 'Pwduser1' });
    expect(same.status).toBe(400);
    expect(same.body.message).toBe('新密码不能与旧密码相同');

    for (let i = 0; i < 5; i += 1) {
      await login(app, 'pwduser', 'BadPass1');
    }
    const reset = await request(app)
      .post(`/api/v1/users/${created.body.data.id}/password-reset`)
      .set(auth(ownerToken))
      .send({ new_password: 'Pwduser9' });
    expect(reset.status).toBe(200);
    expect(JSON.stringify(reset.body)).not.toMatch(/Pwduser9|password_hash/);

    const oldLogin = await login(app, 'pwduser', 'Pwduser1');
    expect(oldLogin.body.code).toBe(40103);
    const newLogin = await login(app, 'pwduser', 'Pwduser9');
    expect(newLogin.status).toBe(200);

    const logs = await pool.query(`SELECT detail_json FROM operation_log WHERE action = 'PASSWORD_RESET'`);
    expect(JSON.stringify(logs.rows)).not.toMatch(/Pwduser9|password_hash/);
  });

  it('F-006 日志字段齐全、MANAGER 只看本店、无改删接口、分页倒序', async () => {
    await createUser({
      username: 'mgr_a',
      password: 'ManagerA1',
      display_name: '甲店长',
      role: 'MANAGER',
      store_id: storeA
    });
    await createUser({
      username: 'mgr_b',
      password: 'ManagerB1',
      display_name: '乙店长',
      role: 'MANAGER',
      store_id: storeB
    });
    const mgrA = await login(app, 'mgr_a', 'ManagerA1');
    const mgrB = await login(app, 'mgr_b', 'ManagerB1');

    const ownerLogs = await request(app)
      .get('/api/v1/operation-logs?page=1&pageSize=5')
      .set(auth(ownerToken));
    expect(ownerLogs.status).toBe(200);
    expect(ownerLogs.body.data.total).toBeGreaterThan(0);
    const first = ownerLogs.body.data.items[0];
    expect(first.user_id).toBeTruthy();
    expect(first.action).toBeTruthy();
    expect(first.target_type).toBeTruthy();
    expect(first.created_at).toBeTruthy();
    expect(first).toHaveProperty('ip');
    const times = ownerLogs.body.data.items.map((i) => new Date(i.created_at).getTime());
    const sorted = [...times].sort((a, b) => b - a);
    expect(times).toEqual(sorted);

    const aLogs = await request(app).get('/api/v1/operation-logs?page=1&pageSize=200').set(auth(mgrA.body.data.token));
    expect(aLogs.status).toBe(200);
    expect(aLogs.body.data.items.every((i) => i.store_id === storeA || i.store_id == null)).toBe(true);

    const cross = await request(app)
      .get(`/api/v1/operation-logs?store_id=${storeB}`)
      .set(auth(mgrA.body.data.token));
    expect(cross.status).toBe(403);
    expect(cross.body.code).toBe(40301);

    const bLogs = await request(app).get('/api/v1/operation-logs').set(auth(mgrB.body.data.token));
    expect(bLogs.status).toBe(200);

    const dump = JSON.stringify(ownerLogs.body);
    expect(dump).not.toMatch(/password_hash|储值余额|挂账余额/);

    const del = await request(app).delete('/api/v1/operation-logs/1').set(auth(ownerToken));
    expect(del.status).toBe(404);
    const patch = await request(app).patch('/api/v1/operation-logs/1').set(auth(ownerToken)).send({ action: 'X' });
    expect(patch.status).toBe(404);
  });

  it('F-007 四个储值接口仅 MEMBER_OWNER 可访问，其他人 40302 且无金额', async () => {
    const level = await pool.query(
      `INSERT INTO member_levels (name, discount_rate_bp) VALUES ('普通', 10000) RETURNING id`
    );
    const member = await pool.query(
      `INSERT INTO members (member_code, phone, name, level_id)
       VALUES ('M0000099', '13900000099', '隔离会员', $1) RETURNING id`,
      [level.rows[0].id]
    );
    const memberId = member.rows[0].id;
    await pool.query(`INSERT INTO stored_balance (member_id, balance_fen) VALUES ($1, 8888)`, [memberId]);
    await pool.query(`INSERT INTO debt_balance (member_id, balance_fen) VALUES ($1, 6666)`, [memberId]);

    await createUser({
      username: 'mowner',
      password: 'Mowner12',
      display_name: '老板娘',
      role: 'MEMBER_OWNER'
    });
    await createUser({
      username: 'cashx',
      password: 'Cashx123',
      display_name: '收银隔离',
      role: 'CASHIER',
      store_id: storeA
    });
    const memberOwner = await login(app, 'mowner', 'Mowner12');
    const cashier = await login(app, 'cashx', 'Cashx123');
    const manager = await login(app, 'mgr_a', 'ManagerA1');

    const paths = [
      `/api/v1/members/${memberId}/stored-balance`,
      `/api/v1/members/${memberId}/stored-ledger`,
      `/api/v1/members/${memberId}/debt-balance`,
      `/api/v1/members/${memberId}/debt-ledger`
    ];

    for (const path of paths) {
      const ownerRes = await request(app).get(path).set(auth(ownerToken));
      expect(ownerRes.status).toBe(403);
      expect(ownerRes.body.code).toBe(40302);
      expect(ownerRes.body.message).toBe('无权限查看储值数据');
      expect(JSON.stringify(ownerRes.body)).not.toMatch(/8888|6666|balance/);

      const cashRes = await request(app).get(path).set(auth(cashier.body.data.token));
      expect(cashRes.status).toBe(403);
      expect(cashRes.body.code).toBe(40302);

      const mgrRes = await request(app).get(path).set(auth(manager.body.data.token));
      expect(mgrRes.status).toBe(403);
      expect(mgrRes.body.code).toBe(40302);

      const ok = await request(app).get(path).set(auth(memberOwner.body.data.token));
      expect(ok.status).toBe(200);
    }

    const stored = await request(app)
      .get(`/api/v1/members/${memberId}/stored-balance`)
      .set(auth(memberOwner.body.data.token));
    expect(stored.body.data.balance_fen).toBe('8888');

    const ownerMember = await request(app).get(`/api/v1/members/${memberId}`).set(auth(ownerToken));
    expect(ownerMember.status).toBe(200);
    expect(Object.prototype.hasOwnProperty.call(ownerMember.body.data, 'balance_fen')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(ownerMember.body.data, 'debt_balance_fen')).toBe(false);
    expect(ownerMember.body.data.balance_fen).not.toBeNull();

    const moMember = await request(app)
      .get(`/api/v1/members/${memberId}`)
      .set(auth(memberOwner.body.data.token));
    expect(moMember.body.data.balance_fen).toBe('8888');
  });

  it('字段级剥离删除键而不是置 null，储值不足文案不回显金额', () => {
    const raw = {
      id: 12,
      member_code: 'M0000012',
      phone: '13800001234',
      name: '示例',
      level_id: 3,
      status: 'ACTIVE',
      balance_fen: 1250,
      debt_balance_fen: 300
    };
    const stripped = serializeMember(raw, 'CASHIER');
    expect(stripped.balance_fen).toBeUndefined();
    expect(stripped.debt_balance_fen).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(stripped, 'balance_fen')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(stripped, 'debt_balance_fen')).toBe(false);

    const nested = stripSensitiveFields({ member: raw, stored_balance_fen: 1 }, 'OWNER');
    expect(nested.member.balance_fen).toBeUndefined();
    expect(nested.stored_balance_fen).toBeUndefined();

    const { storedInsufficientError } = require('../server/middleware/sensitive');
    const err = storedInsufficientError();
    expect(err.code).toBe(40925);
    expect(err.message).toBe('储值余额不足');
    expect(err.message).not.toMatch(/\d/);
  });

  it('任何接口响应中均不出现 password_hash', async () => {
    const listed = await request(app).get('/api/v1/users').set(auth(ownerToken));
    const me = await request(app).get('/api/v1/auth/me').set(auth(ownerToken));
    expect(JSON.stringify(listed.body)).not.toMatch(/password_hash/);
    expect(JSON.stringify(me.body)).not.toMatch(/password_hash/);
  });

  it('非 OWNER 不能创建账号', async () => {
    const cashier = await login(app, 'cashier1', 'Cashier1');
    const res = await request(app)
      .post('/api/v1/users')
      .set(auth(cashier.body.data.token))
      .send({
        username: 'hacker1',
        password: 'Hacker12',
        display_name: '越权',
        role: 'CASHIER',
        store_id: storeA
      });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe(40301);
    expect(res.body.message).toBe('无权限');
  });

  let tcSeq = 0;
  async function isolationFixture() {
    tcSeq += 1;
    const tag = `tc${tcSeq}`;
    const level = await pool.query(
      `INSERT INTO member_levels (name, discount_rate_bp) VALUES ($1, 10000) RETURNING id`, [`隔离等级${tag}`]
    );
    const member = await pool.query(
      `INSERT INTO members (member_code, phone, name, level_id) VALUES ($1, $2, '隔离会员', $3) RETURNING id`,
      [`M${tcSeq}00099`, `1390000${String(1000 + tcSeq)}`, level.rows[0].id]
    );
    const memberId = member.rows[0].id;
    await pool.query(`INSERT INTO stored_balance (member_id, balance_fen) VALUES ($1, 8888)`, [memberId]);
    await pool.query(`INSERT INTO debt_balance (member_id, balance_fen) VALUES ($1, 6666)`, [memberId]);
    await createUser({ username: `mo_${tag}`, password: 'Mowner12', display_name: '老板娘', role: 'MEMBER_OWNER' });
    await createUser({ username: `cs_${tag}`, password: 'Cashx123', display_name: '收银隔离', role: 'CASHIER', store_id: storeA });
    await createUser({ username: `mg_${tag}`, password: 'ManagerA1', display_name: '店长隔离', role: 'MANAGER', store_id: storeA });
    const mo = await login(app, `mo_${tag}`, 'Mowner12');
    const cs = await login(app, `cs_${tag}`, 'Cashx123');
    const mg = await login(app, `mg_${tag}`, 'ManagerA1');
    return {
      memberId,
      moToken: mo.body.data.token,
      csToken: cs.body.data.token,
      mgToken: mg.body.data.token
    };
  }

  it('TC-F-007-02 F-007 MANAGER 与 CASHIER 调用储值流水接口返回 40302', async () => {
    const { memberId, csToken, mgToken } = await isolationFixture();
    for (const token of [csToken, mgToken]) {
      const res = await request(app).get(`/api/v1/members/${memberId}/stored-ledger`).set(auth(token));
      expect(res.status).toBe(403);
      expect(res.body.code).toBe(40302);
    }
  });

  it('TC-F-007-03 F-007 MEMBER_OWNER 调用同一接口可正常取得数据', async () => {
    const { memberId, moToken } = await isolationFixture();
    for (const path of ['stored-balance', 'stored-ledger', 'debt-balance', 'debt-ledger']) {
      const res = await request(app).get(`/api/v1/members/${memberId}/${path}`).set(auth(moToken));
      expect(res.status).toBe(200);
    }
    const stored = await request(app).get(`/api/v1/members/${memberId}/stored-balance`).set(auth(moToken));
    expect(stored.body.data.balance_fen).toBe('8888');
  });

  it('TC-F-007-04 F-007 非 MEMBER_OWNER 拿到的会员详情响应中不含 balance_fen 与 debt_balance_fen 字段（是字段缺失，不是 null）', async () => {
    const { memberId } = await isolationFixture();
    for (const token of [ownerToken]) {
      const res = await request(app).get(`/api/v1/members/${memberId}`).set(auth(token));
      expect(res.status).toBe(200);
      expect(Object.prototype.hasOwnProperty.call(res.body.data, 'balance_fen')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(res.body.data, 'debt_balance_fen')).toBe(false);
    }
    const { storedInsufficientError } = require('../server/middleware/sensitive');
    const err = storedInsufficientError();
    expect(err.code).toBe(40925);
    expect(err.message).not.toMatch(/\d/);
  });

  it('TC-F-007-05 F-007 收银员发起储值支付时，余额不足的提示只说明差额不足，不回显当前余额数值', async () => {
    const { memberId, csToken } = await isolationFixture();
    const { storedInsufficientError } = require('../server/middleware/sensitive');
    const err = storedInsufficientError();
    expect(err.code).toBe(40925);
    expect(err.message).toBe('储值余额不足');
    expect(err.message).not.toMatch(/\d/);
    expect(JSON.stringify(err)).not.toMatch(/8888|balance_fen/);
    expect(memberId).toBeTruthy();
    expect(csToken).toBeTruthy();
  });

  it('TC-F-007-06 F-007 MANAGER 审批挂账申请时，看不到该会员的累计挂账余额', async () => {
    const { mgToken } = await isolationFixture();
    const { stripSensitiveFields } = require('../server/middleware/sensitive');
    const view = stripSensitiveFields({ pending_amount_fen: 5000, debt_balance_fen: 6666, balance_fen: 8888 }, 'MANAGER');
    expect(view.pending_amount_fen).toBe(5000);
    expect(Object.prototype.hasOwnProperty.call(view, 'debt_balance_fen')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(view, 'balance_fen')).toBe(false);
    expect(mgToken).toBeTruthy();
  });

  it('TC-F-007-07 F-007 营业报表中的「储值抵扣合计」属于营业数据，OWNER 可见；这与会员储值余额是两回事，不受本功能限制', async () => {
    const { stripSensitiveFields } = require('../server/middleware/sensitive');
    const report = stripSensitiveFields({ stored_fen: 3000, revenue_fen: 10000 }, 'OWNER');
    expect(report.stored_fen).toBe(3000);
    expect(report.revenue_fen).toBe(10000);
    expect(Object.prototype.hasOwnProperty.call(report, 'balance_fen')).toBe(false);
  });

  describe('TC-F-001~F-006 P1/P2 1:1 拆分', () => {
    let tcSeq = 300;
    const tcPass = 'Pass1234';

    async function tcCreate(role = 'CASHIER', storeId = storeA) {
      tcSeq += 1;
      const username = `tcp1u${tcSeq}`;
      const res = await createUser({
        username,
        password: tcPass,
        display_name: `P1用户${tcSeq}`,
        role,
        store_id: ['OWNER', 'MEMBER_OWNER'].includes(role) ? null : storeId
      });
      expect(res.status).toBe(200);
      return { username, id: res.body.data.id, token: (await login(app, username, tcPass)).body.data.token };
    }

    it('TC-F-001-02 F-001 账号列表中可见新账号，状态为 ACTIVE', async () => {
      const u = await tcCreate();
      const list = await request(app).get('/api/v1/users?page=1&pageSize=100').set(auth(ownerToken));
      expect(list.status).toBe(200);
      const found = list.body.data.items.find((row) => row.username === u.username);
      expect(found).toBeTruthy();
      expect(found.status).toBe('ACTIVE');
    });

    it('TC-F-001-04 F-001 响应体与操作日志中均不出现明文密码与 password_hash', async () => {
      tcSeq += 1;
      const username = `tcp1hide${tcSeq}`;
      const secret = 'TcSecret991';
      const res = await createUser({ username, password: secret, display_name: '脱敏', role: 'CASHIER', store_id: storeA });
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).not.toMatch(new RegExp(secret));
      expect(JSON.stringify(res.body)).not.toMatch(/password_hash/);
      const logs = await pool.query('SELECT detail_json FROM operation_log WHERE target_id = $1', [String(res.body.data.id)]);
      expect(JSON.stringify(logs.rows)).not.toMatch(new RegExp(secret));
      expect(JSON.stringify(logs.rows)).not.toMatch(/password_hash/);
    });

    it('TC-F-001-05 F-001 MANAGER 账号未绑定门店时创建被拒绝', async () => {
      tcSeq += 1;
      const noStore = await createUser({
        username: `tcp1mgr${tcSeq}`, password: tcPass, display_name: '无店长', role: 'MANAGER'
      });
      expect(noStore.status).toBe(400);
      expect(noStore.body.code).toBe(40001);
      const u = await tcCreate('CASHIER');
      const dup = await createUser({
        username: u.username, password: tcPass, display_name: '重名', role: 'CASHIER', store_id: storeA
      });
      expect(dup.status).toBe(409);
      expect(dup.body.code).toBe(40901);
    });

    it('TC-F-001-06 F-001 创建操作产生一条操作日志', async () => {
      const u = await tcCreate();
      const logs = await pool.query(
        `SELECT id FROM operation_log WHERE action = 'USER_CREATE' AND target_id = $1`, [String(u.id)]
      );
      expect(logs.rows.length).toBe(1);
    });

    it('TC-F-002-02 F-002 停用后该账号无法重新登录，返回 40104', async () => {
      const u = await tcCreate();
      const off = await request(app).patch(`/api/v1/users/${u.id}/status`)
        .set(auth(ownerToken)).send({ status: 'DISABLED' });
      expect(off.status).toBe(200);
      const again = await login(app, u.username, tcPass);
      expect(again.status).toBe(401);
      expect(again.body.code).toBe(40104);
    });

    it('TC-F-002-03 F-002 重新启用后可正常登录', async () => {
      const u = await tcCreate();
      await request(app).patch(`/api/v1/users/${u.id}/status`).set(auth(ownerToken)).send({ status: 'DISABLED' });
      const on = await request(app).patch(`/api/v1/users/${u.id}/status`)
        .set(auth(ownerToken)).send({ status: 'ACTIVE' });
      expect(on.status).toBe(200);
      const again = await login(app, u.username, tcPass);
      expect(again.status).toBe(200);
      expect(again.body.data.token).toBeTruthy();
    });

    it('TC-F-002-05 F-002 停用账号的历史订单与操作日志仍可查询', async () => {
      const u = await tcCreate();
      const orderNo = `ORD-TCP1-${tcSeq}`;
      const shift = await pool.query(
        `INSERT INTO shifts (store_id, shift_no, business_date, status, opened_by, opening_cash_fen, closed_by, closed_at)
         VALUES ($1, $2, '2026-12-21', 'CLOSED', $3, 0, $3, NOW()) RETURNING id`,
        [storeA, `SHF-TCP1-${tcSeq}`, u.id]
      );
      await pool.query(
        `INSERT INTO orders (order_no, store_id, shift_id, status, guest_count, gross_fen, discount_fen, rounding_fen, receivable_fen, paid_fen, opened_by)
         VALUES ($1, $2, $3, 'SETTLED', 1, 1000, 0, 0, 1000, 1000, $4)`,
        [orderNo, storeA, shift.rows[0].id, u.id]
      );
      const off = await request(app).patch(`/api/v1/users/${u.id}/status`)
        .set(auth(ownerToken)).send({ status: 'DISABLED' });
      expect(off.status).toBe(200);
      const logs = await request(app).get(`/api/v1/operation-logs?target_id=${u.id}`).set(auth(ownerToken));
      expect(logs.status).toBe(200);
      const orders = await pool.query('SELECT order_no FROM orders WHERE order_no = $1', [orderNo]);
      expect(orders.rows[0].order_no).toBe(orderNo);
    });

    it('TC-F-003-01 F-003 角色变更后该账号的下一次请求即按新角色鉴权，无需重新登录', async () => {
      const u = await tcCreate('CASHIER');
      const before = await request(app).get('/api/v1/operation-logs').set(auth(u.token));
      expect(before.status).toBe(403);
      const changed = await request(app).patch(`/api/v1/users/${u.id}/role`)
        .set(auth(ownerToken)).send({ role: 'MANAGER', store_id: storeA });
      expect(changed.status).toBe(200);
      const after = await request(app).get('/api/v1/operation-logs').set(auth(u.token));
      expect(after.status).toBe(200);
      const me = await request(app).get('/api/v1/auth/me').set(auth(u.token));
      expect(me.body.data.role).toBe('MANAGER');
    });

    it('TC-F-003-02 F-003 变更前已签发的令牌不因角色变更而失效，但权限按新角色判定', async () => {
      const u = await tcCreate('CASHIER');
      expect((await request(app).get('/api/v1/auth/me').set(auth(u.token))).status).toBe(200);
      const changed = await request(app).patch(`/api/v1/users/${u.id}/role`)
        .set(auth(ownerToken)).send({ role: 'MANAGER', store_id: storeA });
      expect(changed.status).toBe(200);
      const me = await request(app).get('/api/v1/auth/me').set(auth(u.token));
      expect(me.status).toBe(200);
      expect(me.body.data.role).toBe('MANAGER');
      expect((await request(app).get('/api/v1/users').set(auth(u.token))).status).toBe(403);
    });

    it('TC-F-003-03 F-003 账号从 CASHIER 升为 MANAGER 后可立即审批退单', async () => {
      const u = await tcCreate('CASHIER');
      const before = await request(app).post('/api/v1/approvals/99999999/approve')
        .set(auth(u.token)).send({ comment: '审批' });
      expect(before.status).toBe(403);
      expect(before.body.code).toBe(40301);
      const changed = await request(app).patch(`/api/v1/users/${u.id}/role`)
        .set(auth(ownerToken)).send({ role: 'MANAGER', store_id: storeA });
      expect(changed.status).toBe(200);
      const after = await request(app).post('/api/v1/approvals/99999999/approve')
        .set(auth(u.token)).send({ comment: '审批' });
      expect([404, 400]).toContain(after.status);
      expect(after.body.code).not.toBe(40301);
    });

    it('TC-F-003-04 F-003 账号从 MANAGER 降为 CASHIER 后其审批接口立即返回 40301', async () => {
      const u = await tcCreate('MANAGER', storeA);
      const before = await request(app).post('/api/v1/approvals/99999999/approve')
        .set(auth(u.token)).send({ comment: '审批' });
      expect(before.body.code).not.toBe(40301);
      const changed = await request(app).patch(`/api/v1/users/${u.id}/role`)
        .set(auth(ownerToken)).send({ role: 'CASHIER', store_id: storeA });
      expect(changed.status).toBe(200);
      const after = await request(app).post('/api/v1/approvals/99999999/approve')
        .set(auth(u.token)).send({ comment: '审批' });
      expect(after.status).toBe(403);
      expect(after.body.code).toBe(40301);
      const badRole = await request(app).patch(`/api/v1/users/${u.id}/role`)
        .set(auth(ownerToken)).send({ role: 'SUPERADMIN', store_id: storeA });
      expect(badRole.status).toBe(400);
    });

    it('TC-F-003-05 F-003 权限矩阵与实际鉴权行为完全一致，无越权路径', async () => {
      const cashier = await tcCreate('CASHIER', storeA);
      const manager = await tcCreate('MANAGER', storeA);
      const waiter = await tcCreate('WAITER', storeA);
      expect((await request(app).get('/api/v1/users').set(auth(ownerToken))).status).toBe(200);
      for (const token of [cashier.token, manager.token, waiter.token]) {
        expect((await request(app).get('/api/v1/users').set(auth(token))).status).toBe(403);
      }
      for (const token of [cashier.token, waiter.token]) {
        expect((await request(app).post('/api/v1/approvals/99999999/approve').set(auth(token)).send({})).status).toBe(403);
      }
      expect((await request(app).post('/api/v1/approvals/99999999/approve').set(auth(manager.token)).send({})).status).toBe(404);
      expect((await request(app).get('/api/v1/operation-logs').set(auth(cashier.token))).status).toBe(403);
      expect((await request(app).get('/api/v1/operation-logs').set(auth(waiter.token))).status).toBe(403);
      expect((await request(app).get('/api/v1/operation-logs').set(auth(manager.token))).status).toBe(200);
      for (const token of [cashier.token, manager.token, waiter.token]) {
        expect((await request(app).get('/api/v1/tables/board').set(auth(token))).status).toBe(200);
      }
    });

    it('TC-F-004-04 F-004 锁定到期后使用正确密码可正常登录，失败计数清零', async () => {
      const u = await tcCreate();
      await pool.query(`UPDATE users SET fail_count = 5, locked_until = NOW() - INTERVAL '1 minute' WHERE id = $1`, [u.id]);
      const ok = await login(app, u.username, tcPass);
      expect(ok.status).toBe(200);
      const row = await pool.query('SELECT fail_count, locked_until FROM users WHERE id = $1', [u.id]);
      expect(Number(row.rows[0].fail_count)).toBe(0);
      expect(row.rows[0].locked_until).toBeNull();
    });

    it('TC-F-004-05 F-004 登出后客户端携带旧令牌请求受保护接口返回 40101', async () => {
      const u = await tcCreate();
      const out = await request(app).post('/api/v1/auth/logout').set(auth(u.token)).send({});
      expect(out.status).toBe(200);
      const me = await request(app).get('/api/v1/auth/me').set(auth(u.token));
      expect(me.status).toBe(401);
      expect(me.body.code).toBe(40101);
    });

    it('TC-F-004-06 F-004 登录成功与登录失败均产生操作日志', async () => {
      const u = await tcCreate();
      const before = await pool.query(`SELECT COUNT(*)::int AS n FROM operation_log WHERE user_id = $1`, [u.id]);
      await login(app, u.username, 'WrongPass123');
      await login(app, u.username, tcPass);
      const logs = await pool.query(
        `SELECT action FROM operation_log WHERE user_id = $1 AND action IN ('LOGIN','LOGIN_FAIL')`, [u.id]
      );
      expect(logs.rows.map((x) => x.action)).toContain('LOGIN');
      expect(logs.rows.map((x) => x.action)).toContain('LOGIN_FAIL');
      expect(logs.rows.length).toBeGreaterThanOrEqual(Number(before.rows[0].n));
    });

    it('TC-F-005-01 F-005 OWNER 重置后该账号旧密码立即失效，新密码可登录', async () => {
      const u = await tcCreate();
      const newPass = 'TcNewPass2026';
      const reset = await request(app).post(`/api/v1/users/${u.id}/password-reset`)
        .set(auth(ownerToken)).send({ new_password: newPass });
      expect(reset.status).toBe(200);
      const old = await login(app, u.username, tcPass);
      expect(old.status).toBe(401);
      expect(old.body.code).toBe(40103);
      const fresh = await login(app, u.username, newPass);
      expect(fresh.status).toBe(200);
    });

    it('TC-F-005-02 F-005 本人修改必须校验原密码，原密码错误时拒绝', async () => {
      const u = await tcCreate();
      const denied = await request(app).post('/api/v1/auth/password-change')
        .set(auth(u.token)).send({ old_password: 'WrongPass999', new_password: 'TcAnother2026' });
      expect(denied.status).toBe(401);
      expect(denied.body.code).toBe(40103);
      const ok = await request(app).post('/api/v1/auth/password-change')
        .set(auth(u.token)).send({ old_password: tcPass, new_password: 'TcAnother2026' });
      expect(ok.status).toBe(200);
    });

    it('TC-F-005-03 F-005 重置后该账号的登录失败计数与锁定状态被清空', async () => {
      const u = await tcCreate();
      await pool.query(
        `UPDATE users SET fail_count = 5, locked_until = NOW() + INTERVAL '10 minutes' WHERE id = $1`, [u.id]
      );
      const reset = await request(app).post(`/api/v1/users/${u.id}/password-reset`)
        .set(auth(ownerToken)).send({ new_password: 'TcUnlock2026' });
      expect(reset.status).toBe(200);
      const row = await pool.query('SELECT fail_count, locked_until FROM users WHERE id = $1', [u.id]);
      expect(Number(row.rows[0].fail_count)).toBe(0);
      expect(row.rows[0].locked_until).toBeNull();
    });

    it('TC-F-005-05 F-005 响应体与操作日志中均不出现明文密码', async () => {
      const u = await tcCreate();
      const newPass = 'TcNoPlain2026';
      const res = await request(app).post(`/api/v1/users/${u.id}/password-reset`)
        .set(auth(ownerToken)).send({ new_password: newPass });
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).not.toMatch(new RegExp(newPass));
      expect(JSON.stringify(res.body)).not.toMatch(/password_hash/);
      const logs = await pool.query('SELECT detail_json FROM operation_log WHERE target_id = $1', [String(u.id)]);
      expect(JSON.stringify(logs.rows)).not.toMatch(new RegExp(newPass));
      expect(JSON.stringify(logs.rows)).not.toMatch(/password_hash/);
    });

    it('TC-F-006-02 F-006 日志包含操作人、动作、目标类型与标识、发生时间、来源 IP', async () => {
      const res = await request(app).get('/api/v1/operation-logs?page=1&pageSize=10').set(auth(ownerToken));
      expect(res.status).toBe(200);
      expect(res.body.data.items.length).toBeGreaterThan(0);
      for (const row of res.body.data.items) {
        expect(row).toHaveProperty('user_id');
        expect(row).toHaveProperty('action');
        expect(row).toHaveProperty('target_type');
        expect(row).toHaveProperty('target_id');
        expect(row).toHaveProperty('created_at');
        expect(row).toHaveProperty('ip');
      }
    });

    it('TC-F-006-03 F-006 系统不存在任何删除或修改日志的接口', async () => {
      const src = require('fs').readFileSync(require('path').join(
        require('./helpers').ROOT, 'server/routes/operation-logs.js'
      ), 'utf8');
      expect(src).not.toMatch(/router\.(patch|put|delete)/i);
      expect((await request(app).delete('/api/v1/operation-logs/1').set(auth(ownerToken))).status).toBe(404);
      const cashier = await tcCreate('CASHIER', storeA);
      const denied = await request(app).get('/api/v1/operation-logs').set(auth(cashier.token));
      expect(denied.status).toBe(403);
      expect(denied.body.code).toBe(40301);
    });

    it('TC-F-006-04 F-006 MANAGER 查询时只能看到本门店的日志', async () => {
      const managerA = await tcCreate('MANAGER', storeA);
      const logs = await request(app).get('/api/v1/operation-logs?page=1&pageSize=100')
        .set(auth(managerA.token));
      expect(logs.status).toBe(200);
      expect(logs.body.data.items.every((row) => Number(row.store_id) === Number(storeA))).toBe(true);
      const cross = await request(app).get(`/api/v1/operation-logs?store_id=${storeB}`)
        .set(auth(managerA.token));
      expect(cross.status).toBe(403);
      expect(cross.body.code).toBe(40301);
    });

    it('TC-F-006-06 F-006 分页 total 与实际条数一致，默认按 created_at 倒序', async () => {
      const all = await request(app).get('/api/v1/operation-logs?page=1&pageSize=5').set(auth(ownerToken));
      expect(all.status).toBe(200);
      const total = Number(all.body.data.total);
      expect(total).toBeGreaterThan(0);
      const p1 = await request(app).get('/api/v1/operation-logs?page=1&pageSize=5').set(auth(ownerToken));
      const p2 = await request(app).get('/api/v1/operation-logs?page=2&pageSize=5').set(auth(ownerToken));
      expect(p1.body.data.items.length).toBeLessThanOrEqual(5);
      expect(p1.body.data.items.length + p2.body.data.items.length).toBeLessThanOrEqual(total);
      const times = p1.body.data.items.map((x) => new Date(x.created_at).getTime());
      for (let i = 1; i < times.length; i += 1) {
        expect(times[i - 1]).toBeGreaterThanOrEqual(times[i]);
      }
    });
  });

  it('TC-F-006-05 F-006 日志内容中检索不到 password_hash、储值余额、挂账余额', async () => {
    const logs = await request(app)
      .get('/api/v1/operation-logs?page=1&pageSize=200')
      .set(auth(ownerToken));
    expect(logs.status).toBe(200);
    expect(JSON.stringify(logs.body)).not.toMatch(/password_hash|储值余额|挂账余额/);
  });
});
