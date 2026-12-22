const express = require('express');
const { requireRole } = require('../middleware/rbac');
const shiftsService = require('../services/shifts');
const { clientIp, parsePagination } = require('../utils/request');
const { appError } = require('../utils/errors');

function parseId(raw) {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw appError('VALIDATION');
  }
  return id;
}

function createShiftsRouter(pool, auth) {
  const router = express.Router();

  router.post('/shifts/open', auth, requireRole('MANAGER', 'CASHIER'), async (req, res, next) => {
    try {
      const data = await shiftsService.openShift(req.body || {}, req.user, clientIp(req), pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/shifts/:id/close', auth, requireRole('MANAGER', 'CASHIER'), async (req, res, next) => {
    try {
      const data = await shiftsService.closeShift(
        parseId(req.params.id),
        req.body || {},
        req.user,
        clientIp(req),
        pool,
        { hasIdempotencyKey: Boolean(req.get('Idempotency-Key')) }
      );
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.get('/shifts', auth, requireRole('OWNER', 'MANAGER', 'CASHIER'), async (req, res, next) => {
    try {
      const pagination = parsePagination(req.query);
      if (!pagination) {
        throw appError('VALIDATION');
      }
      const data = await shiftsService.listShifts(req.query, pagination, req.user, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.get('/shifts/:id', auth, requireRole('OWNER', 'MANAGER', 'CASHIER'), async (req, res, next) => {
    try {
      const data = await shiftsService.getShift(parseId(req.params.id), req.user, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = {
  createShiftsRouter
};
