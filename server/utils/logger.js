const fs = require('fs');
const path = require('path');
const pino = require('pino');

const ROOT = path.resolve(__dirname, '../..');
const logDir = path.join(ROOT, 'data', 'logs');

function createLogger() {
  fs.mkdirSync(logDir, { recursive: true });
  const destination = pino.destination({
    dest: path.join(logDir, 'app.log'),
    sync: false,
    mkdir: true
  });
  return pino(
    {
      level: process.env.LOG_LEVEL || 'info',
      base: { service: 'counter-os' }
    },
    pino.multistream([
      { stream: process.stdout },
      { stream: destination }
    ])
  );
}

const logger = createLogger();

module.exports = logger;
