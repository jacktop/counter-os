<template>
  <div class="card">
    <h2 style="margin-top:0">交班</h2>
    <div v-if="!current" class="tip">本店当前没有进行中的班次，请先开班。</div>
    <template v-else>
      <p>班次 {{ current.shift_no }} · 营业日 {{ current.business_date }}</p>
      <p>备用金 ¥{{ Number(current.opening_cash).toFixed(2) }}</p>
      <el-form label-position="top" style="max-width:360px">
        <el-form-item label="实盘现金（元）">
          <el-input v-model="closingCash" />
        </el-form-item>
        <el-form-item label="现金差异说明">
          <el-input v-model="diffReason" maxlength="200" placeholder="实盘与应有不一致时必填，1-200 位" />
        </el-form-item>
        <el-button type="primary" @click="submit">确认交班</el-button>
      </el-form>
    </template>
  </div>
</template>

<script setup>
import { onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { api } from '../api/http';

const router = useRouter();
const current = ref(null);
const closingCash = ref('');
const diffReason = ref('');

async function load() {
  const res = await api('/api/v1/shifts?status=OPEN&page=1&pageSize=1');
  current.value = res.data.items[0] || null;
}

async function submit() {
  try {
    const res = await api(`/api/v1/shifts/${current.value.id}/close`, {
      method: 'POST',
      body: {
        closing_cash: Number(closingCash.value),
        diff_reason: diffReason.value
      }
    });
    ElMessage.success('交班成功');
    router.push(`/shifts/${res.data.id}`);
  } catch (err) {
    ElMessage.error(err.message);
  }
}

onMounted(() => {
  load().catch((err) => ElMessage.error(err.message));
});
</script>
