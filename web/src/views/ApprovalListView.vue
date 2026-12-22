<template>
  <div>
    <div class="toolbar">
      <h2 style="margin:0">审批记录</h2>
      <el-button v-if="canPending" size="small" @click="$router.push('/approvals/pending')">待办</el-button>
    </div>
    <el-table :data="items" stripe @row-click="openDetail">
      <el-table-column prop="approval_no" label="审批单号" width="170" />
      <el-table-column prop="type" label="类型" width="140" />
      <el-table-column prop="target_id" label="目标订单" width="100" />
      <el-table-column prop="requested_by_name" label="申请人" width="120" />
      <el-table-column prop="requested_at" label="申请时间" min-width="170" />
      <el-table-column prop="status" label="状态" width="110" />
      <el-table-column prop="reviewed_by_name" label="审批人" width="120" />
      <el-table-column prop="reviewed_at" label="审批时间" min-width="170" />
      <el-table-column prop="review_comment" label="审批意见" min-width="140" />
    </el-table>
    <div style="margin-top:12px;display:flex;justify-content:flex-end">
      <el-pagination
        background
        layout="total, prev, pager, next"
        :total="total"
        :page-size="pageSize"
        :current-page="page"
        @current-change="onPage"
      />
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { api } from '../api/http';
import { useAuthStore } from '../stores/auth';

const auth = useAuthStore();
const router = useRouter();
const items = ref([]);
const total = ref(0);
const page = ref(1);
const pageSize = 20;
const canPending = computed(() => ['OWNER', 'MANAGER'].includes(auth.role));

async function load() {
  const res = await api(`/api/v1/approvals?page=${page.value}&pageSize=${pageSize}`);
  items.value = res.data.items || [];
  total.value = res.data.total || 0;
}

function onPage(next) {
  page.value = next;
  load().catch((err) => ElMessage.error(err.message));
}

function openDetail(row) {
  router.push(`/approvals/${row.id}`);
}

onMounted(() => {
  load().catch((err) => ElMessage.error(err.message));
});
</script>
