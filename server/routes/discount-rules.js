const express = require('express');
const { requireRole } = require('../middleware/rbac');
const rulesService = require('../services/discount-rules');
const { clientIp } = require('../utils/request');
const { appError } = require('../utils/errors');

function parseId(raw) {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw appError('VALIDATION');
  }
  return id;
}

function createDiscountRulesRouter(pool, auth) {
  const router = express.Router();

  router.get('/discount-rules', auth, requireRole('OWNER'), async (req, res, next) => {
    try {
      const data = await rulesService.listRules(req.query, req.user, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/discount-rules', auth, requireRole('OWNER'), async (req, res, next) => {
    try {
      const data = await rulesService.createRule(req.body || {}, req.user, clientIp(req), pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/discount-rules/:id/archive', auth, requireRole('OWNER'), async (req, res, next) => {
    try {
      const data = await rulesService.archiveRule(parseId(req.params.id), req.user, clientIp(req), pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = {
  createDiscountRulesRouter
};
