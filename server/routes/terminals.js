const express = require('express');
const { requireRole } = require('../middleware/rbac');
const terminalsService = require('../services/terminals');
const { clientIp, parsePagination } = require('../utils/request');
const { appError } = require('../utils/errors');

function createTerminalsRouter(pool, auth) {
  const router = express.Router();

  router.get('/terminals', auth, requireRole('OWNER', 'MANAGER', 'CASHIER'), async (req, res, next) => {
    try {
      const pagination = parsePagination(req.query);
      if (!pagination) {
        throw appError('VALIDATION');
      }
      const data = await terminalsService.listTerminals(req.query, pagination, req.user, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/terminals', auth, requireRole('OWNER', 'MANAGER'), async (req, res, next) => {
    try {
      const data = await terminalsService.createTerminal(req.body || {}, req.user, clientIp(req), pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/terminals/:id/heartbeat', auth, requireRole('OWNER', 'MANAGER', 'CASHIER'), async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        throw appError('VALIDATION');
      }
      const data = await terminalsService.heartbeat(id, req.user, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = {
  createTerminalsRouter
};
