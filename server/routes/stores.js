const express = require('express');
const { requireRole } = require('../middleware/rbac');
const storesService = require('../services/stores');
const { clientIp, parsePagination } = require('../utils/request');
const { appError } = require('../utils/errors');

function createStoresRouter(pool, auth) {
  const router = express.Router();

  router.get('/stores', auth, requireRole('OWNER'), async (req, res, next) => {
    try {
      const pagination = parsePagination(req.query);
      if (!pagination) {
        throw appError('VALIDATION');
      }
      const data = await storesService.listStores(req.query, pagination, req.user, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/stores', auth, requireRole('OWNER'), async (req, res, next) => {
    try {
      const data = await storesService.createStore(req.body || {}, req.user, clientIp(req), pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/stores/:id', auth, requireRole('OWNER'), async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        throw appError('VALIDATION');
      }
      const data = await storesService.updateStore(id, req.body || {}, req.user, clientIp(req), pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = {
  createStoresRouter
};
