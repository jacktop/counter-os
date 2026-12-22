const SCAN_MAX_GAP_MS = 50;
const SCAN_MIN_LENGTH = 4;

function classifyScan({ chars, intervalsMs, endedWithEnter }) {
  const list = Array.isArray(chars) ? chars : [];
  const value = list.join('');
  if (!endedWithEnter || value.length < SCAN_MIN_LENGTH) {
    return { kind: 'manual', value };
  }
  const gaps = Array.isArray(intervalsMs) ? intervalsMs : [];
  if (gaps.length !== Math.max(0, value.length - 1)) {
    return { kind: 'manual', value };
  }
  if (gaps.some((ms) => Number(ms) > SCAN_MAX_GAP_MS)) {
    return { kind: 'manual', value };
  }
  return { kind: 'scan', value };
}

function isMemberBarcode(value) {
  const text = String(value || '').trim();
  return /^M\d{8}$/.test(text) || /^1\d{10}$/.test(text);
}

module.exports = {
  SCAN_MAX_GAP_MS,
  SCAN_MIN_LENGTH,
  classifyScan,
  isMemberBarcode
};
