const express = require('express');
const { checkHealth } = require('../services/health');
const { appError } = require('../utils/errors');

function createHealthRouter(pool) {
  const router = express.Router();

  router.get('/health', async (_req, res, next) => {
    try {
      const data = await checkHealth(pool);
      res.status(200).json({
        code: 0,
        message: 'ok',
        data
      });
    } catch (_err) {
      next(appError('DB_UNAVAILABLE'));
    }
  });

  return router;
}

module.exports = {
  createHealthRouter
};
