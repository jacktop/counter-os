<template>
  <div class="card">
    <h2 style="margin-top:0">开班</h2>
    <p class="tip">营业日由服务端按本店切分时刻计算，无需也不能手工指定。</p>
    <div v-if="current" class="board-meta" style="margin-bottom:12px">
      当前进行中班次：{{ current.shift_no }} · 营业日 {{ current.business_date }} · 备用金 ¥{{ Number(current.opening_cash).toFixed(2) }}
      <el-button size="small" @click="$router.push('/shifts/close')">去交班</el-button>
    </div>
    <el-form v-else label-position="top" style="max-width:360px">
      <el-form-item label="备用金（元）">
        <el-input v-model="openingCash" placeholder="≥0，最多 2 位小数" />
      </el-form-item>
      <el-button type="primary" @click="submit">确认开班</el-button>
    </el-form>
  </div>
</template>

<script setup>
import { onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api/http';

const openingCash = ref('200');
const current = ref(null);

async function load() {
  const res = await api('/api/v1/shifts?status=OPEN&page=1&pageSize=1');
  current.value = res.data.items[0] || null;
}

async function submit() {
  try {
    await api('/api/v1/shifts/open', {
      method: 'POST',
      body: { opening_cash: Number(openingCash.value) }
    });
    ElMessage.success('开班成功');
    await load();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

onMounted(() => {
  load().catch((err) => ElMessage.error(err.message));
});
</script>
