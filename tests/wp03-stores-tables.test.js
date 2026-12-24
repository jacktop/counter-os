const request = require('supertest');
const {
  createTestPool,
  resetDatabase,
  seedOwner,
  login
} = require('./helpers');
const { hashPassword } = require('../server/utils/password');

describe('WP-03 门店与桌台', () => {
  let pool;
  let app;
  let ownerToken;
  let storeA;
  let storeB;
  let managerAToken;
  let cashierAToken;
  let waiterAToken;
  let waiterA2Token;
  let managerBToken;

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

  async function createUser(body) {
    return request(app)
      .post('/api/v1/users')
      .set(auth(ownerToken))
      .set('Idempotency-Key', idem(`u-${body.username}`))
      .send(body);
  }

  async function tokenOf(username, password) {
    const res = await login(app, username, password);
    expect(res.status).toBe(200);
    return res.body.data.token;
  }

  function moneyOrMemberLeak(payload) {
    const text = JSON.stringify(payload);
    return /(_fen|amount|receivable|paid_fen|pay_method|payment|member_id|member_code|balance)/i.test(text);
  }

  it('接管既有门店编码，不重复插入同名门店', async () => {
    await pool.query(
      `INSERT INTO stores (code, name, business_day_cutoff)
       VALUES ('S001', '测试门店', '03:00')
       ON CONFLICT (code) DO NOTHING`
    );
    const listed = await request(app)
      .get('/api/v1/stores?page=1&pageSize=50')
      .set(auth(ownerToken));
    expect(listed.status).toBe(200);
    const s001 = listed.body.data.items.filter((s) => s.code === 'S001');
    expect(s001).toHaveLength(1);
    storeA = s001[0].id;
  });

  it('F-008 新建门店后可在列表查到且为 ACTIVE，并写操作日志', async () => {
    const created = await request(app)
      .post('/api/v1/stores')
      .set(auth(ownerToken))
      .set('Idempotency-Key', idem('store-th'))
      .send({
        code: 'TH01',
        name: '天河店',
        address: '天河路 1 号',
        phone: '02088886666',
        business_day_cutoff: '03:00'
      });
    expect(created.status).toBe(200);
    expect(created.body.data.status).toBe('ACTIVE');
    expect(created.body.data.code).toBe('TH01');
    storeB = created.body.data.id;

    const listed = await request(app)
      .get('/api/v1/stores?page=1&pageSize=50')
      .set(auth(ownerToken));
    expect(listed.body.data.items.some((s) => s.code === 'TH01' && s.status === 'ACTIVE')).toBe(true);

    const logs = await pool.query(
      `SELECT id FROM operation_log WHERE action = 'STORE_CREATE' AND target_id = $1`,
      [String(storeB)]
    );
    expect(logs.rows.length).toBe(1);
  });

  it('F-008 code 重复返回 40902；修改 code 返回 40001；非法切分时刻返回 40001', async () => {
    const dup = await request(app)
      .post('/api/v1/stores')
      .set(auth(ownerToken))
      .set('Idempotency-Key', idem('store-dup'))
      .send({ code: 'TH01', name: '重复店', business_day_cutoff: '03:00' });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe(40902);
    expect(dup.body.message).toBe('门店编码已存在');

    const changeCode = await request(app)
      .patch(`/api/v1/stores/${storeB}`)
      .set(auth(ownerToken))
      .set('Idempotency-Key', idem('store-code'))
      .send({ code: 'TH99' });
    expect(changeCode.status).toBe(400);
    expect(changeCode.body.code).toBe(40001);
    expect(changeCode.body.message).toBe('门店编码不可修改');

    const badCutoff = await request(app)
      .patch(`/api/v1/stores/${storeB}`)
      .set(auth(ownerToken))
      .set('Idempotency-Key', idem('store-cut'))
      .send({ business_day_cutoff: '3:00' });
    expect(badCutoff.status).toBe(400);
    expect(badCutoff.body.code).toBe(40001);
    expect(badCutoff.body.message).toBe('营业日切分时刻格式应为 HH:mm');
  });

  it('准备门店角色账号', async () => {
    const passwordHash = await hashPassword('Pass1234');
    await pool.query(
      `INSERT INTO users (username, password_hash, display_name, role, store_id, status) VALUES
        ('mgr_a', $1, '店长甲', 'MANAGER', $2, 'ACTIVE'),
        ('cash_a', $1, '收银甲', 'CASHIER', $2, 'ACTIVE'),
        ('wait_a', $1, '服务员甲', 'WAITER', $2, 'ACTIVE'),
        ('wait_a2', $1, '服务员甲二', 'WAITER', $2, 'ACTIVE'),
        ('mgr_b', $1, '店长乙', 'MANAGER', $3, 'ACTIVE')`,
      [passwordHash, storeA, storeB]
    );
    managerAToken = await tokenOf('mgr_a', 'Pass1234');
    cashierAToken = await tokenOf('cash_a', 'Pass1234');
    waiterAToken = await tokenOf('wait_a', 'Pass1234');
    waiterA2Token = await tokenOf('wait_a2', 'Pass1234');
    managerBToken = await tokenOf('mgr_b', 'Pass1234');
    expect(managerAToken && cashierAToken && waiterAToken && waiterA2Token && managerBToken).toBeTruthy();
  });

  it('F-009 新建桌台出现在看板且为 FREE；重复桌号 40903', async () => {
    const created = await request(app)
      .post('/api/v1/tables')
      .set(auth(managerAToken))
      .set('Idempotency-Key', idem('tbl-a01'))
      .send({ store_id: storeA, area: '大厅', table_no: 'A01', seat_count: 4 });
    expect(created.status).toBe(200);
    expect(created.body.data.status).toBe('FREE');

    const board = await request(app)
      .get('/api/v1/tables/board')
      .set(auth(managerAToken));
    expect(board.status).toBe(200);
    expect(board.body.data.items.some((t) => t.table_no === 'A01' && t.status === 'FREE')).toBe(true);

    const dup = await request(app)
      .post('/api/v1/tables')
      .set(auth(ownerToken))
      .set('Idempotency-Key', idem('tbl-dup'))
      .send({ store_id: storeA, table_no: 'A01', seat_count: 2 });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe(40903);
    expect(dup.body.message).toBe('桌号已存在');
  });

  it('F-009 MANAGER 无法查看或修改其他门店桌台', async () => {
    const other = await request(app)
      .post('/api/v1/tables')
      .set(auth(managerBToken))
      .set('Idempotency-Key', idem('tbl-b01'))
      .send({ store_id: storeB, area: '大厅', table_no: 'B01', seat_count: 4 });
    expect(other.status).toBe(200);

    const list = await request(app)
      .get(`/api/v1/tables?store_id=${storeB}&page=1&pageSize=20`)
      .set(auth(managerAToken));
    expect(list.status).toBe(403);
    expect(list.body.code).toBe(40301);

    const patch = await request(app)
      .patch(`/api/v1/tables/${other.body.data.id}`)
      .set(auth(managerAToken))
      .set('Idempotency-Key', idem('tbl-cross'))
      .send({ seat_count: 6 });
    expect(patch.status).toBe(403);
    expect(patch.body.code).toBe(40301);
  });

  it('F-010 带位成功后看板可见人数与带位时间，且不产生订单、写一条日志', async () => {
    const tables = await request(app)
      .get(`/api/v1/tables?store_id=${storeA}&page=1&pageSize=20`)
      .set(auth(managerAToken));
    const table = tables.body.data.items.find((t) => t.table_no === 'A01');

    const seated = await request(app)
      .post(`/api/v1/tables/${table.id}/seat`)
      .set(auth(waiterAToken))
      .set('Idempotency-Key', idem('seat-a01'))
      .send({ guest_count: 3 });
    expect(seated.status).toBe(200);
    expect(seated.body.data.status).toBe('SEATED');
    expect(seated.body.data.guest_count).toBe(3);
    expect(seated.body.data.seated_at).toBeTruthy();

    const board = await request(app)
      .get('/api/v1/tables/board')
      .set(auth(waiterAToken));
    const row = board.body.data.items.find((t) => t.table_no === 'A01');
    expect(row.status).toBe('SEATED');
    expect(row.guest_count).toBe(3);
    expect(row.seated_at).toBeTruthy();

    const orders = await pool.query('SELECT COUNT(*)::int AS n FROM orders');
    expect(orders.rows[0].n).toBe(0);

    const logs = await pool.query(
      `SELECT id FROM operation_log WHERE action = 'TABLE_SEAT' AND target_id = $1`,
      [String(table.id)]
    );
    expect(logs.rows.length).toBe(1);
  });

  it('F-009 被占用桌台无法停用；停用桌台不出现在带位可选列表', async () => {
    const tables = await request(app)
      .get(`/api/v1/tables?store_id=${storeA}&page=1&pageSize=20`)
      .set(auth(managerAToken));
    const occupied = tables.body.data.items.find((t) => t.table_no === 'A01');
    const disableOccupied = await request(app)
      .patch(`/api/v1/tables/${occupied.id}`)
      .set(auth(managerAToken))
      .set('Idempotency-Key', idem('tbl-dis-occ'))
      .send({ enabled: false });
    expect(disableOccupied.status).toBe(409);
    expect(disableOccupied.body.code).toBe(40904);
    expect(disableOccupied.body.message).toBe('桌台使用中，不可停用');

    const free = await request(app)
      .post('/api/v1/tables')
      .set(auth(managerAToken))
      .set('Idempotency-Key', idem('tbl-a02'))
      .send({ store_id: storeA, area: '大厅', table_no: 'A02', seat_count: 2 });
    const disabled = await request(app)
      .patch(`/api/v1/tables/${free.body.data.id}`)
      .set(auth(managerAToken))
      .set('Idempotency-Key', idem('tbl-dis'))
      .send({ enabled: false });
    expect(disabled.status).toBe(200);
    expect(disabled.body.data.enabled).toBe(false);

    const selectable = await request(app)
      .get(`/api/v1/tables?store_id=${storeA}&selectable=1&page=1&pageSize=50`)
      .set(auth(managerAToken));
    expect(selectable.body.data.items.some((t) => t.table_no === 'A02')).toBe(false);

    const stillThere = await pool.query(
      `SELECT enabled FROM dining_tables WHERE id = $1`,
      [free.body.data.id]
    );
    expect(stillThere.rows[0].enabled).toBe(false);
  });

  it('F-010 两个服务员同时带位同一桌台，只能成功一笔，另一笔 40904', async () => {
    const created = await request(app)
      .post('/api/v1/tables')
      .set(auth(managerAToken))
      .set('Idempotency-Key', idem('tbl-race'))
      .send({ store_id: storeA, area: '大厅', table_no: 'A09', seat_count: 4 });
    const tableId = created.body.data.id;

    const [first, second] = await Promise.all([
      request(app)
        .post(`/api/v1/tables/${tableId}/seat`)
        .set(auth(waiterAToken))
        .set('Idempotency-Key', idem('seat-race-1'))
        .send({ guest_count: 2 }),
      request(app)
        .post(`/api/v1/tables/${tableId}/seat`)
        .set(auth(waiterA2Token))
        .set('Idempotency-Key', idem('seat-race-2'))
        .send({ guest_count: 4 })
    ]);

    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([200, 409]);
    const loser = first.status === 409 ? first : second;
    const winner = first.status === 200 ? first : second;
    expect(loser.body.code).toBe(40904);
    expect(loser.body.message).toBe('该桌台已被占用');
    expect(winner.body.data.status).toBe('SEATED');

    const db = await pool.query('SELECT status, guest_count FROM dining_tables WHERE id = $1', [tableId]);
    expect(db.rows[0].status).toBe('SEATED');
    expect([2, 4]).toContain(db.rows[0].guest_count);

    const orders = await pool.query('SELECT COUNT(*)::int AS n FROM orders WHERE table_id = $1', [tableId]);
    expect(orders.rows[0].n).toBe(0);
  });

  it('F-010 撤位后桌台回到 FREE 且可再次带位', async () => {
    const tables = await request(app)
      .get(`/api/v1/tables?store_id=${storeA}&page=1&pageSize=50`)
      .set(auth(managerAToken));
    const table = tables.body.data.items.find((t) => t.table_no === 'A01');

    const unseat = await request(app)
      .post(`/api/v1/tables/${table.id}/unseat`)
      .set(auth(waiterAToken))
      .set('Idempotency-Key', idem('unseat-a01'))
      .send({});
    expect(unseat.status).toBe(200);
    expect(unseat.body.data.status).toBe('FREE');
    expect(unseat.body.data.guest_count).toBeNull();

    const reseat = await request(app)
      .post(`/api/v1/tables/${table.id}/seat`)
      .set(auth(cashierAToken))
      .set('Idempotency-Key', idem('reseat-a01'))
      .send({ guest_count: 2 });
    expect(reseat.status).toBe(200);
    expect(reseat.body.data.status).toBe('SEATED');
  });

  it('F-011 看板状态与库一致；ORDERED 显示订单号；不返回金额支付会员；WAITER 无金额；MANAGER 跨店 40301', async () => {
    const created = await request(app)
      .post('/api/v1/tables')
      .set(auth(managerAToken))
      .set('Idempotency-Key', idem('tbl-ord'))
      .send({ store_id: storeA, area: '包间', table_no: 'C01', seat_count: 6 });
    const tableId = created.body.data.id;

    const shift = await pool.query(
      `INSERT INTO shifts (store_id, shift_no, business_date, status, opened_by, opening_cash_fen)
       VALUES ($1, 'SHF-20261221-001', '2026-12-21', 'OPEN', $2, 0)
       RETURNING id`,
      [storeA, (await pool.query(`SELECT id FROM users WHERE username = 'cash_a'`)).rows[0].id]
    );
    const order = await pool.query(
      `INSERT INTO orders (
         order_no, store_id, table_id, shift_id, status, guest_count,
         gross_fen, discount_fen, rounding_fen, receivable_fen, paid_fen, opened_by
       ) VALUES (
         'ORD-20261221-0007', $1, $2, $3, 'OPEN', 4,
         12800, 0, 0, 12800, 0, $4
       ) RETURNING id`,
      [storeA, tableId, shift.rows[0].id, (await pool.query(`SELECT id FROM users WHERE username = 'cash_a'`)).rows[0].id]
    );
    await pool.query(
      `UPDATE dining_tables
          SET status = 'ORDERED', current_order_id = $2, guest_count = 4, seated_at = NOW()
        WHERE id = $1`,
      [tableId, order.rows[0].id]
    );

    const dbTables = await pool.query(
      `SELECT id, status FROM dining_tables WHERE store_id = $1 AND enabled = TRUE`,
      [storeA]
    );
    const board = await request(app)
      .get('/api/v1/tables/board')
      .set(auth(cashierAToken));
    expect(board.status).toBe(200);
    for (const row of dbTables.rows) {
      const item = board.body.data.items.find((t) => t.id === row.id);
      expect(item).toBeTruthy();
      expect(item.status).toBe(row.status);
    }
    const ordered = board.body.data.items.find((t) => t.table_no === 'C01');
    expect(ordered.status).toBe('ORDERED');
    expect(ordered.order_no).toBe('ORD-20261221-0007');
    expect(moneyOrMemberLeak(board.body)).toBe(false);
    expect(ordered.gross_fen).toBeUndefined();
    expect(ordered.receivable_fen).toBeUndefined();
    expect(ordered.pay_method).toBeUndefined();
    expect(ordered.member_id).toBeUndefined();

    const waiterBoard = await request(app)
      .get('/api/v1/tables/board')
      .set(auth(waiterAToken));
    expect(moneyOrMemberLeak(waiterBoard.body)).toBe(false);
    for (const item of waiterBoard.body.data.items) {
      expect(Object.keys(item).some((k) => /fen|amount|price|pay/i.test(k))).toBe(false);
    }

    const cross = await request(app)
      .get(`/api/v1/tables/board?store_id=${storeB}`)
      .set(auth(managerAToken));
    expect(cross.status).toBe(403);
    expect(cross.body.code).toBe(40301);
  });

  it('F-008 闭店后门店不出现在收银选择列表，历史订单仍可查', async () => {
    const closed = await request(app)
      .patch(`/api/v1/stores/${storeB}`)
      .set(auth(ownerToken))
      .set('Idempotency-Key', idem('store-close'))
      .send({ status: 'CLOSED' });
    expect(closed.status).toBe(200);
    expect(closed.body.data.status).toBe('CLOSED');

    const selectable = await request(app)
      .get('/api/v1/stores?selectable=1&page=1&pageSize=50')
      .set(auth(ownerToken));
    expect(selectable.body.data.items.some((s) => s.id === storeB)).toBe(false);
    expect(selectable.body.data.items.every((s) => s.status === 'ACTIVE')).toBe(true);

    const all = await request(app)
      .get('/api/v1/stores?page=1&pageSize=50')
      .set(auth(ownerToken));
    expect(all.body.data.items.some((s) => s.id === storeB && s.status === 'CLOSED')).toBe(true);

    const cashierId = (await pool.query(`SELECT id FROM users WHERE username = 'cash_a'`)).rows[0].id;
    const shift = await pool.query(
      `INSERT INTO shifts (store_id, shift_no, business_date, status, opened_by, opening_cash_fen, closed_by, closed_at)
       VALUES ($1, 'SHF-20261220-001', '2026-12-20', 'CLOSED', $2, 0, $2, NOW())
       RETURNING id`,
      [storeB, cashierId]
    );
    await pool.query(
      `INSERT INTO orders (
         order_no, store_id, shift_id, status, guest_count,
         gross_fen, discount_fen, rounding_fen, receivable_fen, paid_fen, opened_by, settled_by, settled_at
       ) VALUES (
         'ORD-20261220-0001', $1, $2, 'SETTLED', 2,
         3600, 0, 0, 3600, 3600, $3, $3, NOW()
       )`,
      [storeB, shift.rows[0].id, cashierId]
    );
    const history = await pool.query(
      `SELECT order_no, status, receivable_fen FROM orders WHERE store_id = $1`,
      [storeB]
    );
    expect(history.rows).toHaveLength(1);
    expect(history.rows[0].order_no).toBe('ORD-20261220-0001');

    const reopen = await request(app)
      .patch(`/api/v1/stores/${storeB}`)
      .set(auth(ownerToken))
      .set('Idempotency-Key', idem('store-reopen'))
      .send({ status: 'ACTIVE' });
    expect(reopen.status).toBe(400);
    expect(reopen.body.code).toBe(40001);
  });

  it('F-012 终端登记出现在列表；心跳 ONLINE；停 30 秒 OFFLINE；恢复 ONLINE；心跳失败不阻塞带位', async () => {
    const created = await request(app)
      .post('/api/v1/terminals')
      .set(auth(managerAToken))
      .set('Idempotency-Key', idem('term-1'))
      .send({
        store_id: storeA,
        terminal_code: 'POS-01',
        name: '前台一号机',
        printer_name: 'EPSON-TM'
      });
    expect(created.status).toBe(200);
    const terminalId = created.body.data.id;

    const listed = await request(app)
      .get(`/api/v1/terminals?store_id=${storeA}&page=1&pageSize=20`)
      .set(auth(managerAToken));
    expect(listed.body.data.items.some((t) => t.id === terminalId && t.terminal_code === 'POS-01')).toBe(true);

    const dup = await request(app)
      .post('/api/v1/terminals')
      .set(auth(ownerToken))
      .set('Idempotency-Key', idem('term-dup'))
      .send({ store_id: storeA, terminal_code: 'POS-01', name: '重复机' });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe(40905);
    expect(dup.body.message).toBe('终端编号已存在');

    const beat = await request(app)
      .post(`/api/v1/terminals/${terminalId}/heartbeat`)
      .set(auth(cashierAToken))
      .set('Idempotency-Key', idem('beat-1'))
      .send({});
    expect(beat.status).toBe(200);
    expect(beat.body.data.status).toBe('ONLINE');

    await pool.query(
      `UPDATE terminals SET last_heartbeat_at = NOW() - INTERVAL '31 seconds' WHERE id = $1`,
      [terminalId]
    );
    const { runTerminalOfflineSweep } = require('../server/jobs/terminal-offline');
    await runTerminalOfflineSweep(pool);
    const offline = await request(app)
      .get(`/api/v1/terminals?store_id=${storeA}&page=1&pageSize=20`)
      .set(auth(managerAToken));
    expect(offline.body.data.items.find((t) => t.id === terminalId).status).toBe('OFFLINE');

    const restore = await request(app)
      .post(`/api/v1/terminals/${terminalId}/heartbeat`)
      .set(auth(cashierAToken))
      .send({});
    expect(restore.status).toBe(200);
    expect(restore.body.data.status).toBe('ONLINE');

    const failedBeat = await request(app)
      .post('/api/v1/terminals/999999/heartbeat')
      .set(auth(cashierAToken))
      .send({});
    expect(failedBeat.status).toBe(404);

    const createdFree = await request(app)
      .post('/api/v1/tables')
      .set(auth(managerAToken))
      .set('Idempotency-Key', idem('tbl-after-beat'))
      .send({ store_id: storeA, area: '大厅', table_no: 'A88', seat_count: 2 });
    expect(createdFree.status).toBe(200);
    const seat = await request(app)
      .post(`/api/v1/tables/${createdFree.body.data.id}/seat`)
      .set(auth(waiterAToken))
      .set('Idempotency-Key', idem('seat-after-beat-fail'))
      .send({ guest_count: 1 });
    expect(seat.status).toBe(200);
    expect(seat.body.data.status).toBe('SEATED');
  });

  it('MANAGER 无法操作其他门店终端；OWNER 可查看任意门店看板', async () => {
    const otherTerm = await pool.query(
      `INSERT INTO terminals (store_id, terminal_code, name, status, last_heartbeat_at)
       VALUES ($1, 'POS-B1', '乙店收银', 'ONLINE', NOW())
       RETURNING id`,
      [storeB]
    );
    const crossList = await request(app)
      .get(`/api/v1/terminals?store_id=${storeB}&page=1&pageSize=20`)
      .set(auth(managerAToken));
    expect(crossList.status).toBe(403);
    expect(crossList.body.code).toBe(40301);

    const crossBeat = await request(app)
      .post(`/api/v1/terminals/${otherTerm.rows[0].id}/heartbeat`)
      .set(auth(managerAToken))
      .send({});
    expect(crossBeat.status).toBe(403);
    expect(crossBeat.body.code).toBe(40301);

    const ownerBoard = await request(app)
      .get(`/api/v1/tables/board?store_id=${storeA}`)
      .set(auth(ownerToken));
    expect(ownerBoard.status).toBe(200);
    expect(ownerBoard.body.data.store_id).toBe(storeA);
  });

  it('写操作支持 Idempotency-Key，重复提交不产生第二家门店', async () => {
    const key = idem('store-idem');
    const body = { code: 'IDM1', name: '幂等店', business_day_cutoff: '04:30' };
    const first = await request(app)
      .post('/api/v1/stores')
      .set(auth(ownerToken))
      .set('Idempotency-Key', key)
      .send(body);
    const second = await request(app)
      .post('/api/v1/stores')
      .set(auth(ownerToken))
      .set('Idempotency-Key', key)
      .send(body);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body.data.id).toBe(first.body.data.id);
    const count = await pool.query(`SELECT COUNT(*)::int AS n FROM stores WHERE code = 'IDM1'`);
    expect(count.rows[0].n).toBe(1);
  });

  describe('TC-F-008~F-012 P1/P2 1:1 拆分', () => {
    let tcSeq = 800;

    async function tcStore() {
      tcSeq += 1;
      const code = `TCP1S${tcSeq}`;
      const res = await request(app).post('/api/v1/stores').set(auth(ownerToken))
        .set('Idempotency-Key', idem(`tc-store-${tcSeq}`))
        .send({ code, name: `P1门店${tcSeq}`, business_day_cutoff: '03:00' });
      expect(res.status).toBe(200);
      return { id: res.body.data.id, code };
    }

    async function tcTable(tableNo, storeId = storeA, token = managerAToken) {
      tcSeq += 1;
      const no = tableNo || `TCP1T${tcSeq}`;
      const res = await request(app).post('/api/v1/tables').set(auth(token))
        .set('Idempotency-Key', idem(`tc-table-${tcSeq}`))
        .send({ store_id: storeId, area: '大厅', table_no: no, seat_count: 4 });
      expect(res.status).toBe(200);
      return { id: res.body.data.id, table_no: no };
    }

    it('TC-F-008-01 F-008 新建门店后可在门店列表中查到，状态为 ACTIVE', async () => {
      const s = await tcStore();
      const list = await request(app).get('/api/v1/stores?page=1&pageSize=100').set(auth(ownerToken));
      expect(list.status).toBe(200);
      const found = list.body.data.items.find((x) => x.code === s.code);
      expect(found).toBeTruthy();
      expect(found.status).toBe('ACTIVE');
    });

    it('TC-F-008-03 F-008 修改 code 的请求被拒绝', async () => {
      const s = await tcStore();
      const dup = await request(app).post('/api/v1/stores').set(auth(ownerToken))
        .send({ code: s.code, name: '重复', business_day_cutoff: '03:00' });
      expect(dup.status).toBe(409);
      expect(dup.body.code).toBe(40902);
      const changed = await request(app).patch(`/api/v1/stores/${s.id}`).set(auth(ownerToken))
        .send({ code: 'TCP1CHANGED' });
      expect(changed.status).toBe(400);
      expect(changed.body.code).toBe(40001);
    });

    it('TC-F-008-04 F-008 闭店后的门店不出现在收银端的门店选择列表中', async () => {
      const s = await tcStore();
      const closed = await request(app).patch(`/api/v1/stores/${s.id}`).set(auth(ownerToken))
        .send({ status: 'CLOSED' });
      expect(closed.status).toBe(200);
      const selectable = await request(app).get('/api/v1/stores?selectable=1&page=1&pageSize=100')
        .set(auth(ownerToken));
      expect(selectable.body.data.items.some((x) => x.id === s.id)).toBe(false);
      expect(selectable.body.data.items.every((x) => x.status === 'ACTIVE')).toBe(true);
    });

    it('TC-F-008-05 F-008 闭店门店的历史订单与报表仍可查询', async () => {
      const s = await tcStore();
      const orderNo = `ORD-TCP1-${s.code}`;
      const ownerId = (await pool.query(`SELECT id FROM users WHERE role = 'OWNER' LIMIT 1`)).rows[0].id;
      const shift = await pool.query(
        `INSERT INTO shifts (store_id, shift_no, business_date, status, opened_by, opening_cash_fen, closed_by, closed_at)
         VALUES ($1, $2, '2026-12-21', 'CLOSED', $3, 0, $3, NOW()) RETURNING id`,
        [s.id, `SHF-TCP1-${s.code}`, ownerId]
      );
      await pool.query(
        `INSERT INTO orders (order_no, store_id, shift_id, status, guest_count, gross_fen, discount_fen, rounding_fen, receivable_fen, paid_fen, opened_by, settled_by, settled_at)
         VALUES ($1, $2, $3, 'SETTLED', 1, 1000, 0, 0, 1000, 1000, $4, $4, NOW())`,
        [orderNo, s.id, shift.rows[0].id, ownerId]
      );
      const closed = await request(app).patch(`/api/v1/stores/${s.id}`).set(auth(ownerToken))
        .send({ status: 'CLOSED' });
      expect(closed.status).toBe(200);
      const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
      const report = await request(app)
        .get(`/api/v1/reports/daily?store_id=${s.id}&date_from=${today}&date_to=${today}`)
        .set(auth(ownerToken));
      expect(report.status).toBe(200);
      const row = await pool.query('SELECT order_no FROM orders WHERE store_id = $1', [s.id]);
      expect(row.rows[0].order_no).toBe(orderNo);
    });

    it('TC-F-008-06 F-008 门店操作产生一条操作日志', async () => {
      const s = await tcStore();
      const logs = await pool.query(
        `SELECT id FROM operation_log WHERE action = 'STORE_CREATE' AND target_id = $1`, [String(s.id)]
      );
      expect(logs.rows.length).toBe(1);
    });

    it('TC-F-009-02 F-009 同门店重复桌号被拒绝且返回 40903', async () => {
      const t = await tcTable();
      const dup = await request(app).post('/api/v1/tables').set(auth(managerAToken))
        .send({ store_id: storeA, area: '大厅', table_no: t.table_no, seat_count: 4 });
      expect(dup.status).toBe(409);
      expect(dup.body.code).toBe(40903);
      const badSeats = await request(app).post('/api/v1/tables').set(auth(managerAToken))
        .send({ store_id: storeA, area: '大厅', table_no: `${t.table_no}X`, seat_count: 0 });
      expect(badSeats.status).toBe(400);
      expect(badSeats.body.code).toBe(40001);
    });

    it('TC-F-009-03 F-009 被占用的桌台无法停用', async () => {
      const t = await tcTable();
      const seat = await request(app).post(`/api/v1/tables/${t.id}/seat`)
        .set(auth(waiterAToken)).send({ guest_count: 2 });
      expect(seat.status).toBe(200);
      const disabled = await request(app).patch(`/api/v1/tables/${t.id}`).set(auth(managerAToken))
        .send({ enabled: false });
      expect(disabled.status).toBe(409);
      expect(disabled.body.code).toBe(40904);
      expect(disabled.body.message).toBe('桌台使用中，不可停用');
    });

    it('TC-F-009-04 F-009 MANAGER 无法查看或修改其他门店的桌台', async () => {
      const existing = await pool.query(
        `SELECT id FROM dining_tables WHERE store_id = $1 ORDER BY id LIMIT 1`, [storeB]
      );
      const t = existing.rows[0]
        ? { id: existing.rows[0].id }
        : (await pool.query(
            `INSERT INTO dining_tables (store_id, area, table_no, seat_count) VALUES ($1, '大厅', $2, 4) RETURNING id`,
            [storeB, `TCP1B${tcSeq}`]
          )).rows[0];
      const list = await request(app).get(`/api/v1/tables?store_id=${storeB}`).set(auth(managerAToken));
      expect(list.status).toBe(403);
      expect(list.body.code).toBe(40301);
      const changed = await request(app).patch(`/api/v1/tables/${t.id}`)
        .set(auth(managerAToken)).send({ seat_count: 8 });
      expect(changed.status).toBe(403);
      expect(changed.body.code).toBe(40301);
    });

    it('TC-F-009-05 F-009 停用桌台不出现在带位可选列表中', async () => {
      const t = await tcTable();
      const disabled = await request(app).patch(`/api/v1/tables/${t.id}`)
        .set(auth(managerAToken)).send({ enabled: false });
      expect(disabled.status).toBe(200);
      const selectable = await request(app)
        .get(`/api/v1/tables?store_id=${storeA}&selectable=1&page=1&pageSize=100`)
        .set(auth(managerAToken));
      expect(selectable.body.data.items.some((x) => x.id === t.id)).toBe(false);
      const board = await request(app).get(`/api/v1/tables/board?store_id=${storeA}`)
        .set(auth(managerAToken));
      expect(board.body.data.items.some((x) => x.id === t.id)).toBe(false);
    });

    it('TC-F-010-01 F-010 带位成功后桌台状态变为 SEATED，看板上可见人数与带位时间', async () => {
      const t = await tcTable();
      const seat = await request(app).post(`/api/v1/tables/${t.id}/seat`)
        .set(auth(waiterAToken)).send({ guest_count: 3 });
      expect(seat.status).toBe(200);
      expect(seat.body.data.status).toBe('SEATED');
      const board = await request(app).get(`/api/v1/tables/board?store_id=${storeA}`)
        .set(auth(managerAToken));
      const item = board.body.data.items.find((x) => x.id === t.id);
      expect(item.status).toBe('SEATED');
      expect(Number(item.guest_count)).toBe(3);
      expect(item.seated_at).toBeTruthy();
    });

    it('TC-F-010-03 F-010 带位不产生订单记录', async () => {
      const t = await tcTable();
      const seat = await request(app).post(`/api/v1/tables/${t.id}/seat`)
        .set(auth(waiterAToken)).send({ guest_count: 2 });
      expect(seat.status).toBe(200);
      const orders = await pool.query('SELECT COUNT(*)::int AS n FROM orders WHERE table_id = $1', [t.id]);
      expect(orders.rows[0].n).toBe(0);
    });

    it('TC-F-010-04 F-010 带位操作产生一条操作日志', async () => {
      const t = await tcTable();
      await request(app).post(`/api/v1/tables/${t.id}/seat`)
        .set(auth(waiterAToken)).send({ guest_count: 2 });
      const logs = await pool.query(
        `SELECT id FROM operation_log WHERE target_id = $1 AND action LIKE '%SEAT%'`, [String(t.id)]
      );
      expect(logs.rows.length).toBeGreaterThanOrEqual(1);
    });

    it('TC-F-011-01 F-011 看板中每张桌台的状态与数据库中的实际状态一致', async () => {
      const dbTables = await pool.query(
        `SELECT id, status FROM dining_tables WHERE store_id = $1 AND enabled = TRUE`, [storeA]
      );
      const board = await request(app).get(`/api/v1/tables/board?store_id=${storeA}`)
        .set(auth(cashierAToken));
      expect(board.status).toBe(200);
      for (const row of dbTables.rows) {
        const item = board.body.data.items.find((t) => t.id === row.id);
        expect(item).toBeTruthy();
        expect(item.status).toBe(row.status);
      }
    });

    it('TC-F-011-02 F-011 ORDERED 状态的桌台显示关联订单号', async () => {
      const t = await tcTable();
      const orderNo = `ORD-TCP1-BOARD-${tcSeq}`;
      const cashierId = (await pool.query(`SELECT id FROM users WHERE username = 'cash_a'`)).rows[0].id;
      const shift = await pool.query(
        `SELECT id FROM shifts WHERE store_id = $1 AND status = 'OPEN' LIMIT 1`, [storeA]
      );
      const order = await pool.query(
        `INSERT INTO orders (order_no, store_id, table_id, shift_id, status, guest_count,
           gross_fen, discount_fen, rounding_fen, receivable_fen, paid_fen, opened_by)
         VALUES ($1, $2, $3, $4, 'OPEN', 2, 1000, 0, 0, 1000, 0, $5) RETURNING id`,
        [orderNo, storeA, t.id, shift.rows[0].id, cashierId]
      );
      await pool.query(
        `UPDATE dining_tables SET status = 'ORDERED', current_order_id = $2, guest_count = 2, seated_at = NOW() WHERE id = $1`,
        [t.id, order.rows[0].id]
      );
      const board = await request(app).get(`/api/v1/tables/board?store_id=${storeA}`)
        .set(auth(cashierAToken));
      const item = board.body.data.items.find((x) => x.id === t.id);
      expect(item.status).toBe('ORDERED');
      expect(item.order_no).toBe(orderNo);
    });

    it('TC-F-011-04 F-011 WAITER 看到的看板不含任何金额字段', async () => {
      const board = await request(app).get(`/api/v1/tables/board?store_id=${storeA}`)
        .set(auth(waiterAToken));
      expect(board.status).toBe(200);
      expect(moneyOrMemberLeak(board.body)).toBe(false);
      for (const item of board.body.data.items) {
        expect(Object.keys(item).some((k) => /fen|amount|price|pay/i.test(k))).toBe(false);
      }
    });

    it('TC-F-011-05 F-011 MANAGER 查询其他门店看板返回 40301', async () => {
      const cross = await request(app).get(`/api/v1/tables/board?store_id=${storeB}`)
        .set(auth(managerAToken));
      expect(cross.status).toBe(403);
      expect(cross.body.code).toBe(40301);
    });

    it('TC-F-012-01 F-012 终端登记后出现在门店终端列表中', async () => {
      tcSeq += 1;
      const code = `TCP1POS${tcSeq}`;
      const created = await request(app).post('/api/v1/terminals').set(auth(managerAToken))
        .set('Idempotency-Key', idem(`tc-term-${tcSeq}`))
        .send({ store_id: storeA, terminal_code: code, name: 'P1终端' });
      expect(created.status).toBe(200);
      const list = await request(app)
        .get(`/api/v1/terminals?store_id=${storeA}&page=1&pageSize=100`)
        .set(auth(managerAToken));
      expect(list.body.data.items.some((x) => x.id === created.body.data.id && x.terminal_code === code)).toBe(true);
    });

    it('TC-F-012-03 F-012 停止心跳 30 秒后状态自动变为 OFFLINE', async () => {
      tcSeq += 1;
      const created = await request(app).post('/api/v1/terminals').set(auth(managerAToken))
        .send({ store_id: storeA, terminal_code: `TCP1OFF${tcSeq}`, name: '离线终端' });
      expect(created.status).toBe(200);
      await pool.query(
        `UPDATE terminals SET last_heartbeat_at = NOW() - INTERVAL '31 seconds' WHERE id = $1`,
        [created.body.data.id]
      );
      const { runTerminalOfflineSweep } = require('../server/jobs/terminal-offline');
      await runTerminalOfflineSweep(pool);
      const list = await request(app)
        .get(`/api/v1/terminals?store_id=${storeA}&page=1&pageSize=100`)
        .set(auth(managerAToken));
      expect(list.body.data.items.find((x) => x.id === created.body.data.id).status).toBe('OFFLINE');
    });

    it('TC-F-012-04 F-012 恢复心跳后状态回到 ONLINE', async () => {
      tcSeq += 1;
      const created = await request(app).post('/api/v1/terminals').set(auth(managerAToken))
        .send({ store_id: storeA, terminal_code: `TCP1ON${tcSeq}`, name: '恢复终端' });
      await pool.query(
        `UPDATE terminals SET last_heartbeat_at = NOW() - INTERVAL '31 seconds' WHERE id = $1`,
        [created.body.data.id]
      );
      const { runTerminalOfflineSweep } = require('../server/jobs/terminal-offline');
      await runTerminalOfflineSweep(pool);
      const beat = await request(app).post(`/api/v1/terminals/${created.body.data.id}/heartbeat`)
        .set(auth(cashierAToken)).send({});
      expect(beat.status).toBe(200);
      expect(beat.body.data.status).toBe('ONLINE');
    });

    it('TC-F-012-05 F-012 心跳上报失败不阻塞收银端的任何收银操作', async () => {
      const failedBeat = await request(app).post('/api/v1/terminals/999999/heartbeat')
        .set(auth(cashierAToken)).send({});
      expect(failedBeat.status).toBe(404);
      const t = await tcTable();
      const seat = await request(app).post(`/api/v1/tables/${t.id}/seat`)
        .set(auth(waiterAToken)).send({ guest_count: 1 });
      expect(seat.status).toBe(200);
      expect(seat.body.data.status).toBe('SEATED');
      const opened = await request(app).post('/api/v1/orders').set(auth(cashierAToken))
        .set('Idempotency-Key', idem(`tc-order-${tcSeq}`))
        .send({ table_id: t.id });
      expect(opened.status).toBe(200);
    });
  });

  it('非 OWNER 不能维护门店档案', async () => {
    const denied = await request(app)
      .post('/api/v1/stores')
      .set(auth(managerAToken))
      .send({ code: 'XX01', name: '越权店', business_day_cutoff: '03:00' });
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe(40301);
  });
});
