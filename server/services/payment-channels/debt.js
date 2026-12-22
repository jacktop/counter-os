const { appError } = require('../../utils/errors');

async function charge() {
  throw appError('CHANNEL_NOT_READY', '挂账支付尚未开通');
}

module.exports = {
  method: 'DEBT',
  charge
};
