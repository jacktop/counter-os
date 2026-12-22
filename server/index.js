const fs = require('fs');
const path = require('path');
const { loadConfig, ROOT } = require('./config');
const { initPool, closePool } = require('./db/pool');
const { migrate } = require('./db/migrate');
const { createApp } = require('./app');
const { startScheduler } = require('./jobs/scheduler');
const { attachMenuPush, closeMenuPush } = require('./ws/menu-push');
const { assertRegistryComplete } = require('./services/payment-channels');
const logger = require('./utils/logger');

const PID_FILE = path.join(ROOT, 'data', 'server.pid');

function writePid() {
  fs.mkdirSync(path.dirname(PID_FILE), { recursive: true });
  fs.writeFileSync(PID_FILE, String(process.pid));
}

function clearPid() {
  try {
    if (fs.existsSync(PID_FILE)) {
      const current = fs.readFileSync(PID_FILE, 'utf8').trim();
      if (current === String(process.pid)) {
        fs.unlinkSync(PID_FILE);
      }
    }
  } catch (_err) {
    // ignore
  }
}

async function main() {
  const config = loadConfig();
  for (const warning of config.warnings) {
    console.warn(warning);
    logger.warn(warning);
  }

  if (!config.databaseUrl) {
    console.error('数据库连接失败');
    process.exit(1);
  }

  const pool = initPool(config.databaseUrl);
  try {
    await pool.query('SELECT 1');
    await migrate(pool);
  } catch (_err) {
    console.error('数据库连接失败');
    try {
      await closePool();
    } catch (_closeErr) {
      // ignore
    }
    process.exit(1);
  }

  assertRegistryComplete();
  const app = createApp({ pool });
  const server = app.listen(config.port, config.host, () => {
    writePid();
    logger.info({ host: config.host, port: config.port }, '服务已启动');
    console.log(`服务已启动，监听 ${config.host}:${config.port}`);
  });

  server.on('error', (err) => {
    console.error(`服务启动失败：${err.code === 'EADDRINUSE' ? '端口已被占用' : '无法监听端口'}`);
    process.exit(1);
  });

  attachMenuPush(server, pool);
  const scheduler = startScheduler();

  async function shutdown() {
    scheduler.stop();
    closeMenuPush();
    server.close();
    clearPid();
    await closePool();
    process.exit(0);
  }

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((_err) => {
  console.error('服务启动失败');
  process.exit(1);
});
