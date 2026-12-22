<template>
  <div>
    <div class="toolbar">
      <h2 style="margin:0">订单详情</h2>
      <div>
        <el-button v-if="canOrder && order.status === 'OPEN'" size="small" @click="$router.push(`/pos/${order.id}`)">继续点餐</el-button>
        <el-button v-if="canOrder && order.status === 'OPEN'" size="small" type="primary" @click="$router.push(`/checkout/${order.id}`)">结账</el-button>
        <el-button
          v-if="canOrder && order.status === 'OPEN' && !(order.lines || []).length"
          size="small"
          @click="cancelEmpty"
        >取消空单并关台</el-button>
        <el-button v-if="canOrder && order.status === 'SETTLED'" size="small" type="primary" @click="reprintReceipt">重打小票</el-button>
        <el-button v-if="canOrder && order.status === 'SETTLED'" size="small" @click="applyOrder('void-order')">申请退单</el-button>
        <el-button v-if="canOrder && order.status === 'SETTLED'" size="small" @click="applyOrder('reopen-order')">申请重开</el-button>
        <el-button size="small" @click="$router.push('/orders')">返回列表</el-button>
      </div>
    </div>
    <div v-if="order.id" class="card" style="margin-bottom:16px">
      <p>订单号 {{ order.order_no }} · 状态 {{ order.status }} · 桌号 {{ order.table_no || '—' }}</p>
      <p v-if="order.status === 'VOIDED'">该订单已作废{{ order.void_reason ? ` · ${order.void_reason}` : '' }}</p>
      <template v-if="showMoney">
        <p>原价 ¥{{ money(order.gross) }} · 优惠 {{ order.discount_type }} ¥{{ money(order.discount) }} · 抹零 ¥{{ money(order.rounding) }}</p>
        <p>应收 ¥{{ money(order.receivable) }} · 已收 ¥{{ money(order.paid) }} · 挂账 ¥{{ money(order.debt) }}</p>
        <div v-if="order.payments && order.payments.length">
          <p>支付记录</p>
          <p v-for="pay in order.payments" :key="pay.id">{{ pay.method }} · ¥{{ money(pay.amount) }} · {{ pay.status }}</p>
        </div>
      </template>
    </div>
    <div class="card">
      <table class="menu-table">
        <thead>
          <tr>
            <th>菜品</th>
            <th>做法 / 忌口</th>
            <th>数量</th>
            <th>退回</th>
            <th>状态</th>
            <th v-if="showMoney" class="num">金额</th>
            <th>出品</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="line in order.lines || []" :key="line.id">
            <td>{{ line.item_name_snapshot }}</td>
            <td>
              <div v-if="line.cooking_note">做法：{{ line.cooking_note }}</div>
              <div v-if="line.avoid_note">忌口：{{ line.avoid_note }}</div>
            </td>
            <td>{{ line.quantity }}</td>
            <td>{{ line.returned_quantity }}{{ line.returned_reason ? ` · ${line.returned_reason}` : '' }}</td>
            <td>{{ line.status }}</td>
            <td v-if="showMoney" class="num">¥{{ money(line.line_amount) }}</td>
            <td>
              {{ line.served ? '已出品' : '未出品' }}
              <el-button
                v-if="line.kitchen_printed && !line.served && line.status === 'ACTIVE'"
                size="small"
                @click="markServed(line)"
              >标记出品</el-button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api } from '../api/http';
import { useAuthStore } from '../stores/auth';
import { printReceiptPayload } from '../receipt-print';

const auth = useAuthStore();
const route = useRoute();
const router = useRouter();
const order = reactive({ id: null, lines: [] });
const showMoney = computed(() => auth.role !== 'WAITER');
const canOrder = computed(() => ['MANAGER', 'CASHIER'].includes(auth.role));

function money(value) {
  if (value == null) return '—';
  return Number(value).toFixed(2);
}

async function load() {
  const res = await api(`/api/v1/orders/${route.params.id}`);
  Object.assign(order, res.data);
}

async function reprintReceipt() {
  try {
    const res = await api(`/api/v1/orders/${order.id}/print-receipt`, { method: 'POST', body: {} });
    if (res.data.payload) printReceiptPayload(res.data.payload);
    ElMessage.success(`小票已重打，第 ${res.data.print_count} 次`);
  } catch (err) {
    ElMessage.error(err.message || '打印失败，可在订单详情中重打');
  }
}

async function applyOrder(kind) {
  try {
    const reason = window.prompt(kind === 'void-order' ? '请填写退单原因' : '请填写重开原因');
    if (!reason) return;
    await api(`/api/v1/approvals/${kind}`, {
      method: 'POST',
      body: { order_id: order.id, reason }
    });
    ElMessage.success('申请已提交');
  } catch (err) {
    ElMessage.error(err.message);
  }
}

async function cancelEmpty() {
  try {
    await ElMessageBox.confirm('确认取消空单并释放桌台？', '取消空单');
    await api(`/api/v1/orders/${order.id}/cancel`, { method: 'POST', body: {} });
    ElMessage.success('空单已取消，桌台已释放');
    router.push('/board');
  } catch (err) {
    if (err === 'cancel' || err === 'close') return;
    ElMessage.error(err.message || '取消失败');
  }
}

async function markServed(line) {
  try {
    await api(`/api/v1/orders/${order.id}/lines/${line.id}/served`, { method: 'POST', body: {} });
    await load();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

onMounted(() => {
  load().catch((err) => ElMessage.error(err.message));
});
</script>
