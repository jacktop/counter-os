<template>
  <div>
    <div class="toolbar">
      <h2 style="margin:0">操作日志</h2>
    </div>
    <el-form inline>
      <el-form-item label="动作">
        <el-input v-model="action" placeholder="如 LOGIN" />
      </el-form-item>
      <el-form-item>
        <el-button type="primary" @click="load">查询</el-button>
      </el-form-item>
    </el-form>
    <el-table :data="items" stripe>
      <el-table-column prop="created_at" label="时间" min-width="180" />
      <el-table-column prop="user_id" label="操作人" width="90" />
      <el-table-column prop="store_id" label="门店" width="80" />
      <el-table-column prop="action" label="动作" width="150" />
      <el-table-column prop="target_type" label="目标类型" width="120" />
      <el-table-column prop="target_id" label="目标标识" width="100" />
      <el-table-column prop="ip" label="来源 IP" width="140" />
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
import { onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api/http';

const items = ref([]);
const total = ref(0);
const page = ref(1);
const pageSize = 20;
const action = ref('');

async function load() {
  const params = new URLSearchParams({
    page: String(page.value),
    pageSize: String(pageSize)
  });
  if (action.value) params.set('action', action.value);
  const res = await api(`/api/v1/operation-logs?${params.toString()}`);
  items.value = res.data.items;
  total.value = res.data.total;
}

function onPage(p) {
  page.value = p;
  load().catch((err) => ElMessage.error(err.message));
}

onMounted(() => {
  load().catch((err) => ElMessage.error(err.message));
});
</script>
