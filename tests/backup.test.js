const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const request = require('supertest');
const {
  ROOT,
  createTestPool,
  resetDatabase,
  seedOwner,
  login,
  writeTempConfig,
  spawnServer,
  waitForHealth,
  stopServer,
  testDatabaseUrl
} = require('./helpers');

const execFileAsync = promisify(execFile);

describe('备份与恢复', () => {
  let pool;
  let app;
  let ownerToken;
  const backupRoot = path.join(ROOT, 'data', 'backup');

  function authBackup(req) {
    return req.set('Authorization', `Bearer ${ownerToken}`);
  }

  beforeAll(async () => {
    pool = createTestPool();
    await resetDatabase(pool);
    const { migrate } = require('../server/db/migrate');
    await migrate(pool);
    await seedOwner(pool);
    const { createApp } = require('../server/app');
    app = createApp({ pool });
    const loginRes = await login(app, 'owner', 'Owner1234');
    ownerToken = loginRes.body.data.token;
    fs.mkdirSync(backupRoot, { recursive: true });
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  it('备份接口产出的目录含完整 pg_dump 产物', async () => {
    const res = await authBackup(request(app)
      .post('/api/v1/admin/backup')
      .set('Idempotency-Key', '11111111-1111-4111-8111-111111111111'))
      .send({});
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    const dirName = res.body.data.dir;
    const dir = path.join(backupRoot, dirName);
    expect(fs.existsSync(dir)).toBe(true);
    const files = fs.readdirSync(dir);
    expect(files.length).toBeGreaterThan(0);
    const dump = files.find((f) => f.endsWith('.dump') || f.endsWith('.sql') || f === 'database.dump');
    expect(dump).toBeTruthy();
    const stat = fs.statSync(path.join(dir, dump));
    expect(stat.size).toBeGreaterThan(0);
  });

  it('同一 Idempotency-Key 重复备份返回首次结果', async () => {
    const key = '22222222-2222-4222-8222-222222222222';
    const first = await authBackup(request(app)
      .post('/api/v1/admin/backup')
      .set('Idempotency-Key', key))
      .send({});
    const second = await authBackup(request(app)
      .post('/api/v1/admin/backup')
      .set('Idempotency-Key', key))
      .send({});
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body.data.dir).toBe(first.body.data.dir);
  });

  it('同一 Idempotency-Key 携带不同请求体返回 40006', async () => {
    const key = '33333333-3333-4333-8333-333333333333';
    const first = await authBackup(request(app)
      .post('/api/v1/admin/backup')
      .set('Idempotency-Key', key))
      .send({});
    expect(first.status).toBe(200);
    const second = await authBackup(request(app)
      .post('/api/v1/admin/backup')
      .set('Idempotency-Key', key))
      .send({ note: 'different' });
    expect(second.status).toBe(400);
    expect(second.body.code).toBe(40006);
  });

  it('备份期间服务可继续读写', async () => {
    const backupPromise = authBackup(request(app).post('/api/v1/admin/backup')).send({});
    const health = await request(app).get('/api/v1/health');
    expect(health.status).toBe(200);
    await pool.query(`INSERT INTO stores (code, name) VALUES ('BK01', '备份期间写入')`);
    const { rows } = await pool.query(`SELECT name FROM stores WHERE code = 'BK01'`);
    expect(rows[0].name).toBe('备份期间写入');
    const backupRes = await backupPromise;
    expect(backupRes.status).toBe(200);
  });

  it('备份失败时不留下不完整的备份目录', async () => {
    const { runBackup } = require('../server/services/backup');
    const before = new Set(fs.readdirSync(backupRoot));
    await expect(runBackup({
      pool,
      databaseUrl: 'postgresql://counteros:bad@127.0.0.1:1/counteros',
      backupRoot
    })).rejects.toBeTruthy();
    const after = fs.readdirSync(backupRoot);
    const leftovers = after.filter((name) => !before.has(name));
    expect(leftovers).toEqual([]);
  });

  it('超过保留天数的旧备份被清理', async () => {
    const { cleanupExpiredBackups } = require('../server/services/backup');
    const oldDir = path.join(backupRoot, '20200101_010101');
    fs.mkdirSync(oldDir, { recursive: true });
    fs.writeFileSync(path.join(oldDir, 'database.dump'), 'old');
    await cleanupExpiredBackups({ backupRoot, retentionDays: 30 });
    expect(fs.existsSync(oldDir)).toBe(false);
  });

  it('restore.sh 在服务运行时拒绝执行，退出码为 1', async () => {
    const { file } = writeTempConfig({ port: 18085, host: '127.0.0.1' });
    const proc = spawnServer({ CONFIG_PATH: file });
    try {
      await waitForHealth(18085);
      let exitCode = 0;
      let output = '';
      try {
        await execFileAsync('bash', [path.join(ROOT, 'scripts/restore.sh'), 'dummy'], {
          cwd: ROOT,
          env: { ...process.env, CONFIG_PATH: file, DATABASE_URL: testDatabaseUrl() }
        });
      } catch (err) {
        exitCode = err.code;
        output = `${err.stdout || ''}${err.stderr || ''}`;
      }
      expect(exitCode).toBe(1);
      expect(output).toMatch(/停止服务|运行中/);
    } finally {
      await stopServer(proc.child);
    }
  });

  it('恢复后订单、支付、储值、挂账、积分五类数据与备份时一致', async () => {
    await seedFiveKinds(pool);
    const before = await snapshotFiveKinds(pool);

    const backupRes = await authBackup(request(app).post('/api/v1/admin/backup')).send({});
    expect(backupRes.status).toBe(200);
    const dir = backupRes.body.data.dir;

    await pool.query(`UPDATE orders SET guest_count = 9 WHERE order_no = 'ORD-RESTORE-1'`);
    await pool.query(`UPDATE payments SET amount_fen = 1 WHERE channel_ref = 'PAY-RESTORE-1'`);
    await pool.query(`UPDATE stored_balance SET balance_fen = 1`);
    await pool.query(`UPDATE debt_balance SET balance_fen = 1`);
    await pool.query(`UPDATE point_ledger SET points = 1 WHERE remark = 'restore-seed'`);

    const { file } = writeTempConfig({ port: 18086, host: '127.0.0.1' });
    const pidFile = path.join(ROOT, 'data', 'server.pid');
    if (fs.existsSync(pidFile)) {
      fs.unlinkSync(pidFile);
    }

    await pool.end();
    pool = null;

    await execFileAsync('bash', [path.join(ROOT, 'scripts/restore.sh'), dir], {
      cwd: ROOT,
      env: {
        ...process.env,
        CONFIG_PATH: file,
        DATABASE_URL: testDatabaseUrl()
      }
    });

    pool = createTestPool();
    const { createApp } = require('../server/app');
    app = createApp({ pool });
    await seedOwner(pool, 'owner', 'Owner1234');
    const loginRes = await login(app, 'owner', 'Owner1234');
    ownerToken = loginRes.body.data.token;
    const after = await snapshotFiveKinds(pool);
    expect(after).toEqual(before);
  });

  it('系统不存在任何用于恢复数据的 HTTP 接口', async () => {
    const candidates = [
      '/api/v1/admin/restore',
      '/api/v1/restore',
      '/api/v1/admin/backup/restore'
    ];
    for (const url of candidates) {
      const res = await request(app).post(url).send({});
      expect(res.status).toBe(404);
    }
  });
});

async function seedFiveKinds(pool) {
  await pool.query(`
    INSERT INTO users (username, password_hash, display_name, role, store_id)
    VALUES ('owner1', 'hash', '老板', 'OWNER', NULL)
    ON CONFLICT (username) DO NOTHING
  `);
  await pool.query(`
    INSERT INTO users (username, password_hash, display_name, role, store_id)
    VALUES ('owner2', 'hash', '老板二', 'OWNER', NULL)
    ON CONFLICT (username) DO NOTHING
  `);
  const user = await pool.query(`SELECT id FROM users WHERE username = 'owner1'`);
  const reviewer = await pool.query(`SELECT id FROM users WHERE username = 'owner2'`);
  const userId = user.rows[0].id;
  const reviewerId = reviewer.rows[0].id;

  await pool.query(`
    INSERT INTO stores (code, name) VALUES ('RS01', '恢复店')
    ON CONFLICT (code) DO NOTHING
  `);
  const store = await pool.query(`SELECT id FROM stores WHERE code = 'RS01'`);
  const storeId = store.rows[0].id;

  await pool.query(`
    INSERT INTO member_levels (name, discount_rate_bp)
    VALUES ('普通', 10000)
    ON CONFLICT (name) DO NOTHING
  `);
  const level = await pool.query(`SELECT id FROM member_levels WHERE name = '普通'`);

  await pool.query(`
    INSERT INTO members (member_code, phone, name, level_id)
    VALUES ('M0000001', '13800000001', '恢复会员', $1)
    ON CONFLICT (member_code) DO NOTHING
  `, [level.rows[0].id]);
  const member = await pool.query(`SELECT id FROM members WHERE member_code = 'M0000001'`);
  const memberId = member.rows[0].id;

  await pool.query(`
    INSERT INTO stored_balance (member_id, balance_fen) VALUES ($1, 12345)
    ON CONFLICT (member_id) DO UPDATE SET balance_fen = EXCLUDED.balance_fen
  `, [memberId]);
  await pool.query(`
    INSERT INTO stored_ledger (member_id, direction, ref_type, amount_fen, balance_after_fen, operator_id, remark)
    SELECT $1, 'IN', 'RECHARGE', 12345, 12345, $2, 'restore-seed'
    WHERE NOT EXISTS (
      SELECT 1 FROM stored_ledger WHERE remark = 'restore-seed'
    )
  `, [memberId, userId]);

  await pool.query(`
    INSERT INTO debt_balance (member_id, balance_fen) VALUES ($1, 2000)
    ON CONFLICT (member_id) DO UPDATE SET balance_fen = EXCLUDED.balance_fen
  `, [memberId]);

  await pool.query(`
    INSERT INTO shifts (store_id, shift_no, business_date, opened_by, opening_cash_fen, status)
    VALUES ($1, 'SHF-RESTORE-1', '2026-12-21', $2, 0, 'CLOSED')
    ON CONFLICT (store_id, shift_no) DO NOTHING
  `, [storeId, userId]);
  const shift = await pool.query(`SELECT id FROM shifts WHERE shift_no = 'SHF-RESTORE-1'`);
  const shiftId = shift.rows[0].id;

  await pool.query(`
    INSERT INTO orders (
      order_no, store_id, member_id, shift_id, status, guest_count,
      gross_fen, discount_type, discount_fen, rounding_fen, receivable_fen, paid_fen, debt_fen,
      opened_by, settled_by, settled_at
    ) VALUES (
      'ORD-RESTORE-1', $1, $2, $3, 'SETTLED', 2,
      15000, 'NONE', 0, 0, 15000, 15000, 2000,
      $4, $4, NOW()
    )
    ON CONFLICT (store_id, order_no) DO NOTHING
  `, [storeId, memberId, shiftId, userId]);
  const order = await pool.query(`SELECT id FROM orders WHERE order_no = 'ORD-RESTORE-1'`);
  const orderId = order.rows[0].id;

  await pool.query(`
    INSERT INTO approvals (
      approval_no, type, store_id, target_id, reason, status,
      requested_by, reviewed_by, reviewed_at
    ) VALUES (
      'APV-RESTORE-1', 'DEBT', $1, $2, 'restore', 'APPROVED',
      $3, $4, NOW()
    )
    ON CONFLICT (approval_no) DO NOTHING
  `, [storeId, orderId, userId, reviewerId]);
  const approval = await pool.query(`SELECT id FROM approvals WHERE approval_no = 'APV-RESTORE-1'`);

  await pool.query(`
    INSERT INTO debt_ledger (
      member_id, direction, ref_type, ref_id, amount_fen, balance_after_fen, approval_id, operator_id, remark
    )
    SELECT $1, 'IN', 'ORDER', $2, 2000, 2000, $3, $4, 'restore-seed'
    WHERE NOT EXISTS (
      SELECT 1 FROM debt_ledger WHERE remark = 'restore-seed'
    )
  `, [memberId, orderId, approval.rows[0].id, userId]);

  await pool.query(`
    INSERT INTO payments (
      order_id, store_id, shift_id, method, amount_fen, channel_ref, created_by
    )
    SELECT $1, $2, $3, 'WECHAT', 13000, 'PAY-RESTORE-1', $4
    WHERE NOT EXISTS (
      SELECT 1 FROM payments WHERE channel_ref = 'PAY-RESTORE-1'
    )
  `, [orderId, storeId, shiftId, userId]);
  await pool.query(`
    INSERT INTO payments (
      order_id, store_id, shift_id, method, amount_fen, created_by
    )
    SELECT $1, $2, $3, 'DEBT', 2000, $4
    WHERE NOT EXISTS (
      SELECT 1 FROM payments WHERE order_id = $1 AND method = 'DEBT'
    )
  `, [orderId, storeId, shiftId, userId]);

  await pool.query(`
    INSERT INTO point_ledger (
      member_id, direction, ref_type, ref_id, points, balance_after, operator_id, remark
    )
    SELECT $1, 'IN', 'ORDER', $2, 150, 150, $3, 'restore-seed'
    WHERE NOT EXISTS (
      SELECT 1 FROM point_ledger WHERE remark = 'restore-seed'
    )
  `, [memberId, orderId, userId]);
}

async function snapshotFiveKinds(pool) {
  const orders = await pool.query(`SELECT order_no, gross_fen, paid_fen, status, guest_count FROM orders ORDER BY id`);
  const payments = await pool.query(`SELECT method, amount_fen, status, channel_ref FROM payments ORDER BY id`);
  const stored = await pool.query(`SELECT member_id, balance_fen FROM stored_balance ORDER BY member_id`);
  const storedLedger = await pool.query(`SELECT member_id, direction, amount_fen, balance_after_fen FROM stored_ledger ORDER BY id`);
  const debt = await pool.query(`SELECT member_id, balance_fen FROM debt_balance ORDER BY member_id`);
  const debtLedger = await pool.query(`SELECT member_id, direction, amount_fen, balance_after_fen FROM debt_ledger ORDER BY id`);
  const points = await pool.query(`SELECT member_id, direction, points, balance_after FROM point_ledger ORDER BY id`);
  return {
    orders: orders.rows,
    payments: payments.rows,
    stored: stored.rows,
    storedLedger: storedLedger.rows,
    debt: debt.rows,
    debtLedger: debtLedger.rows,
    points: points.rows
  };
}
