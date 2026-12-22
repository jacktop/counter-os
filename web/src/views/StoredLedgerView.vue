<template>
  <div>
    <div class="toolbar">
      <h2 style="margin:0">储值流水</h2>
    </div>
    <div class="card" style="margin-bottom:12px;display:flex;gap:8px;align-items:center">
      <el-input v-model="memberIdInput" placeholder="会员 ID" style="width:140px" />
      <el-button type="primary" @click="load">查询</el-button>
    </div>

    <div v-if="balance" class="card" style="margin-bottom:12px">
      <h2>当前余额</h2>
      <p>会员 {{ balance.member_id }} · {{ balance.balance_fen }} 分</p>
    </div>

    <el-table :data="items" stripe>
      <el-table-column prop="id" label="流水号" width="90" />
      <el-table-column prop="direction" label="方向" width="80" />
      <el-table-column prop="ref_type" label="类型" width="110" />
      <el-table-column prop="amount_fen" label="金额(分)" width="110" />
      <el-table-column prop="balance_after_fen" label="变动后(分)" width="120" />
      <el-table-column prop="operator_id" label="操作人" width="90" />
      <el-table-column prop="created_at" label="时间" min-width="180" />
      <el-table-column prop="remark" label="备注" min-width="140" />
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
import { useRoute } from 'vue-router';
import { ElMessage } from 'element-plus';
import { api } from '../api/http';

const route = useRoute();
const memberIdInput = ref(route.query.member_id ? String(route.query.member_id) : '');
const balance = ref(null);
const items = ref([]);
const total = ref(0);
const page = ref(1);
const pageSize = 20;

async function load() {
  const memberId = Number(memberIdInput.value);
  if (!Number.isInteger(memberId) || memberId <= 0) {
    ElMessage.error('请输入会员 ID');
    return;
  }
  try {
    const bal = await api(`/api/v1/members/${memberId}/stored-balance`);
    balance.value = bal.data;
    const ledger = await api(`/api/v1/members/${memberId}/stored-ledger?page=${page.value}&pageSize=${pageSize}`);
    items.value = ledger.data.items;
    total.value = ledger.data.total;
  } catch (err) {
    ElMessage.error(err.message);
  }
}

function onPage(p) {
  page.value = p;
  load();
}

onMounted(() => {
  if (memberIdInput.value) load();
});
</script>
