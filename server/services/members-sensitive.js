const repo = require('../repositories/members-sensitive');
const { serializeMember } = require('../middleware/sensitive');
const { appError } = require('../utils/errors');

async function getMember(id, role, pool) {
  const member = await repo.findMemberById(id, pool);
  if (!member) {
    throw appError('NOT_FOUND');
  }
  return serializeMember(member, role);
}

async function getStoredBalance(id, pool) {
  const member = await repo.findMemberById(id, pool);
  if (!member) {
    throw appError('NOT_FOUND');
  }
  const row = await repo.getStoredBalance(id, pool);
  return {
    member_id: id,
    balance_fen: row ? row.balance_fen : 0,
    updated_at: row ? row.updated_at : null
  };
}

async function listStoredLedger(id, pagination, pool) {
  const member = await repo.findMemberById(id, pool);
  if (!member) {
    throw appError('NOT_FOUND');
  }
  const result = await repo.listStoredLedger(id, pagination, pool);
  return {
    total: result.total,
    page: pagination.page,
    pageSize: pagination.pageSize,
    items: result.items
  };
}

async function getDebtBalance(id, pool) {
  const member = await repo.findMemberById(id, pool);
  if (!member) {
    throw appError('NOT_FOUND');
  }
  const row = await repo.getDebtBalance(id, pool);
  return {
    member_id: id,
    balance_fen: row ? row.balance_fen : 0,
    updated_at: row ? row.updated_at : null
  };
}

async function listDebtLedger(id, pagination, pool) {
  const member = await repo.findMemberById(id, pool);
  if (!member) {
    throw appError('NOT_FOUND');
  }
  const result = await repo.listDebtLedger(id, pagination, pool);
  return {
    total: result.total,
    page: pagination.page,
    pageSize: pagination.pageSize,
    items: result.items
  };
}

module.exports = {
  getMember,
  getStoredBalance,
  listStoredLedger,
  getDebtBalance,
  listDebtLedger
};
