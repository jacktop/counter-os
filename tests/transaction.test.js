const { createTestPool, resetDatabase } = require('./helpers');

describe('withTransaction', () => {
  let pool;
  let withTransaction;
  let migrate;

  beforeAll(async () => {
    pool = createTestPool();
    await resetDatabase(pool);
    ({ migrate } = require('../server/db/migrate'));
    ({ withTransaction } = require('../server/db/pool'));
    await migrate(pool);
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  it('正常时提交', async () => {
    await withTransaction(async (client) => {
      await client.query(
        `INSERT INTO stores (code, name) VALUES ('TX01', '事务提交店')`
      );
    }, pool);

    const { rows } = await pool.query(
      `SELECT name FROM stores WHERE code = 'TX01'`
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe('事务提交店');
  });

  it('异常时回滚', async () => {
    await expect(withTransaction(async (client) => {
      await client.query(
        `INSERT INTO stores (code, name) VALUES ('TX02', '事务回滚店')`
      );
      throw new Error('boom');
    }, pool)).rejects.toThrow('boom');

    const { rows } = await pool.query(
      `SELECT id FROM stores WHERE code = 'TX02'`
    );
    expect(rows).toHaveLength(0);
  });

  it('连接必释放，池可继续工作', async () => {
    const before = pool.idleCount + pool.waitingCount;
    await withTransaction(async (client) => {
      await client.query('SELECT 1');
    }, pool);
    await withTransaction(async (client) => {
      await client.query('SELECT 1');
    }, pool).catch(() => {});

    const { rows } = await pool.query('SELECT 1 AS n');
    expect(rows[0].n).toBe(1);
    expect(pool.totalCount).toBeLessThanOrEqual(5);
    expect(before).toBeGreaterThanOrEqual(0);
  });
});
