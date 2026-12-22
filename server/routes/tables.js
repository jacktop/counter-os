const express = require('express');
const { requireRole } = require('../middleware/rbac');
const tablesService = require('../services/tables');
const { clientIp, parsePagination } = require('../utils/request');
const { appError } = require('../utils/errors');

function parseId(raw) {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw appError('VALIDATION');
  }
  return id;
}

function createTablesRouter(pool, auth) {
  const router = express.Router();

  router.get('/tables/board', auth, requireRole('OWNER', 'MANAGER', 'CASHIER', 'WAITER'), async (req, res, next) => {
    try {
      const data = await tablesService.getBoard(req.query, req.user, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.get('/tables', auth, requireRole('OWNER', 'MANAGER'), async (req, res, next) => {
    try {
      const pagination = parsePagination(req.query);
      if (!pagination) {
        throw appError('VALIDATION');
      }
      const data = await tablesService.listTables(req.query, pagination, req.user, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/tables', auth, requireRole('OWNER', 'MANAGER'), async (req, res, next) => {
    try {
      const data = await tablesService.createTable(req.body || {}, req.user, clientIp(req), pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/tables/:id', auth, requireRole('OWNER', 'MANAGER'), async (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      const data = await tablesService.updateTable(id, req.body || {}, req.user, clientIp(req), pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/tables/:id/seat', auth, requireRole('MANAGER', 'CASHIER', 'WAITER'), async (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      const data = await tablesService.seatTable(id, req.body || {}, req.user, clientIp(req), pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/tables/:id/unseat', auth, requireRole('MANAGER', 'CASHIER', 'WAITER'), async (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      const data = await tablesService.unseatTable(id, req.user, clientIp(req), pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = {
  createTablesRouter
};
