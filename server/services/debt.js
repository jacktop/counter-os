const { withTransaction } = require('../db/pool');
const membersRepo = require('../repositories/members');
const ledgersRepo = require('../repositories/ledgers');
const { accrueDebtRepayPoints } = require('./points');
const { writeLog } = require('./operation-log');
const { appError } = require('../utils/errors');
const { yuanToFen, fenToYuan } = require('../utils/money');
const { storedInsufficientError } = require('../middleware/sensitive');

const REPAY_METHODS = new Set(['CASH', 'WECHAT', 'ALIPAY', 'STORED']);

function assertRepayRole(actor) {
  if (!['MEMBER_OWNER', 'MANAGER', 'CASHIER'].includes(actor.role)) {
    throw appError('FORBIDDEN');
  }
}

async function repayDebt(memberId, input, actor, ip, pool) {
  assertRepayRole(actor);
  if (input.amount == null || input.amount === '' || Number(input.amount) <= 0) {
    throw appError('VALIDATION', '还款金额必须大于 0', [
      { field: 'amount', message: '还款金额必须大于 0' }
    ]);
  }
  const amountFen = yuanToFen(input.amount);
  const method = String(input.method || 'CASH').toUpperCase();
  if (!REPAY_METHODS.has(method)) {
    throw appError('VALIDATION', '参数校验失败', [
      { field: 'method', message: '还款方式无效' }
    ]);
  }

  return withTransaction(async (client) => {
    const member = await membersRepo.findMemberById(memberId, client);
    if (!member) throw appError('NOT_FOUND', '会员不存在');
    if (member.status === 'DISABLED') throw appError('MEMBER_DISABLED');

    const deducted = await client.query(
      `UPDATE debt_balance
          SET balance_fen = balance_fen - $2,
              updated_at = NOW()
        WHERE member_id = $1
          AND balance_fen >= $2
        RETURNING member_id, balance_fen, updated_at`,
      [memberId, amountFen]
    );
    if (!deducted.rows[0]) {
      const current = await ledgersRepo.lockDebtBalance(memberId, client);
      if (!current || Number(current.balance_fen) === 0) {
        throw appError('DEBT_NONE');
      }
      throw appError('DEBT_INSUFFICIENT');
    }

    const ledger = await ledgersRepo.insertDebtLedger({
      memberId,
      direction: 'OUT',
      refType: 'REPAYMENT',
      refId: null,
      amountFen,
      balanceAfterFen: deducted.rows[0].balance_fen,
      approvalId: null,
      operatorId: actor.id,
      remark: method
    }, client);

    if (method === 'STORED') {
      const stored = await client.query(
        `UPDATE stored_balance
            SET balance_fen = balance_fen - $2,
                updated_at = NOW()
          WHERE member_id = $1
            AND balance_fen >= $2
          RETURNING member_id, balance_fen, updated_at`,
        [memberId, amountFen]
      );
      if (!stored.rows[0]) {
        throw storedInsufficientError();
      }
      await ledgersRepo.insertStoredLedger({
        memberId,
        direction: 'OUT',
        refType: 'CONSUME',
        refId: ledger.id,
        amountFen,
        balanceAfterFen: stored.rows[0].balance_fen,
        operatorId: actor.id,
        remark: '挂账还款'
      }, client);
    }

    await accrueDebtRepayPoints({
      memberId,
      orderId: ledger.id,
      repayFen: amountFen,
      operatorId: actor.id
    }, client);

    await writeLog({
      userId: actor.id,
      storeId: actor.store_id,
      action: 'DEBT_REPAY',
      targetType: 'MEMBER',
      targetId: memberId,
      detail: { amount_fen: amountFen, method, ledger_id: ledger.id },
      ip
    }, client);

    return {
      member_id: memberId,
      amount_fen: amountFen,
      amount: fenToYuan(amountFen),
      method,
      ledger_id: ledger.id,
      operator_id: actor.id,
      created_at: ledger.created_at
    };
  }, pool);
}

module.exports = {
  repayDebt
};
