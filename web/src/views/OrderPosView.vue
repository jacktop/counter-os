<template>
  <div>
    <div class="board-head">
      <div>
        <h2 style="margin:0">点餐 · {{ order.table_no || '' }} 桌 · {{ order.order_no || '' }}</h2>
        <div class="board-meta">
          <span class="role-badge" :class="`role-${auth.role}`">{{ auth.role }}</span>
          {{ auth.user?.display_name }}　菜单版本 <span class="ver">v{{ localVersion || '-' }}</span>
        </div>
      </div>
      <div>
        <el-button
          v-if="!hasLines"
          size="small"
          :disabled="offline"
          @click="cancelEmpty"
        >取消空单并关台</el-button>
        <el-button size="small" @click="$router.push('/board')">返回看板</el-button>
      </div>
    </div>
    <ScannerInput @scan="onScanMember" />

    <div v-if="blocked" class="card" style="border-color:#ef4444">
      <h2>无法进入点餐界面</h2>
      <p>菜单拉取失败，已阻止进入点餐界面，不会使用旧缓存下单。</p>
      <el-button type="primary" @click="enterPage">重试拉取</el-button>
    </div>

    <div v-else class="pos-split">
      <div>
        <div class="card">
          <h2>菜单 <span class="tip">只显示本店已上架、未估清、未过期的菜品；估清菜置灰不可点</span></h2>
          <div class="cat-bar" style="margin-bottom:12px">
            <button
              v-for="cat in menu.categories"
              :key="cat.id"
              class="board-btn"
              :class="{ primary: cat.id === activeCategory }"
              type="button"
              @click="activeCategory = cat.id"
            >{{ cat.name }}</button>
          </div>
          <div v-for="item in visibleItems" :key="item.id" class="pos-item" :class="{ soldout: item.sold_out }">
            <div>
              <div class="nm">{{ item.name }}</div>
              <div class="tip">{{ item.unit }} · ¥{{ Number(item.price).toFixed(2) }}</div>
              <div v-if="item.sold_out" class="tip">已估清 · {{ item.sold_out_reason || '暂不可点' }}</div>
            </div>
            <el-button v-if="!item.sold_out" type="primary" size="small" :disabled="offline" @click="openAdd(item)">+ 加入</el-button>
            <el-button v-else size="small" disabled>不可点</el-button>
          </div>
        </div>
      </div>

      <div class="card">
        <h2>订单明细</h2>
        <div v-for="line in order.lines || []" :key="line.id" class="pos-line" :class="{ ret: line.status === 'RETURNED' }">
          <div>
            <div class="n">{{ line.item_name_snapshot }}</div>
            <div v-if="line.cooking_note || line.avoid_note" class="note">
              <span v-if="line.cooking_note">做法：{{ line.cooking_note }}</span>
              <span v-if="line.avoid_note">　忌口：{{ line.avoid_note }}</span>
            </div>
            <div v-if="line.returned_quantity" class="tip">已退 {{ line.returned_quantity }} 份 · {{ line.returned_reason }}</div>
            <div class="tip">{{ line.kitchen_printed ? '已打印' : '未打印' }} · {{ line.served ? '已出品' : '未出品' }}</div>
          </div>
          <div class="qty">×{{ line.quantity - line.returned_quantity }}</div>
          <div class="a">¥{{ Number(lineRemain(line)).toFixed(2) }}</div>
          <div class="line-actions">
            <el-button v-if="line.status === 'ACTIVE'" size="small" :disabled="offline" @click="openReturn(line)">退菜</el-button>
            <el-button v-if="line.kitchen_printed && !line.served && line.status === 'ACTIVE'" size="small" @click="markServed(line)">出品</el-button>
          </div>
        </div>
        <div class="amt-row">
          <span>原价合计</span>
          <span>¥{{ Number(order.gross || 0).toFixed(2) }}</span>
        </div>
        <p class="tip">优惠与抹零在结账页计算，此处只显示原价</p>
        <div class="card" style="margin-top:12px;padding:10px">
          <h2>会员识别</h2>
          <div v-if="order.member_id" class="tip">已绑定会员 ID {{ order.member_id }}，未结账可更换</div>
          <div style="display:flex;gap:8px;margin-top:8px">
            <el-input v-model="lookupQuery" placeholder="手机号 / 后4位 / 会员码" @keyup.enter="lookupMember" />
            <el-button type="primary" @click="lookupMember">识别</el-button>
          </div>
          <div v-if="lookupCandidates.length" style="margin-top:8px">
            <p class="tip">匹配到多个会员，请选择后绑定</p>
            <el-button
              v-for="item in lookupCandidates"
              :key="item.id"
              size="small"
              style="margin:4px 4px 0 0"
              @click="bindMember(item)"
            >{{ item.member_code }} · {{ item.phone }} · {{ item.name || '未填姓名' }}</el-button>
          </div>
        </div>
        <div style="display:flex;gap:8px;margin-top:14px">
          <el-button style="flex:1" @click="printKitchen">打印后厨单</el-button>
          <el-button style="flex:1" @click="$router.push(`/orders/${order.id}`)">订单详情</el-button>
          <el-button type="primary" style="flex:1" :disabled="offline || !hasLines" @click="$router.push(`/checkout/${order.id}`)">去结账</el-button>
        </div>
      </div>
    </div>

    <el-dialog v-model="addVisible" title="加入菜品" width="420px">
      <p>{{ addTarget?.name }} · ¥{{ Number(addTarget?.price || 0).toFixed(2) }}</p>
      <el-form label-position="top">
        <el-form-item label="数量"><el-input-number v-model="addForm.quantity" :min="1" :max="99" /></el-form-item>
        <el-form-item label="做法备注">
          <el-select v-model="addForm.cooking_note" filterable allow-create default-first-option clearable style="width:100%">
            <el-option v-for="opt in addTarget?.options?.cooking || []" :key="opt.id" :label="opt.label" :value="opt.label" />
          </el-select>
        </el-form-item>
        <el-form-item label="忌口备注">
          <el-select v-model="addForm.avoid_note" filterable allow-create default-first-option clearable style="width:100%">
            <el-option v-for="opt in addTarget?.options?.avoid || []" :key="opt.id" :label="opt.label" :value="opt.label" />
          </el-select>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="addVisible = false">取消</el-button>
        <el-button type="primary" :disabled="offline" @click="submitAdd">确认下单</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="returnVisible" title="退菜" width="420px">
      <el-form label-position="top">
        <el-form-item label="退回数量"><el-input-number v-model="returnForm.returned_quantity" :min="1" :max="returnMax" /></el-form-item>
        <el-form-item label="退菜原因"><el-input v-model="returnForm.returned_reason" maxlength="100" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="returnVisible = false">取消</el-button>
        <el-button type="primary" :disabled="offline" @click="submitReturn">确认退菜</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api, getToken } from '../api/http';
import { useAuthStore } from '../stores/auth';
import { enterOrdering, shouldIgnorePush, wsUrl } from '../menu/client';
import ScannerInput from '../components/ScannerInput.vue';
import { isMemberBarcode } from '../scanner-detect';
import { useConnectivity, setLocalMenuVersion } from '../composables/useConnectivity';

const auth = useAuthStore();
const { offline } = useConnectivity();
const route = useRoute();
const router = useRouter();
const blocked = ref(false);
const localVersion = ref(null);
const activeCategory = ref(null);
const menu = reactive({ store_id: null, version: 0, categories: [], items: [] });
const soldOutItems = ref([]);
const order = reactive({ id: null, lines: [] });
const addVisible = ref(false);
const addTarget = ref(null);
const addForm = reactive({ quantity: 1, cooking_note: '', avoid_note: '' });
const returnVisible = ref(false);
const returnTarget = ref(null);
const returnForm = reactive({ returned_quantity: 1, returned_reason: '' });
const lookupQuery = ref('');
const lookupCandidates = ref([]);
let socket = null;
let reconnectTimer = null;
let closedByUs = false;

const visibleItems = computed(() => {
  const listed = menu.items
    .filter((item) => !activeCategory.value || item.category_id === activeCategory.value)
    .map((item) => ({ ...item, sold_out: false }));
  const sold = soldOutItems.value.filter((item) => !activeCategory.value || item.category_id === activeCategory.value);
  return [...listed, ...sold];
});
const hasLines = computed(() => (order.lines || []).length > 0);
const returnMax = computed(() => {
  if (!returnTarget.value) return 1;
  return returnTarget.value.quantity - returnTarget.value.returned_quantity;
});

function lineRemain(line) {
  if (line.line_amount == null) return 0;
  const remainQty = line.quantity - line.returned_quantity;
  return Number(line.unit_price) * remainQty;
}

async function loadOrder() {
  const res = await api(`/api/v1/orders/${route.params.id}`);
  Object.assign(order, res.data);
}

async function pullFull() {
  const res = await api('/api/v1/menu/full');
  return res.data;
}

async function loadSoldOut(storeId) {
  const res = await api(`/api/v1/menu/store-items?store_id=${storeId}`);
  soldOutItems.value = (res.data.items || [])
    .filter((item) => item.listed && item.sold_out)
    .map((item) => ({
      id: item.item_id,
      category_id: item.category_id,
      name: item.name,
      unit: item.unit,
      price: item.price,
      sold_out: true,
      sold_out_reason: item.sold_out_reason
    }));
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
    if (!activeCategory.value && data.categories[0]) activeCategory.value = data.categories[0].id;
    await loadSoldOut(data.store_id);
    await loadOrder();
  } catch (_err) {
    blocked.value = !enterOrdering(false, null).allowed;
  }
}

function openAdd(item) {
  addTarget.value = item;
  addForm.quantity = 1;
  addForm.cooking_note = '';
  addForm.avoid_note = '';
  addVisible.value = true;
}

async function submitAdd() {
  try {
    await api(`/api/v1/orders/${order.id}/lines`, {
      method: 'POST',
      body: {
        item_id: addTarget.value.id,
        quantity: Number(addForm.quantity),
        cooking_note: addForm.cooking_note,
        avoid_note: addForm.avoid_note
      }
    });
    addVisible.value = false;
    await loadOrder();
  } catch (err) {
    ElMessage.error(err.message);
    await enterPage();
  }
}

async function cancelEmpty() {
  try {
    await ElMessageBox.confirm('确认取消空单并释放桌台？', '取消空单');
    await api(`/api/v1/orders/${order.id}/cancel`, { method: 'POST', body: {} });
    ElMessage.success('空单已取消，桌台已释放');
    router.push('/board');
  } catch (err) {
    if (err === 'cancel' || err === 'close') return;
    ElMessage.error(err.message || '取消失败');
  }
}

function openReturn(line) {
  returnTarget.value = line;
  returnForm.returned_quantity = 1;
  returnForm.returned_reason = '';
  returnVisible.value = true;
}

async function submitReturn() {
  try {
    await api(`/api/v1/orders/${order.id}/lines/${returnTarget.value.id}/return`, {
      method: 'POST',
      body: {
        returned_quantity: Number(returnForm.returned_quantity),
        returned_reason: returnForm.returned_reason
      }
    });
    returnVisible.value = false;
    await loadOrder();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

async function printKitchen() {
  try {
    await api(`/api/v1/orders/${order.id}/print-kitchen`, { method: 'POST', body: {} });
    ElMessage.success('后厨单已打印');
    await loadOrder();
  } catch (err) {
    ElMessage.error(err.message);
    await loadOrder();
  }
}

async function markServed(line) {
  try {
    await api(`/api/v1/orders/${order.id}/lines/${line.id}/served`, { method: 'POST', body: {} });
    await loadOrder();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

async function onScanMember(code) {
  if (!isMemberBarcode(code)) {
    ElMessage.error('无法识别的条码');
    return;
  }
  lookupQuery.value = code;
  await lookupMember();
}

async function lookupMember() {
  lookupCandidates.value = [];
  const q = lookupQuery.value.trim();
  if (!q) {
    ElMessage.error('请输入手机号、后4位或会员码');
    return;
  }
  const params = /^\d{4}$/.test(q) || /^1\d{10}$/.test(q)
    ? `phone=${encodeURIComponent(q)}`
    : `member_code=${encodeURIComponent(q)}`;
  try {
    const res = await api(`/api/v1/members/lookup?${params}`);
    await bindMember(res.data.member);
  } catch (err) {
    if (err.code === 40930 && err.payload?.data?.candidates) {
      lookupCandidates.value = err.payload.data.candidates;
      ElMessage.warning(err.message);
      return;
    }
    ElMessage.error(err.message);
  }
}

async function bindMember(member) {
  try {
    await api(`/api/v1/orders/${order.id}/bind-member`, {
      method: 'POST',
      body: { member_id: member.id }
    });
    lookupCandidates.value = [];
    ElMessage.success(`已绑定 ${member.member_code}`);
    await loadOrder();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

function handlePush(payload) {
  if (shouldIgnorePush(localVersion.value, payload)) return;
  enterPage();
}

function connectWs() {
  disconnectWs();
  if (!menu.store_id) return;
  closedByUs = false;
  socket = new WebSocket(wsUrl(getToken(), menu.store_id));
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
  await enterPage();
  connectWs();
  window.addEventListener('counteros:menu-recheck', onMenuRecheck);
});

onUnmounted(() => {
  disconnectWs();
  window.removeEventListener('counteros:menu-recheck', onMenuRecheck);
});
</script>
