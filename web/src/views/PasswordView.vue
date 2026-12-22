<template>
  <div :class="auth.isLoggedIn ? '' : 'login-page'">
    <div :class="auth.isLoggedIn ? '' : 'login-card'">
      <h2 v-if="auth.isLoggedIn">修改密码</h2>
      <template v-else>
        <h1>CounterOS · 门店收银</h1>
        <div class="sub">修改密码前请先登录</div>
        <el-button type="primary" style="width:100%" @click="$router.push('/login')">去登录</el-button>
      </template>

      <el-form v-if="auth.isLoggedIn" label-position="top" @submit.prevent="onSubmit">
        <el-form-item label="原密码">
          <el-input v-model="oldPassword" type="password" show-password />
        </el-form-item>
        <el-form-item label="新密码">
          <el-input v-model="newPassword" type="password" show-password placeholder="至少 8 位，含字母与数字" />
        </el-form-item>
        <el-button type="primary" native-type="submit" :loading="loading">保存</el-button>
        <p v-if="message" :style="{ color: ok ? '#059669' : '#dc2626' }">{{ message }}</p>
      </el-form>
    </div>
  </div>
</template>

<script setup>
import { ref } from 'vue';
import { api } from '../api/http';
import { useAuthStore } from '../stores/auth';

const auth = useAuthStore();
const oldPassword = ref('');
const newPassword = ref('');
const loading = ref(false);
const message = ref('');
const ok = ref(false);

async function onSubmit() {
  loading.value = true;
  message.value = '';
  try {
    await api('/api/v1/auth/password-change', {
      method: 'POST',
      body: { old_password: oldPassword.value, new_password: newPassword.value }
    });
    ok.value = true;
    message.value = '密码已修改';
    oldPassword.value = '';
    newPassword.value = '';
  } catch (err) {
    ok.value = false;
    message.value = err.message;
  } finally {
    loading.value = false;
  }
}
</script>
