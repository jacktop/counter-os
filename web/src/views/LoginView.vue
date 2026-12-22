<template>
  <div class="login-page">
    <div class="login-card">
      <h1>CounterOS · 门店收银</h1>
      <div class="sub">请使用门店账号登录</div>

      <el-form @submit.prevent="onSubmit">
        <div class="field" data-f="F-004">
          <label>账号</label>
          <el-input v-model="username" placeholder="4-20 位字母/数字/下划线" />
          <div class="hint">账号创建后不可修改</div>
        </div>
        <div class="field" data-f="F-004">
          <label>密码</label>
          <el-input v-model="password" type="password" placeholder="至少 8 位，含字母与数字" show-password />
        </div>
        <el-button
          type="primary"
          native-type="submit"
          data-f="F-004"
          :loading="loading"
          style="width: 100%; margin-top: 6px"
        >
          登 录
        </el-button>
      </el-form>

      <div class="login-extra">
        <router-link to="/password" data-f="F-005">修改密码</router-link>
      </div>
      <p v-if="error" style="color:#dc2626;text-align:center;margin:12px 0 0">{{ error }}</p>
    </div>
  </div>
</template>

<script setup>
import { ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuthStore } from '../stores/auth';

const username = ref('');
const password = ref('');
const loading = ref(false);
const error = ref('');
const auth = useAuthStore();
const router = useRouter();
const route = useRoute();

async function onSubmit() {
  error.value = '';
  loading.value = true;
  try {
    await auth.login(username.value, password.value);
    const redirect = typeof route.query.redirect === 'string' ? route.query.redirect : auth.landingPath();
    router.push(redirect);
  } catch (err) {
    error.value = err.message;
  } finally {
    loading.value = false;
  }
}
</script>

<style scoped>
.field { margin-bottom: 14px; }
.field label { display: block; font-size: 13px; color: #374151; margin-bottom: 5px; font-weight: 500; }
.hint { font-size: 12px; color: #9ca3af; margin-top: 4px; }
</style>
