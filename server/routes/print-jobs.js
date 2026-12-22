const express = require('express');
const { requireRole } = require('../middleware/rbac');
const printReceiptService = require('../services/print-receipt');
const { appError } = require('../utils/errors');

function parseId(raw) {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw appError('VALIDATION');
  }
  return id;
}

function createPrintJobsRouter(pool, auth) {
  const router = express.Router();

  router.get('/print-jobs/:id', auth, requireRole('MANAGER', 'CASHIER'), async (req, res, next) => {
    try {
      const data = await printReceiptService.getPrintJob(parseId(req.params.id), req.user, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = {
  createPrintJobsRouter
};
