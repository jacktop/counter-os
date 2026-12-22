const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { loadConfig } = require('../config');

const TOKEN_TTL_SECONDS = 8 * 60 * 60;
const revoked = new Map();

function getSecret() {
  return loadConfig().jwtSecret;
}

function signToken(userId) {
  const jti = crypto.randomUUID();
  const token = jwt.sign(
    { sub: String(userId), jti },
    getSecret(),
    { algorithm: 'HS256', expiresIn: TOKEN_TTL_SECONDS }
  );
  return { token, expiresIn: TOKEN_TTL_SECONDS, jti };
}

function verifyToken(token) {
  return jwt.verify(token, getSecret(), { algorithms: ['HS256'] });
}

function revokeToken(payload) {
  if (!payload || !payload.jti) {
    return;
  }
  const expMs = payload.exp ? payload.exp * 1000 : Date.now() + TOKEN_TTL_SECONDS * 1000;
  revoked.set(payload.jti, expMs);
}

function isRevoked(payload) {
  if (!payload || !payload.jti) {
    return false;
  }
  const expMs = revoked.get(payload.jti);
  if (!expMs) {
    return false;
  }
  if (expMs <= Date.now()) {
    revoked.delete(payload.jti);
    return false;
  }
  return true;
}

function resetRevokedTokens() {
  revoked.clear();
}

module.exports = {
  TOKEN_TTL_SECONDS,
  signToken,
  verifyToken,
  revokeToken,
  isRevoked,
  resetRevokedTokens
};
