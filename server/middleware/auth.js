const { appError } = require('../utils/errors');
const { verifyToken, isRevoked } = require('../utils/jwt');

function extractBearer(req) {
  const header = req.get('Authorization') || '';
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match ? match[1] : null;
}

function createAuthMiddleware(pool) {
  return async function auth(req, _res, next) {
    try {
      const token = extractBearer(req);
      if (!token) {
        next(appError('UNAUTHENTICATED'));
        return;
      }

      let payload;
      try {
        payload = verifyToken(token);
      } catch (err) {
        if (err && err.name === 'TokenExpiredError') {
          next(appError('TOKEN_EXPIRED'));
          return;
        }
        next(appError('UNAUTHENTICATED'));
        return;
      }

      if (isRevoked(payload)) {
        next(appError('UNAUTHENTICATED'));
        return;
      }

      const userId = Number(payload.sub);
      if (!Number.isInteger(userId) || userId <= 0) {
        next(appError('UNAUTHENTICATED'));
        return;
      }

      const { rows } = await pool.query(
        'SELECT id, username, role, store_id, status FROM users WHERE id = $1',
        [userId]
      );
      const user = rows[0];
      if (!user || user.status === 'DISABLED') {
        next(appError('UNAUTHENTICATED'));
        return;
      }

      req.user = {
        id: user.id,
        username: user.username,
        role: user.role,
        store_id: user.store_id
      };
      req.auth = { token, payload };
      next();
    } catch (err) {
      next(err);
    }
  };
}

module.exports = {
  createAuthMiddleware,
  extractBearer
};
