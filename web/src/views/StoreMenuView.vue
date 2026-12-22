<template>
  <div>
    <div class="board-head">
      <div>
        <h2 style="margin:0">门店上架与估清 · {{ storeName || '未选择门店' }}</h2>
        <div class="board-meta">
          <span class="role-badge" :class="`role-${auth.role}`">{{ auth.role }}</span>
          {{ auth.user?.display_name }}　菜单版本 <span class="ver">v{{ version }}</span>
        </div>
      </div>
      <el-select v-if="auth.role === 'OWNER'" v-model="storeId" style="width:220px" @change="load">
        <el-option v-for="store in stores" :key="store.id" :label="store.name" :value="store.id" />
      </el-select>
    </div>

    <div class="card">
      <h2>本店菜品 <span class="tip">前厅可见 = 菜品档案 ACTIVE 且 本店已上架 且 未估清 且 未过时令有效期</span></h2>
      <table class="menu-table">
        <thead>
          <tr>
            <th>菜品</th>
            <th class="num">单价</th>
            <th>时令有效期</th>
            <th>上架</th>
            <th>供应状态</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in items" :key="row.id">
            <td>
              <b>{{ row.name }}</b>
              <span v-if="row.is_seasonal && !row.seasonal_expired" class="pill sea">时令</span>
              <span v-if="row.seasonal_expired" class="pill exp">已过时令</span>
              <div class="tip">{{ row.category_name }} · {{ row.unit }}</div>
            </td>
            <td class="num">¥{{ Number(row.price).toFixed(2) }}</td>
            <td>{{ row.is_seasonal ? `${row.seasonal_from} ~ ${row.seasonal_to}` : '—' }}</td>
            <td>
              <span class="sw" :class="{ on: row.listed }"></span>
              {{ row.listed ? '已上架' : (row.seasonal_expired ? '已自动下架' : '未上架') }}
            </td>
            <td>
              <span v-if="row.sold_out" class="pill so">已估清</span>
              <span v-else-if="row.visible" class="pill ok">可点</span>
              <span v-else class="pill off">不可点</span>
              <div v-if="row.sold_out" class="tip">原因：{{ row.sold_out_reason }}　操作人：{{ row.updated_by_name || row.updated_by }}</div>
            </td>
            <td>
              <el-button
                size="small"
                :disabled="!canList"
                @click="toggleListed(row)"
              >{{ row.listed ? '下架' : (row.seasonal_expired ? '重新上架' : '上架') }}</el-button>
              <el-button
                v-if="!row.sold_out"
                size="small"
                :disabled="!row.listed"
                @click="openSoldOut(row)"
              >估清</el-button>
              <el-button v-else size="small" type="primary" @click="restore(row)">恢复供应</el-button>
            </td>
          </tr>
        </tbody>
      </table>
      <div class="tip" style="margin-top:10px">「估清」只在已上架时可用。未上架估清返回 40912。</div>
    </div>

    <el-dialog v-model="soldOutVisible" title="估清" width="420px">
      <el-form label-position="top">
        <el-form-item label="估清原因" required>
          <el-input v-model="soldOutReason" maxlength="100" placeholder="1-100 位，必填" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="soldOutVisible = false">取消</el-button>
        <el-button type="danger" @click="submitSoldOut">确认估清</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api/http';
import { useAuthStore } from '../stores/auth';

const auth = useAuthStore();
const stores = ref([]);
const storeId = ref(auth.user?.store_id || null);
const storeName = ref('');
const version = ref(0);
const items = ref([]);
const soldOutVisible = ref(false);
const soldOutReason = ref('');
const current = ref(null);
const canList = computed(() => auth.role === 'OWNER' || auth.role === 'MANAGER');

async function loadStores() {
  if (auth.role !== 'OWNER') return;
  const res = await api('/api/v1/stores?selectable=1&page=1&pageSize=200');
  stores.value = res.data.items;
  if (!storeId.value && stores.value[0]) storeId.value = stores.value[0].id;
}

async function load() {
  const query = storeId.value ? `?store_id=${storeId.value}` : '';
  const res = await api(`/api/v1/menu/store-items${query}`);
  storeName.value = res.data.store_name;
  version.value = res.data.version;
  items.value = res.data.items;
  storeId.value = res.data.store_id;
}

async function toggleListed(row) {
  try {
    await api(`/api/v1/menu/store-items/${row.id}`, {
      method: 'PATCH',
      body: { listed: !row.listed }
    });
    await load();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

function openSoldOut(row) {
  current.value = row;
  soldOutReason.value = '';
  soldOutVisible.value = true;
}

async function submitSoldOut() {
  try {
    await api(`/api/v1/menu/store-items/${current.value.id}/sold-out`, {
      method: 'POST',
      body: { sold_out: true, sold_out_reason: soldOutReason.value }
    });
    soldOutVisible.value = false;
    await load();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

async function restore(row) {
  try {
    await api(`/api/v1/menu/store-items/${row.id}/sold-out`, {
      method: 'POST',
      body: { sold_out: false }
    });
    await load();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

onMounted(async () => {
  try {
    await loadStores();
    await load();
  } catch (err) {
    ElMessage.error(err.message);
  }
});
</script>
