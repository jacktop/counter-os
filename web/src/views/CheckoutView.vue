<template>
  <div>
    <div class="board-head">
      <div>
        <h2 style="margin:0">结账 · {{ order.table_no || '' }} 桌 · {{ order.order_no || '' }}</h2>
        <div class="board-meta">
          <span class="role-badge" :class="`role-${auth.role}`">{{ auth.role }}</span>
          {{ auth.user?.display_name }}
        </div>
      </div>
      <el-button size="small" @click="$router.push(`/pos/${order.id}`)">返回点餐</el-button>
    </div>
    <ScannerInput @scan="onScan" />
    <p class="tip">扫码枪输入会识别会员码，不会被误当作金额录入。</p>

    <div class="pos-split">
      <div>
        <div class="card">
          <h2>订单明细</h2>
          <div v-for="line in order.lines || []" :key="line.id" class="pos-line" :class="{ ret: line.status === 'RETURNED' }">
            <div>
              <div class="n">{{ line.item_name_snapshot }} × {{ line.quantity }}</div>
            </div>
            <div class="a">¥{{ money(line.line_amount) }}</div>
          </div>
        </div>

        <div class="card" style="margin-top:12px">
          <h2>折扣择优</h2>
          <p>原价 ¥{{ money(order.gross) }}</p>
          <p>优惠 {{ order.discount_type }} −¥{{ money(order.discount) }}</p>
          <p>抹零 −¥{{ money(order.rounding) }}</p>
          <p><b>应收 ¥{{ money(order.receivable) }}</b></p>
          <el-button :disabled="offline" @click="doRounding">抹零到元</el-button>
        </div>
      </div>

      <div>
        <div class="card">
          <h2>支付方式</h2>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <el-button :disabled="offline || owed <= 0" @click="openPay('CASH')">现金</el-button>
            <el-button :disabled="offline || owed <= 0" @click="openPay('WECHAT')">微信</el-button>
            <el-button :disabled="offline || owed <= 0" @click="openPay('ALIPAY')">支付宝</el-button>
            <el-button :disabled="offline || owed <= 0" @click="openPay('STORED')">储值</el-button>
            <el-button :disabled="offline || owed <= 0" @click="openDebt">挂账申请</el-button>
          </div>
          <p style="margin-top:12px">已收 ¥{{ money(order.paid) }}</p>
          <p>尚欠 ¥{{ money(owed) }}</p>
          <el-button type="primary" style="width:100%;margin-top:8px" :disabled="owed > 0 || offline || !hasLines" @click="settle">结账</el-button>
        </div>

        <div class="card" style="margin-top:12px">
          <h2>支付记录</h2>
          <div v-for="pay in payments" :key="pay.id" class="amt-row">
            <span>{{ pay.method }} · {{ pay.status }}</span>
            <span>¥{{ money(pay.amount) }}</span>
          </div>
        </div>
      </div>
    </div>

    <el-dialog v-model="debtVisible" title="挂账申请" width="420px">
      <el-form label-position="top">
        <el-form-item label="挂账金额（元）">
          <el-input v-model="debtForm.amount" />
        </el-form-item>
        <el-form-item label="申请原因">
          <el-input v-model="debtForm.reason" maxlength="200" />
        </el-form-item>
        <p class="tip">提交后订单保持未结，待店长审批。审批页不会显示会员累计挂账余额。</p>
      </el-form>
      <template #footer>
        <el-button @click="debtVisible = false">取消</el-button>
        <el-button type="primary" :disabled="offline" @click="submitDebt">提交申请</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="payVisible" :title="payTitle" width="420px">
      <el-form label-position="top">
        <el-form-item label="本笔金额（元）">
          <el-input v-model="payForm.amount" />
        </el-form-item>
        <el-form-item v-if="payForm.method === 'CASH'" label="实收现金（元）">
          <el-input v-model="payForm.tendered" />
        </el-form-item>
        <el-form-item v-if="payForm.method === 'WECHAT' || payForm.method === 'ALIPAY'" label="商户单号（可空）">
          <el-input v-model="payForm.channel_ref" maxlength="64" />
        </el-form-item>
        <p v-if="payForm.method === 'CASH'" class="tip">找零由服务端计算，确认后显示在支付记录中。</p>
        <p v-if="payForm.method === 'STORED'" class="tip">储值不足时只提示「储值余额不足」，不显示余额。</p>
      </el-form>
      <template #footer>
        <el-button @click="payVisible = false">取消</el-button>
        <el-button type="primary" :disabled="offline" @click="submitPay">确认收款</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { api } from '../api/http';
import { useAuthStore } from '../stores/auth';
import ScannerInput from '../components/ScannerInput.vue';
import { isMemberBarcode } from '../scanner-detect';
import { printReceiptPayload } from '../receipt-print';
import { useConnectivity } from '../composables/useConnectivity';

const auth = useAuthStore();
const { offline } = useConnectivity();
const route = useRoute();
const router = useRouter();
const order = reactive({ id: null, lines: [] });
const payments = ref([]);
const payVisible = ref(false);
const debtVisible = ref(false);
const payKey = ref('');
const payForm = reactive({ method: 'CASH', amount: '', tendered: '', channel_ref: '' });
const debtForm = reactive({ amount: '', reason: '' });

const owed = computed(() => Math.max(0, Number(order.receivable || 0) - Number(order.paid || 0)));
const hasLines = computed(() => (order.lines || []).length > 0);
const payTitle = computed(() => ({ CASH: '现金支付', WECHAT: '微信记账', ALIPAY: '支付宝记账', STORED: '储值支付' }[payForm.method]));

function money(value) {
  return Number(value || 0).toFixed(2);
}

function newKey() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return `k-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function load() {
  await api(`/api/v1/orders/${route.params.id}/apply-discount`, { method: 'POST', body: {} });
  const res = await api(`/api/v1/orders/${route.params.id}`);
  Object.assign(order, res.data);
  const pays = await api(`/api/v1/orders/${route.params.id}/payments`);
  payments.value = pays.data.items || [];
}

async function doRounding() {
  try {
    await api(`/api/v1/orders/${order.id}/rounding`, { method: 'POST', body: {} });
    await load();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

function openDebt() {
  if (owed.value <= 0) {
    ElMessage.warning('当前没有待收金额');
    return;
  }
  debtForm.amount = owed.value.toFixed(2);
  debtForm.reason = '';
  debtVisible.value = true;
}

async function submitDebt() {
  try {
    await api('/api/v1/approvals/debt', {
      method: 'POST',
      body: { order_id: order.id, amount: Number(debtForm.amount), reason: debtForm.reason }
    });
    debtVisible.value = false;
    ElMessage.success('挂账申请已提交，等待审批');
  } catch (err) {
    ElMessage.error(err.message);
  }
}

function openPay(method) {
  if (owed.value <= 0) {
    ElMessage.warning('当前没有待收金额');
    return;
  }
  payForm.method = method;
  payForm.amount = owed.value.toFixed(2);
  payForm.tendered = owed.value.toFixed(2);
  payForm.channel_ref = '';
  payKey.value = newKey();
  payVisible.value = true;
}

async function submitPay() {
  try {
    const body = { method: payForm.method, amount: Number(payForm.amount) };
    if (payForm.method === 'CASH') body.tendered = Number(payForm.tendered);
    if (payForm.channel_ref) body.channel_ref = payForm.channel_ref;
    const res = await api(`/api/v1/orders/${order.id}/payments`, {
      method: 'POST',
      headers: { 'Idempotency-Key': payKey.value },
      body
    });
    payVisible.value = false;
    if (res.data.change != null) ElMessage.success(`收款成功，找零 ¥${money(res.data.change)}`);
    else ElMessage.success('收款成功');
    if (res.data.warning_code === 50006) {
      ElMessage.warning(res.data.warning || '钱箱未能弹开，请手动开启');
    }
    await load();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

async function settle() {
  try {
    const settled = await api(`/api/v1/orders/${order.id}/settle`, {
      method: 'POST',
      headers: { 'Idempotency-Key': newKey() },
      body: {}
    });
    ElMessage.success('结账完成');
    if (settled.data.print_job_id) {
      try {
        const job = await api(`/api/v1/print-jobs/${settled.data.print_job_id}`);
        if (job.data.status === 'FAILED') {
          ElMessage.warning('打印失败，可在订单详情中重打');
        } else if (job.data.payload) {
          printReceiptPayload(job.data.payload);
        }
      } catch (_err) {
        ElMessage.warning('打印失败，可在订单详情中重打');
      }
    }
    router.push('/board');
  } catch (err) {
    ElMessage.error(err.message);
  }
}

async function onScan(code) {
  if (!isMemberBarcode(code)) {
    ElMessage.error('无法识别的条码');
    return;
  }
  const params = /^1\d{10}$/.test(code)
    ? `phone=${encodeURIComponent(code)}`
    : `member_code=${encodeURIComponent(code)}`;
  try {
    const res = await api(`/api/v1/members/lookup?${params}`);
    await api(`/api/v1/orders/${order.id}/bind-member`, {
      method: 'POST',
      body: { member_id: res.data.member.id }
    });
    ElMessage.success(`已识别会员 ${res.data.member.member_code}`);
    await load();
  } catch (err) {
    ElMessage.error(err.code === 40001 ? '无法识别的条码' : err.message);
  }
}

onMounted(() => {
  load().catch((err) => ElMessage.error(err.message));
});
</script>
