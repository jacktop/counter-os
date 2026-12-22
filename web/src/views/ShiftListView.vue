<template>
  <div>
    <div class="toolbar">
      <h2 style="margin:0">班次与交班单</h2>
      <div>
        <el-button v-if="canWrite" size="small" @click="$router.push('/shifts/open')">开班</el-button>
        <el-button v-if="canWrite" size="small" type="primary" @click="$router.push('/shifts/close')">交班</el-button>
      </div>
    </div>
    <div v-if="auth.role === 'OWNER'" class="toolbar">
      <el-select v-model="storeId" placeholder="选择门店" style="width:220px" @change="load">
        <el-option v-for="store in stores" :key="store.id" :label="store.name" :value="store.id" />
      </el-select>
    </div>
    <div class="card">
      <table class="menu-table">
        <thead>
          <tr>
            <th>班次号</th>
            <th>营业日</th>
            <th>状态</th>
            <th class="num">备用金</th>
            <th class="num">应有现金</th>
            <th class="num">差异</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in items" :key="row.id">
            <td>{{ row.shift_no }}</td>
            <td>{{ row.business_date }}</td>
            <td>{{ row.status }}</td>
            <td class="num">¥{{ Number(row.opening_cash).toFixed(2) }}</td>
            <td class="num">{{ row.expected_cash == null ? '—' : `¥${Number(row.expected_cash).toFixed(2)}` }}</td>
            <td class="num">{{ row.cash_diff == null ? '—' : `¥${Number(row.cash_diff).toFixed(2)}` }}</td>
            <td><el-button size="small" @click="$router.push(`/shifts/${row.id}`)">详情</el-button></td>
          </tr>
        </tbody>
      </table>
      <p v-if="!items.length" class="tip">暂无班次记录</p>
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
const canWrite = computed(() => auth.role === 'MANAGER' || auth.role === 'CASHIER');

async function load() {
  const params = new URLSearchParams({ page: '1', pageSize: '50' });
  if (auth.role === 'OWNER' && storeId.value) params.set('store_id', String(storeId.value));
  const res = await api(`/api/v1/shifts?${params.toString()}`);
  items.value = res.data.items;
}

onMounted(async () => {
  try {
    if (auth.role === 'OWNER') {
      const res = await api('/api/v1/stores?page=1&pageSize=200');
      stores.value = res.data.items;
      if (stores.value[0]) storeId.value = stores.value[0].id;
    }
    await load();
  } catch (err) {
    ElMessage.error(err.message);
  }
});
</script>
