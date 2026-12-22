const crypto = require('crypto');
const { appError } = require('../utils/errors');

const store = new Map();

function hashPayload(req) {
  const payload = {
    method: req.method,
    path: req.originalUrl.split('?')[0],
    body: req.body == null ? null : req.body
  };
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function idempotency(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    next();
    return;
  }

  const key = req.get('Idempotency-Key');
  if (!key) {
    next();
    return;
  }

  const requestHash = hashPayload(req);
  const existing = store.get(key);
  if (existing) {
    if (existing.requestHash !== requestHash) {
      next(appError('IDEMPOTENCY_CONFLICT'));
      return;
    }
    res.status(existing.status).json(existing.body);
    return;
  }

  const originalJson = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode >= 200 && res.statusCode < 300) {
      store.set(key, {
        requestHash,
        status: res.statusCode,
        body
      });
    }
    return originalJson(body);
  };

  next();
}

function resetIdempotencyStore() {
  store.clear();
}

module.exports = {
  idempotency,
  resetIdempotencyStore
};
