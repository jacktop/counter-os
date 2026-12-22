const cron = require('node-cron');
const logger = require('../utils/logger');
const { runScheduledBackup } = require('./backup');
const { runSeasonalExpire } = require('./seasonal-expire');
const { runDailySettlement } = require('./daily-settlement');
const { runTerminalOfflineSweep } = require('./terminal-offline');

function startScheduler() {
  const tasks = [];

  const offlineTimer = setInterval(() => {
    runTerminalOfflineSweep().catch((err) => {
      logger.error({ err: { message: err.message } }, '终端离线扫描失败');
    });
  }, 10000);
  if (typeof offlineTimer.unref === 'function') {
    offlineTimer.unref();
  }

  tasks.push(cron.schedule('*/10 * * * *', () => {
    runSeasonalExpire().catch((err) => {
      logger.error({ err: { message: err.message } }, '时令菜到期检查失败');
    });
  }));

  tasks.push(cron.schedule('*/10 * * * *', () => {
    runDailySettlement().catch((err) => {
      logger.error({ err: { message: err.message } }, '日末对账失败');
    });
  }));

  tasks.push(cron.schedule('0 2 * * *', () => {
    runScheduledBackup().catch((err) => {
      logger.error({ err: { message: err.message } }, '定时备份失败');
    });
  }));

  logger.info('定时任务调度器已启动');
  return {
    stop() {
      clearInterval(offlineTimer);
      for (const task of tasks) {
        task.stop();
      }
    }
  };
}

module.exports = {
  startScheduler
};
