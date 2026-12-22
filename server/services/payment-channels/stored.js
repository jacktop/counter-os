const membersRepo = require('../../repositories/members');
const ledgersRepo = require('../../repositories/ledgers');
const { appError } = require('../../utils/errors');
const { storedInsufficientError } = require('../../middleware/sensitive');

async function charge(ctx) {
  if (!ctx.order.member_id) {
    throw appError('STORED_NEED_MEMBER');
  }
  const member = await membersRepo.findMemberById(ctx.order.member_id, ctx.client);
  if (!member) {
    throw appError('NOT_FOUND', '会员不存在');
  }
  if (member.status === 'DISABLED') {
    throw appError('MEMBER_DISABLED');
  }

  const deducted = await ctx.client.query(
    `UPDATE stored_balance
        SET balance_fen = balance_fen - $2,
            updated_at = NOW()
      WHERE member_id = $1
        AND balance_fen >= $2
      RETURNING member_id, balance_fen, updated_at`,
    [ctx.order.member_id, ctx.amountFen]
  );
  if (!deducted.rows[0]) {
    throw storedInsufficientError();
  }

  await ledgersRepo.insertStoredLedger({
    memberId: ctx.order.member_id,
    direction: 'OUT',
    refType: 'CONSUME',
    refId: ctx.order.id,
    amountFen: ctx.amountFen,
    balanceAfterFen: deducted.rows[0].balance_fen,
    operatorId: ctx.actor.id,
    remark: null
  }, ctx.client);

  return {
    tenderedFen: null,
    changeFen: null,
    channelRef: null
  };
}

module.exports = {
  method: 'STORED',
  charge
};
