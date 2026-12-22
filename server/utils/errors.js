class AppError extends Error {
  constructor(code, message, httpStatus, errors) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.httpStatus = httpStatus;
    if (errors) {
      this.errors = errors;
    }
  }
}

const ERRORS = {
  VALIDATION: { code: 40001, httpStatus: 400, message: '参数校验失败' },
  CANNOT_DISABLE_SELF: { code: 40002, httpStatus: 400, message: '不能停用自己' },
  LAST_OWNER: { code: 40003, httpStatus: 400, message: '必须保留至少一个老板账号' },
  IDEMPOTENCY_CONFLICT: { code: 40006, httpStatus: 400, message: '幂等键已被不同请求占用' },
  UNAUTHENTICATED: { code: 40101, httpStatus: 401, message: '未认证或令牌无效' },
  TOKEN_EXPIRED: { code: 40102, httpStatus: 401, message: '令牌已过期' },
  BAD_CREDENTIALS: { code: 40103, httpStatus: 401, message: '账号或密码错误' },
  ACCOUNT_DISABLED: { code: 40104, httpStatus: 401, message: '账号已停用' },
  ACCOUNT_LOCKED: { code: 40105, httpStatus: 401, message: '账号已锁定，请 15 分钟后重试' },
  FORBIDDEN: { code: 40301, httpStatus: 403, message: '无权限' },
  STORED_FORBIDDEN: { code: 40302, httpStatus: 403, message: '无权限查看储值数据' },
  NOT_FOUND: { code: 40401, httpStatus: 404, message: '资源不存在' },
  USER_NOT_FOUND: { code: 40401, httpStatus: 404, message: '账号不存在' },
  USERNAME_TAKEN: { code: 40901, httpStatus: 409, message: '用户名已被占用' },
  STORE_CODE_TAKEN: { code: 40902, httpStatus: 409, message: '门店编码已存在' },
  TABLE_NO_TAKEN: { code: 40903, httpStatus: 409, message: '桌号已存在' },
  TABLE_OCCUPIED: { code: 40904, httpStatus: 409, message: '该桌台已被占用' },
  TABLE_IN_USE: { code: 40904, httpStatus: 409, message: '桌台使用中，不可停用' },
  TERMINAL_CODE_TAKEN: { code: 40905, httpStatus: 409, message: '终端编号已存在' },
  CATEGORY_NAME_TAKEN: { code: 40906, httpStatus: 409, message: '分类名已存在' },
  CATEGORY_HAS_ITEMS: { code: 40907, httpStatus: 409, message: '该分类下仍有菜品，请先移出' },
  ITEM_CODE_TAKEN: { code: 40908, httpStatus: 409, message: '菜品编码已存在' },
  ITEM_REFERENCED: { code: 40909, httpStatus: 409, message: '该菜品已被订单引用，只能归档' },
  OPTION_TAKEN: { code: 40910, httpStatus: 409, message: '该选项已存在' },
  ITEM_ARCHIVED: { code: 40911, httpStatus: 409, message: '该菜品已归档，不可上架' },
  ITEM_NOT_LISTED_SOLD_OUT: { code: 40912, httpStatus: 409, message: '该菜品未在本店上架，无需估清' },
  TABLE_NOT_SEATED: { code: 40913, httpStatus: 409, message: '该桌台尚未带位或已有订单' },
  TABLE_HAS_OPEN_ORDER: { code: 40914, httpStatus: 409, message: '该桌台已有未结订单' },
  NO_OPEN_SHIFT: { code: 40915, httpStatus: 409, message: '本门店没有进行中的班次' },
  ITEM_NOT_LISTED: { code: 40916, httpStatus: 409, message: '该菜品在本店未上架' },
  ITEM_SOLD_OUT: { code: 40917, httpStatus: 409, message: '该菜品已估清' },
  ITEM_UNLISTED: { code: 40918, httpStatus: 409, message: '该菜品已下架' },
  ORDER_NOT_OPEN: { code: 40919, httpStatus: 409, message: '订单已结账或已作废' },
  RETURN_QTY_EXCEEDED: { code: 40920, httpStatus: 409, message: '退回数量超过已点数量' },
  LINE_FULLY_RETURNED: { code: 40921, httpStatus: 409, message: '该菜品已全部退回' },
  LINE_NOT_PRINTED: { code: 40922, httpStatus: 409, message: '该菜品尚未下单到后厨' },
  PAY_OVER_RECEIVABLE: { code: 40923, httpStatus: 409, message: '支付金额超过应收' },
  STORED_NEED_MEMBER: { code: 40924, httpStatus: 409, message: '储值支付需先绑定会员' },
  STORED_INSUFFICIENT: { code: 40925, httpStatus: 409, message: '储值余额不足' },
  MEMBER_DISABLED: { code: 40926, httpStatus: 409, message: '该会员已停用' },
  ORDER_UNPAID: { code: 40927, httpStatus: 409, message: '尚有未收金额' },
  KITCHEN_UNPRINTED: { code: 40928, httpStatus: 409, message: '有菜品尚未下发后厨' },
  PHONE_TAKEN: { code: 40929, httpStatus: 409, message: '该手机号已注册会员' },
  MEMBER_LOOKUP_MULTI: { code: 40930, httpStatus: 409, message: '匹配到多个会员，请选择' },
  LEVEL_NAME_TAKEN: { code: 40931, httpStatus: 409, message: '等级名已存在' },
  LEVEL_HAS_MEMBERS: { code: 40932, httpStatus: 409, message: '该等级下仍有会员，请先转移' },
  POINTS_INSUFFICIENT: { code: 40933, httpStatus: 409, message: '积分余额不足，不可扣减' },
  DEBT_LIMIT: { code: 40934, httpStatus: 409, message: '该会员挂账已达上限，请先还款' },
  SELF_APPROVE: { code: 40935, httpStatus: 409, message: '不可审批自己提交的申请' },
  DEBT_INSUFFICIENT: { code: 40936, httpStatus: 409, message: '还款金额超过挂账余额' },
  DEBT_NONE: { code: 40937, httpStatus: 409, message: '该会员无挂账' },
  ORDER_STATUS: { code: 40938, httpStatus: 409, message: '订单状态不满足要求' },
  APPROVAL_PENDING: { code: 40939, httpStatus: 409, message: '该订单已有待审批的申请' },
  APPROVAL_DONE: { code: 40940, httpStatus: 409, message: '该申请已处理' },
  SHIFT_ALREADY_OPEN: { code: 40941, httpStatus: 409, message: '本门店已有未交班的班次' },
  SHIFT_HAS_OPEN_ORDERS: { code: 40942, httpStatus: 409, message: '本班次仍有未结账订单，请先结清' },
  SHIFT_ALREADY_CLOSED: { code: 40943, httpStatus: 409, message: '该班次已交班' },
  SETTLEMENT_EXISTS: { code: 40944, httpStatus: 409, message: '该营业日已对账' },
  SETTLEMENT_OPEN_SHIFT: { code: 40945, httpStatus: 409, message: '该营业日仍有未交班班次' },
  SETTLEMENT_CONFIRMED: { code: 40946, httpStatus: 409, message: '该日结单已确认' },
  INTERNAL: { code: 50001, httpStatus: 500, message: '内部错误' },
  CONFIG: { code: 50004, httpStatus: 500, message: '配置读取失败，已使用默认值' },
  DB_UNAVAILABLE: { code: 50005, httpStatus: 503, message: '服务不可用' },
  DB_CONNECT: { code: 50005, httpStatus: 500, message: '数据库连接失败' },
  PRINT_FAILED: { code: 50006, httpStatus: 500, message: '打印失败，请检查打印机后重打' },
  CHANNEL_NOT_READY: { code: 50007, httpStatus: 500, message: '支付渠道未就绪' },
  BACKUP_FAILED: { code: 50008, httpStatus: 500, message: '备份失败' }
};

function appError(key, overrideMessage, errors) {
  const spec = ERRORS[key];
  return new AppError(spec.code, overrideMessage || spec.message, spec.httpStatus, errors);
}

module.exports = {
  AppError,
  ERRORS,
  appError
};
