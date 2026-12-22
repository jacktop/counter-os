const repo = require('../repositories/system-config');
const { getPool } = require('../db/pool');

async function getSystemConfig(key, pool = getPool()) {
  const row = await repo.findByKey(key, pool);
  return row ? row.value : null;
}

async function setSystemConfig(key, value, pool = getPool()) {
  const row = await repo.updateValue(key, String(value), pool);
  return row ? row.value : null;
}

module.exports = {
  getSystemConfig,
  setSystemConfig
};
