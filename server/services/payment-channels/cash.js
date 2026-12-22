const { appError } = require('../../utils/errors');

async function charge(ctx) {
  const tenderedFen = ctx.tenderedFen;
  if (tenderedFen == null || tenderedFen < ctx.amountFen) {
    throw appError('VALIDATION', '实收金额不足', [
      { field: 'tendered', message: '实收金额不足' }
    ]);
  }
  return {
    tenderedFen,
    changeFen: tenderedFen - ctx.amountFen,
    channelRef: null
  };
}

module.exports = {
  method: 'CASH',
  charge
};
