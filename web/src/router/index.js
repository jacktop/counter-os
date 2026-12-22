import { createRouter, createWebHistory } from 'vue-router';
import { useAuthStore } from '../stores/auth';
import LoginView from '../views/LoginView.vue';
import PasswordView from '../views/PasswordView.vue';
import UsersView from '../views/UsersView.vue';
import LogsView from '../views/LogsView.vue';
import HomeView from '../views/HomeView.vue';
import StoresView from '../views/StoresView.vue';
import TableBoardView from '../views/TableBoardView.vue';
import MenuManageView from '../views/MenuManageView.vue';
import StoreMenuView from '../views/StoreMenuView.vue';
import PosMenuView from '../views/PosMenuView.vue';
import ShiftListView from '../views/ShiftListView.vue';
import ShiftOpenView from '../views/ShiftOpenView.vue';
import ShiftCloseView from '../views/ShiftCloseView.vue';
import ShiftDetailView from '../views/ShiftDetailView.vue';
import OrderPosView from '../views/OrderPosView.vue';
import OrderDetailView from '../views/OrderDetailView.vue';
import OrderListView from '../views/OrderListView.vue';
import MembersView from '../views/MembersView.vue';
import MemberLevelsView from '../views/MemberLevelsView.vue';
import StoredLedgerView from '../views/StoredLedgerView.vue';
import PointsView from '../views/PointsView.vue';
import CheckoutView from '../views/CheckoutView.vue';
import DiscountRulesView from '../views/DiscountRulesView.vue';
import ApprovalPendingView from '../views/ApprovalPendingView.vue';
import ApprovalListView from '../views/ApprovalListView.vue';
import ApprovalDetailView from '../views/ApprovalDetailView.vue';
import DebtRepayView from '../views/DebtRepayView.vue';
import ReportView from '../views/ReportView.vue';
import MainLayout from '../layouts/MainLayout.vue';

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/login', name: 'login', component: LoginView, meta: { public: true } },
    {
      path: '/',
      component: MainLayout,
      children: [
        { path: '', redirect: '/home' },
        { path: 'home', name: 'home', component: HomeView },
        { path: 'password', name: 'password', component: PasswordView },
        { path: 'users', name: 'users', component: UsersView, meta: { roles: ['OWNER'] } },
        { path: 'stores', name: 'stores', component: StoresView, meta: { roles: ['OWNER'] } },
        { path: 'board', name: 'board', component: TableBoardView, meta: { roles: ['OWNER', 'MANAGER', 'CASHIER', 'WAITER'] } },
        { path: 'menu', name: 'menu', component: MenuManageView, meta: { roles: ['OWNER'] } },
        { path: 'store-menu', name: 'store-menu', component: StoreMenuView, meta: { roles: ['OWNER', 'MANAGER', 'CASHIER'] } },
        { path: 'pos-menu', name: 'pos-menu', component: PosMenuView, meta: { roles: ['OWNER', 'MANAGER', 'CASHIER', 'WAITER'] } },
        { path: 'shifts', name: 'shifts', component: ShiftListView, meta: { roles: ['OWNER', 'MANAGER', 'CASHIER'] } },
        { path: 'shifts/open', name: 'shift-open', component: ShiftOpenView, meta: { roles: ['MANAGER', 'CASHIER'] } },
        { path: 'shifts/close', name: 'shift-close', component: ShiftCloseView, meta: { roles: ['MANAGER', 'CASHIER'] } },
        { path: 'shifts/:id', name: 'shift-detail', component: ShiftDetailView, meta: { roles: ['OWNER', 'MANAGER', 'CASHIER'] } },
        { path: 'orders', name: 'orders', component: OrderListView, meta: { roles: ['OWNER', 'MANAGER', 'CASHIER', 'WAITER'] } },
        { path: 'orders/:id', name: 'order-detail', component: OrderDetailView, meta: { roles: ['OWNER', 'MANAGER', 'CASHIER', 'WAITER'] } },
        { path: 'pos/:id', name: 'order-pos', component: OrderPosView, meta: { roles: ['MANAGER', 'CASHIER'] } },
        { path: 'checkout/:id', name: 'checkout', component: CheckoutView, meta: { roles: ['MANAGER', 'CASHIER'] } },
        { path: 'discount-rules', name: 'discount-rules', component: DiscountRulesView, meta: { roles: ['OWNER'] } },
        { path: 'approvals/pending', name: 'approval-pending', component: ApprovalPendingView, meta: { roles: ['OWNER', 'MANAGER'] } },
        { path: 'approvals', name: 'approvals', component: ApprovalListView, meta: { roles: ['OWNER', 'MANAGER', 'CASHIER'] } },
        { path: 'approvals/:id', name: 'approval-detail', component: ApprovalDetailView, meta: { roles: ['OWNER', 'MANAGER', 'CASHIER'] } },
        { path: 'debt-repay', name: 'debt-repay', component: DebtRepayView, meta: { roles: ['MEMBER_OWNER', 'MANAGER', 'CASHIER'] } },
        { path: 'reports', name: 'reports', component: ReportView, meta: { roles: ['OWNER', 'MEMBER_OWNER', 'MANAGER'] } },
        { path: 'logs', name: 'logs', component: LogsView, meta: { roles: ['OWNER', 'MANAGER'] } },
        { path: 'members', name: 'members', component: MembersView, meta: { roles: ['MEMBER_OWNER'] } },
        { path: 'member-levels', name: 'member-levels', component: MemberLevelsView, meta: { roles: ['OWNER', 'MEMBER_OWNER'] } },
        { path: 'stored-ledger', name: 'stored-ledger', component: StoredLedgerView, meta: { roles: ['MEMBER_OWNER'] } },
        { path: 'points', name: 'points', component: PointsView, meta: { roles: ['MEMBER_OWNER'] } }
      ]
    }
  ]
});

router.beforeEach(async (to) => {
  const auth = useAuthStore();
  if (to.meta.public) {
    if (auth.isLoggedIn && to.name === 'login') {
      return auth.landingPath();
    }
    return true;
  }
  if (!auth.isLoggedIn) {
    return { path: '/login', query: { redirect: to.fullPath } };
  }
  try {
    await auth.refreshMe();
  } catch (_err) {
    await auth.logout();
    return { path: '/login' };
  }
  const roles = to.meta.roles;
  if (roles && !roles.includes(auth.role)) {
    return '/home';
  }
  return true;
});

export default router;
