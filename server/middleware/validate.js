const { appError } = require('../utils/errors');

function validate(schema, source = 'body') {
  return (req, _res, next) => {
    const parsed = schema.safeParse(req[source]);
    if (!parsed.success) {
      const errors = parsed.error.issues.map((issue) => ({
        field: issue.path.join('.') || source,
        message: issue.message
      }));
      next(appError('VALIDATION', '参数校验失败', errors));
      return;
    }
    req[source] = parsed.data;
    next();
  };
}

module.exports = {
  validate
};
