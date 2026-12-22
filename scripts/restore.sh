#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

PID_FILE="$ROOT/data/server.pid"

service_running() {
  if [[ -f "$PID_FILE" ]]; then
    local pid
    pid="$(tr -d '[:space:]' < "$PID_FILE")"
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      return 0
    fi
  fi

  local port
  port="$(node -e 'const { loadConfig } = require("./server/config"); process.stdout.write(String(loadConfig().port));')"
  if command -v ss >/dev/null 2>&1; then
    if ss -lnt "( sport = :$port )" 2>/dev/null | grep -q ":$port"; then
      return 0
    fi
  elif command -v lsof >/dev/null 2>&1; then
    if lsof -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
      return 0
    fi
  fi
  return 1
}

if service_running; then
  echo "请先停止服务再恢复数据" >&2
  exit 1
fi

BACKUP_ARG="${1:-}"
if [[ -z "$BACKUP_ARG" ]]; then
  echo "请指定备份目录" >&2
  exit 1
fi

if [[ -d "$BACKUP_ARG" ]]; then
  BACKUP_DIR="$BACKUP_ARG"
elif [[ -d "$ROOT/data/backup/$BACKUP_ARG" ]]; then
  BACKUP_DIR="$ROOT/data/backup/$BACKUP_ARG"
else
  echo "备份目录不存在" >&2
  exit 1
fi

DUMP_FILE="$BACKUP_DIR/database.dump"
if [[ ! -f "$DUMP_FILE" ]]; then
  echo "备份产物不完整" >&2
  exit 1
fi

DATABASE_URL="$(node -e 'const { loadConfig } = require("./server/config"); process.stdout.write(loadConfig().databaseUrl || "");')"
if [[ -z "$DATABASE_URL" ]]; then
  echo "数据库连接失败" >&2
  exit 1
fi

node -e '
const { Client } = require("pg");
const url = process.argv[1];
(async () => {
  const client = new Client({ connectionString: url });
  await client.connect();
  await client.query(`
    SELECT pg_terminate_backend(pid)
      FROM pg_stat_activity
     WHERE datname = current_database()
       AND pid <> pg_backend_pid()
  `);
  await client.end();
})().catch((err) => {
  console.error("数据库连接失败");
  process.exit(1);
});
' "$DATABASE_URL"

set +e
pg_restore --clean --if-exists --no-owner --dbname="$DATABASE_URL" "$DUMP_FILE"
restore_code=$?
set -e
if [[ "$restore_code" -gt 1 ]]; then
  echo "数据恢复失败" >&2
  exit "$restore_code"
fi
echo "数据恢复完成"
