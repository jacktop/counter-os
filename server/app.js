const path = require('path');
const express = require('express');
const { createHealthRouter } = require('./routes/health');
const { createAdminRouter } = require('./routes/admin');
const { createAuthRouter } = require('./routes/auth');
const { createUsersRouter } = require('./routes/users');
const { createOperationLogsRouter } = require('./routes/operation-logs');
const { createMembersRouter } = require('./routes/members');
const { createMemberLevelsRouter } = require('./routes/member-levels');
const { createStoresRouter } = require('./routes/stores');
const { createTablesRouter } = require('./routes/tables');
const { createTerminalsRouter } = require('./routes/terminals');
const { createMenuRouter } = require('./routes/menu');
const { createShiftsRouter } = require('./routes/shifts');
const { createOrdersRouter } = require('./routes/orders');
const { createDiscountRulesRouter } = require('./routes/discount-rules');
const { createApprovalsRouter } = require('./routes/approvals');
const { createPrintJobsRouter } = require('./routes/print-jobs');
const { createReportsRouter } = require('./routes/reports');
const { assertRegistryComplete } = require('./services/payment-channels');
const { idempotency } = require('./middleware/idempotency');
const { createAuthMiddleware } = require('./middleware/auth');
const { errorHandler, notFoundHandler } = require('./middleware/error');
const { ROOT } = require('./config');

function createApp({ pool }) {
  assertRegistryComplete();
  const app = express();
  const distDir = path.join(ROOT, 'dist');
  const auth = createAuthMiddleware(pool);

  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));
  app.use(idempotency);

  app.use('/api/v1', createHealthRouter(pool));
  app.use('/api/v1', createAuthRouter(pool, auth));
  app.use('/api/v1', createUsersRouter(pool, auth));
  app.use('/api/v1', createOperationLogsRouter(pool, auth));
  app.use('/api/v1', createMembersRouter(pool, auth));
  app.use('/api/v1', createMemberLevelsRouter(pool, auth));
  app.use('/api/v1', createStoresRouter(pool, auth));
  app.use('/api/v1', createTablesRouter(pool, auth));
  app.use('/api/v1', createTerminalsRouter(pool, auth));
  app.use('/api/v1', createMenuRouter(pool, auth));
  app.use('/api/v1', createShiftsRouter(pool, auth));
  app.use('/api/v1', createOrdersRouter(pool, auth));
  app.use('/api/v1', createDiscountRulesRouter(pool, auth));
  app.use('/api/v1', createApprovalsRouter(pool, auth));
  app.use('/api/v1', createPrintJobsRouter(pool, auth));
  app.use('/api/v1', createReportsRouter(pool, auth));
  app.use('/api/v1', createAdminRouter(pool, auth));

  app.use('/api', notFoundHandler);

  app.use(express.static(distDir, { index: 'index.html', fallthrough: true }));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) {
      next();
      return;
    }
    res.sendFile(path.join(distDir, 'index.html'), (err) => {
      if (err) {
        next();
      }
    });
  });

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

module.exports = {
  createApp
};
