const express = require('express');
const { z } = require('zod');
const { validate } = require('../middleware/validate');
const { requireRole } = require('../middleware/rbac');
const { runBackup } = require('../services/backup');
const { loadConfig } = require('../config');
const { writeLog } = require('../services/operation-log');
const { clientIp } = require('../utils/request');

const backupBodySchema = z.object({}).passthrough();

function createAdminRouter(pool, auth) {
  const router = express.Router();

  router.post(
    '/admin/backup',
    auth,
    requireRole('OWNER'),
    validate(backupBodySchema),
    async (req, res, next) => {
      try {
        const config = loadConfig();
        const result = await runBackup({
          pool,
          databaseUrl: config.databaseUrl,
          retentionDays: config.backupRetentionDays
        });
        await writeLog({
          userId: req.user.id,
          storeId: req.user.store_id,
          action: 'BACKUP',
          targetType: 'SYSTEM',
          targetId: result.dir,
          detail: { dir: result.dir },
          ip: clientIp(req)
        }, pool);
        res.status(200).json({
          code: 0,
          message: 'ok',
          data: {
            dir: result.dir,
            file: result.file
          }
        });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}

module.exports = {
  createAdminRouter
};
