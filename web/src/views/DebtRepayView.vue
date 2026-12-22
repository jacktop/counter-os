<template>
  <div>
    <div class="toolbar">
      <h2 style="margin:0">挂账还款</h2>
    </div>
    <div class="card" style="max-width:480px">
      <el-form label-position="top">
        <el-form-item label="会员手机号">
          <el-input v-model="phone" maxlength="11" />
        </el-form-item>
        <el-form-item>
          <el-button @click="lookup">查找会员</el-button>
        </el-form-item>
        <p v-if="member">会员 {{ member.member_code }} · {{ member.name || '未填姓名' }}</p>
        <p v-if="member && showBalance" class="tip">当前挂账 ¥{{ Number(debtYuan).toFixed(2) }}</p>
        <p v-else-if="member" class="tip">还款页不展示挂账余额，请按还款金额登记。</p>
        <el-form-item label="还款金额（元）">
          <el-input v-model="amount" />
        </el-form-item>
        <el-form-item label="还款方式">
          <el-select v-model="method" style="width:100%">
            <el-option label="现金" value="CASH" />
            <el-option label="微信" value="WECHAT" />
            <el-option label="支付宝" value="ALIPAY" />
            <el-option label="储值" value="STORED" />
          </el-select>
        </el-form-item>
        <el-button type="primary" :disabled="!member" @click="submit">确认还款</el-button>
      </el-form>
    </div>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api/http';
import { useAuthStore } from '../stores/auth';

const auth = useAuthStore();
const phone = ref('');
const amount = ref('');
const method = ref('CASH');
const member = ref(null);
const debtYuan = ref(0);
const showBalance = computed(() => auth.role === 'MEMBER_OWNER');

async function lookup() {
  try {
    const res = await api(`/api/v1/members/lookup?phone=${encodeURIComponent(phone.value)}`);
    const found = res.data.member;
    if (!found || !found.id) {
      ElMessage.error('未找到会员');
      return;
    }
    member.value = found;
    if (showBalance.value) {
      const bal = await api(`/api/v1/members/${found.id}/debt-balance`);
      debtYuan.value = Number(bal.data.balance_fen || 0) / 100;
    }
  } catch (err) {
    ElMessage.error(err.message);
  }
}

async function submit() {
  try {
    await api(`/api/v1/members/${member.value.id}/debt/repay`, {
      method: 'POST',
      body: { amount: Number(amount.value), method: method.value }
    });
    ElMessage.success('还款成功');
    amount.value = '';
    if (showBalance.value) await lookup();
  } catch (err) {
    ElMessage.error(err.message);
  }
}
</script>
