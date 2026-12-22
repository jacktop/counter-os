<template>
  <div>
    <div class="toolbar">
      <h2 style="margin:0">审批待办</h2>
      <div class="board-actions">
        <span class="tip">每 10 秒自动刷新</span>
        <el-button size="small" @click="$router.push('/approvals')">全部记录</el-button>
      </div>
    </div>
    <el-table :data="items" stripe @row-click="openDetail">
      <el-table-column prop="approval_no" label="审批单号" width="170" />
      <el-table-column prop="type" label="类型" width="140" />
      <el-table-column prop="target_id" label="目标订单" width="100" />
      <el-table-column prop="requested_by_name" label="申请人" width="120" />
      <el-table-column prop="requested_at" label="申请时间" min-width="180" />
      <el-table-column prop="reason" label="原因" min-width="180" />
      <el-table-column label="本单金额" width="110">
        <template #default="{ row }">{{ row.amount != null ? `¥${Number(row.amount).toFixed(2)}` : '—' }}</template>
      </el-table-column>
    </el-table>
  </div>
</template>

<script setup>
import { onMounted, onUnmounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { api } from '../api/http';

const router = useRouter();
const items = ref([]);
let timer = null;

async function load() {
  const res = await api('/api/v1/approvals/pending?page=1&pageSize=100');
  items.value = res.data.items || [];
}

function openDetail(row) {
  router.push(`/approvals/${row.id}`);
}

onMounted(() => {
  load().catch((err) => ElMessage.error(err.message));
  timer = setInterval(() => {
    load().catch(() => {});
  }, 10000);
});

onUnmounted(() => {
  if (timer) clearInterval(timer);
});
</script>
