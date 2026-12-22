const bcrypt = require('bcryptjs');

const BCRYPT_COST = 10;
const PASSWORD_RULE = /^(?=.*[A-Za-z])(?=.*\d).{8,}$/;
const USERNAME_RULE = /^[A-Za-z0-9_]{4,20}$/;

function isPasswordValid(password) {
  return typeof password === 'string' && PASSWORD_RULE.test(password);
}

function isUsernameValid(username) {
  return typeof username === 'string' && USERNAME_RULE.test(username);
}

async function hashPassword(password) {
  return bcrypt.hash(password, BCRYPT_COST);
}

async function verifyPassword(password, passwordHash) {
  return bcrypt.compare(password, passwordHash);
}

module.exports = {
  BCRYPT_COST,
  isPasswordValid,
  isUsernameValid,
  hashPassword,
  verifyPassword
};
