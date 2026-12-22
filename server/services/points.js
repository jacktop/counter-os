const membersRepo = require('../repositories/members');
const ledgersRepo = require('../repositories/ledgers');
const { appError } = require('../utils/errors');

function toBigIntFen(value) {
  if (value == null || value === '') return 0n;
  if (typeof value === 'bigint') return value;
  const text = String(value).trim();
  if (!/^-?\d+$/.test(text)) {
    throw appError('VALIDATION', '参数校验失败', [
      { field: 'paid_fen', message: '金额必须为整数分' }
    ]);
  }
  return BigInt(text);
}

function pointsFromPaidFen(paidFen) {
  const fen = toBigIntFen(paidFen);
  if (fen <= 0n) return 0;
  return Number(fen / 100n);
}

function calcMemberDiscountFen(grossFen, discountRateBp) {
  const gross = toBigIntFen(grossFen);
  const rate = Number(discountRateBp);
  if (!Number.isInteger(rate) || rate >= 10000) {
    return 0;
  }
  return Number((gross * BigInt(10000 - rate)) / 10000n);
}

async function lockAndLoadMember(memberId, client) {
  const locked = await membersRepo.lockMemberById(memberId, client);
  if (!locked) {
    throw appError('NOT_FOUND', '会员不存在');
  }
  return locked;
}

async function appendPoints({ memberId, direction, refType, refId, points, operatorId, remark }, client) {
  const current = await ledgersRepo.latestPointBalance(memberId, client);
  const next = direction === 'IN' ? current + points : current - points;
  if (next < 0) {
    throw appError('POINTS_INSUFFICIENT');
  }
  return ledgersRepo.insertPointLedger({
    memberId,
    direction,
    refType,
    refId,
    points,
    balanceAfter: next,
    operatorId,
    remark
  }, client);
}

async function accrueOrderPoints({ memberId, orderId, paidFen, operatorId }, client) {
  if (!memberId) {
    return { points: 0, skipped: true, reason: 'UNBOUND' };
  }
  const points = pointsFromPaidFen(paidFen);
  if (points <= 0) {
    return { points: 0, skipped: true, reason: 'BELOW_ONE_YUAN' };
  }

  const member = await lockAndLoadMember(memberId, client);
  if (member.status === 'DISABLED') {
    throw appError('MEMBER_DISABLED');
  }

  const existing = await ledgersRepo.findPointLedgerByRef(memberId, 'ORDER', orderId, 'IN', client);
  if (existing) {
    return {
      points: Number(existing.points),
      balance_after: Number(existing.balance_after),
      ledger: existing,
      idempotent: true
    };
  }

  const ledger = await appendPoints({
    memberId,
    direction: 'IN',
    refType: 'ORDER',
    refId: orderId,
    points,
    operatorId,
    remark: null
  }, client);
  return {
    points,
    balance_after: Number(ledger.balance_after),
    ledger
  };
}

async function accrueDebtRepayPoints({ memberId, orderId, repayFen, operatorId }, client) {
  if (!memberId) {
    return { points: 0, skipped: true, reason: 'UNBOUND' };
  }
  const points = pointsFromPaidFen(repayFen);
  if (points <= 0) {
    return { points: 0, skipped: true, reason: 'BELOW_ONE_YUAN' };
  }

  const member = await lockAndLoadMember(memberId, client);
  if (member.status === 'DISABLED') {
    throw appError('MEMBER_DISABLED');
  }

  const existing = await ledgersRepo.findPointLedgerByRef(memberId, 'DEBT_REPAY', orderId, 'IN', client);
  if (existing) {
    return {
      points: Number(existing.points),
      balance_after: Number(existing.balance_after),
      ledger: existing,
      idempotent: true
    };
  }

  const ledger = await appendPoints({
    memberId,
    direction: 'IN',
    refType: 'DEBT_REPAY',
    refId: orderId,
    points,
    operatorId,
    remark: null
  }, client);
  return {
    points,
    balance_after: Number(ledger.balance_after),
    ledger
  };
}

async function reverseOrderPoints({ memberId, orderId, operatorId }, client) {
  if (!memberId) {
    return { points: 0, skipped: true, reason: 'UNBOUND' };
  }

  await lockAndLoadMember(memberId, client);

  const already = await ledgersRepo.findPointLedgerByRef(memberId, 'VOID', orderId, 'OUT', client);
  if (already) {
    return {
      points: Number(already.points),
      balance_after: Number(already.balance_after),
      ledger: already,
      idempotent: true
    };
  }

  const accrued = await ledgersRepo.findPointLedgerByRef(memberId, 'ORDER', orderId, 'IN', client);
  const repay = await ledgersRepo.findPointLedgerByRef(memberId, 'DEBT_REPAY', orderId, 'IN', client);
  const points = (accrued ? Number(accrued.points) : 0) + (repay ? Number(repay.points) : 0);
  if (points <= 0) {
    return { points: 0, skipped: true, reason: 'NO_POINTS' };
  }

  const ledger = await appendPoints({
    memberId,
    direction: 'OUT',
    refType: 'VOID',
    refId: orderId,
    points,
    operatorId,
    remark: null
  }, client);
  return {
    points,
    balance_after: Number(ledger.balance_after),
    ledger
  };
}

module.exports = {
  pointsFromPaidFen,
  calcMemberDiscountFen,
  accrueOrderPoints,
  accrueDebtRepayPoints,
  reverseOrderPoints,
  appendPoints
};
