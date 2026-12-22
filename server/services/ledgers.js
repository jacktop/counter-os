const membersRepo = require('../repositories/members');
const ledgersRepo = require('../repositories/ledgers');
const { appError } = require('../utils/errors');
const { storedInsufficientError } = require('../middleware/sensitive');

const STORED_REF_TYPES = new Set(['RECHARGE', 'CONSUME', 'REFUND', 'ADJUST']);
const DEBT_REF_TYPES = new Set(['ORDER', 'REPAYMENT', 'VOID']);

function asPositiveInt(value, field) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw appError('VALIDATION', '参数校验失败', [
      { field, message: `${field} 必须为正整数` }
    ]);
  }
  return n;
}

async function appendStoredLedger(input, client) {
  const memberId = asPositiveInt(input.memberId, 'member_id');
  const amountFen = asPositiveInt(input.amountFen, 'amount_fen');
  const direction = input.direction;
  if (direction !== 'IN' && direction !== 'OUT') {
    throw appError('VALIDATION');
  }
  if (!STORED_REF_TYPES.has(input.refType)) {
    throw appError('VALIDATION');
  }

  const member = await membersRepo.lockMemberById(memberId, client);
  if (!member) {
    throw appError('NOT_FOUND', '会员不存在');
  }
  const locked = await ledgersRepo.lockStoredBalance(memberId, client);
  if (!locked) {
    throw appError('NOT_FOUND', '会员不存在');
  }

  let after;
  if (direction === 'IN') {
    after = await ledgersRepo.addStoredBalance(memberId, amountFen, client);
  } else {
    after = await ledgersRepo.subtractStoredBalance(memberId, amountFen, client);
    if (!after) {
      throw storedInsufficientError();
    }
  }

  return ledgersRepo.insertStoredLedger({
    memberId,
    direction,
    refType: input.refType,
    refId: input.refId,
    amountFen,
    balanceAfterFen: after.balance_fen,
    operatorId: input.operatorId,
    remark: input.remark
  }, client);
}

async function appendDebtLedger(input, client) {
  const memberId = asPositiveInt(input.memberId, 'member_id');
  const amountFen = asPositiveInt(input.amountFen, 'amount_fen');
  const direction = input.direction;
  if (direction !== 'IN' && direction !== 'OUT') {
    throw appError('VALIDATION');
  }
  if (!DEBT_REF_TYPES.has(input.refType)) {
    throw appError('VALIDATION');
  }
  if (direction === 'IN' && !input.approvalId) {
    throw appError('VALIDATION', '参数校验失败', [
      { field: 'approval_id', message: '挂账入账必须关联审批单' }
    ]);
  }

  const member = await membersRepo.lockMemberById(memberId, client);
  if (!member) {
    throw appError('NOT_FOUND', '会员不存在');
  }
  const locked = await ledgersRepo.lockDebtBalance(memberId, client);
  if (!locked) {
    throw appError('NOT_FOUND', '会员不存在');
  }

  let after;
  if (direction === 'IN') {
    after = await ledgersRepo.addDebtBalance(memberId, amountFen, client);
  } else {
    after = await ledgersRepo.subtractDebtBalance(memberId, amountFen, client);
    if (!after) {
      throw appError('DEBT_INSUFFICIENT');
    }
  }

  return ledgersRepo.insertDebtLedger({
    memberId,
    direction,
    refType: input.refType,
    refId: input.refId,
    amountFen,
    balanceAfterFen: after.balance_fen,
    approvalId: input.approvalId,
    operatorId: input.operatorId,
    remark: input.remark
  }, client);
}

module.exports = {
  appendStoredLedger,
  appendDebtLedger
};
