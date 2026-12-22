const express = require('express');
const { z } = require('zod');
const { validate } = require('../middleware/validate');
const authService = require('../services/auth');
const { clientIp } = require('../utils/request');

const loginSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1)
});

const passwordChangeSchema = z.object({
  old_password: z.string().min(1),
  new_password: z.string().min(1)
});

function createAuthRouter(pool, auth) {
  const router = express.Router();

  router.post('/auth/login', validate(loginSchema), async (req, res, next) => {
    try {
      const data = await authService.login({
        username: req.body.username,
        password: req.body.password,
        ip: clientIp(req)
      }, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/logout', auth, async (req, res, next) => {
    try {
      const data = await authService.logout({
        user: req.user,
        payload: req.auth.payload,
        ip: clientIp(req)
      }, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/password-change', auth, validate(passwordChangeSchema), async (req, res, next) => {
    try {
      const data = await authService.changePassword({
        actor: req.user,
        oldPassword: req.body.old_password,
        newPassword: req.body.new_password,
        ip: clientIp(req)
      }, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.get('/auth/me', auth, async (req, res) => {
    res.status(200).json({
      code: 0,
      message: 'ok',
      data: req.user
    });
  });

  return router;
}

module.exports = {
  createAuthRouter
};
