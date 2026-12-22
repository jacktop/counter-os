<template>
  <div>
    <div class="toolbar">
      <h2 style="margin:0">满减规则</h2>
      <el-button type="primary" @click="openCreate">新建规则</el-button>
    </div>
    <el-table :data="items" stripe>
      <el-table-column prop="name" label="名称" />
      <el-table-column label="门槛（元）" width="120">
        <template #default="{ row }">{{ Number(row.threshold).toFixed(2) }}</template>
      </el-table-column>
      <el-table-column label="减免（元）" width="120">
        <template #default="{ row }">{{ Number(row.reduce).toFixed(2) }}</template>
      </el-table-column>
      <el-table-column prop="status" label="状态" width="110" />
      <el-table-column label="操作" width="120">
        <template #default="{ row }">
          <el-button v-if="row.status === 'ACTIVE'" size="small" @click="archive(row)">归档</el-button>
        </template>
      </el-table-column>
    </el-table>

    <el-dialog v-model="visible" title="新建满减规则" width="420px">
      <el-form label-position="top">
        <el-form-item label="名称"><el-input v-model="form.name" maxlength="50" /></el-form-item>
        <el-form-item label="门槛（元）"><el-input v-model="form.threshold" /></el-form-item>
        <el-form-item label="减免（元）"><el-input v-model="form.reduce" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="visible = false">取消</el-button>
        <el-button type="primary" @click="submit">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api/http';

const items = ref([]);
const visible = ref(false);
const form = reactive({ name: '', threshold: '', reduce: '' });

async function load() {
  const res = await api('/api/v1/discount-rules');
  items.value = res.data.items || [];
}

function openCreate() {
  Object.assign(form, { name: '', threshold: '', reduce: '' });
  visible.value = true;
}

async function submit() {
  try {
    await api('/api/v1/discount-rules', {
      method: 'POST',
      body: { name: form.name, threshold: Number(form.threshold), reduce: Number(form.reduce) }
    });
    visible.value = false;
    ElMessage.success('规则已创建');
    await load();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

async function archive(row) {
  try {
    await api(`/api/v1/discount-rules/${row.id}/archive`, { method: 'POST', body: {} });
    await load();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

onMounted(() => {
  load().catch((err) => ElMessage.error(err.message));
});
</script>
