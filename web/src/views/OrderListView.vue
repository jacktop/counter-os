<template>
  <div>
    <div class="toolbar">
      <h2 style="margin:0">订单查询</h2>
    </div>
    <div class="toolbar">
      <el-select v-if="auth.role === 'OWNER'" v-model="storeId" placeholder="全部门店" clearable style="width:200px" @change="load">
        <el-option v-for="store in stores" :key="store.id" :label="store.name" :value="store.id" />
      </el-select>
      <el-select v-model="status" placeholder="全部状态" clearable style="width:160px" @change="load">
        <el-option label="OPEN" value="OPEN" />
        <el-option label="SETTLED" value="SETTLED" />
        <el-option label="VOIDED" value="VOIDED" />
      </el-select>
      <el-input v-model="orderNo" placeholder="订单号" style="width:200px" @keyup.enter="load" />
      <el-button size="small" @click="load">查询</el-button>
    </div>
    <div class="card">
      <table class="menu-table">
        <thead>
          <tr>
            <th>订单号</th>
            <th>桌号</th>
            <th>状态</th>
            <th v-if="showMoney" class="num">原价</th>
            <th>时间</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in items" :key="row.id">
            <td>{{ row.order_no }}</td>
            <td>{{ row.table_no || '—' }}</td>
            <td>{{ row.status }}</td>
            <td v-if="showMoney" class="num">¥{{ Number(row.gross).toFixed(2) }}</td>
            <td>{{ row.created_at }}</td>
            <td><el-button size="small" @click="$router.push(`/orders/${row.id}`)">详情</el-button></td>
          </tr>
        </tbody>
      </table>
      <p class="tip">共 {{ total }} 条</p>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api/http';
import { useAuthStore } from '../stores/auth';

const auth = useAuthStore();
const items = ref([]);
const stores = ref([]);
const storeId = ref(null);
const status = ref('');
const orderNo = ref('');
const total = ref(0);
const showMoney = computed(() => auth.role !== 'WAITER');

async function load() {
  const params = new URLSearchParams({ page: '1', pageSize: '50' });
  if (auth.role === 'OWNER' && storeId.value) params.set('store_id', String(storeId.value));
  if (status.value) params.set('status', status.value);
  if (orderNo.value) params.set('order_no', orderNo.value);
  const res = await api(`/api/v1/orders?${params.toString()}`);
  items.value = res.data.items;
  total.value = res.data.total;
}

onMounted(async () => {
  try {
    if (auth.role === 'OWNER') {
      const res = await api('/api/v1/stores?page=1&pageSize=200');
      stores.value = res.data.items;
    }
    await load();
  } catch (err) {
    ElMessage.error(err.message);
  }
});
</script>
