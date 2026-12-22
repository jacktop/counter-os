<template>
  <div>
    <div class="toolbar">
      <h2 style="margin:0">积分查询与调整</h2>
    </div>
    <div class="card" style="margin-bottom:12px;display:flex;gap:8px;align-items:center">
      <el-input v-model="memberIdInput" placeholder="会员 ID" style="width:140px" />
      <el-button type="primary" @click="load">查询</el-button>
      <el-button @click="adjustVisible = true">人工调整</el-button>
    </div>

    <div v-if="loaded" class="card" style="margin-bottom:12px">
      <h2>当前积分</h2>
      <p>会员 {{ memberIdInput }} · {{ balance }} 分</p>
    </div>

    <el-table :data="items" stripe>
      <el-table-column prop="id" label="流水号" width="90" />
      <el-table-column prop="direction" label="方向" width="80" />
      <el-table-column prop="ref_type" label="类型" width="120" />
      <el-table-column prop="points" label="积分" width="90" />
      <el-table-column prop="balance_after" label="变动后" width="100" />
      <el-table-column prop="operator_id" label="操作人" width="90" />
      <el-table-column prop="remark" label="原因" min-width="160" />
      <el-table-column prop="created_at" label="时间" min-width="180" />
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

    <el-dialog v-model="adjustVisible" title="人工调整积分" width="420px">
      <el-form label-position="top">
        <el-form-item label="方向">
          <el-select v-model="form.direction" style="width:100%">
            <el-option label="增加" value="IN" />
            <el-option label="扣减" value="OUT" />
          </el-select>
        </el-form-item>
        <el-form-item label="积分数"><el-input-number v-model="form.points" :min="1" /></el-form-item>
        <el-form-item label="调整原因"><el-input v-model="form.remark" maxlength="200" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="adjustVisible = false">取消</el-button>
        <el-button type="primary" @click="submitAdjust">确认调整</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { onMounted, reactive, ref } from 'vue';
import { useRoute } from 'vue-router';
import { ElMessage } from 'element-plus';
import { api } from '../api/http';

const route = useRoute();
const memberIdInput = ref(route.query.member_id ? String(route.query.member_id) : '');
const loaded = ref(false);
const balance = ref(0);
const items = ref([]);
const total = ref(0);
const page = ref(1);
const pageSize = 20;
const adjustVisible = ref(false);
const form = reactive({ direction: 'IN', points: 1, remark: '' });

async function load() {
  const memberId = Number(memberIdInput.value);
  if (!Number.isInteger(memberId) || memberId <= 0) {
    ElMessage.error('请输入会员 ID');
    return;
  }
  try {
    const res = await api(`/api/v1/members/${memberId}/points?page=${page.value}&pageSize=${pageSize}`);
    balance.value = res.data.balance;
    items.value = res.data.items;
    total.value = res.data.total;
    loaded.value = true;
  } catch (err) {
    ElMessage.error(err.message);
  }
}

function onPage(p) {
  page.value = p;
  load();
}

async function submitAdjust() {
  const memberId = Number(memberIdInput.value);
  try {
    await api(`/api/v1/members/${memberId}/points/adjust`, {
      method: 'POST',
      body: { direction: form.direction, points: Number(form.points), remark: form.remark }
    });
    adjustVisible.value = false;
    ElMessage.success('积分已调整');
    await load();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

onMounted(() => {
  if (memberIdInput.value) load();
});
</script>
