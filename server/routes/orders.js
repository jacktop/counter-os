const express = require('express');
const { requireRole } = require('../middleware/rbac');
const ordersService = require('../services/orders');
const membersService = require('../services/members');
const paymentsService = require('../services/payments');
const checkoutService = require('../services/checkout');
const printReceiptService = require('../services/print-receipt');
const { openCashDrawer } = require('../services/peripherals');
const ordersRepo = require('../repositories/orders');
const { clientIp, parsePagination } = require('../utils/request');
const { appError } = require('../utils/errors');

function parseId(raw) {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw appError('VALIDATION');
  }
  return id;
}

function createOrdersRouter(pool, auth) {
  const router = express.Router();

  router.post('/orders', auth, requireRole('MANAGER', 'CASHIER'), async (req, res, next) => {
    try {
      const created = await ordersService.openOrder(
        req.body || {},
        req.user,
        clientIp(req),
        pool,
        req.get('Idempotency-Key')
      );
      const data = await ordersService.finishOpen(created, Number((req.body || {}).table_id), req.user, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.get('/orders', auth, requireRole('OWNER', 'MANAGER', 'CASHIER', 'WAITER'), async (req, res, next) => {
    try {
      const pagination = parsePagination(req.query);
      if (!pagination) {
        throw appError('VALIDATION');
      }
      const data = await ordersService.listOrders(req.query, pagination, req.user, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders/:id/lines', auth, requireRole('MANAGER', 'CASHIER'), async (req, res, next) => {
    try {
      const data = await ordersService.addLine(parseId(req.params.id), req.body || {}, req.user, clientIp(req), pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders/:id/lines/:line_id/return', auth, requireRole('MANAGER', 'CASHIER'), async (req, res, next) => {
    try {
      const data = await ordersService.returnLine(
        parseId(req.params.id),
        parseId(req.params.line_id),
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

  router.post('/orders/:id/lines/:line_id/served', auth, requireRole('MANAGER', 'CASHIER', 'WAITER'), async (req, res, next) => {
    try {
      const data = await ordersService.markServed(
        parseId(req.params.id),
        parseId(req.params.line_id),
        req.user,
        clientIp(req),
        pool
      );
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders/:id/print-kitchen', auth, requireRole('MANAGER', 'CASHIER'), async (req, res, next) => {
    try {
      const data = await ordersService.printKitchen(parseId(req.params.id), req.user, clientIp(req), pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders/:id/bind-member', auth, requireRole('MEMBER_OWNER', 'MANAGER', 'CASHIER'), async (req, res, next) => {
    try {
      const data = await membersService.bindOrderMember(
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

  router.post('/orders/:id/apply-discount', auth, requireRole('MANAGER', 'CASHIER'), async (req, res, next) => {
    try {
      const data = await checkoutService.applyDiscount(parseId(req.params.id), req.user, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders/:id/rounding', auth, requireRole('MANAGER', 'CASHIER'), async (req, res, next) => {
    try {
      const data = await checkoutService.applyRounding(parseId(req.params.id), req.user, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders/:id/payments', auth, requireRole('MANAGER', 'CASHIER'), async (req, res, next) => {
    try {
      const data = await paymentsService.createPayment(
        parseId(req.params.id),
        req.body || {},
        req.user,
        clientIp(req),
        pool,
        req.get('Idempotency-Key')
      );
      if (data.method === 'CASH') {
        const order = await ordersRepo.findById(parseId(req.params.id), pool);
        const drawer = await openCashDrawer({ storeId: order.store_id }, pool);
        data.drawer_opened = drawer.opened;
        data.printer_name = drawer.printer_name;
        if (!drawer.opened) {
          data.warning_code = 50006;
          data.warning = '钱箱未能弹开，请手动开启';
        }
      }
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.get('/orders/:id/payments', auth, requireRole('OWNER', 'MANAGER', 'CASHIER'), async (req, res, next) => {
    try {
      const data = await paymentsService.listPayments(parseId(req.params.id), req.user, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders/:id/print-receipt', auth, requireRole('MANAGER', 'CASHIER'), async (req, res, next) => {
    try {
      const data = await printReceiptService.printReceipt(
        parseId(req.params.id),
        req.user,
        clientIp(req),
        pool
      );
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders/:id/cancel', auth, requireRole('MANAGER', 'CASHIER'), async (req, res, next) => {
    try {
      const data = await ordersService.cancelEmptyOrder(
        parseId(req.params.id),
        req.user,
        clientIp(req),
        pool
      );
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders/:id/settle', auth, requireRole('MANAGER', 'CASHIER'), async (req, res, next) => {
    try {
      const data = await checkoutService.settleOrder(
        parseId(req.params.id),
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

  router.get('/orders/:id', auth, requireRole('OWNER', 'MANAGER', 'CASHIER', 'WAITER'), async (req, res, next) => {
    try {
      const data = await ordersService.getOrder(parseId(req.params.id), req.user, pool);
      res.status(200).json({ code: 0, message: 'ok', data });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = {
  createOrdersRouter
};
