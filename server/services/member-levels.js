const { withTransaction } = require('../db/pool');
const membersRepo = require('../repositories/members');
const { appError } = require('../utils/errors');
const { writeLog } = require('./operation-log');

function validateName(name) {
  const value = String(name == null ? '' : name).trim();
  if (value.length < 1 || value.length > 20) {
    throw appError('VALIDATION', '参数校验失败', [
      { field: 'name', message: '等级名须为 1-20 位' }
    ]);
  }
  return value;
}

function validateRate(rate) {
  const value = Number(rate);
  if (!Number.isInteger(value) || value < 1000 || value > 10000) {
    throw appError('VALIDATION', '折扣率需在 1000-10000 之间', [
      { field: 'discount_rate_bp', message: '折扣率需在 1000-10000 之间' }
    ]);
  }
  return value;
}

function toPublic(row) {
  return {
    id: row.id,
    name: row.name,
    discount_rate_bp: Number(row.discount_rate_bp),
    sort_order: Number(row.sort_order),
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

async function listLevels(query, actor, pool) {
  if (actor.role !== 'OWNER' && actor.role !== 'MEMBER_OWNER') {
    throw appError('FORBIDDEN');
  }
  const status = query.status ? String(query.status) : null;
  if (status && status !== 'ACTIVE' && status !== 'ARCHIVED') {
    throw appError('VALIDATION');
  }
  const items = await membersRepo.listLevels(status, pool);
  return { items: items.map(toPublic) };
}

async function createLevel(input, actor, ip, pool) {
  if (actor.role !== 'MEMBER_OWNER') {
    throw appError('FORBIDDEN');
  }
  if (Object.prototype.hasOwnProperty.call(input, 'id')) {
    throw appError('VALIDATION');
  }
  const name = validateName(input.name);
  const discountRateBp = validateRate(input.discount_rate_bp);
  const sortOrder = input.sort_order == null ? 0 : Number(input.sort_order);
  if (!Number.isInteger(sortOrder)) {
    throw appError('VALIDATION');
  }

  try {
    return await withTransaction(async (client) => {
      const existing = await membersRepo.findLevelByName(name, client);
      if (existing) {
        throw appError('LEVEL_NAME_TAKEN');
      }
      const created = await membersRepo.insertLevel({ name, discountRateBp, sortOrder }, client);
      await writeLog({
        userId: actor.id,
        storeId: actor.store_id,
        action: 'MEMBER_LEVEL_CREATE',
        targetType: 'MEMBER_LEVEL',
        targetId: created.id,
        detail: { name, discount_rate_bp: discountRateBp },
        ip
      }, client);
      return toPublic(created);
    }, pool);
  } catch (err) {
    if (err && err.code === '23505') {
      throw appError('LEVEL_NAME_TAKEN');
    }
    throw err;
  }
}

async function updateLevel(id, input, actor, ip, pool) {
  if (actor.role !== 'MEMBER_OWNER') {
    throw appError('FORBIDDEN');
  }
  const current = await membersRepo.findLevelById(id, pool);
  if (!current) {
    throw appError('NOT_FOUND', '会员等级不存在');
  }

  const fields = {
    name: null,
    discountRateBp: null,
    sortOrder: null,
    status: null
  };
  if (Object.prototype.hasOwnProperty.call(input, 'name')) {
    fields.name = validateName(input.name);
  }
  if (Object.prototype.hasOwnProperty.call(input, 'discount_rate_bp')) {
    fields.discountRateBp = validateRate(input.discount_rate_bp);
  }
  if (Object.prototype.hasOwnProperty.call(input, 'sort_order')) {
    const sortOrder = Number(input.sort_order);
    if (!Number.isInteger(sortOrder)) {
      throw appError('VALIDATION');
    }
    fields.sortOrder = sortOrder;
  }
  if (Object.prototype.hasOwnProperty.call(input, 'status')) {
    if (input.status !== 'ARCHIVED' && input.status !== 'ACTIVE') {
      throw appError('VALIDATION');
    }
    if (current.status === 'ARCHIVED' && input.status === 'ACTIVE') {
      throw appError('VALIDATION', '归档等级不可恢复');
    }
    fields.status = input.status;
  }

  try {
    return await withTransaction(async (client) => {
      if (fields.status === 'ARCHIVED') {
        const n = await membersRepo.countMembersByLevel(id, client);
        if (n > 0) {
          throw appError('LEVEL_HAS_MEMBERS');
        }
      }
      if (fields.name) {
        const existing = await membersRepo.findLevelByName(fields.name, client);
        if (existing && Number(existing.id) !== Number(id)) {
          throw appError('LEVEL_NAME_TAKEN');
        }
      }
      const updated = await membersRepo.updateLevel(id, fields, client);
      await writeLog({
        userId: actor.id,
        storeId: actor.store_id,
        action: 'MEMBER_LEVEL_UPDATE',
        targetType: 'MEMBER_LEVEL',
        targetId: id,
        detail: {
          name: updated.name,
          discount_rate_bp: Number(updated.discount_rate_bp),
          status: updated.status
        },
        ip
      }, client);
      return toPublic(updated);
    }, pool);
  } catch (err) {
    if (err && err.code === '23505') {
      throw appError('LEVEL_NAME_TAKEN');
    }
    throw err;
  }
}

module.exports = {
  listLevels,
  createLevel,
  updateLevel,
  validateRate
};
