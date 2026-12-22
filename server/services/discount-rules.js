const { withTransaction } = require('../db/pool');
const rulesRepo = require('../repositories/discount-rules');
const { appError } = require('../utils/errors');
const { writeLog } = require('./operation-log');
const { yuanToFen, fenToYuan } = require('../utils/money');

function toPublic(row) {
  return {
    id: row.id,
    name: row.name,
    threshold_fen: Number(row.threshold_fen),
    threshold: fenToYuan(row.threshold_fen),
    reduce_fen: Number(row.reduce_fen),
    reduce: fenToYuan(row.reduce_fen),
    status: row.status,
    created_by: row.created_by,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

function validateName(name) {
  const value = String(name == null ? '' : name).trim();
  if (value.length < 1 || value.length > 50) {
    throw appError('VALIDATION', '参数校验失败', [
      { field: 'name', message: '规则名须为 1-50 位' }
    ]);
  }
  return value;
}

async function listRules(query, actor, pool) {
  if (actor.role !== 'OWNER') {
    throw appError('FORBIDDEN');
  }
  const status = query.status ? String(query.status) : null;
  if (status && status !== 'ACTIVE' && status !== 'ARCHIVED') {
    throw appError('VALIDATION');
  }
  const items = await rulesRepo.listRules(status, pool);
  return { items: items.map(toPublic) };
}

async function createRule(input, actor, ip, pool) {
  if (actor.role !== 'OWNER') {
    throw appError('FORBIDDEN');
  }
  const name = validateName(input.name);
  const thresholdFen = yuanToFen(input.threshold != null ? input.threshold : input.threshold_fen);
  const reduceFen = yuanToFen(input.reduce != null ? input.reduce : input.reduce_fen);
  if (reduceFen >= thresholdFen) {
    throw appError('VALIDATION', '减免金额必须小于门槛金额', [
      { field: 'reduce', message: '减免金额必须小于门槛金额' }
    ]);
  }

  return withTransaction(async (client) => {
    const created = await rulesRepo.insertRule({
      name,
      thresholdFen,
      reduceFen,
      createdBy: actor.id
    }, client);
    await writeLog({
      userId: actor.id,
      storeId: actor.store_id,
      action: 'DISCOUNT_RULE_CREATE',
      targetType: 'DISCOUNT_RULE',
      targetId: created.id,
      detail: { name, threshold_fen: thresholdFen, reduce_fen: reduceFen },
      ip
    }, client);
    return toPublic(created);
  }, pool);
}

async function archiveRule(id, actor, ip, pool) {
  if (actor.role !== 'OWNER') {
    throw appError('FORBIDDEN');
  }
  const current = await rulesRepo.findById(id, pool);
  if (!current) {
    throw appError('NOT_FOUND', '满减规则不存在');
  }
  return withTransaction(async (client) => {
    const archived = await rulesRepo.archiveRule(id, client);
    await writeLog({
      userId: actor.id,
      storeId: actor.store_id,
      action: 'DISCOUNT_RULE_ARCHIVE',
      targetType: 'DISCOUNT_RULE',
      targetId: id,
      detail: { name: current.name },
      ip
    }, client);
    return toPublic(archived || current);
  }, pool);
}

module.exports = {
  listRules,
  createRule,
  archiveRule
};
