const express = require('express');
const { requireRole } = require('../middleware/rbac');
const levelsService = require('../services/member-levels');
const { clientIp } = require('../utils/request');
const { appError } = require('../utils/errors');

function parseId(raw) {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw appError('VALIDATION');
  }
  return id;
}

function createMemberLevelsRouter(pool, auth) {
  const router = express.Router();

  router.get('/member-levels', auth, requireRole('OWNER', 'MEMBER_OWNER'), async (req, res, next) => {
    try {
      const data = await levelsService.listLevels(req.query, req.user, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/member-levels', auth, requireRole('MEMBER_OWNER'), async (req, res, next) => {
    try {
      const data = await levelsService.createLevel(req.body || {}, req.user, clientIp(req), pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/member-levels/:id', auth, requireRole('MEMBER_OWNER'), async (req, res, next) => {
    try {
      const data = await levelsService.updateLevel(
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
  createMemberLevelsRouter
};
