const { appError } = require('../../utils/errors');

async function charge(ctx) {
  const channelRef = ctx.channelRef == null || ctx.channelRef === '' ? null : String(ctx.channelRef);
  if (channelRef && channelRef.length > 64) {
    throw appError('VALIDATION', '商户单号过长', [
      { field: 'channel_ref', message: '商户单号过长' }
    ]);
  }
  return {
    tenderedFen: null,
    changeFen: null,
    channelRef
  };
}

module.exports = {
  method: 'WECHAT',
  charge
};
