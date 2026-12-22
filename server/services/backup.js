const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { appError } = require('../utils/errors');
const logger = require('../utils/logger');
const { ROOT } = require('../config');

const DEFAULT_BACKUP_ROOT = path.join(ROOT, 'data', 'backup');

function pad(n) {
  return String(n).padStart(2, '0');
}

function formatTimestamp(date = new Date()) {
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate())
  ].join('') + '_' + [
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds())
  ].join('');
}

function parseBackupDirName(name) {
  const match = /^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})$/.exec(name);
  if (!match) {
    return null;
  }
  return new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6])
  );
}

function rmDirSafe(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

function runPgDump(databaseUrl, outfile) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'pg_dump',
      ['--format=custom', '--no-owner', '--file', outfile, databaseUrl],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (err) => {
      reject(err);
    });
    child.on('close', (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(stderr || `pg_dump exited ${code}`));
    });
  });
}

async function cleanupExpiredBackups({
  backupRoot = DEFAULT_BACKUP_ROOT,
  retentionDays = 30
} = {}) {
  if (!fs.existsSync(backupRoot)) {
    return [];
  }
  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  const removed = [];
  for (const name of fs.readdirSync(backupRoot)) {
    const full = path.join(backupRoot, name);
    if (!fs.statSync(full).isDirectory()) {
      continue;
    }
    const created = parseBackupDirName(name);
    if (created && created.getTime() < cutoff) {
      rmDirSafe(full);
      removed.push(name);
    }
  }
  return removed;
}

async function runBackup({
  pool,
  databaseUrl,
  backupRoot = DEFAULT_BACKUP_ROOT,
  retentionDays = 30
} = {}) {
  fs.mkdirSync(backupRoot, { recursive: true });

  let stamp = formatTimestamp();
  let finalDir = path.join(backupRoot, stamp);
  if (fs.existsSync(finalDir)) {
    await new Promise((r) => setTimeout(r, 1000));
    stamp = formatTimestamp();
    finalDir = path.join(backupRoot, stamp);
  }

  const tempDir = `${finalDir}.tmp`;
  rmDirSafe(tempDir);
  fs.mkdirSync(tempDir, { recursive: true });

  try {
    const dumpFile = path.join(tempDir, 'database.dump');
    await runPgDump(databaseUrl, dumpFile);
    const stat = fs.statSync(dumpFile);
    if (!stat.size) {
      throw new Error('empty dump');
    }
    fs.renameSync(tempDir, finalDir);
    await cleanupExpiredBackups({ backupRoot, retentionDays });
    return {
      dir: stamp,
      path: finalDir,
      file: 'database.dump'
    };
  } catch (err) {
    rmDirSafe(tempDir);
    rmDirSafe(finalDir);
    logger.error({ err: { message: err.message } }, '备份失败');
    throw appError('BACKUP_FAILED');
  }
}

module.exports = {
  runBackup,
  cleanupExpiredBackups,
  formatTimestamp,
  DEFAULT_BACKUP_ROOT
};
