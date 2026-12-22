const fs = require('fs');
const path = require('path');
const { ROOT } = require('./helpers');

const FORBIDDEN = [
  /UPDATE\s+stored_ledger/i,
  /DELETE\s+FROM\s+stored_ledger/i,
  /UPDATE\s+debt_ledger/i,
  /DELETE\s+FROM\s+debt_ledger/i,
  /UPDATE\s+point_ledger/i,
  /DELETE\s+FROM\s+point_ledger/i,
  /UPDATE\s+operation_log/i,
  /DELETE\s+FROM\s+operation_log/i
];

function walk(dir, acc = []) {
  if (!fs.existsSync(dir)) {
    return acc;
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'docs') {
        continue;
      }
      walk(full, acc);
    } else if (/\.(js|sql|sh)$/.test(entry.name)) {
      acc.push(full);
    }
  }
  return acc;
}

describe('流水表与日志表只追加', () => {
  it('库中不存在任何 UPDATE / DELETE 流水表与日志表的语句', () => {
    const files = [
      ...walk(path.join(ROOT, 'server')),
      ...walk(path.join(ROOT, 'scripts'))
    ];
    const hits = [];
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      for (const pattern of FORBIDDEN) {
        if (pattern.test(text)) {
          hits.push(`${path.relative(ROOT, file)} :: ${pattern}`);
        }
      }
    }
    expect(hits).toEqual([]);
  });
});
