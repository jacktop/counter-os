function clientIp(req) {
  const forwarded = req.get('X-Forwarded-For');
  if (forwarded) {
    return forwarded.split(',')[0].trim().slice(0, 45);
  }
  const ip = req.ip || req.socket.remoteAddress || '';
  return String(ip).replace('::ffff:', '').slice(0, 45);
}

function parsePagination(query) {
  const page = query.page == null || query.page === '' ? 1 : Number(query.page);
  const pageSize = query.pageSize == null || query.pageSize === '' ? 20 : Number(query.pageSize);
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 200) {
    return null;
  }
  return { page, pageSize };
}

module.exports = {
  clientIp,
  parsePagination
};
