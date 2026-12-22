const { appError } = require('../../utils/errors');

const REQUIRED_METHODS = ['CASH', 'WECHAT', 'ALIPAY', 'STORED', 'DEBT'];
const registry = new Map();

function registerChannel(method, impl) {
  if (!method || !impl || typeof impl.charge !== 'function') {
    throw new Error('支付渠道未就绪');
  }
  registry.set(method, impl);
}

function unregisterChannel(method) {
  registry.delete(method);
}

function getChannel(method) {
  const impl = registry.get(method);
  if (!impl) {
    throw appError('CHANNEL_NOT_READY');
  }
  return impl;
}

function listRegistered() {
  return [...registry.keys()];
}

function assertRegistryComplete() {
  const missing = REQUIRED_METHODS.filter((method) => !registry.has(method));
  if (missing.length) {
    const err = new Error('支付渠道未就绪');
    err.code = 50007;
    throw err;
  }
}

registerChannel('CASH', require('./cash'));
registerChannel('WECHAT', require('./wechat'));
registerChannel('ALIPAY', require('./alipay'));
registerChannel('STORED', require('./stored'));
registerChannel('DEBT', require('./debt'));

module.exports = {
  REQUIRED_METHODS,
  registerChannel,
  unregisterChannel,
  getChannel,
  listRegistered,
  assertRegistryComplete
};
