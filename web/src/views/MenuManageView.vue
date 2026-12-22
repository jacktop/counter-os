<template>
  <div>
    <div class="toolbar">
      <h2 style="margin:0">菜品管理</h2>
    </div>

    <div class="card" style="margin-bottom:16px">
      <div class="toolbar">
        <h3 style="margin:0">分类</h3>
        <el-button type="primary" size="small" @click="openCategory()">新建分类</el-button>
      </div>
      <el-table :data="categories" stripe>
        <el-table-column prop="name" label="名称" />
        <el-table-column prop="sort_order" label="排序" width="90" />
        <el-table-column prop="status" label="状态" width="110" />
        <el-table-column label="操作" width="180">
          <template #default="{ row }">
            <el-button size="small" @click="openCategory(row)">编辑</el-button>
            <el-button v-if="row.status === 'ACTIVE'" size="small" type="danger" @click="archiveCategory(row)">归档</el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <div class="card" style="margin-bottom:16px">
      <div class="toolbar">
        <h3 style="margin:0">菜品档案</h3>
        <el-button type="primary" size="small" @click="openItem()">新建菜品</el-button>
      </div>
      <el-table :data="items" stripe>
        <el-table-column prop="code" label="编码" width="110" />
        <el-table-column prop="name" label="名称" />
        <el-table-column prop="unit" label="单位" width="80" />
        <el-table-column label="单价" width="100">
          <template #default="{ row }">¥{{ Number(row.price).toFixed(2) }}</template>
        </el-table-column>
        <el-table-column label="时令" min-width="160">
          <template #default="{ row }">
            <span v-if="row.is_seasonal">{{ row.seasonal_from }} ~ {{ row.seasonal_to }}</span>
            <span v-else>—</span>
          </template>
        </el-table-column>
        <el-table-column prop="status" label="状态" width="110" />
        <el-table-column label="操作" width="180">
          <template #default="{ row }">
            <el-button size="small" @click="openItem(row)">编辑</el-button>
            <el-button v-if="row.status === 'ACTIVE'" size="small" type="danger" @click="archiveItem(row)">归档</el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <div class="card">
      <div class="toolbar">
        <h3 style="margin:0">做法与忌口</h3>
        <el-button type="primary" size="small" @click="openOption()">新建选项</el-button>
      </div>
      <div class="grid grid-2">
        <div>
          <h4>做法 COOKING</h4>
          <el-table :data="cookingOptions" stripe>
            <el-table-column prop="label" label="文字" />
            <el-table-column label="绑定" width="120">
              <template #default="{ row }">{{ row.item_id ? `菜品 #${row.item_id}` : '全店通用' }}</template>
            </el-table-column>
            <el-table-column prop="status" label="状态" width="100" />
            <el-table-column label="操作" width="90">
              <template #default="{ row }">
                <el-button v-if="row.status === 'ACTIVE'" size="small" type="danger" @click="archiveOption(row)">归档</el-button>
              </template>
            </el-table-column>
          </el-table>
        </div>
        <div>
          <h4>忌口 AVOID</h4>
          <el-table :data="avoidOptions" stripe>
            <el-table-column prop="label" label="文字" />
            <el-table-column label="绑定" width="120">
              <template #default="{ row }">{{ row.item_id ? `菜品 #${row.item_id}` : '全店通用' }}</template>
            </el-table-column>
            <el-table-column prop="status" label="状态" width="100" />
            <el-table-column label="操作" width="90">
              <template #default="{ row }">
                <el-button v-if="row.status === 'ACTIVE'" size="small" type="danger" @click="archiveOption(row)">归档</el-button>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </div>
    </div>

    <el-dialog v-model="categoryVisible" :title="categoryForm.id ? '编辑分类' : '新建分类'" width="420px">
      <el-form label-position="top">
        <el-form-item label="分类名"><el-input v-model="categoryForm.name" /></el-form-item>
        <el-form-item label="排序"><el-input v-model.number="categoryForm.sort_order" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="categoryVisible = false">取消</el-button>
        <el-button type="primary" @click="submitCategory">保存</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="itemVisible" :title="itemForm.id ? '编辑菜品' : '新建菜品'" width="460px">
      <el-form label-position="top">
        <el-form-item label="编码"><el-input v-model="itemForm.code" :disabled="Boolean(itemForm.id)" /></el-form-item>
        <el-form-item label="名称"><el-input v-model="itemForm.name" /></el-form-item>
        <el-form-item label="分类">
          <el-select v-model="itemForm.category_id" style="width:100%">
            <el-option v-for="cat in activeCategories" :key="cat.id" :label="cat.name" :value="cat.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="单位"><el-input v-model="itemForm.unit" /></el-form-item>
        <el-form-item label="价格（元）"><el-input v-model="itemForm.price" /></el-form-item>
        <el-form-item label="时令菜"><el-switch v-model="itemForm.is_seasonal" /></el-form-item>
        <el-form-item v-if="itemForm.is_seasonal" label="有效期起"><el-input v-model="itemForm.seasonal_from" placeholder="YYYY-MM-DD" /></el-form-item>
        <el-form-item v-if="itemForm.is_seasonal" label="有效期止"><el-input v-model="itemForm.seasonal_to" placeholder="YYYY-MM-DD" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="itemVisible = false">取消</el-button>
        <el-button type="primary" @click="submitItem">保存</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="optionVisible" title="新建选项" width="420px">
      <el-form label-position="top">
        <el-form-item label="类型">
          <el-select v-model="optionForm.option_type" style="width:100%">
            <el-option label="做法" value="COOKING" />
            <el-option label="忌口" value="AVOID" />
          </el-select>
        </el-form-item>
        <el-form-item label="文字"><el-input v-model="optionForm.label" /></el-form-item>
        <el-form-item label="绑定菜品">
          <el-select v-model="optionForm.item_id" clearable placeholder="空表示全店通用" style="width:100%">
            <el-option v-for="item in items" :key="item.id" :label="item.name" :value="item.id" />
          </el-select>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="optionVisible = false">取消</el-button>
        <el-button type="primary" @click="submitOption">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api/http';

const categories = ref([]);
const items = ref([]);
const options = ref([]);
const categoryVisible = ref(false);
const itemVisible = ref(false);
const optionVisible = ref(false);
const categoryForm = reactive({ id: null, name: '', sort_order: 0 });
const itemForm = reactive({
  id: null, code: '', name: '', category_id: null, unit: '份', price: '', is_seasonal: false, seasonal_from: '', seasonal_to: ''
});
const optionForm = reactive({ option_type: 'COOKING', label: '', item_id: null });

const activeCategories = computed(() => categories.value.filter((c) => c.status === 'ACTIVE'));
const cookingOptions = computed(() => options.value.filter((o) => o.option_type === 'COOKING'));
const avoidOptions = computed(() => options.value.filter((o) => o.option_type === 'AVOID'));

async function load() {
  const [catRes, itemRes, optRes] = await Promise.all([
    api('/api/v1/menu/categories?include_archived=1'),
    api('/api/v1/menu/items'),
    api('/api/v1/menu/options?include_archived=1')
  ]);
  categories.value = catRes.data.items;
  items.value = itemRes.data.items;
  options.value = optRes.data.items;
}

function openCategory(row) {
  Object.assign(categoryForm, row ? { id: row.id, name: row.name, sort_order: row.sort_order } : { id: null, name: '', sort_order: 0 });
  categoryVisible.value = true;
}

async function submitCategory() {
  try {
    if (categoryForm.id) {
      await api(`/api/v1/menu/categories/${categoryForm.id}`, {
        method: 'PATCH',
        body: { name: categoryForm.name, sort_order: Number(categoryForm.sort_order) }
      });
    } else {
      await api('/api/v1/menu/categories', {
        method: 'POST',
        body: { name: categoryForm.name, sort_order: Number(categoryForm.sort_order) }
      });
    }
    categoryVisible.value = false;
    await load();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

async function archiveCategory(row) {
  try {
    await api(`/api/v1/menu/categories/${row.id}`, { method: 'PATCH', body: { status: 'ARCHIVED' } });
    await load();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

function openItem(row) {
  Object.assign(itemForm, row ? {
    id: row.id,
    code: row.code,
    name: row.name,
    category_id: row.category_id,
    unit: row.unit,
    price: String(row.price),
    is_seasonal: row.is_seasonal,
    seasonal_from: row.seasonal_from || '',
    seasonal_to: row.seasonal_to || ''
  } : {
    id: null, code: '', name: '', category_id: activeCategories.value[0]?.id || null, unit: '份', price: '', is_seasonal: false, seasonal_from: '', seasonal_to: ''
  });
  itemVisible.value = true;
}

async function submitItem() {
  try {
    const body = {
      name: itemForm.name,
      category_id: itemForm.category_id,
      unit: itemForm.unit,
      price: Number(itemForm.price),
      is_seasonal: itemForm.is_seasonal,
      seasonal_from: itemForm.is_seasonal ? itemForm.seasonal_from : null,
      seasonal_to: itemForm.is_seasonal ? itemForm.seasonal_to : null
    };
    if (itemForm.id) {
      await api(`/api/v1/menu/items/${itemForm.id}`, { method: 'PATCH', body });
    } else {
      await api('/api/v1/menu/items', { method: 'POST', body: { ...body, code: itemForm.code } });
    }
    itemVisible.value = false;
    await load();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

async function archiveItem(row) {
  try {
    await api(`/api/v1/menu/items/${row.id}`, { method: 'PATCH', body: { status: 'ARCHIVED' } });
    await load();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

function openOption() {
  Object.assign(optionForm, { option_type: 'COOKING', label: '', item_id: null });
  optionVisible.value = true;
}

async function submitOption() {
  try {
    await api('/api/v1/menu/options', {
      method: 'POST',
      body: {
        option_type: optionForm.option_type,
        label: optionForm.label,
        item_id: optionForm.item_id || null
      }
    });
    optionVisible.value = false;
    await load();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

async function archiveOption(row) {
  try {
    await api(`/api/v1/menu/options/${row.id}`, { method: 'PATCH', body: { status: 'ARCHIVED' } });
    await load();
  } catch (err) {
    ElMessage.error(err.message);
  }
}

onMounted(() => {
  load().catch((err) => ElMessage.error(err.message));
});
</script>
