const STORE_TIMEZONE = 'Asia/Shanghai';

function toDateOnly(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'string') return value.slice(0, 10);
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, '0');
    const day = String(value.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
  return String(value).slice(0, 10);
}

function storeLocalDate(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: STORE_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(now);
}

function storeLocalTime(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: STORE_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(now);
  const hour = parts.find((p) => p.type === 'hour').value;
  const minute = parts.find((p) => p.type === 'minute').value;
  return `${hour}:${minute}`;
}

function addDays(dateStr, delta) {
  const [year, month, day] = dateStr.split('-').map(Number);
  const utc = Date.UTC(year, month - 1, day + delta);
  const next = new Date(utc);
  const y = next.getUTCFullYear();
  const m = String(next.getUTCMonth() + 1).padStart(2, '0');
  const d = String(next.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function businessDateFor(cutoff = '03:00', now = new Date()) {
  const today = storeLocalDate(now);
  const time = storeLocalTime(now);
  const cut = String(cutoff || '03:00');
  if (time < cut) {
    return addDays(today, -1);
  }
  return today;
}

function isSeasonalActive(item, today = storeLocalDate()) {
  if (!item || item.is_seasonal !== true) {
    return true;
  }
  if (!item.seasonal_from || !item.seasonal_to) {
    return false;
  }
  const from = toDateOnly(item.seasonal_from);
  const to = toDateOnly(item.seasonal_to);
  return from <= today && today <= to;
}

function isSeasonalExpired(item, today = storeLocalDate()) {
  if (!item || item.is_seasonal !== true || !item.seasonal_to) {
    return false;
  }
  return toDateOnly(item.seasonal_to) < today;
}

module.exports = {
  STORE_TIMEZONE,
  toDateOnly,
  storeLocalDate,
  storeLocalTime,
  addDays,
  businessDateFor,
  isSeasonalActive,
  isSeasonalExpired
};
