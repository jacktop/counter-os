<template>
  <div>
    <div class="toolbar">
      <h2 style="margin:0">交班单</h2>
      <el-button size="small" @click="$router.push('/shifts')">返回列表</el-button>
    </div>
    <div v-if="shift" class="card" style="margin-bottom:16px">
      <p>班次号 {{ shift.shift_no }} · 状态 {{ shift.status }} · 营业日 {{ shift.business_date }}</p>
      <p>备用金 ¥{{ money(shift.opening_cash) }} · 实盘 ¥{{ money(shift.closing_cash) }}</p>
      <p>应有现金 ¥{{ money(shift.expected_cash) }} · 差异 ¥{{ money(shift.cash_diff) }}</p>
      <p v-if="shift.diff_reason">差异说明：{{ shift.diff_reason }}</p>
    </div>
    <div v-if="shift?.payment_summary" class="card">
      <h3 style="margin-top:0">各支付方式明细汇总</h3>
      <table class="menu-table">
        <thead>
          <tr><th>方式</th><th class="num">实收</th><th class="num">退款</th><th class="num">净额</th></tr>
        </thead>
        <tbody>
          <tr v-for="method in methods" :key="method">
            <td>{{ method }}</td>
            <td class="num">¥{{ money(shift.payment_summary[method].received) }}</td>
            <td class="num">¥{{ money(shift.payment_summary[method].refund) }}</td>
            <td class="num">¥{{ money(shift.payment_summary[method].net) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<script setup>
import { onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { ElMessage } from 'element-plus';
import { api } from '../api/http';

const route = useRoute();
const shift = ref(null);
const methods = ['CASH', 'WECHAT', 'ALIPAY', 'STORED', 'DEBT'];

function money(value) {
  if (value == null) return '—';
  return Number(value).toFixed(2);
}

onMounted(async () => {
  try {
    const res = await api(`/api/v1/shifts/${route.params.id}`);
    shift.value = res.data;
  } catch (err) {
    ElMessage.error(err.message);
  }
});
</script>
