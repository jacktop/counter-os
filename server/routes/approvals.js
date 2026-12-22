const express = require('express');
const { requireRole } = require('../middleware/rbac');
const approvalsService = require('../services/approvals');
const { clientIp, parsePagination } = require('../utils/request');
const { appError } = require('../utils/errors');

function parseId(raw) {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw appError('VALIDATION');
  }
  return id;
}

function createApprovalsRouter(pool, auth) {
  const router = express.Router();

  router.post('/approvals/debt', auth, requireRole('MANAGER', 'CASHIER'), async (req, res, next) => {
    try {
      const data = await approvalsService.createDebtApproval(
        req.body || {},
        req.user,
        clientIp(req),
        pool,
        req.get('Idempotency-Key')
      );
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/approvals/void-order', auth, requireRole('MANAGER', 'CASHIER'), async (req, res, next) => {
    try {
      const data = await approvalsService.createVoidApproval(
        req.body || {},
        req.user,
        clientIp(req),
        pool,
        req.get('Idempotency-Key')
      );
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/approvals/reopen-order', auth, requireRole('MANAGER', 'CASHIER'), async (req, res, next) => {
    try {
      const data = await approvalsService.createReopenApproval(
        req.body || {},
        req.user,
        clientIp(req),
        pool,
        req.get('Idempotency-Key')
      );
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.get('/approvals/pending', auth, requireRole('OWNER', 'MANAGER'), async (req, res, next) => {
    try {
      const pagination = parsePagination(req.query);
      if (!pagination) throw appError('VALIDATION');
      const data = await approvalsService.listApprovals(req.query, pagination, req.user, pool, true);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.get('/approvals', auth, requireRole('OWNER', 'MANAGER', 'CASHIER'), async (req, res, next) => {
    try {
      const pagination = parsePagination(req.query);
      if (!pagination) throw appError('VALIDATION');
      const data = await approvalsService.listApprovals(req.query, pagination, req.user, pool, false);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.get('/approvals/:id', auth, requireRole('OWNER', 'MANAGER', 'CASHIER'), async (req, res, next) => {
    try {
      const data = await approvalsService.getApproval(parseId(req.params.id), req.user, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/approvals/:id/approve', auth, requireRole('OWNER', 'MANAGER'), async (req, res, next) => {
    try {
      const data = await approvalsService.approveApproval(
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

  router.post('/approvals/:id/reject', auth, requireRole('OWNER', 'MANAGER'), async (req, res, next) => {
    try {
      const data = await approvalsService.rejectApproval(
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

  return router;
}

module.exports = {
  createApprovalsRouter
};
