const { appError } = require('../utils/errors');

const STORE_BOUND_ROLES = new Set(['MANAGER', 'CASHIER', 'WAITER']);

function requireRole(...roles) {
  const allowed = new Set(roles);
  return (req, _res, next) => {
    if (!req.user || !allowed.has(req.user.role)) {
      next(appError('FORBIDDEN'));
      return;
    }
    next();
  };
}

function assertStoreAccess(user, storeId) {
  if (!user) {
    throw appError('UNAUTHENTICATED');
  }
  if (!STORE_BOUND_ROLES.has(user.role)) {
    return;
  }
  if (storeId == null || Number(user.store_id) !== Number(storeId)) {
    throw appError('FORBIDDEN');
  }
}

function requireStoreAccess(getStoreId) {
  return (req, _res, next) => {
    try {
      const storeId = typeof getStoreId === 'function' ? getStoreId(req) : getStoreId;
      assertStoreAccess(req.user, storeId);
      next();
    } catch (err) {
      next(err);
    }
  };
}

module.exports = {
  requireRole,
  assertStoreAccess,
  requireStoreAccess,
  STORE_BOUND_ROLES
};
