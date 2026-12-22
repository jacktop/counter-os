const { appError } = require('../utils/errors');

function assertCanReview(actor, approval) {
  if (!actor || !['OWNER', 'MANAGER'].includes(actor.role)) {
    throw appError('FORBIDDEN');
  }
  if (actor.role === 'MANAGER' && Number(actor.store_id) !== Number(approval.store_id)) {
    throw appError('FORBIDDEN');
  }
  if (Number(actor.id) === Number(approval.requested_by)) {
    throw appError('SELF_APPROVE');
  }
}

function assertCanApply(actor) {
  if (!actor || !['MANAGER', 'CASHIER'].includes(actor.role)) {
    throw appError('FORBIDDEN');
  }
}

function assertCanRead(actor) {
  if (!actor || !['OWNER', 'MANAGER', 'CASHIER'].includes(actor.role)) {
    throw appError('FORBIDDEN');
  }
}

function assertCanPending(actor) {
  if (!actor || !['OWNER', 'MANAGER'].includes(actor.role)) {
    throw appError('FORBIDDEN');
  }
}

module.exports = {
  assertCanReview,
  assertCanApply,
  assertCanRead,
  assertCanPending
};
