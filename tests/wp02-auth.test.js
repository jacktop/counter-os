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
});
