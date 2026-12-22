const repo = require('../repositories/operation-log');

const SENSITIVE_PATTERN = /password_hash|password|balance_fen|debt_balance|stored_balance|储值余额|挂账余额/i;

function sanitizeDetail(detail) {
  if (detail == null) {
    return null;
  }
  const json = typeof detail === 'string' ? detail : JSON.stringify(detail);
  if (SENSITIVE_PATTERN.test(json)) {
    const parsed = typeof detail === 'string' ? JSON.parse(detail) : { ...detail };
    for (const key of Object.keys(parsed)) {
      if (SENSITIVE_PATTERN.test(key)) {
        delete parsed[key];
      }
    }
    return JSON.stringify(parsed);
  }
  return json;
}

async function writeLog(entry, db) {
  return repo.insertLog(
    {
      ...entry,
      detailJson: sanitizeDetail(entry.detail)
    },
    db
  );
}

async function queryLogs(filters, db) {
  return repo.listLogs(filters, db);
}

module.exports = {
  writeLog,
  queryLogs,
  sanitizeDetail
};
