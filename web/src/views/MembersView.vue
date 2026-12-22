<template>
  <div>
    <div class="toolbar">
      <h2 style="margin:0">会员管理</h2>
      <div style="display:flex;gap:8px">
        <el-button @click="openLevel">等级维护</el-button>
        <el-button type="primary" @click="openCreate">新建会员</el-button>
      </div>
    </div>

    <div class="card" style="margin-bottom:12px;display:flex;gap:8px;align-items:center">
      <el-input v-model="phoneQuery" placeholder="手机号" style="width:180px" clearable />
      <el-select v-model="statusQuery" placeholder="状态" clearable style="width:140px">
        <el-option label="启用" value="ACTIVE" />
        <el-option label="停用" value="DISABLED" />
      </el-select>
      <el-button @click="search">查询</el-button>
    </div>

    <el-table :data="items" stripe>
      <el-table-column prop="member_code" label="会员码" width="130" />
      <el-table-column prop="phone" label="手机号" width="140" />
      <el-table-column prop="name" label="姓名" width="120" />
      <el-table-column prop="level_name" label="等级" width="110" />
      <el-table-column label="折扣" width="90">
        <template #default="{ row }">{{ formatRate(row.discount_rate_bp) }}</template>
      </el-table-column>
      <el-table-column prop="status" label="状态" width="100" />
      <el-table-column label="储值(分)" width="110">
        <template #default="{ row }">{{ row.balance_fen }}</template>
      </el-table-column>
      <el-table-column label="挂账(分)" width="110">
        <template #default="{ row }">{{ row.debt_balance_fen }}</template>
      </el-table-column>
      <el-table-column label="操作" min-width="220">
        <template #default="{ row }">
          <el-button size="small" @click="openEdit(row)">编辑</el-button>
          <el-button size="small" @click="$router.push(`/stored-ledger?member_id=${row.id}`)">储值流水</el-button>
          <el-button size="small" @click="$router.push(`/points?member_id=${row.id}`)">积分</el-button>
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

    <el-dialog v-model="formVisible" :title="editing ? '编辑会员' : '新建会员'" width="420px">
      <el-form label-position="top">
        <el-form-item label="手机号"><el-input v-model="form.phone" maxlength="11" /></el-form-item>
        <el-form-item label="姓名"><el-input v-model="form.name" maxlength="30" /></el-form-item>
        <el-form-item label="等级">
          <el-select v-model="form.level_id" style="width:100%">
            <el-option v-for="lv in activeLevels" :key="lv.id" :label="`${lv.name} · ${formatRate(lv.discount_rate_bp)}`" :value="lv.id" />
          </el-select>
        </el-form-item>
        <el-form-item v-if="editing" label="状态">
          <el-select v-model="form.status" style="width:100%">
            <el-option label="启用" value="ACTIVE" />
            <el-option label="停用" value="DISABLED" />
          </el-select>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="formVisible = false">取消</el-button>
        <el-button type="primary" @click="submitForm">保存</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="levelVisible" title="会员等级" width="640px">
      <div class="toolbar">
        <span class="tip">折扣率 9500 = 95 折，10000 = 无优惠</span>
        <el-button type="primary" size="small" @click="openLevelCreate">新建等级</el-button>
      </div>
      <el-table :data="levels" size="small">
        <el-table-column prop="name" label="名称" />
        <el-table-column prop="discount_rate_bp" label="折扣率(bp)" width="120" />
        <el-table-column prop="status" label="状态" width="100" />
        <el-table-column label="操作" width="180">
          <template #default="{ row }">
            <el-button size="small" @click="openLevelEdit(row)">改折扣</el-button>
            <el-button v-if="row.status === 'ACTIVE'" size="small" @click="archiveLevel(row)">归档</el-button>
          </template>
        </el-table-column>
      </el-table>
    </el-dialog>

    <el-dialog v-model="levelFormVisible" :title="levelEditing ? '调整折扣率' : '新建等级'" width="420px">
      <el-form label-position="top">
        <el-form-item v-if="!levelEditing" label="名称"><el-input v-model="levelForm.name" maxlength="20" /></el-form-item>
        <el-form-item label="折扣率(bp)"><el-input-number v-model="levelForm.discount_rate_bp" :min="1000" :max="10000" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="levelFormVisible = false">取消</el-button>
        <el-button type="primary" @click="submitLevel">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api/http';

const items = ref([]);
const levels = ref([]);
const total = ref(0);
const page = ref(1);
const pageSize = 20;
const phoneQuery = ref('');
const statusQuery = ref('');
const formVisible = ref(false);
const editing = ref(null);
const form = reactive({ phone: '', name: '', level_id: null, status: 'ACTIVE' });
const levelVisible = ref(false);
const levelFormVisible = ref(false);
const levelEditing = ref(null);
const levelForm = reactive({ name: '', discount_rate_bp: 10000 });

const activeLevels = computed(() => levels.value.filter((lv) => lv.status === 'ACTIVE'));

function formatRate(bp) {
  if (bp == null) return '-';
  if (Number(bp) === 10000) return '无优惠';
  return `${(Number(bp) / 100).toFixed(0)} 折`;
}

async function loadLevels() {
  const res = await api('/api/v1/member-levels');
  levels.value = res.data.items || [];
}

async function load() {
  const params = new URLSearchParams({ page: String(page.value), pageSize: String(pageSize) });
  if (phoneQuery.value) params.set('phone', phoneQuery.value);
  if (statusQuery.value) params.set('status', statusQuery.value);
  const res = await api(`/api/v1/members?${params.toString()}`);
  items.value = res.data.items;
  total.value = res.data.total;
}

function search() {
  page.value = 1;
  load().catch((err) => ElMessage.error(err.message));
}

function onPage(p) {
  page.value = p;
  load().catch((err) => ElMessage.error(err.message));
}

function openCreate() {
  editing.value = null;
  Object.assign(form, { phone: '', name: '', level_id: activeLevels.value[0]?.id || null, status: 'ACTIVE' });
  formVisible.value = true;
}

function openEdit(row) {
  editing.value = row;
  Object.assign(form, { phone: row.phone, name: row.name || '', level_id: row.level_id, status: row.status });
  formVisible.value = true;
}

async function submitForm() {
  try {
    if (editing.value) {
      await api(`/api/v1/members/${editing.value.id}`, {
        method: 'PATCH',
        body: { phone: form.phone, name: form.name, level_id: form.level_id, status: form.status }
      });
    } else {
      await api('/api/v1/members', {
        method: 'POST',
        body: { phone: form.phone, name: form.name, level_id: form.level_id }
      });
    }
    formVisible.value = false;
    ElMessage.success('已保存');
    await load();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

async function openLevel() {
  await loadLevels();
  levelVisible.value = true;
}

function openLevelCreate() {
  levelEditing.value = null;
  Object.assign(levelForm, { name: '', discount_rate_bp: 10000 });
  levelFormVisible.value = true;
}

function openLevelEdit(row) {
  levelEditing.value = row;
  Object.assign(levelForm, { name: row.name, discount_rate_bp: row.discount_rate_bp });
  levelFormVisible.value = true;
}

async function submitLevel() {
  try {
    if (levelEditing.value) {
      await api(`/api/v1/member-levels/${levelEditing.value.id}`, {
        method: 'PATCH',
        body: { discount_rate_bp: Number(levelForm.discount_rate_bp) }
      });
    } else {
      await api('/api/v1/member-levels', {
        method: 'POST',
        body: { name: levelForm.name, discount_rate_bp: Number(levelForm.discount_rate_bp) }
      });
    }
    levelFormVisible.value = false;
    await loadLevels();
    ElMessage.success('等级已保存');
  } catch (err) {
    ElMessage.error(err.message);
  }
}

async function archiveLevel(row) {
  try {
    await api(`/api/v1/member-levels/${row.id}`, { method: 'PATCH', body: { status: 'ARCHIVED' } });
    await loadLevels();
    ElMessage.success('等级已归档');
  } catch (err) {
    ElMessage.error(err.message);
  }
}

onMounted(async () => {
  try {
    await loadLevels();
    await load();
  } catch (err) {
    ElMessage.error(err.message);
  }
});
</script>
