const express = require('express');
const { requireMemberOwner, serializeMember } = require('../middleware/sensitive');
const { requireRole } = require('../middleware/rbac');
const membersSensitiveService = require('../services/members-sensitive');
const membersService = require('../services/members');
const debtService = require('../services/debt');
const { parsePagination, clientIp } = require('../utils/request');
const { appError } = require('../utils/errors');

function parseMemberId(req) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    throw appError('VALIDATION');
  }
  return id;
}

function createMembersRouter(pool, auth) {
  const router = express.Router();

  router.get('/members/lookup', auth, requireRole('MEMBER_OWNER', 'MANAGER', 'CASHIER'), async (req, res, next) => {
    try {
      const data = await membersService.lookupMembers(req.query, req.user, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.get('/members', auth, requireRole('MEMBER_OWNER'), async (req, res, next) => {
    try {
      const pagination = parsePagination(req.query);
      if (!pagination) {
        throw appError('VALIDATION');
      }
      const data = await membersService.listMembers(req.query, pagination, req.user, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/members', auth, requireRole('MEMBER_OWNER'), async (req, res, next) => {
    try {
      const data = await membersService.createMember(req.body || {}, req.user, clientIp(req), pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.get('/members/:id/points', auth, requireRole('MEMBER_OWNER'), async (req, res, next) => {
    try {
      const pagination = parsePagination(req.query);
      if (!pagination) {
        throw appError('VALIDATION');
      }
      const data = await membersService.getPoints(parseMemberId(req), pagination, req.user, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/members/:id/points/adjust', auth, requireRole('MEMBER_OWNER'), async (req, res, next) => {
    try {
      const data = await membersService.adjustPoints(
        parseMemberId(req),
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

  router.get('/members/:id/stored-balance', auth, requireMemberOwner, async (req, res, next) => {
    try {
      const data = await membersSensitiveService.getStoredBalance(parseMemberId(req), pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.get('/members/:id/stored-ledger', auth, requireMemberOwner, async (req, res, next) => {
    try {
      const pagination = parsePagination(req.query);
      if (!pagination) {
        throw appError('VALIDATION');
      }
      const data = await membersSensitiveService.listStoredLedger(parseMemberId(req), pagination, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.get('/members/:id/debt-balance', auth, requireMemberOwner, async (req, res, next) => {
    try {
      const data = await membersSensitiveService.getDebtBalance(parseMemberId(req), pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/members/:id/debt/repay', auth, requireRole('MEMBER_OWNER', 'MANAGER', 'CASHIER'), async (req, res, next) => {
    try {
      const data = await debtService.repayDebt(
        parseMemberId(req),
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

  router.get('/members/:id/debt-ledger', auth, requireMemberOwner, async (req, res, next) => {
    try {
      const pagination = parsePagination(req.query);
      if (!pagination) {
        throw appError('VALIDATION');
      }
      const data = await membersSensitiveService.listDebtLedger(parseMemberId(req), pagination, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/members/:id', auth, requireRole('MEMBER_OWNER'), async (req, res, next) => {
    try {
      const data = await membersService.updateMember(
        parseMemberId(req),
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

  router.get('/members/:id', auth, async (req, res, next) => {
    try {
      if (req.user.role === 'WAITER') {
        throw appError('FORBIDDEN');
      }
      const data = await membersSensitiveService.getMember(parseMemberId(req), req.user.role, pool);
      res.status(200).json({
        code: 0,
        message: 'ok',
        data: serializeMember(data, req.user.role)
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = {
  createMembersRouter
};
