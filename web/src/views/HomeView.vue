<template>
  <div class="card" style="background:#fff;border:1px solid #e5e7eb;border-radius:8px;padding:16px">
    <h2 style="margin-top:0">欢迎，{{ auth.user?.display_name }}</h2>
    <p>当前角色：{{ auth.user?.role }}</p>
    <p v-if="auth.role === 'OWNER'">请使用上方导航进入门店、菜品、上架估清、前厅菜单、班次交班或账号管理。</p>
    <p v-else-if="auth.role === 'MANAGER'">请使用上方导航进入桌台看板、订单查询、上架估清、前厅菜单或班次交班。</p>
    <p v-else-if="auth.role === 'MEMBER_OWNER'">请使用上方导航进入会员管理、会员等级、储值流水或积分。</p>
    <p v-else-if="auth.role === 'CASHIER'">请使用上方导航进入桌台看板、订单查询、上架估清、前厅菜单或班次交班。</p>
    <p v-else>请使用上方导航进入桌台看板、订单查询或前厅菜单。</p>
  </div>
</template>

<script setup>
import { useAuthStore } from '../stores/auth';
const auth = useAuthStore();
</script>
