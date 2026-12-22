const express = require('express');
const { requireRole } = require('../middleware/rbac');
const settlementsService = require('../services/settlements');
const reportsService = require('../services/reports');
const { clientIp, parsePagination } = require('../utils/request');
const { appError } = require('../utils/errors');

function parseId(raw) {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw appError('VALIDATION');
  }
  return id;
}

function createReportsRouter(pool, auth) {
  const router = express.Router();

  router.get('/settlements', auth, requireRole('OWNER', 'MEMBER_OWNER', 'MANAGER'), async (req, res, next) => {
    try {
      const pagination = parsePagination(req.query);
      if (!pagination) throw appError('VALIDATION');
      const data = await settlementsService.listSettlements(req.query, pagination, req.user, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.get('/settlements/:id', auth, requireRole('OWNER', 'MEMBER_OWNER', 'MANAGER'), async (req, res, next) => {
    try {
      const data = await settlementsService.getSettlement(parseId(req.params.id), req.user, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/settlements/:id/confirm', auth, requireRole('OWNER', 'MANAGER'), async (req, res, next) => {
    try {
      const data = await settlementsService.confirmSettlement(
        parseId(req.params.id),
        req.body || {},
        req.user,
        clientIp(req),
        pool
      );
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.get('/reports/daily', auth, requireRole('OWNER', 'MEMBER_OWNER', 'MANAGER'), async (req, res, next) => {
    try {
      const data = await reportsService.dailyReport(req.query, req.user, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.get('/reports/stores', auth, requireRole('OWNER', 'MEMBER_OWNER'), async (req, res, next) => {
    try {
      const data = await reportsService.storesReport(req.query, req.user, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = {
  createReportsRouter
};
