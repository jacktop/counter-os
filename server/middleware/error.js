const { AppError } = require('../utils/errors');
const logger = require('../utils/logger');

function errorHandler(err, req, res, _next) {
  if (res.headersSent) {
    return;
  }

  if (err instanceof AppError) {
    const body = {
      code: err.code,
      message: err.message,
      data: err.data != null ? err.data : null
    };
    if (err.code === 40001 && err.errors) {
      body.errors = err.errors;
    }
    res.status(err.httpStatus).json(body);
    return;
  }

  logger.error({ err: { message: err.message } }, '未处理异常');
  res.status(500).json({
    code: 50001,
    message: '内部错误',
    data: null
  });
}

function notFoundHandler(req, res) {
  res.status(404).json({
    code: 40401,
    message: '资源不存在',
    data: null
  });
}

module.exports = {
  errorHandler,
  notFoundHandler
};
