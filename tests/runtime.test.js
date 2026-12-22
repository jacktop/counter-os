const fs = require('fs');
const path = require('path');
const {
  ROOT,
  createTestPool,
  resetDatabase,
  writeTempConfig,
  spawnServer,
  waitForExit,
  waitForHealth,
  stopServer
} = require('./helpers');

describe('服务启动与配置兜底', () => {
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

  it('服务可启动并监听配置端口', async () => {
    const { file } = writeTempConfig({ port: 18082, host: '127.0.0.1' });
    const proc = spawnServer({ CONFIG_PATH: file, PORT: '' });
    try {
      const res = await waitForHealth(18082);
      expect(res.status).toBe(200);
    } finally {
      await stopServer(proc.child);
    }
  });

  it('配置文件缺失时以默认值启动并输出警告，不崩溃', async () => {
    const missing = path.join(ROOT, 'data', `missing-${Date.now()}.json`);
    const proc = spawnServer({
      CONFIG_PATH: missing,
      PORT: '18083',
      HOST: '127.0.0.1'
    });
    try {
      const res = await waitForHealth(18083);
      expect(res.status).toBe(200);
      const text = proc.output();
      expect(text).toMatch(/警告|默认值|配置/);
      expect(proc.child.exitCode).toBeNull();
    } finally {
      await stopServer(proc.child);
    }
  });

  it('启动失败时进程以非零退出码结束并输出中文错误提示', async () => {
    const { file } = writeTempConfig({
      port: 18084,
      host: '127.0.0.1',
      databaseUrl: 'postgresql://counteros:bad@127.0.0.1:1/counteros'
    });
    const proc = spawnServer({
      CONFIG_PATH: file,
      DATABASE_URL: 'postgresql://counteros:bad@127.0.0.1:1/counteros'
    });
    const { code } = await waitForExit(proc.child, 20000);
    expect(code).not.toBe(0);
    expect(proc.output()).toMatch(/数据库连接失败/);
  });
});
