const request = require('supertest');
const { Pool } = require('pg');
const { createTestPool, resetDatabase, testDatabaseUrl } = require('./helpers');

describe('GET /api/v1/health', () => {
  let pool;
  let app;

  beforeAll(async () => {
    pool = createTestPool();
    await resetDatabase(pool);
    const { migrate } = require('../server/db/migrate');
    await migrate(pool);
    const { createApp } = require('../server/app');
    app = createApp({ pool });
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  it('数据库可达时返回 200 与统一成功包', async () => {
    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    expect(res.body.message).toBe('ok');
    expect(res.body.data).toBeTruthy();
    expect(res.headers['content-type']).toMatch(/application\/json/);
  });

  it('数据库不可达时返回 503 与 50005', async () => {
    const deadPool = new Pool({
      connectionString: 'postgresql://counteros:counteros@127.0.0.1:1/counteros',
      max: 1,
      connectionTimeoutMillis: 500
    });
    const { createApp } = require('../server/app');
    const deadApp = createApp({ pool: deadPool });
    const res = await request(deadApp).get('/api/v1/health');
    expect(res.status).toBe(503);
    expect(res.body.code).toBe(50005);
    expect(res.body.data).toBeNull();
    expect(JSON.stringify(res.body)).not.toMatch(/stack|SELECT|\/data\/projects/i);
    await deadPool.end().catch(() => {});
  });
});
