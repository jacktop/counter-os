const express = require('express');
const { requireRole } = require('../middleware/rbac');
const menuService = require('../services/menu');
const { clientIp } = require('../utils/request');
const { appError } = require('../utils/errors');

function parseId(raw) {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw appError('VALIDATION');
  }
  return id;
}

function createMenuRouter(pool, auth) {
  const router = express.Router();

  router.get('/menu/categories', auth, requireRole('OWNER'), async (req, res, next) => {
    try {
      const data = await menuService.listCategories(req.query, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/menu/categories', auth, requireRole('OWNER'), async (req, res, next) => {
    try {
      const data = await menuService.createCategory(req.body || {}, req.user, clientIp(req), pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/menu/categories/:id', auth, requireRole('OWNER'), async (req, res, next) => {
    try {
      const data = await menuService.updateCategory(parseId(req.params.id), req.body || {}, req.user, clientIp(req), pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.get('/menu/items', auth, requireRole('OWNER'), async (req, res, next) => {
    try {
      const data = await menuService.listItems(req.query, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/menu/items', auth, requireRole('OWNER'), async (req, res, next) => {
    try {
      const data = await menuService.createItem(req.body || {}, req.user, clientIp(req), pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/menu/items/:id', auth, requireRole('OWNER'), async (req, res, next) => {
    try {
      const data = await menuService.updateItem(parseId(req.params.id), req.body || {}, req.user, clientIp(req), pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/menu/items/:id', auth, requireRole('OWNER'), async (req, res, next) => {
    try {
      await menuService.deleteItem(parseId(req.params.id), pool);
      res.status(200).json({ code: 0, message: 'ok', data: null });
    } catch (err) {
      next(err);
    }
  });

  router.get('/menu/options', auth, requireRole('OWNER', 'MANAGER'), async (req, res, next) => {
    try {
      const data = await menuService.listOptions(req.query, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/menu/options', auth, requireRole('OWNER', 'MANAGER'), async (req, res, next) => {
    try {
      const data = await menuService.createOption(req.body || {}, req.user, clientIp(req), pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/menu/options/:id', auth, requireRole('OWNER', 'MANAGER'), async (req, res, next) => {
    try {
      const data = await menuService.updateOption(parseId(req.params.id), req.body || {}, req.user, clientIp(req), pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.get('/menu/store-items', auth, requireRole('OWNER', 'MANAGER', 'CASHIER'), async (req, res, next) => {
    try {
      const data = await menuService.listStoreItems(req.query, req.user, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/menu/store-items/:id', auth, requireRole('OWNER', 'MANAGER'), async (req, res, next) => {
    try {
      const data = await menuService.patchStoreItem(parseId(req.params.id), req.body || {}, req.user, clientIp(req), pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/menu/store-items/:id/sold-out', auth, requireRole('OWNER', 'MANAGER', 'CASHIER'), async (req, res, next) => {
    try {
      const data = await menuService.soldOutStoreItem(parseId(req.params.id), req.body || {}, req.user, clientIp(req), pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.get('/menu/full', auth, requireRole('OWNER', 'MANAGER', 'CASHIER', 'WAITER'), async (req, res, next) => {
    try {
      const data = await menuService.getFullMenu(req.query, req.user, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = {
  createMenuRouter
};
