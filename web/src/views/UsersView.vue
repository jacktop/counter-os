<template>
  <div>
    <div class="toolbar">
      <h2 style="margin:0">账号管理</h2>
      <el-button type="primary" @click="openCreate">新建账号</el-button>
    </div>

    <el-table :data="items" stripe>
      <el-table-column prop="username" label="账号" width="140" />
      <el-table-column prop="display_name" label="显示名" width="140" />
      <el-table-column prop="role" label="角色" width="150" />
      <el-table-column prop="store_id" label="门店" width="90" />
      <el-table-column prop="status" label="状态" width="110" />
      <el-table-column label="操作" min-width="280">
        <template #default="{ row }">
          <el-button size="small" @click="toggleStatus(row)">
            {{ row.status === 'ACTIVE' ? '停用' : '启用' }}
          </el-button>
          <el-button size="small" @click="openRole(row)">改角色</el-button>
          <el-button size="small" @click="openReset(row)">重置密码</el-button>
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

    <el-dialog v-model="createVisible" title="新建账号" width="420px">
      <el-form label-position="top">
        <el-form-item label="账号"><el-input v-model="form.username" /></el-form-item>
        <el-form-item label="密码"><el-input v-model="form.password" type="password" show-password /></el-form-item>
        <el-form-item label="显示名"><el-input v-model="form.display_name" /></el-form-item>
        <el-form-item label="角色">
          <el-select v-model="form.role" style="width:100%">
            <el-option v-for="role in roles" :key="role" :label="role" :value="role" />
          </el-select>
        </el-form-item>
        <el-form-item v-if="needStore(form.role)" label="门店 ID">
          <el-input v-model.number="form.store_id" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="createVisible = false">取消</el-button>
        <el-button type="primary" @click="submitCreate">创建</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="roleVisible" title="变更角色" width="420px">
      <el-form label-position="top">
        <el-form-item label="角色">
          <el-select v-model="roleForm.role" style="width:100%">
            <el-option v-for="role in roles" :key="role" :label="role" :value="role" />
          </el-select>
        </el-form-item>
        <el-form-item v-if="needStore(roleForm.role)" label="门店 ID">
          <el-input v-model.number="roleForm.store_id" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="roleVisible = false">取消</el-button>
        <el-button type="primary" @click="submitRole">保存</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="resetVisible" title="重置密码" width="420px">
      <el-form label-position="top">
        <el-form-item label="新密码">
          <el-input v-model="resetPassword" type="password" show-password />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="resetVisible = false">取消</el-button>
        <el-button type="primary" @click="submitReset">重置</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api/http';

const roles = ['OWNER', 'MEMBER_OWNER', 'MANAGER', 'CASHIER', 'WAITER'];
const items = ref([]);
const total = ref(0);
const page = ref(1);
const pageSize = 20;
const createVisible = ref(false);
const roleVisible = ref(false);
const resetVisible = ref(false);
const current = ref(null);
const resetPassword = ref('');
const form = reactive({
  username: '',
  password: '',
  display_name: '',
  role: 'CASHIER',
  store_id: null
});
const roleForm = reactive({ role: 'CASHIER', store_id: null });

function needStore(role) {
  return role === 'MANAGER' || role === 'CASHIER' || role === 'WAITER';
}

async function load() {
  const res = await api(`/api/v1/users?page=${page.value}&pageSize=${pageSize}`);
  items.value = res.data.items;
  total.value = res.data.total;
}

function onPage(p) {
  page.value = p;
  load().catch((err) => ElMessage.error(err.message));
}

function openCreate() {
  Object.assign(form, { username: '', password: '', display_name: '', role: 'CASHIER', store_id: null });
  createVisible.value = true;
}

async function submitCreate() {
  try {
    const body = {
      username: form.username,
      password: form.password,
      display_name: form.display_name,
      role: form.role
    };
    if (needStore(form.role)) body.store_id = Number(form.store_id);
    await api('/api/v1/users', { method: 'POST', body });
    createVisible.value = false;
    ElMessage.success('创建成功');
    await load();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

async function toggleStatus(row) {
  try {
    await api(`/api/v1/users/${row.id}/status`, {
      method: 'PATCH',
      body: { status: row.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE' }
    });
    await load();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

function openRole(row) {
  current.value = row;
  roleForm.role = row.role;
  roleForm.store_id = row.store_id;
  roleVisible.value = true;
}

async function submitRole() {
  try {
    const body = { role: roleForm.role };
    if (needStore(roleForm.role)) body.store_id = Number(roleForm.store_id);
    await api(`/api/v1/users/${current.value.id}/role`, { method: 'PATCH', body });
    roleVisible.value = false;
    await load();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

function openReset(row) {
  current.value = row;
  resetPassword.value = '';
  resetVisible.value = true;
}

async function submitReset() {
  try {
    await api(`/api/v1/users/${current.value.id}/password-reset`, {
      method: 'POST',
      body: { new_password: resetPassword.value }
    });
    resetVisible.value = false;
    ElMessage.success('密码已重置');
  } catch (err) {
    ElMessage.error(err.message);
  }
}

onMounted(() => {
  load().catch((err) => ElMessage.error(err.message));
});
</script>
