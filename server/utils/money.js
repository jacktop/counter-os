const { appError } = require('./errors');

function yuanToFen(value) {
  if (value == null || value === '') {
    throw appError('VALIDATION', '价格必须大于 0', [
      { field: 'price', message: '价格必须大于 0' }
    ]);
  }
  const raw = typeof value === 'number' ? String(value) : String(value).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) {
    throw appError('VALIDATION', '价格必须大于 0', [
      { field: 'price', message: '价格须为最多 2 位小数的正数' }
    ]);
  }
  const [yuanPart, fracPart = ''] = raw.split('.');
  const fen = Number(yuanPart) * 100 + Number((fracPart + '00').slice(0, 2));
  if (!Number.isInteger(fen) || fen <= 0) {
    throw appError('VALIDATION', '价格必须大于 0', [
      { field: 'price', message: '价格必须大于 0' }
    ]);
  }
  return fen;
}

function yuanToFenAllowZero(value, field, negativeMessage) {
  if (value == null || value === '') {
    throw appError('VALIDATION', negativeMessage, [
      { field, message: negativeMessage }
    ]);
  }
  const raw = typeof value === 'number' ? String(value) : String(value).trim();
  if (raw.startsWith('-')) {
    throw appError('VALIDATION', negativeMessage, [
      { field, message: negativeMessage }
    ]);
  }
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) {
    throw appError('VALIDATION', '参数校验失败', [
      { field, message: '金额须为最多 2 位小数且不能为负' }
    ]);
  }
  const [yuanPart, fracPart = ''] = raw.split('.');
  const fen = Number(yuanPart) * 100 + Number((fracPart + '00').slice(0, 2));
  if (!Number.isInteger(fen) || fen < 0) {
    throw appError('VALIDATION', negativeMessage, [
      { field, message: negativeMessage }
    ]);
  }
  return fen;
}

function fenToYuan(fen) {
  const value = Number(fen);
  const sign = value < 0 ? -1 : 1;
  const abs = Math.abs(value);
  const yuan = Math.floor(abs / 100);
  const cents = abs % 100;
  return sign * (yuan + cents / 100);
}

module.exports = {
  yuanToFen,
  yuanToFenAllowZero,
  fenToYuan
};
