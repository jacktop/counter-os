<template>
  <div>
    <div class="toolbar">
      <h2 style="margin:0">审批详情</h2>
      <el-button size="small" @click="$router.push(canPending ? '/approvals/pending' : '/approvals')">返回</el-button>
    </div>
    <div v-if="row.id" class="card">
      <p>单号 {{ row.approval_no }} · {{ row.type }} · {{ row.status }}</p>
      <p>目标订单 {{ row.target_id }} · 申请人 {{ row.requested_by_name || row.requested_by }} · {{ row.requested_at }}</p>
      <p>原因：{{ row.reason }}</p>
      <p v-if="row.amount != null">本单挂账金额 ¥{{ Number(row.amount).toFixed(2) }}</p>
      <p v-if="row.reviewed_by">审批人 {{ row.reviewed_by_name || row.reviewed_by }} · {{ row.reviewed_at }}</p>
      <p v-if="row.review_comment">意见：{{ row.review_comment }}</p>
      <p class="tip">审批页只显示本单金额，不展示会员累计挂账余额。</p>
    </div>
    <div v-if="canReview && row.status === 'PENDING'" class="card" style="margin-top:12px">
      <el-form label-position="top">
        <el-form-item label="审批意见">
          <el-input v-model="comment" maxlength="200" />
        </el-form-item>
        <el-form-item v-if="row.type !== 'DEBT'" label="线下退款凭证说明">
          <el-input v-model="refundNote" maxlength="200" />
        </el-form-item>
      </el-form>
      <el-button type="primary" @click="review('approve')">批准</el-button>
      <el-button @click="review('reject')">驳回</el-button>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { useRoute } from 'vue-router';
import { ElMessage } from 'element-plus';
import { api } from '../api/http';
import { useAuthStore } from '../stores/auth';

const auth = useAuthStore();
const route = useRoute();
const row = reactive({ id: null });
const comment = ref('');
const refundNote = ref('');
const canReview = computed(() => ['OWNER', 'MANAGER'].includes(auth.role));
const canPending = computed(() => ['OWNER', 'MANAGER'].includes(auth.role));

async function load() {
  const res = await api(`/api/v1/approvals/${route.params.id}`);
  Object.assign(row, res.data);
}

async function review(action) {
  try {
    await api(`/api/v1/approvals/${row.id}/${action}`, {
      method: 'POST',
      body: { comment: comment.value, refund_note: refundNote.value }
    });
    ElMessage.success(action === 'approve' ? '已批准' : '已驳回');
    await load();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

onMounted(() => {
  load().catch((err) => ElMessage.error(err.message));
});
</script>
