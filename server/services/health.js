async function checkHealth(pool) {
  await pool.query('SELECT 1');
  return { status: 'ok' };
}

module.exports = {
  checkHealth
};
