const UserRole = Object.freeze({
  OWNER: 'OWNER',
  MEMBER_OWNER: 'MEMBER_OWNER',
  MANAGER: 'MANAGER',
  CASHIER: 'CASHIER',
  WAITER: 'WAITER'
});

const UserStatus = Object.freeze({
  ACTIVE: 'ACTIVE',
  DISABLED: 'DISABLED'
});

const StoreStatus = Object.freeze({
  ACTIVE: 'ACTIVE',
  CLOSED: 'CLOSED'
});

const TableStatus = Object.freeze({
  FREE: 'FREE',
  SEATED: 'SEATED',
  ORDERED: 'ORDERED'
});

const MenuStatus = Object.freeze({
  ACTIVE: 'ACTIVE',
  ARCHIVED: 'ARCHIVED'
});

const OptionType = Object.freeze({
  COOKING: 'COOKING',
  AVOID: 'AVOID'
});

const OrderStatus = Object.freeze({
  OPEN: 'OPEN',
  SETTLED: 'SETTLED',
  VOIDED: 'VOIDED'
});

const OrderLineStatus = Object.freeze({
  ACTIVE: 'ACTIVE',
  RETURNED: 'RETURNED'
});

const DiscountType = Object.freeze({
  NONE: 'NONE',
  MEMBER: 'MEMBER',
  FULL_REDUCTION: 'FULL_REDUCTION'
});

const PayMethod = Object.freeze({
  CASH: 'CASH',
  WECHAT: 'WECHAT',
  ALIPAY: 'ALIPAY',
  STORED: 'STORED',
  DEBT: 'DEBT'
});

const PayStatus = Object.freeze({
  SUCCESS: 'SUCCESS',
  REFUNDED: 'REFUNDED'
});

const LedgerDirection = Object.freeze({
  IN: 'IN',
  OUT: 'OUT'
});

const StoredRefType = Object.freeze({
  RECHARGE: 'RECHARGE',
  CONSUME: 'CONSUME',
  REFUND: 'REFUND',
  ADJUST: 'ADJUST'
});

const DebtRefType = Object.freeze({
  ORDER: 'ORDER',
  REPAYMENT: 'REPAYMENT',
  VOID: 'VOID'
});

const PointRefType = Object.freeze({
  ORDER: 'ORDER',
  DEBT_REPAY: 'DEBT_REPAY',
  ADJUST: 'ADJUST',
  VOID: 'VOID'
});

const ApprovalType = Object.freeze({
  VOID_ORDER: 'VOID_ORDER',
  REOPEN_ORDER: 'REOPEN_ORDER',
  DEBT: 'DEBT'
});

const ApprovalStatus = Object.freeze({
  PENDING: 'PENDING',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED'
});

const ShiftStatus = Object.freeze({
  OPEN: 'OPEN',
  CLOSED: 'CLOSED'
});

const SettlementStatus = Object.freeze({
  AUTO: 'AUTO',
  CONFIRMED: 'CONFIRMED',
  ADJUSTED: 'ADJUSTED'
});

const PrintJobType = Object.freeze({
  RECEIPT: 'RECEIPT',
  KITCHEN: 'KITCHEN',
  SHIFT: 'SHIFT'
});

const PrintStatus = Object.freeze({
  PENDING: 'PENDING',
  DONE: 'DONE',
  FAILED: 'FAILED'
});

const TerminalStatus = Object.freeze({
  ONLINE: 'ONLINE',
  OFFLINE: 'OFFLINE'
});

module.exports = {
  UserRole,
  UserStatus,
  StoreStatus,
  TableStatus,
  MenuStatus,
  OptionType,
  OrderStatus,
  OrderLineStatus,
  DiscountType,
  PayMethod,
  PayStatus,
  LedgerDirection,
  StoredRefType,
  DebtRefType,
  PointRefType,
  ApprovalType,
  ApprovalStatus,
  ShiftStatus,
  SettlementStatus,
  PrintJobType,
  PrintStatus,
  TerminalStatus
};
