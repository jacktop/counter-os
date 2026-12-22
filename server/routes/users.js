const express = require('express');
const { z } = require('zod');
const { validate } = require('../middleware/validate');
const { requireRole } = require('../middleware/rbac');
const usersService = require('../services/users');
const { clientIp, parsePagination } = require('../utils/request');
const { appError } = require('../utils/errors');

const createSchema = z.object({
  username: z.string(),
  password: z.string(),
  display_name: z.string(),
  role: z.string(),
  store_id: z.number().int().positive().nullable().optional()
});

const statusSchema = z.object({
  status: z.enum(['ACTIVE', 'DISABLED'])
});

const roleSchema = z.object({
  role: z.string(),
  store_id: z.number().int().positive().nullable().optional()
});

const resetSchema = z.object({
  new_password: z.string()
});

function createUsersRouter(pool, auth) {
  const router = express.Router();

  router.get('/users', auth, requireRole('OWNER'), async (req, res, next) => {
    try {
      const pagination = parsePagination(req.query);
      if (!pagination) {
        throw appError('VALIDATION');
      }
      const data = await usersService.listUsers(pagination, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/users', auth, requireRole('OWNER'), validate(createSchema), async (req, res, next) => {
    try {
      const data = await usersService.createUser(req.body, req.user, clientIp(req), pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/users/:id/status', auth, requireRole('OWNER'), validate(statusSchema), async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        throw appError('VALIDATION');
      }
      const data = await usersService.changeStatus(id, req.body.status, req.user, clientIp(req), pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/users/:id/role', auth, requireRole('OWNER'), validate(roleSchema), async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        throw appError('VALIDATION');
      }
      const data = await usersService.changeRole(
        id,
        req.body.role,
        req.body.store_id,
        req.user,
        clientIp(req),
        pool
      );
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/users/:id/password-reset', auth, requireRole('OWNER'), validate(resetSchema), async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        throw appError('VALIDATION');
      }
      const data = await usersService.resetPassword(
        id,
        req.body.new_password,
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
  createUsersRouter
};
