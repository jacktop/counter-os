<template>
  <div>
    <div class="board-head">
      <div>
        <h2 style="margin:0">前厅菜单 · {{ menu.store_id ? `门店 #${menu.store_id}` : '' }}</h2>
        <div class="board-meta">
          <span class="role-badge" :class="`role-${auth.role}`">{{ auth.role }}</span>
          菜单版本 <span class="ver">v{{ localVersion || '-' }}</span>
        </div>
      </div>
      <el-select v-if="auth.role === 'OWNER'" v-model="storeId" style="width:220px" @change="enterPage">
        <el-option v-for="store in stores" :key="store.id" :label="store.name" :value="store.id" />
      </el-select>
    </div>

    <div v-if="blocked" class="card" style="border-color:#ef4444">
      <h2>无法进入点餐界面</h2>
      <p>菜单拉取失败，已阻止进入点餐界面，不会使用旧缓存下单。</p>
      <el-button type="primary" @click="enterPage">重试拉取</el-button>
    </div>

    <template v-else>
      <div class="card" style="margin-bottom:12px">
        <div class="cat-bar">
          <button
            v-for="cat in menu.categories"
            :key="cat.id"
            class="board-btn"
            :class="{ primary: cat.id === activeCategory }"
            type="button"
            @click="activeCategory = cat.id"
          >{{ cat.name }}</button>
        </div>
      </div>
      <div class="grid grid-3">
        <div v-for="item in visibleItems" :key="item.id" class="card">
          <b>{{ item.name }}</b>
          <div class="tip">¥{{ Number(item.price).toFixed(2) }} / {{ item.unit }}</div>
          <div class="tip">做法：{{ labels(item.options.cooking) }}</div>
          <div class="tip">忌口：{{ labels(item.options.avoid) }}</div>
        </div>
      </div>
    </template>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue';
import { api, getToken } from '../api/http';
import { useAuthStore } from '../stores/auth';
import { enterOrdering, shouldIgnorePush, wsUrl } from '../menu/client';
import { setLocalMenuVersion } from '../composables/useConnectivity';

const auth = useAuthStore();
const stores = ref([]);
const storeId = ref(auth.user?.store_id || null);
const blocked = ref(false);
const localVersion = ref(null);
const activeCategory = ref(null);
const menu = reactive({ store_id: null, version: 0, categories: [], items: [] });
let socket = null;
let reconnectTimer = null;
let closedByUs = false;

const visibleItems = computed(() => menu.items.filter((item) => !activeCategory.value || item.category_id === activeCategory.value));

function labels(list) {
  return (list || []).map((opt) => opt.label).join('、') || '无';
}

async function pullFull() {
  const query = storeId.value ? `?store_id=${storeId.value}` : '';
  const res = await api(`/api/v1/menu/full${query}`);
  return res.data;
}

async function enterPage() {
  try {
    const data = await pullFull();
    const gate = enterOrdering(true, data);
    if (!gate.allowed) {
      blocked.value = true;
      return;
    }
    blocked.value = false;
    Object.assign(menu, data);
    localVersion.value = data.version;
    setLocalMenuVersion(data.version);
    storeId.value = data.store_id;
    if (!activeCategory.value && data.categories[0]) {
      activeCategory.value = data.categories[0].id;
    }
  } catch (_err) {
    const gate = enterOrdering(false, null);
    blocked.value = !gate.allowed;
  }
}

function handlePush(payload) {
  if (shouldIgnorePush(localVersion.value, payload)) return;
  enterPage();
}

function connectWs() {
  disconnectWs();
  if (!storeId.value) return;
  closedByUs = false;
  socket = new WebSocket(wsUrl(getToken(), storeId.value));
  socket.onmessage = (event) => {
    try {
      handlePush(JSON.parse(event.data));
    } catch (_err) {
      // ignore malformed push
    }
  };
  socket.onclose = () => {
    if (closedByUs) return;
    reconnectTimer = setTimeout(async () => {
      await enterPage();
      connectWs();
    }, 1000);
  };
}

function disconnectWs() {
  closedByUs = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (socket) {
    socket.close();
    socket = null;
  }
}

function onMenuRecheck() {
  enterPage();
}

onMounted(async () => {
  if (auth.role === 'OWNER') {
    const res = await api('/api/v1/stores?selectable=1&page=1&pageSize=200');
    stores.value = res.data.items;
    if (!storeId.value && stores.value[0]) storeId.value = stores.value[0].id;
  }
  await enterPage();
  connectWs();
  window.addEventListener('counteros:menu-recheck', onMenuRecheck);
});

onUnmounted(() => {
  disconnectWs();
  window.removeEventListener('counteros:menu-recheck', onMenuRecheck);
});
</script>
