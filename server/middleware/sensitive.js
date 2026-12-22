const { appError } = require('../utils/errors');

const PROTECTED_KEYS = new Set([
  'balance_fen',
  'debt_balance_fen',
  'stored_balance_fen',
  'stored_balance',
  'debt_balance',
  'balance',
  'debt_balance_yuan'
]);

function requireMemberOwner(req, _res, next) {
  if (!req.user || req.user.role !== 'MEMBER_OWNER') {
    next(appError('STORED_FORBIDDEN'));
    return;
  }
  next();
}

function stripSensitiveFields(value, role) {
  if (role === 'MEMBER_OWNER') {
    return value;
  }
  return stripValue(value);
}

function stripValue(value) {
  if (Array.isArray(value)) {
    return value.map((item) => stripValue(item));
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  const out = {};
  for (const [key, nested] of Object.entries(value)) {
    if (PROTECTED_KEYS.has(key)) {
      continue;
    }
    out[key] = stripValue(nested);
  }
  return out;
}

function serializeMember(member, role) {
  if (!member) {
    return member;
  }
  const base = {
    id: member.id,
    member_code: member.member_code,
    phone: member.phone,
    name: member.name,
    level_id: member.level_id,
    status: member.status,
    created_at: member.created_at,
    updated_at: member.updated_at
  };
  if (role === 'MEMBER_OWNER') {
    if (Object.prototype.hasOwnProperty.call(member, 'balance_fen')) {
      base.balance_fen = member.balance_fen;
    }
    if (Object.prototype.hasOwnProperty.call(member, 'debt_balance_fen')) {
      base.debt_balance_fen = member.debt_balance_fen;
    }
  }
  return stripSensitiveFields(base, role);
}

function storedInsufficientError() {
  return appError('STORED_INSUFFICIENT');
}

module.exports = {
  requireMemberOwner,
  stripSensitiveFields,
  serializeMember,
  storedInsufficientError,
  PROTECTED_KEYS
};
