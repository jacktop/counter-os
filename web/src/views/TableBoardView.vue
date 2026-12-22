<template>
  <div>
    <div class="board-head">
      <div>
        <h2 style="margin:0">桌台看板 · {{ board.store_name || '未选择门店' }}</h2>
        <div class="board-meta">
          <span class="role-badge" :class="`role-${auth.role}`">{{ auth.role }}</span>
          {{ auth.user?.display_name }}
        </div>
      </div>
      <div class="board-actions">
        <el-select
          v-if="auth.role === 'OWNER'"
          v-model="storeId"
          placeholder="选择门店"
          style="width:220px"
          @change="loadBoard"
        >
          <el-option
            v-for="store in selectableStores"
            :key="store.id"
            :label="`${store.name}（${store.code}）`"
            :value="store.id"
          />
        </el-select>
        <el-button v-if="canManageTables" size="small" @click="openManage">维护桌台</el-button>
        <el-button v-if="canHeartbeat" size="small" @click="openTerminalPick">本机终端</el-button>
      </div>
    </div>

    <div v-for="group in grouped" :key="group.area" class="card board-card">
      <h2>{{ group.area }}</h2>
      <div class="grid grid-4">
        <div v-for="table in group.items" :key="table.id" class="tbl" :class="table.status">
          <div class="no">{{ table.table_no }}</div>
          <div class="st">{{ statusText(table) }}</div>
          <div v-if="table.status === 'SEATED' && table.seated_at" class="st">
            带位 {{ formatTime(table.seated_at) }}
          </div>
          <div class="tbl-actions">
            <button
              v-if="table.status === 'FREE' && canSeat"
              class="board-btn"
              type="button"
              :disabled="offline"
              @click="openSeat(table)"
            >带位</button>
            <button
              v-if="table.status === 'SEATED' && canSeat"
              class="board-btn"
              type="button"
              :disabled="offline"
              @click="unseat(table)"
            >撤位</button>
            <button
              v-if="table.status === 'SEATED' && canOpenOrder"
              class="board-btn"
              type="button"
              :disabled="offline"
              @click="openTable(table)"
            >开台</button>
            <button
              v-if="table.status === 'ORDERED' && table.current_order_id"
              class="board-btn"
              type="button"
              :disabled="offline && canOrder"
              @click="goOrder(table)"
            >{{ canOrder ? '加菜' : '订单' }}</button>
            <button
              v-if="table.status === 'ORDERED' && table.current_order_id && canOpenOrder && Number(table.line_count || 0) === 0"
              class="board-btn"
              type="button"
              :disabled="offline"
              @click="cancelEmpty(table)"
            >取消空单</button>
          </div>
        </div>
      </div>
    </div>

    <el-dialog v-model="seatVisible" title="带位" width="360px">
      <el-form label-position="top">
        <el-form-item label="人数">
          <el-input-number v-model="guestCount" :min="1" :max="99" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="seatVisible = false">取消</el-button>
        <el-button type="primary" :disabled="offline" @click="submitSeat">确认带位</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="manageVisible" title="维护桌台" width="720px">
      <div class="toolbar">
        <span></span>
        <el-button type="primary" size="small" @click="openTableCreate">新建桌台</el-button>
      </div>
      <el-table :data="manageTables" stripe>
        <el-table-column prop="area" label="区域" width="100" />
        <el-table-column prop="table_no" label="桌号" width="100" />
        <el-table-column prop="seat_count" label="座位" width="80" />
        <el-table-column prop="status" label="状态" width="100" />
        <el-table-column label="启用" width="80">
          <template #default="{ row }">{{ row.enabled ? '是' : '否' }}</template>
        </el-table-column>
        <el-table-column label="操作" min-width="180">
          <template #default="{ row }">
            <el-button size="small" @click="openTableEdit(row)">编辑</el-button>
            <el-button v-if="row.enabled" size="small" type="danger" @click="disableTable(row)">停用</el-button>
          </template>
        </el-table-column>
      </el-table>
    </el-dialog>

    <el-dialog v-model="tableFormVisible" :title="editingTable ? '编辑桌台' : '新建桌台'" width="420px">
      <el-form label-position="top">
        <el-form-item label="区域"><el-input v-model="tableForm.area" /></el-form-item>
        <el-form-item label="桌号"><el-input v-model="tableForm.table_no" /></el-form-item>
        <el-form-item label="座位数"><el-input v-model.number="tableForm.seat_count" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="tableFormVisible = false">取消</el-button>
        <el-button type="primary" @click="submitTable">保存</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="terminalVisible" title="本机收银终端" width="420px">
      <el-form label-position="top">
        <el-form-item label="已登记终端">
          <el-select v-model="terminalId" style="width:100%" placeholder="选择终端">
            <el-option
              v-for="item in terminals"
              :key="item.id"
              :label="`${item.terminal_code} · ${item.name}`"
              :value="item.id"
            />
          </el-select>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="terminalVisible = false">取消</el-button>
        <el-button type="primary" @click="saveTerminal">开始心跳</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api } from '../api/http';
import { useAuthStore } from '../stores/auth';
import { useConnectivity, setTerminalId, startHeartbeatLoop } from '../composables/useConnectivity';

const TERMINAL_KEY = 'counteros.terminal_id';
const auth = useAuthStore();
const router = useRouter();
const board = reactive({ store_id: null, store_name: '', items: [] });
const storeId = ref(auth.user?.store_id || null);
const selectableStores = ref([]);
const seatVisible = ref(false);
const seatTarget = ref(null);
const guestCount = ref(2);
const manageVisible = ref(false);
const manageTables = ref([]);
const tableFormVisible = ref(false);
const editingTable = ref(null);
const tableForm = reactive({ area: '', table_no: '', seat_count: 4 });
const terminalVisible = ref(false);
const terminals = ref([]);
const terminalId = ref(Number(localStorage.getItem(TERMINAL_KEY) || 0) || null);
const { offline } = useConnectivity();
let boardTimer = null;

const canSeat = computed(() => ['MANAGER', 'CASHIER', 'WAITER'].includes(auth.role));
const canOpenOrder = computed(() => ['MANAGER', 'CASHIER'].includes(auth.role));
const canOrder = computed(() => ['MANAGER', 'CASHIER'].includes(auth.role));
const canManageTables = computed(() => ['OWNER', 'MANAGER'].includes(auth.role));
const canHeartbeat = computed(() => ['OWNER', 'MANAGER', 'CASHIER'].includes(auth.role));

const grouped = computed(() => {
  const map = new Map();
  for (const item of board.items) {
    const area = item.area || '未分区';
    if (!map.has(area)) map.set(area, []);
    map.get(area).push(item);
  }
  return [...map.entries()].map(([area, items]) => ({ area, items }));
});

function statusText(table) {
  if (table.status === 'FREE') return `空闲 · ${table.seat_count} 座`;
  if (table.status === 'SEATED') return `已带位 · ${table.guest_count || 0} 人`;
  if (table.status === 'ORDERED') return table.order_no || '已开台';
  return table.status;
}

function formatTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleTimeString('zh-CN', { hour12: false });
}

async function loadSelectableStores() {
  if (auth.role !== 'OWNER') return;
  const res = await api('/api/v1/stores?selectable=1&page=1&pageSize=200');
  selectableStores.value = res.data.items;
  if (!storeId.value && selectableStores.value[0]) {
    storeId.value = selectableStores.value[0].id;
  }
}

async function loadBoard() {
  const query = storeId.value ? `?store_id=${storeId.value}` : '';
  const res = await api(`/api/v1/tables/board${query}`);
  board.store_id = res.data.store_id;
  board.store_name = res.data.store_name;
  board.items = res.data.items || [];
  storeId.value = res.data.store_id;
}

function openSeat(table) {
  seatTarget.value = table;
  guestCount.value = 2;
  seatVisible.value = true;
}

async function submitSeat() {
  try {
    await api(`/api/v1/tables/${seatTarget.value.id}/seat`, {
      method: 'POST',
      body: { guest_count: Number(guestCount.value) }
    });
    seatVisible.value = false;
    await loadBoard();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

async function openTable(table) {
  try {
    const res = await api('/api/v1/orders', {
      method: 'POST',
      body: { table_id: table.id }
    });
    await loadBoard();
    router.push(`/pos/${res.data.id}`);
  } catch (err) {
    ElMessage.error(err.message);
  }
}

function goOrder(table) {
  if (canOrder.value) {
    router.push(`/pos/${table.current_order_id}`);
    return;
  }
  router.push(`/orders/${table.current_order_id}`);
}

async function unseat(table) {
  try {
    await api(`/api/v1/tables/${table.id}/unseat`, { method: 'POST', body: {} });
    await loadBoard();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

async function cancelEmpty(table) {
  try {
    await ElMessageBox.confirm('确认取消空单并释放桌台？', '取消空单');
    await api(`/api/v1/orders/${table.current_order_id}/cancel`, { method: 'POST', body: {} });
    ElMessage.success('空单已取消，桌台已释放');
    await loadBoard();
  } catch (err) {
    if (err === 'cancel' || err === 'close') return;
    ElMessage.error(err.message || '取消失败');
  }
}

async function loadManageTables() {
  const res = await api(`/api/v1/tables?store_id=${storeId.value}&page=1&pageSize=200`);
  manageTables.value = res.data.items;
}

async function openManage() {
  manageVisible.value = true;
  try {
    await loadManageTables();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

function openTableCreate() {
  editingTable.value = null;
  Object.assign(tableForm, { area: '大厅', table_no: '', seat_count: 4 });
  tableFormVisible.value = true;
}

function openTableEdit(row) {
  editingTable.value = row;
  Object.assign(tableForm, { area: row.area || '', table_no: row.table_no, seat_count: row.seat_count });
  tableFormVisible.value = true;
}

async function submitTable() {
  try {
    const body = {
      area: tableForm.area,
      table_no: tableForm.table_no,
      seat_count: Number(tableForm.seat_count)
    };
    if (editingTable.value) {
      await api(`/api/v1/tables/${editingTable.value.id}`, { method: 'PATCH', body });
    } else {
      await api('/api/v1/tables', { method: 'POST', body: { ...body, store_id: storeId.value } });
    }
    tableFormVisible.value = false;
    await loadManageTables();
    await loadBoard();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

async function disableTable(row) {
  try {
    await api(`/api/v1/tables/${row.id}`, { method: 'PATCH', body: { enabled: false } });
    await loadManageTables();
    await loadBoard();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

async function openTerminalPick() {
  try {
    const query = storeId.value ? `store_id=${storeId.value}&` : '';
    const res = await api(`/api/v1/terminals?${query}page=1&pageSize=200`);
    terminals.value = res.data.items;
    terminalVisible.value = true;
  } catch (err) {
    ElMessage.error(err.message);
  }
}

function saveTerminal() {
  if (terminalId.value) {
    setTerminalId(terminalId.value);
  }
  terminalVisible.value = false;
  if (terminalId.value && canHeartbeat.value) {
    startHeartbeatLoop(async () => {
      await api(`/api/v1/terminals/${terminalId.value}/heartbeat`, { method: 'POST', body: {} });
    });
  }
}

onMounted(async () => {
  try {
    await loadSelectableStores();
    await loadBoard();
    boardTimer = setInterval(() => {
      loadBoard().catch(() => {});
    }, 5000);
  } catch (err) {
    ElMessage.error(err.message);
  }
});

onUnmounted(() => {
  if (boardTimer) clearInterval(boardTimer);
});
</script>
