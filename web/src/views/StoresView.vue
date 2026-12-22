<template>
  <div>
    <div class="toolbar">
      <h2 style="margin:0">门店管理</h2>
      <el-button type="primary" @click="openCreate">新建门店</el-button>
    </div>

    <el-table :data="items" stripe>
      <el-table-column prop="code" label="编码" width="110" />
      <el-table-column prop="name" label="名称" width="160" />
      <el-table-column prop="address" label="地址" min-width="160" />
      <el-table-column prop="phone" label="电话" width="130" />
      <el-table-column prop="business_day_cutoff" label="营业日切分" width="120" />
      <el-table-column prop="status" label="状态" width="100" />
      <el-table-column label="操作" min-width="280">
        <template #default="{ row }">
          <el-button size="small" @click="openEdit(row)">编辑</el-button>
          <el-button size="small" @click="openTables(row)">桌台</el-button>
          <el-button size="small" @click="openTerminals(row)">终端</el-button>
          <el-button
            v-if="row.status === 'ACTIVE'"
            size="small"
            type="danger"
            @click="closeStore(row)"
          >闭店</el-button>
        </template>
      </el-table-column>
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

    <el-dialog v-model="formVisible" :title="editing ? '编辑门店' : '新建门店'" width="460px">
      <el-form label-position="top">
        <el-form-item label="门店编码">
          <el-input v-model="form.code" :disabled="Boolean(editing)" />
        </el-form-item>
        <el-form-item label="门店名称"><el-input v-model="form.name" /></el-form-item>
        <el-form-item label="地址"><el-input v-model="form.address" /></el-form-item>
        <el-form-item label="电话"><el-input v-model="form.phone" /></el-form-item>
        <el-form-item label="营业日切分时刻">
          <el-input v-model="form.business_day_cutoff" placeholder="HH:mm，默认 03:00" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="formVisible = false">取消</el-button>
        <el-button type="primary" @click="submitForm">保存</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="tableVisible" :title="`桌台档案 · ${currentStore?.name || ''}`" width="720px">
      <div class="toolbar">
        <span></span>
        <el-button type="primary" size="small" :disabled="currentStore?.status !== 'ACTIVE'" @click="openTableCreate">新建桌台</el-button>
      </div>
      <el-table :data="tables" stripe>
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
            <el-button v-else size="small" @click="enableTable(row)">启用</el-button>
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

    <el-dialog v-model="terminalVisible" :title="`收银终端 · ${currentStore?.name || ''}`" width="720px">
      <div class="toolbar">
        <span></span>
        <el-button type="primary" size="small" :disabled="currentStore?.status !== 'ACTIVE'" @click="openTerminalCreate">登记终端</el-button>
      </div>
      <el-table :data="terminals" stripe>
        <el-table-column prop="terminal_code" label="编号" width="120" />
        <el-table-column prop="name" label="名称" width="140" />
        <el-table-column prop="printer_name" label="打印机" min-width="140" />
        <el-table-column prop="status" label="状态" width="100" />
        <el-table-column prop="last_heartbeat_at" label="最近心跳" min-width="180" />
      </el-table>
    </el-dialog>

    <el-dialog v-model="terminalFormVisible" title="登记终端" width="420px">
      <el-form label-position="top">
        <el-form-item label="终端编号"><el-input v-model="terminalForm.terminal_code" /></el-form-item>
        <el-form-item label="名称"><el-input v-model="terminalForm.name" /></el-form-item>
        <el-form-item label="打印机名"><el-input v-model="terminalForm.printer_name" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="terminalFormVisible = false">取消</el-button>
        <el-button type="primary" @click="submitTerminal">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api } from '../api/http';

const items = ref([]);
const total = ref(0);
const page = ref(1);
const pageSize = 20;
const formVisible = ref(false);
const editing = ref(null);
const form = reactive({
  code: '',
  name: '',
  address: '',
  phone: '',
  business_day_cutoff: '03:00'
});

const currentStore = ref(null);
const tableVisible = ref(false);
const tables = ref([]);
const tableFormVisible = ref(false);
const editingTable = ref(null);
const tableForm = reactive({ area: '', table_no: '', seat_count: 4 });

const terminalVisible = ref(false);
const terminals = ref([]);
const terminalFormVisible = ref(false);
const terminalForm = reactive({ terminal_code: '', name: '', printer_name: '' });

async function load() {
  const res = await api(`/api/v1/stores?page=${page.value}&pageSize=${pageSize}`);
  items.value = res.data.items;
  total.value = res.data.total;
}

function onPage(p) {
  page.value = p;
  load().catch((err) => ElMessage.error(err.message));
}

function openCreate() {
  editing.value = null;
  Object.assign(form, { code: '', name: '', address: '', phone: '', business_day_cutoff: '03:00' });
  formVisible.value = true;
}

function openEdit(row) {
  editing.value = row;
  Object.assign(form, {
    code: row.code,
    name: row.name,
    address: row.address || '',
    phone: row.phone || '',
    business_day_cutoff: row.business_day_cutoff
  });
  formVisible.value = true;
}

async function submitForm() {
  try {
    if (editing.value) {
      await api(`/api/v1/stores/${editing.value.id}`, {
        method: 'PATCH',
        body: {
          name: form.name,
          address: form.address,
          phone: form.phone,
          business_day_cutoff: form.business_day_cutoff
        }
      });
    } else {
      await api('/api/v1/stores', {
        method: 'POST',
        body: {
          code: form.code,
          name: form.name,
          address: form.address,
          phone: form.phone,
          business_day_cutoff: form.business_day_cutoff
        }
      });
    }
    formVisible.value = false;
    ElMessage.success('保存成功');
    await load();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

async function closeStore(row) {
  try {
    await ElMessageBox.confirm(`确认将 ${row.name} 闭店？闭店后不可恢复营业。`, '闭店确认');
    await api(`/api/v1/stores/${row.id}`, { method: 'PATCH', body: { status: 'CLOSED' } });
    ElMessage.success('已闭店');
    await load();
  } catch (err) {
    if (err !== 'cancel') ElMessage.error(err.message || '已取消');
  }
}

async function loadTables() {
  const res = await api(`/api/v1/tables?store_id=${currentStore.value.id}&page=1&pageSize=200`);
  tables.value = res.data.items;
}

async function openTables(row) {
  currentStore.value = row;
  tableVisible.value = true;
  try {
    await loadTables();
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
      await api('/api/v1/tables', { method: 'POST', body: { ...body, store_id: currentStore.value.id } });
    }
    tableFormVisible.value = false;
    await loadTables();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

async function disableTable(row) {
  try {
    await api(`/api/v1/tables/${row.id}`, { method: 'PATCH', body: { enabled: false } });
    await loadTables();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

async function enableTable(row) {
  try {
    await api(`/api/v1/tables/${row.id}`, { method: 'PATCH', body: { enabled: true } });
    await loadTables();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

async function loadTerminals() {
  const res = await api(`/api/v1/terminals?store_id=${currentStore.value.id}&page=1&pageSize=200`);
  terminals.value = res.data.items;
}

async function openTerminals(row) {
  currentStore.value = row;
  terminalVisible.value = true;
  try {
    await loadTerminals();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

function openTerminalCreate() {
  Object.assign(terminalForm, { terminal_code: '', name: '', printer_name: '' });
  terminalFormVisible.value = true;
}

async function submitTerminal() {
  try {
    await api('/api/v1/terminals', {
      method: 'POST',
      body: {
        store_id: currentStore.value.id,
        terminal_code: terminalForm.terminal_code,
        name: terminalForm.name,
        printer_name: terminalForm.printer_name
      }
    });
    terminalFormVisible.value = false;
    await loadTerminals();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

onMounted(() => {
  load().catch((err) => ElMessage.error(err.message));
});
</script>
