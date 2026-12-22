const { withTransaction } = require('../db/pool');
const usersRepo = require('../repositories/users');
const { hashPassword, isPasswordValid, isUsernameValid } = require('../utils/password');
const { appError } = require('../utils/errors');
const { writeLog } = require('./operation-log');
const { STORE_BOUND_ROLES } = require('../middleware/rbac');
const { UserRole, UserStatus } = require('../utils/enums');

const ROLES = new Set(Object.values(UserRole));
const STATUSES = new Set(Object.values(UserStatus));

function normalizeStoreBinding(role, storeId) {
  if (STORE_BOUND_ROLES.has(role)) {
    if (storeId == null || storeId === '') {
      throw appError('VALIDATION', '该角色必须绑定门店', [
        { field: 'store_id', message: '该角色必须绑定门店' }
      ]);
    }
    return Number(storeId);
  }
  if (storeId != null && storeId !== '') {
    throw appError('VALIDATION', '该角色不可绑定门店', [
      { field: 'store_id', message: '该角色不可绑定门店' }
    ]);
  }
  return null;
}

async function createUser(input, actor, ip, pool) {
  if (!isUsernameValid(input.username)) {
    throw appError('VALIDATION', '参数校验失败', [
      { field: 'username', message: '账号须为 4-20 位字母、数字或下划线' }
    ]);
  }
  if (!isPasswordValid(input.password)) {
    throw appError('VALIDATION', '参数校验失败', [
      { field: 'password', message: '密码需至少 8 位且含字母与数字' }
    ]);
  }
  if (!input.display_name || String(input.display_name).length < 1 || String(input.display_name).length > 30) {
    throw appError('VALIDATION', '参数校验失败', [
      { field: 'display_name', message: '显示名须为 1-30 位' }
    ]);
  }
  if (!ROLES.has(input.role)) {
    throw appError('VALIDATION', '角色取值非法', [
      { field: 'role', message: '角色取值非法' }
    ]);
  }

  const storeId = normalizeStoreBinding(input.role, input.store_id);

  try {
    return await withTransaction(async (client) => {
      if (storeId != null) {
        const exists = await usersRepo.storeExists(storeId, client);
        if (!exists) {
          throw appError('VALIDATION', '该角色必须绑定门店', [
            { field: 'store_id', message: '该角色必须绑定门店' }
          ]);
        }
      }
      const passwordHash = await hashPassword(input.password);
      const created = await usersRepo.insertUser({
        username: input.username,
        passwordHash,
        displayName: input.display_name,
        role: input.role,
        storeId
      }, client);
      await writeLog({
        userId: actor.id,
        storeId: actor.store_id,
        action: 'USER_CREATE',
        targetType: 'USER',
        targetId: created.id,
        detail: {
          username: created.username,
          role: created.role,
          store_id: created.store_id
        },
        ip
      }, client);
      return usersRepo.toPublicUser(created);
    }, pool);
  } catch (err) {
    if (err && err.code === '23505') {
      throw appError('USERNAME_TAKEN');
    }
    throw err;
  }
}

async function listUsers(pagination, pool) {
  const result = await usersRepo.listUsers(pagination, pool);
  return {
    total: result.total,
    page: pagination.page,
    pageSize: pagination.pageSize,
    items: result.items.map(usersRepo.toPublicUser)
  };
}

async function changeStatus(id, status, actor, ip, pool) {
  if (!STATUSES.has(status)) {
    throw appError('VALIDATION');
  }
  return withTransaction(async (client) => {
    const user = await usersRepo.findByIdForUpdate(id, client);
    if (!user) {
      throw appError('USER_NOT_FOUND');
    }
    if (status === 'DISABLED' && user.id === actor.id) {
      throw appError('CANNOT_DISABLE_SELF');
    }
    if (
      status === 'DISABLED'
      && user.role === 'OWNER'
      && user.status === 'ACTIVE'
    ) {
      const owners = await usersRepo.countActiveOwners(client);
      if (owners <= 1) {
        throw appError('LAST_OWNER');
      }
    }
    if (user.status === status) {
      return usersRepo.toPublicUser(user);
    }
    const updated = await usersRepo.updateStatus(id, status, client);
    await writeLog({
      userId: actor.id,
      storeId: actor.store_id,
      action: status === 'DISABLED' ? 'USER_DISABLE' : 'USER_ENABLE',
      targetType: 'USER',
      targetId: id,
      detail: { username: user.username, status },
      ip
    }, client);
    return usersRepo.toPublicUser(updated);
  }, pool);
}

async function changeRole(id, role, storeIdInput, actor, ip, pool) {
  if (!ROLES.has(role)) {
    throw appError('VALIDATION', '角色取值非法', [
      { field: 'role', message: '角色取值非法' }
    ]);
  }
  const storeId = normalizeStoreBinding(role, storeIdInput);

  return withTransaction(async (client) => {
    const user = await usersRepo.findByIdForUpdate(id, client);
    if (!user) {
      throw appError('USER_NOT_FOUND');
    }
    if (storeId != null) {
      const exists = await usersRepo.storeExists(storeId, client);
      if (!exists) {
        throw appError('VALIDATION', '该角色必须绑定门店', [
          { field: 'store_id', message: '该角色必须绑定门店' }
        ]);
      }
    }
    if (user.role === 'OWNER' && user.status === 'ACTIVE' && role !== 'OWNER') {
      const owners = await usersRepo.countActiveOwners(client);
      if (owners <= 1) {
        throw appError('LAST_OWNER');
      }
    }
    const updated = await usersRepo.updateRole(id, role, storeId, client);
    await writeLog({
      userId: actor.id,
      storeId: actor.store_id,
      action: 'USER_ROLE',
      targetType: 'USER',
      targetId: id,
      detail: { username: user.username, role, store_id: storeId },
      ip
    }, client);
    return usersRepo.toPublicUser(updated);
  }, pool);
}

async function resetPassword(id, newPassword, actor, ip, pool) {
  if (actor.role !== 'OWNER') {
    throw appError('FORBIDDEN');
  }
  if (!isPasswordValid(newPassword)) {
    throw appError('VALIDATION', '密码需至少 8 位且含字母与数字', [
      { field: 'new_password', message: '密码需至少 8 位且含字母与数字' }
    ]);
  }
  return withTransaction(async (client) => {
    const user = await usersRepo.findByIdForUpdate(id, client);
    if (!user) {
      throw appError('USER_NOT_FOUND');
    }
    const same = await require('../utils/password').verifyPassword(newPassword, user.password_hash);
    if (same) {
      throw appError('VALIDATION', '新密码不能与旧密码相同', [
        { field: 'new_password', message: '新密码不能与旧密码相同' }
      ]);
    }
    const passwordHash = await hashPassword(newPassword);
    const updated = await usersRepo.updatePassword(id, passwordHash, client);
    await writeLog({
      userId: actor.id,
      storeId: actor.store_id,
      action: 'PASSWORD_RESET',
      targetType: 'USER',
      targetId: id,
      detail: { username: user.username },
      ip
    }, client);
    return usersRepo.toPublicUser(updated);
  }, pool);
}

module.exports = {
  createUser,
  listUsers,
  changeStatus,
  changeRole,
  resetPassword
};
