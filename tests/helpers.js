const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { Pool } = require('pg');

const ROOT = path.resolve(__dirname, '..');

function testDatabaseUrl() {
  return process.env.TEST_DATABASE_URL
    || 'postgresql://counteros:counteros@127.0.0.1:55432/counteros';
}

function createTestPool(connectionString = testDatabaseUrl()) {
  return new Pool({
    connectionString,
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000
  });
}

async function resetDatabase(pool) {
  await pool.query('DROP SCHEMA public CASCADE');
  await pool.query('CREATE SCHEMA public');
}

async function seedOwner(pool, username = 'owner', password = 'Owner1234') {
  const { hashPassword } = require('../server/utils/password');
  const passwordHash = await hashPassword(password);
  await pool.query(
    `INSERT INTO users (username, password_hash, display_name, role, store_id, status)
     VALUES ($1, $2, '老板', 'OWNER', NULL, 'ACTIVE')
     ON CONFLICT (username) DO NOTHING`,
    [username, passwordHash]
  );
  const { rows } = await pool.query('SELECT id FROM users WHERE username = $1', [username]);
  return { id: rows[0].id, username, password };
}

async function login(app, username, password) {
  const request = require('supertest');
  const res = await request(app)
    .post('/api/v1/auth/login')
    .send({ username, password });
  return res;
}

function writeTempConfig(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'counteros-cfg-'));
  const file = path.join(dir, 'config.json');
  const body = {
    host: '127.0.0.1',
    port: 18080,
    databaseUrl: testDatabaseUrl(),
    ...overrides
  };
  fs.writeFileSync(file, JSON.stringify(body, null, 2));
  return { dir, file };
}

function spawnServer(env = {}, args = []) {
  const child = spawn(process.execPath, ['server/index.js', ...args], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: testDatabaseUrl(),
      ...env
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });
  return {
    child,
    getStdout: () => stdout,
    getStderr: () => stderr,
    output: () => `${stdout}\n${stderr}`
  };
}

function waitForExit(child, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('process did not exit in time'));
    }, timeoutMs);
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

async function waitForHealth(port, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/health`);
      if (res.status === 200 || res.status === 503) {
        return res;
      }
    } catch (_err) {
      // server not ready yet
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`health check not reachable on port ${port}`);
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) {
    return;
  }
  child.kill('SIGTERM');
  try {
    await waitForExit(child, 8000);
  } catch (_err) {
    child.kill('SIGKILL');
    await waitForExit(child, 3000).catch(() => {});
  }
}

module.exports = {
  ROOT,
  testDatabaseUrl,
  createTestPool,
  resetDatabase,
  seedOwner,
  login,
  writeTempConfig,
  spawnServer,
  waitForExit,
  waitForHealth,
  stopServer
};
