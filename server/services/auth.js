const { withTransaction } = require('../db/pool');
const usersRepo = require('../repositories/users');
const { verifyPassword, hashPassword, isPasswordValid } = require('../utils/password');
const { signToken, revokeToken } = require('../utils/jwt');
const { appError } = require('../utils/errors');
const { writeLog } = require('./operation-log');

const MAX_FAIL = 5;
const LOCK_MINUTES = 15;

function isLocked(user) {
  return user.locked_until && new Date(user.locked_until).getTime() > Date.now();
}

async function login({ username, password, ip }, pool) {
  const outcome = await withTransaction(async (client) => {
    const user = await usersRepo.findAuthByUsernameForUpdate(username, client);
    if (!user) {
      return { error: appError('BAD_CREDENTIALS') };
    }

    if (isLocked(user)) {
      await writeLog({
        userId: user.id,
        storeId: user.store_id,
        action: 'LOGIN_FAIL',
        targetType: 'USER',
        targetId: user.id,
        detail: { reason: 'LOCKED' },
        ip
      }, client);
      return { error: appError('ACCOUNT_LOCKED') };
    }

    if (user.status === 'DISABLED') {
      await writeLog({
        userId: user.id,
        storeId: user.store_id,
        action: 'LOGIN_FAIL',
        targetType: 'USER',
        targetId: user.id,
        detail: { reason: 'DISABLED' },
        ip
      }, client);
      return { error: appError('ACCOUNT_DISABLED') };
    }

    const ok = await verifyPassword(password, user.password_hash);
    if (!ok) {
      const failCount = user.fail_count + 1;
      let lockedUntil = null;
      if (failCount >= MAX_FAIL) {
        lockedUntil = new Date(Date.now() + LOCK_MINUTES * 60 * 1000);
      }
      await usersRepo.recordLoginFailure(user.id, failCount, lockedUntil, client);
      await writeLog({
        userId: user.id,
        storeId: user.store_id,
        action: 'LOGIN_FAIL',
        targetType: 'USER',
        targetId: user.id,
        detail: { reason: 'BAD_CREDENTIALS' },
        ip
      }, client);
      return { error: lockedUntil ? appError('ACCOUNT_LOCKED') : appError('BAD_CREDENTIALS') };
    }

    await usersRepo.clearLoginFailures(user.id, client);
    await writeLog({
      userId: user.id,
      storeId: user.store_id,
      action: 'LOGIN',
      targetType: 'USER',
      targetId: user.id,
      detail: { username: user.username },
      ip
    }, client);

    const signed = signToken(user.id);
    return {
      data: {
        token: signed.token,
        expires_in: signed.expiresIn,
        id: user.id,
        username: user.username,
        display_name: user.display_name,
        role: user.role,
        store_id: user.store_id
      }
    };
  }, pool);

  if (outcome.error) {
    throw outcome.error;
  }
  return outcome.data;
}

async function logout({ user, payload, ip }, pool) {
  revokeToken(payload);
  await writeLog({
    userId: user.id,
    storeId: user.store_id,
    action: 'LOGOUT',
    targetType: 'USER',
    targetId: user.id,
    detail: { username: user.username },
    ip
  }, pool);
  return { ok: true };
}

async function changePassword({ actor, oldPassword, newPassword, ip }, pool) {
  if (!isPasswordValid(newPassword)) {
    throw appError('VALIDATION', '密码需至少 8 位且含字母与数字', [
      { field: 'new_password', message: '密码需至少 8 位且含字母与数字' }
    ]);
  }

  return withTransaction(async (client) => {
    const user = await usersRepo.findByIdForUpdate(actor.id, client);
    if (!user) {
      throw appError('USER_NOT_FOUND');
    }
    const ok = await verifyPassword(oldPassword || '', user.password_hash);
    if (!ok) {
      throw appError('BAD_CREDENTIALS');
    }
    const same = await verifyPassword(newPassword, user.password_hash);
    if (same) {
      throw appError('VALIDATION', '新密码不能与旧密码相同', [
        { field: 'new_password', message: '新密码不能与旧密码相同' }
      ]);
    }
    const passwordHash = await hashPassword(newPassword);
    await usersRepo.updatePassword(user.id, passwordHash, client);
    await writeLog({
      userId: actor.id,
      storeId: actor.store_id,
      action: 'PASSWORD_CHANGE',
      targetType: 'USER',
      targetId: user.id,
      detail: { username: user.username },
      ip
    }, client);
    return { ok: true };
  }, pool);
}

module.exports = {
  login,
  logout,
  changePassword
};
