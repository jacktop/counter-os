const { withTransaction } = require('../db/pool');
const membersRepo = require('../repositories/members');
const ordersRepo = require('../repositories/orders');
const ledgersRepo = require('../repositories/ledgers');
const { serializeMember } = require('../middleware/sensitive');
const { STORE_BOUND_ROLES } = require('../middleware/rbac');
const { appError } = require('../utils/errors');
const { writeLog } = require('./operation-log');
const { appendPoints } = require('./points');

const PHONE_RE = /^1\d{10}$/;
const LAST4_RE = /^\d{4}$/;
const MEMBER_CODE_RE = /^[A-Za-z0-9]{8,20}$/;

function rejectClientOwnedFields(input, fields) {
  for (const field of fields) {
    if (Object.prototype.hasOwnProperty.call(input, field)) {
      throw appError('VALIDATION', '参数校验失败', [
        { field, message: `${field} 由服务端生成，客户端不得指定` }
      ]);
    }
  }
}

function validatePhone(phone) {
  const value = String(phone == null ? '' : phone).trim();
  if (!PHONE_RE.test(value)) {
    throw appError('VALIDATION', '手机号格式不正确', [
      { field: 'phone', message: '手机号格式不正确' }
    ]);
  }
  return value;
}

function validateName(name) {
  if (name == null || name === '') return null;
  const value = String(name).trim();
  if (value.length > 30) {
    throw appError('VALIDATION', '参数校验失败', [
      { field: 'name', message: '姓名最长 30 位' }
    ]);
  }
  return value;
}

function formatMemberCode(id) {
  return `M${String(id).padStart(8, '0')}`;
}

function toMemberView(row, role) {
  const serialized = serializeMember({
    ...row,
    balance_fen: row.balance_fen == null ? 0 : Number(row.balance_fen),
    debt_balance_fen: row.debt_balance_fen == null ? 0 : Number(row.debt_balance_fen)
  }, role);
  if (row.level_name) serialized.level_name = row.level_name;
  if (row.discount_rate_bp != null) serialized.discount_rate_bp = Number(row.discount_rate_bp);
  return serialized;
}

function toLookupMember(row) {
  return {
    id: row.id,
    member_code: row.member_code,
    phone: row.phone,
    name: row.name,
    level_id: row.level_id,
    level_name: row.level_name || null,
    discount_rate_bp: row.discount_rate_bp == null ? null : Number(row.discount_rate_bp),
    status: row.status
  };
}

async function requireActiveLevel(levelId, db) {
  const id = Number(levelId);
  if (!Number.isInteger(id) || id <= 0) {
    throw appError('NOT_FOUND', '会员等级不存在');
  }
  const level = await membersRepo.findLevelById(id, db);
  if (!level || level.status !== 'ACTIVE') {
    throw appError('NOT_FOUND', '会员等级不存在');
  }
  return level;
}

async function listMembers(query, pagination, actor, pool) {
  if (actor.role !== 'MEMBER_OWNER') {
    throw appError('FORBIDDEN');
  }
  const filters = {};
  if (query.phone) filters.phone = String(query.phone).trim();
  if (query.status) {
    if (query.status !== 'ACTIVE' && query.status !== 'DISABLED') {
      throw appError('VALIDATION');
    }
    filters.status = query.status;
  }
  if (query.level_id) {
    const levelId = Number(query.level_id);
    if (!Number.isInteger(levelId) || levelId <= 0) {
      throw appError('VALIDATION');
    }
    filters.levelId = levelId;
  }
  const result = await membersRepo.listMembers(filters, pagination, pool);
  return {
    total: result.total,
    page: pagination.page,
    pageSize: pagination.pageSize,
    items: result.items.map((row) => toMemberView(row, actor.role))
  };
}

async function createMember(input, actor, ip, pool) {
  if (actor.role !== 'MEMBER_OWNER') {
    throw appError('FORBIDDEN');
  }
  rejectClientOwnedFields(input, ['id', 'member_code', 'status', 'balance_fen', 'debt_balance_fen']);
  const phone = validatePhone(input.phone);
  const name = validateName(input.name);

  try {
    return await withTransaction(async (client) => {
      await requireActiveLevel(input.level_id, client);
      const existing = await membersRepo.findByPhone(phone, client);
      if (existing) {
        throw appError('PHONE_TAKEN');
      }
      const id = await membersRepo.nextMemberId(client);
      const memberCode = formatMemberCode(id);
      const created = await membersRepo.insertMember({
        id,
        memberCode,
        phone,
        name,
        levelId: Number(input.level_id)
      }, client);
      await membersRepo.insertStoredBalance(created.id, client);
      await membersRepo.insertDebtBalance(created.id, client);
      await writeLog({
        userId: actor.id,
        storeId: actor.store_id,
        action: 'MEMBER_CREATE',
        targetType: 'MEMBER',
        targetId: created.id,
        detail: { member_code: created.member_code, phone: created.phone, level_id: created.level_id },
        ip
      }, client);
      const full = await membersRepo.findMemberById(created.id, client);
      return toMemberView(full, actor.role);
    }, pool);
  } catch (err) {
    if (err && err.code === '23505') {
      throw appError('PHONE_TAKEN');
    }
    throw err;
  }
}

async function updateMember(id, input, actor, ip, pool) {
  if (actor.role !== 'MEMBER_OWNER') {
    throw appError('FORBIDDEN');
  }
  rejectClientOwnedFields(input, ['id', 'member_code', 'balance_fen', 'debt_balance_fen']);
  const current = await membersRepo.findMemberById(id, pool);
  if (!current) {
    throw appError('NOT_FOUND', '会员不存在');
  }

  const fields = { phone: null, name: null, levelId: null, status: null };
  if (Object.prototype.hasOwnProperty.call(input, 'phone')) {
    fields.phone = validatePhone(input.phone);
  }
  if (Object.prototype.hasOwnProperty.call(input, 'name')) {
    fields.name = validateName(input.name);
    if (fields.name == null) fields.name = '';
  }
  if (Object.prototype.hasOwnProperty.call(input, 'level_id')) {
    await requireActiveLevel(input.level_id, pool);
    fields.levelId = Number(input.level_id);
  }
  if (Object.prototype.hasOwnProperty.call(input, 'status')) {
    if (input.status !== 'ACTIVE' && input.status !== 'DISABLED') {
      throw appError('VALIDATION');
    }
    fields.status = input.status;
  }

  try {
    return await withTransaction(async (client) => {
      if (fields.phone) {
        const existing = await membersRepo.findByPhone(fields.phone, client);
        if (existing && Number(existing.id) !== Number(id)) {
          throw appError('PHONE_TAKEN');
        }
      }
      await membersRepo.updateMember(id, {
        phone: fields.phone,
        name: fields.name === '' ? null : fields.name,
        levelId: fields.levelId,
        status: fields.status
      }, client);
      await writeLog({
        userId: actor.id,
        storeId: actor.store_id,
        action: 'MEMBER_UPDATE',
        targetType: 'MEMBER',
        targetId: id,
        detail: {
          phone: fields.phone || current.phone,
          level_id: fields.levelId || current.level_id,
          status: fields.status || current.status
        },
        ip
      }, client);
      const full = await membersRepo.findMemberById(id, client);
      return toMemberView(full, actor.role);
    }, pool);
  } catch (err) {
    if (err && err.code === '23505') {
      throw appError('PHONE_TAKEN');
    }
    throw err;
  }
}

async function lookupMembers(query, actor, pool) {
  if (!['MEMBER_OWNER', 'MANAGER', 'CASHIER'].includes(actor.role)) {
    throw appError('FORBIDDEN');
  }
  const memberCode = query.member_code == null ? '' : String(query.member_code).trim();
  const phone = query.phone == null ? '' : String(query.phone).trim();
  if (!memberCode && !phone) {
    throw appError('VALIDATION', '参数校验失败', [
      { field: 'phone', message: '请提供手机号或会员码' }
    ]);
  }

  if (memberCode) {
    if (!MEMBER_CODE_RE.test(memberCode)) {
      throw appError('VALIDATION');
    }
    const found = await membersRepo.findByMemberCode(memberCode, pool);
    if (!found) {
      throw appError('NOT_FOUND', '未找到会员');
    }
    return { member: toLookupMember(found) };
  }

  if (PHONE_RE.test(phone)) {
    const found = await membersRepo.findByPhone(phone, pool);
    if (!found) {
      throw appError('NOT_FOUND', '未找到会员');
    }
    return { member: toLookupMember(found) };
  }

  if (LAST4_RE.test(phone)) {
    const matches = await membersRepo.findByPhoneLast4(phone, pool);
    if (matches.length === 0) {
      throw appError('NOT_FOUND', '未找到会员');
    }
    if (matches.length === 1) {
      return { member: toLookupMember(matches[0]) };
    }
    const err = appError('MEMBER_LOOKUP_MULTI');
    err.data = { candidates: matches.map(toLookupMember) };
    throw err;
  }

  throw appError('VALIDATION', '手机号格式不正确', [
    { field: 'phone', message: '手机号格式不正确' }
  ]);
}

function assertBindRole(actor) {
  if (!['MEMBER_OWNER', 'MANAGER', 'CASHIER'].includes(actor.role)) {
    throw appError('FORBIDDEN');
  }
}

function assertOrderStoreForBind(order, actor) {
  if (actor.role === 'MEMBER_OWNER') return;
  if (!STORE_BOUND_ROLES.has(actor.role) || Number(order.store_id) !== Number(actor.store_id)) {
    throw appError('FORBIDDEN');
  }
}

async function bindOrderMember(orderId, input, actor, ip, pool) {
  assertBindRole(actor);
  const memberId = Number(input.member_id);
  if (!Number.isInteger(memberId) || memberId <= 0) {
    throw appError('VALIDATION');
  }

  return withTransaction(async (client) => {
    const order = await ordersRepo.lockById(orderId, client);
    if (!order) {
      throw appError('NOT_FOUND', '订单不存在');
    }
    assertOrderStoreForBind(order, actor);
    if (order.status !== 'OPEN') {
      throw appError('ORDER_NOT_OPEN', '订单已结账，不可更换会员');
    }

    const member = await membersRepo.lockMemberById(memberId, client);
    if (!member) {
      throw appError('NOT_FOUND', '会员不存在');
    }
    if (member.status === 'DISABLED') {
      throw appError('MEMBER_DISABLED');
    }

    if (Number(order.member_id) === memberId) {
      const full = await ordersRepo.findById(orderId, client);
      return {
        id: full.id,
        order_no: full.order_no,
        store_id: full.store_id,
        member_id: full.member_id,
        status: full.status,
        member: toLookupMember(await membersRepo.findMemberById(memberId, client))
      };
    }

    await ordersRepo.bindMember(orderId, memberId, client);
    const { recomputeUnpaidOrder } = require('./checkout');
    await recomputeUnpaidOrder(orderId, client);
    await writeLog({
      userId: actor.id,
      storeId: order.store_id,
      action: 'ORDER_BIND_MEMBER',
      targetType: 'ORDER',
      targetId: orderId,
      detail: { member_id: memberId, member_code: member.member_code },
      ip
    }, client);
    const full = await ordersRepo.findById(orderId, client);
    const memberRow = await membersRepo.findMemberById(memberId, client);
    return {
      id: full.id,
      order_no: full.order_no,
      store_id: full.store_id,
      member_id: full.member_id,
      status: full.status,
      member: toLookupMember(memberRow)
    };
  }, pool);
}

async function getPoints(memberId, pagination, actor, pool) {
  if (actor.role !== 'MEMBER_OWNER') {
    throw appError('FORBIDDEN');
  }
  const member = await membersRepo.findMemberById(memberId, pool);
  if (!member) {
    throw appError('NOT_FOUND', '会员不存在');
  }
  const result = await ledgersRepo.listPointLedger(memberId, pagination, pool);
  const balance = await ledgersRepo.sumPointLedger(memberId, pool);
  return {
    member_id: memberId,
    balance,
    total: result.total,
    page: pagination.page,
    pageSize: pagination.pageSize,
    items: result.items.map((row) => ({
      id: row.id,
      member_id: row.member_id,
      direction: row.direction,
      ref_type: row.ref_type,
      ref_id: row.ref_id,
      points: Number(row.points),
      balance_after: Number(row.balance_after),
      operator_id: row.operator_id,
      remark: row.remark,
      created_at: row.created_at
    }))
  };
}

async function adjustPoints(memberId, input, actor, ip, pool) {
  if (actor.role !== 'MEMBER_OWNER') {
    throw appError('FORBIDDEN');
  }
  const remark = input.remark == null ? '' : String(input.remark).trim();
  if (!remark || remark.length > 200) {
    throw appError('VALIDATION', '请填写调整原因', [
      { field: 'remark', message: '请填写调整原因' }
    ]);
  }
  const direction = input.direction;
  if (direction !== 'IN' && direction !== 'OUT') {
    throw appError('VALIDATION');
  }
  const points = Number(input.points);
  if (!Number.isInteger(points) || points <= 0) {
    throw appError('VALIDATION', '调整积分数必须大于 0', [
      { field: 'points', message: '调整积分数必须大于 0' }
    ]);
  }

  return withTransaction(async (client) => {
    const member = await membersRepo.lockMemberById(memberId, client);
    if (!member) {
      throw appError('NOT_FOUND', '会员不存在');
    }
    const ledger = await appendPoints({
      memberId,
      direction,
      refType: 'ADJUST',
      refId: null,
      points,
      operatorId: actor.id,
      remark
    }, client);
    await writeLog({
      userId: actor.id,
      storeId: actor.store_id,
      action: 'POINT_ADJUST',
      targetType: 'MEMBER',
      targetId: memberId,
      detail: { direction, points, remark },
      ip
    }, client);
    return {
      id: ledger.id,
      member_id: ledger.member_id,
      direction: ledger.direction,
      ref_type: ledger.ref_type,
      ref_id: ledger.ref_id,
      points: Number(ledger.points),
      balance_after: Number(ledger.balance_after),
      operator_id: ledger.operator_id,
      remark: ledger.remark,
      created_at: ledger.created_at
    };
  }, pool);
}

async function assertMemberActiveForStoredPay(memberId, db) {
  const member = await membersRepo.findMemberById(memberId, db);
  if (!member) {
    throw appError('NOT_FOUND', '会员不存在');
  }
  if (member.status === 'DISABLED') {
    throw appError('MEMBER_DISABLED');
  }
  return member;
}

module.exports = {
  listMembers,
  createMember,
  updateMember,
  lookupMembers,
  bindOrderMember,
  getPoints,
  adjustPoints,
  assertMemberActiveForStoredPay
};
