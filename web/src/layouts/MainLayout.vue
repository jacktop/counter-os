<template>
  <div class="app-shell">
    <div v-if="offline" class="offline">网络已断开，暂时无法收银，请检查网络</div>
    <header class="topbar">
      <div>
        <h1>CounterOS · 门店收银</h1>
        <span class="meta">{{ auth.user?.display_name }} · {{ auth.user?.role }}</span>
      </div>
      <nav class="nav">
        <router-link to="/home">首页</router-link>
        <router-link v-if="auth.role !== 'MEMBER_OWNER'" to="/board">桌台看板</router-link>
        <router-link v-if="auth.role !== 'MEMBER_OWNER'" to="/orders">订单查询</router-link>
        <router-link v-if="auth.role === 'OWNER'" to="/stores">门店管理</router-link>
        <router-link v-if="auth.role === 'OWNER'" to="/menu">菜品管理</router-link>
        <router-link v-if="auth.role === 'OWNER'" to="/discount-rules">满减规则</router-link>
        <router-link v-if="auth.role === 'OWNER' || auth.role === 'MANAGER' || auth.role === 'CASHIER'" to="/store-menu">上架估清</router-link>
        <router-link v-if="auth.role !== 'MEMBER_OWNER'" to="/pos-menu">前厅菜单</router-link>
        <router-link v-if="auth.role === 'OWNER' || auth.role === 'MANAGER' || auth.role === 'CASHIER'" to="/shifts">班次交班</router-link>
        <router-link v-if="auth.role === 'OWNER'" to="/users">账号管理</router-link>
        <router-link v-if="auth.role === 'OWNER' || auth.role === 'MANAGER'" to="/logs">操作日志</router-link>
        <router-link v-if="auth.role === 'OWNER' || auth.role === 'MANAGER'" to="/approvals/pending">审批待办</router-link>
        <router-link v-if="auth.role === 'OWNER' || auth.role === 'MANAGER' || auth.role === 'CASHIER'" to="/approvals">审批记录</router-link>
        <router-link v-if="auth.role === 'MEMBER_OWNER' || auth.role === 'MANAGER' || auth.role === 'CASHIER'" to="/debt-repay">挂账还款</router-link>
        <router-link v-if="auth.role === 'OWNER' || auth.role === 'MEMBER_OWNER' || auth.role === 'MANAGER'" to="/reports">营业报表</router-link>
        <router-link v-if="auth.role === 'MEMBER_OWNER'" to="/members">会员管理</router-link>
        <router-link v-if="auth.role === 'OWNER' || auth.role === 'MEMBER_OWNER'" to="/member-levels">会员等级</router-link>
        <router-link v-if="auth.role === 'MEMBER_OWNER'" to="/stored-ledger">储值流水</router-link>
        <router-link v-if="auth.role === 'MEMBER_OWNER'" to="/points">积分</router-link>
        <router-link to="/password">修改密码</router-link>
        <el-button size="small" @click="onLogout">登出</el-button>
      </nav>
    </header>
    <main class="page">
      <router-view />
    </main>
  </div>
</template>

<script setup>
import { onMounted, onUnmounted, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { api } from '../api/http';
import { useAuthStore } from '../stores/auth';
import {
  useConnectivity,
  startHeartbeatLoop,
  stopHeartbeatLoop,
  setRecoverHandler,
  readStoredTerminalId,
  setTerminalId,
  recheckMenuVersion,
  consumeRecoveredNotice,
  RECOVERED_MESSAGE
} from '../composables/useConnectivity';

const auth = useAuthStore();
const router = useRouter();
const { offline } = useConnectivity();

function canHeartbeat() {
  return ['OWNER', 'MANAGER', 'CASHIER'].includes(auth.role);
}

async function ensureTerminal() {
  const stored = readStoredTerminalId();
  if (stored) return stored;
  if (!canHeartbeat()) return null;
  const storeId = auth.user?.store_id;
  const query = storeId ? `store_id=${storeId}&` : '';
  const res = await api(`/api/v1/terminals?${query}page=1&pageSize=20`);
  const first = (res.data.items || [])[0];
  if (first) {
    setTerminalId(first.id);
    return first.id;
  }
  return null;
}

async function sendHeartbeat() {
  if (canHeartbeat()) {
    const id = readStoredTerminalId();
    if (id) {
      await api(`/api/v1/terminals/${id}/heartbeat`, { method: 'POST', body: {} });
      return;
    }
  }
  await api('/api/v1/health');
}

async function onRecovered() {
  if (consumeRecoveredNotice()) {
    ElMessage.success(RECOVERED_MESSAGE);
  }
  if (!['OWNER', 'MANAGER', 'CASHIER', 'WAITER'].includes(auth.role)) {
    return;
  }
  const storeId = auth.user?.store_id;
  const query = storeId ? `?store_id=${storeId}` : '';
  await recheckMenuVersion(async () => {
    const res = await api(`/api/v1/menu/full${query}`);
    return res.data;
  });
  window.dispatchEvent(new CustomEvent('counteros:menu-recheck'));
}

async function bootConnectivity() {
  if (!auth.isLoggedIn) {
    stopHeartbeatLoop();
    return;
  }
  try {
    await ensureTerminal();
  } catch (_err) {
    // 终端列表失败时仍启动探测循环，由连续失败判定断网
  }
  setRecoverHandler(onRecovered);
  startHeartbeatLoop(sendHeartbeat);
}

async function onLogout() {
  stopHeartbeatLoop();
  await auth.logout();
  router.push('/login');
}

onMounted(() => {
  bootConnectivity();
});

onUnmounted(() => {
  stopHeartbeatLoop();
});

watch(() => auth.role, () => {
  bootConnectivity();
});
</script>
