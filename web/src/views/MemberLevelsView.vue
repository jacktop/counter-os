<template>
  <div>
    <div class="toolbar">
      <h2 style="margin:0">会员等级</h2>
    </div>
    <el-table :data="items" stripe>
      <el-table-column prop="name" label="名称" />
      <el-table-column prop="discount_rate_bp" label="折扣率(bp)" width="140" />
      <el-table-column label="含义" width="140">
        <template #default="{ row }">{{ Number(row.discount_rate_bp) === 10000 ? '无优惠' : `${Number(row.discount_rate_bp) / 100} 折` }}</template>
      </el-table-column>
      <el-table-column prop="status" label="状态" width="120" />
    </el-table>
  </div>
</template>

<script setup>
import { onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api/http';

const items = ref([]);

onMounted(async () => {
  try {
    const res = await api('/api/v1/member-levels');
    items.value = res.data.items || [];
  } catch (err) {
    ElMessage.error(err.message);
  }
});
</script>
