const { createTestPool, resetDatabase } = require('./helpers');

describe('系统配置运行期读取', () => {
  let pool;

  beforeAll(async () => {
    pool = createTestPool();
    await resetDatabase(pool);
    const { migrate } = require('../server/db/migrate');
    await migrate(pool);
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  it('可在运行期读取挂账上限，调整后立即读到新值', async () => {
    const { getSystemConfig, setSystemConfig } = require('../server/services/system-config');
    const before = await getSystemConfig('debt.limit_fen', pool);
    expect(before).toBe('50000');

    await setSystemConfig('debt.limit_fen', '80000', pool);
    const after = await getSystemConfig('debt.limit_fen', pool);
    expect(after).toBe('80000');

    await setSystemConfig('debt.limit_fen', '50000', pool);
  });
});
