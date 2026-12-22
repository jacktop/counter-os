<template>
  <div class="report-page">
    <div class="toolbar">
      <h2 style="margin:0">营业报表</h2>
    </div>
    <div class="report-tabs">
      <button type="button" :class="{ on: tab === 'daily' }" @click="switchTab('daily')">门店报表</button>
      <button v-if="canSummary" type="button" :class="{ on: tab === 'stores' }" @click="switchTab('stores')">多门店汇总</button>
      <button type="button" :class="{ on: tab === 'settle' }" @click="switchTab('settle')">日结单</button>
    </div>

    <div class="card report-filters">
      <label>开始营业日 <input v-model="dateFrom" type="date" /></label>
      <label>结束营业日 <input v-model="dateTo" type="date" /></label>
      <label v-if="tab !== 'stores'">
        门店
        <select v-model="storeId">
          <option v-for="item in stores" :key="item.id" :value="item.id">{{ item.name }}</option>
        </select>
      </label>
      <el-button type="primary" size="small" @click="load">查询</el-button>
    </div>

    <div v-if="tab === 'daily' && daily" class="card">
      <h2>{{ daily.store_name }} · {{ daily.date_from }} 至 {{ daily.date_to }}</h2>
      <p class="tip">实时聚合，不依赖日结单。营业日按门店切分时刻划分。</p>
      <div class="report-kpis">
        <div class="report-kpi main"><div class="l">营业额</div><div class="v">¥{{ money(daily.receivable) }}</div></div>
        <div class="report-kpi"><div class="l">订单数</div><div class="v">{{ daily.order_count }}</div></div>
        <div class="report-kpi"><div class="l">客单价</div><div class="v">¥{{ money(daily.avg_ticket) }}</div></div>
        <div class="report-kpi"><div class="l">退单</div><div class="v">{{ daily.void_count }} 笔 / ¥{{ money(daily.refund) }}</div></div>
      </div>
      <h2>支付方式构成</h2>
      <div class="report-table-wrap">
        <table class="menu-table report-table">
          <thead><tr><th>支付方式</th><th class="num">金额</th><th class="num">占比</th></tr></thead>
          <tbody>
            <tr v-for="row in daily.payments" :key="row.method">
              <td>{{ methodLabel(row.method) }}</td>
              <td class="num">¥{{ money(row.amount) }}</td>
              <td class="num">{{ Number(row.ratio || 0).toFixed(2) }}%</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div v-if="tab === 'stores' && summary" class="card">
      <h2>多门店汇总 · 按营业额降序</h2>
      <div class="report-table-wrap report-summary-wide">
        <table class="menu-table report-table">
          <thead>
            <tr>
              <th>门店</th><th class="num">订单数</th><th class="num">营业额</th><th class="num">客单价</th>
              <th class="num">现金</th><th class="num">微信</th><th class="num">支付宝</th><th class="num">储值</th><th class="num">挂账</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in summary.items" :key="row.store_id">
              <td>{{ row.store_name }}</td>
              <td class="num">{{ row.order_count }}</td>
              <td class="num">¥{{ money(row.receivable) }}</td>
              <td class="num">¥{{ money(row.avg_ticket) }}</td>
              <td class="num">{{ money(row.cash) }}</td>
              <td class="num">{{ money(row.wechat) }}</td>
              <td class="num">{{ money(row.alipay) }}</td>
              <td class="num">{{ money(row.stored) }}</td>
              <td class="num">{{ money(row.debt) }}</td>
            </tr>
            <tr class="total">
              <td>合计</td>
              <td class="num">{{ summary.total.order_count }}</td>
              <td class="num">¥{{ money(summary.total.receivable) }}</td>
              <td class="num">¥{{ money(summary.total.avg_ticket) }}</td>
              <td class="num">{{ money(fen(summary.total.cash_fen)) }}</td>
              <td class="num">{{ money(fen(summary.total.wechat_fen)) }}</td>
              <td class="num">{{ money(fen(summary.total.alipay_fen)) }}</td>
              <td class="num">{{ money(fen(summary.total.stored_fen)) }}</td>
              <td class="num">{{ money(fen(summary.total.debt_fen)) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="report-summary-mobile">
        <div v-for="row in summary.items" :key="`m-${row.store_id}`" class="settle-card">
          <p>{{ row.store_name }}</p>
          <table class="menu-table report-table">
            <tbody>
              <tr><td>订单数</td><td class="num">{{ row.order_count }}</td></tr>
              <tr><td>营业额</td><td class="num">¥{{ money(row.receivable) }}</td></tr>
              <tr><td>客单价</td><td class="num">¥{{ money(row.avg_ticket) }}</td></tr>
              <tr><td>现金 / 微信 / 支付宝</td><td class="num">¥{{ money(row.cash) }} / ¥{{ money(row.wechat) }} / ¥{{ money(row.alipay) }}</td></tr>
              <tr><td>储值 / 挂账</td><td class="num">¥{{ money(row.stored) }} / ¥{{ money(row.debt) }}</td></tr>
            </tbody>
          </table>
        </div>
        <div class="settle-card">
          <p>合计</p>
          <table class="menu-table report-table">
            <tbody>
              <tr><td>订单数</td><td class="num">{{ summary.total.order_count }}</td></tr>
              <tr><td>营业额</td><td class="num">¥{{ money(summary.total.receivable) }}</td></tr>
              <tr><td>客单价</td><td class="num">¥{{ money(summary.total.avg_ticket) }}</td></tr>
              <tr><td>现金 / 微信 / 支付宝</td><td class="num">¥{{ money(fen(summary.total.cash_fen)) }} / ¥{{ money(fen(summary.total.wechat_fen)) }} / ¥{{ money(fen(summary.total.alipay_fen)) }}</td></tr>
              <tr><td>储值 / 挂账</td><td class="num">¥{{ money(fen(summary.total.stored_fen)) }} / ¥{{ money(fen(summary.total.debt_fen)) }}</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <div v-if="tab === 'settle'" class="card">
      <h2>日结单</h2>
      <div v-for="row in settlements" :key="row.id" class="settle-card">
        <p>
          {{ row.business_date }} · 门店 {{ row.store_id }}
          <span class="pill" :class="`st-${row.status}`">{{ row.status }}</span>
        </p>
        <div class="report-table-wrap">
          <table class="menu-table report-table">
            <tbody>
              <tr><td>订单数 / 退单数</td><td class="num">{{ row.order_count }} / {{ row.void_count }}</td></tr>
              <tr><td>原价 / 优惠 / 抹零</td><td class="num">¥{{ money(row.gross) }} / ¥{{ money(row.discount) }} / ¥{{ money(row.rounding) }}</td></tr>
              <tr><td>应收合计</td><td class="num">¥{{ money(row.receivable) }}</td></tr>
              <tr><td>现金 / 微信 / 支付宝</td><td class="num">¥{{ money(row.cash) }} / ¥{{ money(row.wechat) }} / ¥{{ money(row.alipay) }}</td></tr>
              <tr><td>储值抵扣 / 挂账</td><td class="num">¥{{ money(row.stored) }} / ¥{{ money(row.debt) }}</td></tr>
              <tr><td>退单冲正</td><td class="num">¥{{ money(row.refund) }}</td></tr>
            </tbody>
          </table>
        </div>
        <div v-if="canConfirm && row.status === 'AUTO'" class="settle-actions">
          <el-input v-model="notes[row.id]" maxlength="200" placeholder="有差异时必填处理说明" />
          <el-button type="primary" size="small" @click="confirm(row)">确认日结单</el-button>
        </div>
        <p v-if="row.adjust_note" class="tip">差异说明：{{ row.adjust_note }}</p>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api/http';
import { useAuthStore } from '../stores/auth';

const auth = useAuthStore();
const tab = ref('daily');
const dateFrom = ref('');
const dateTo = ref('');
const storeId = ref(null);
const stores = ref([]);
const daily = ref(null);
const summary = ref(null);
const settlements = ref([]);
const notes = reactive({});
const canSummary = computed(() => ['OWNER', 'MEMBER_OWNER'].includes(auth.role));
const canConfirm = computed(() => ['OWNER', 'MANAGER'].includes(auth.role));

function money(value) {
  return Number(value || 0).toFixed(2);
}
function fen(value) {
  return Number(value || 0) / 100;
}
function methodLabel(method) {
  return ({ CASH: '现金', WECHAT: '微信', ALIPAY: '支付宝', STORED: '储值抵扣', DEBT: '挂账' }[method] || method);
}
function today() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
}

async function loadStores() {
  if (auth.role === 'MANAGER') {
    stores.value = [{ id: auth.user.store_id, name: '本门店' }];
    storeId.value = auth.user.store_id;
    return;
  }
  if (auth.role === 'OWNER') {
    const res = await api('/api/v1/stores?page=1&pageSize=200');
    stores.value = res.data.items || [];
  } else {
    const res = await api(`/api/v1/reports/stores?date_from=${dateFrom.value}&date_to=${dateTo.value}`);
    stores.value = (res.data.items || []).map((row) => ({ id: row.store_id, name: row.store_name }));
  }
  if (!storeId.value && stores.value[0]) storeId.value = stores.value[0].id;
}

async function switchTab(next) {
  tab.value = next;
  await load();
}

async function load() {
  try {
    if (tab.value === 'daily') {
      const res = await api(`/api/v1/reports/daily?store_id=${storeId.value}&date_from=${dateFrom.value}&date_to=${dateTo.value}`);
      daily.value = res.data;
    } else if (tab.value === 'stores') {
      const res = await api(`/api/v1/reports/stores?date_from=${dateFrom.value}&date_to=${dateTo.value}`);
      summary.value = res.data;
    } else {
      const qs = storeId.value ? `store_id=${storeId.value}&` : '';
      const res = await api(`/api/v1/settlements?${qs}page=1&pageSize=50`);
      settlements.value = res.data.items || [];
    }
  } catch (err) {
    ElMessage.error(err.message);
  }
}

async function confirm(row) {
  try {
    await api(`/api/v1/settlements/${row.id}/confirm`, {
      method: 'POST',
      body: { adjust_note: notes[row.id] || '' }
    });
    ElMessage.success('日结单已确认');
    await load();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

onMounted(async () => {
  dateFrom.value = today();
  dateTo.value = today();
  try {
    await loadStores();
    await load();
  } catch (err) {
    ElMessage.error(err.message);
  }
});
</script>
