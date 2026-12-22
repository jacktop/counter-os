const express = require('express');
const { requireRole, assertStoreAccess } = require('../middleware/rbac');
const { queryLogs } = require('../services/operation-log');
const { parsePagination } = require('../utils/request');
const { appError } = require('../utils/errors');

function createOperationLogsRouter(pool, auth) {
  const router = express.Router();

  router.get('/operation-logs', auth, requireRole('OWNER', 'MANAGER'), async (req, res, next) => {
    try {
      const pagination = parsePagination(req.query);
      if (!pagination) {
        throw appError('VALIDATION');
      }

      let storeId = req.query.store_id == null || req.query.store_id === ''
        ? null
        : Number(req.query.store_id);
      if (storeId != null && (!Number.isInteger(storeId) || storeId <= 0)) {
        throw appError('VALIDATION');
      }

      if (req.user.role === 'MANAGER') {
        if (storeId != null) {
          assertStoreAccess(req.user, storeId);
        }
        storeId = req.user.store_id;
      } else if (storeId != null) {
        assertStoreAccess(req.user, storeId);
      }

      const userId = req.query.user_id == null || req.query.user_id === ''
        ? null
        : Number(req.query.user_id);
      if (userId != null && (!Number.isInteger(userId) || userId <= 0)) {
        throw appError('VALIDATION');
      }

      const data = await queryLogs({
        ...pagination,
        storeId,
        userId,
        action: req.query.action || null,
        targetType: req.query.target_type || null,
        dateFrom: req.query.date_from || req.query.start_at || null,
        dateTo: req.query.date_to || req.query.end_at || null
      }, pool);

      res.status(200).json({
        code: 0,
        message: 'ok',
        data: {
          total: data.total,
          page: pagination.page,
          pageSize: pagination.pageSize,
          items: data.items
        }
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = {
  createOperationLogsRouter
};
