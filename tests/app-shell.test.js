const fs = require('fs');
const path = require('path');
const request = require('supertest');
const { ROOT, createTestPool, resetDatabase } = require('./helpers');

describe('静态托管与枚举', () => {
  let pool;
  let app;

  beforeAll(async () => {
    pool = createTestPool();
    await resetDatabase(pool);
    const { migrate } = require('../server/db/migrate');
    await migrate(pool);
    const dist = path.join(ROOT, 'dist');
    fs.mkdirSync(dist, { recursive: true });
    if (!fs.existsSync(path.join(dist, 'index.html'))) {
      fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>CounterOS</title>');
    }
    const { createApp } = require('../server/app');
    app = createApp({ pool });
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  it('非 API 路径回退到 SPA index.html', async () => {
    const res = await request(app).get('/cashier');
    expect(res.status).toBe(200);
    expect(res.text).toMatch(/CounterOS|html/i);
  });

  it('全局枚举包含 TerminalStatus', () => {
    const enums = require('../server/utils/enums');
    expect(enums.TerminalStatus).toEqual({
      ONLINE: 'ONLINE',
      OFFLINE: 'OFFLINE'
    });
  });
});
