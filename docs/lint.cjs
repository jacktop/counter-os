#!/usr/bin/env node
/*
 * PRD 事实源校验与 lint
 *
 * 两层检查：
 *   1. Schema 层 —— JSON Schema Draft 2020-12 能表达的静态约束
 *   2. Lint 层   —— schema 表达不了的跨条目 / 跨文件约束
 *
 * 依赖：npm i ajv@8 ajv-formats
 * 用法：node lint.cjs [事实源.json] [schema.json]
 */

const fs = require('fs');
const path = require('path');
const Ajv2020 = require('ajv/dist/2020');
const addFormats = require('ajv-formats');

const DIR = __dirname;
const dataPath = process.argv[2] || path.join(DIR, 'sample-three-features.json');
const schemaPath = process.argv[3] || path.join(DIR, 'prd-source.schema.json');

const data = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));

const errors = [];
const warnings = [];
const infos = [];

function err(msg) { errors.push(msg); }
function warn(msg) { warnings.push(msg); }
function info(msg) { infos.push(msg); }

/* ---------- 1. Schema 层 ---------- */

const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);
const validate = ajv.compile(schema);
const ok = validate(data);

if (!ok) {
  for (const e of validate.errors) {
    err(`[schema] ${e.instancePath || '/'} ${e.message}` +
        (e.params && Object.keys(e.params).length ? ` | ${JSON.stringify(e.params)}` : ''));
  }
} else {
  info('Schema 校验通过（Draft 2020-12，含 date-time 格式）');
}

/* ---------- 2. Lint 层 ---------- */

// 2.1 编号唯一
const seenF = new Map();
for (const f of data.features || []) {
  if (seenF.has(f.id)) err(`[编号] 功能项 ${f.id} 重复出现`);
  seenF.set(f.id, f);
}
const seenE = new Map();
for (const e of data.entities || []) {
  if (seenE.has(e.id)) err(`[编号] 实体 ${e.id} 重复出现`);
  seenE.set(e.id, e);
}

// 2.2 编号不得越过计数器（防模型私造编号）
const maxF = Math.max(0, ...[...seenF.keys()].map((s) => parseInt(s.slice(2), 10)));
const maxE = Math.max(0, ...[...seenE.keys()].map((s) => parseInt(s.slice(2), 10)));
if (data.meta && maxF >= data.meta.next_feature_seq) {
  err(`[编号] 存在 F-${String(maxF).padStart(3, '0')}，但 next_feature_seq=${data.meta.next_feature_seq}，计数器未推进`);
}
if (data.meta && maxE >= data.meta.next_entity_seq) {
  err(`[编号] 存在 E-${String(maxE).padStart(3, '0')}，但 next_entity_seq=${data.meta.next_entity_seq}，计数器未推进`);
}

// 2.3 实体引用完整
for (const f of data.features || []) {
  for (const eid of f.entities || []) {
    if (!seenE.has(eid)) err(`[引用] ${f.id} 引用了不存在的实体 ${eid}`);
  }
  for (const fld of (f.detail && f.detail.fields) || []) {
    if (!seenE.has(fld.entity)) err(`[引用] ${f.id}.detail.fields 引用了不存在的实体 ${fld.entity}`);
  }
}
for (const e of data.entities || []) {
  for (const rel of e.relations || []) {
    if (!seenE.has(rel.to)) err(`[引用] ${e.id}.relations 指向不存在的实体 ${rel.to}`);
  }
}

// 2.4 墓碑不得仍被实现映射引用
const tombstoned = new Set((data.entities || []).filter((e) => e.status === 'tombstone').map((e) => e.id));
for (const f of data.features || []) {
  if (f.status !== 'tombstone') continue;
  for (const g of data.features || []) {
    if (g.status === 'tombstone') continue;
    if ((g.entities || []).some((x) => tombstoned.has(x))) {
      warn(`[矛盾] ${g.id} 仍引用已墓碑化的实体`);
    }
  }
}

// 2.5 evidence 占位检测（删除守卫依赖真实原话）
for (const f of data.features || []) {
  if (f.evidence && /【待回填】/.test(f.evidence)) {
    warn(`[证据] ${f.id} 的 evidence 仍是占位文本，删除守卫的子串匹配将无法生效`);
  }
}

// 2.6 涉及关键争抢资源的功能项必须写清事务边界（schema 已强制，此处二次确认并给出可读提示）
for (const f of data.features || []) {
  const c = f.detail && f.detail.concurrency;
  if (c && c.touches_critical) {
    if (!c.transaction_boundary || !c.lock_scope) {
      err(`[一致性] ${f.id} 读写关键资源但未声明 transaction_boundary 或 lock_scope`);
    }
    if (!c.critical_resources || c.critical_resources.length === 0) {
      err(`[一致性] ${f.id} 声明 touches_critical 但未列出 critical_resources`);
    }
  }
  // 声明了争抢资源却不声明 touches_critical，属于自相矛盾
  if (c && !c.touches_critical && c.critical_resources && c.critical_resources.length) {
    err(`[一致性] ${f.id} 列出了 critical_resources 但 touches_critical 为 false`);
  }
}

// 2.6b 角色枚举一致性：detail.roles 里出现的角色必须在 overview.roles 中定义
const knownRoles = new Set((data.overview && data.overview.roles || []).map((r) => r.role));
for (const f of data.features || []) {
  for (const r of (f.detail && f.detail.roles) || []) {
    if (!knownRoles.has(r.role)) err(`[角色] ${f.id} 使用了未在 overview.roles 中定义的角色 ${r.role}`);
  }
}

// 2.6c 依赖完整性：depends_on 必须指向存在的功能项，且不得成环
const byId = new Map((data.features || []).map((f) => [f.id, f]));
for (const f of data.features || []) {
  for (const d of f.depends_on || []) {
    if (!byId.has(d)) err(`[依赖] ${f.id} 依赖了不存在的功能项 ${d}`);
    if (d === f.id) err(`[依赖] ${f.id} 依赖了自己`);
  }
}
const color = new Map();
function visit(id, stack) {
  if (color.get(id) === 2) return;
  if (color.get(id) === 1) { err(`[依赖] 存在循环依赖：${[...stack, id].join(' → ')}`); return; }
  color.set(id, 1);
  for (const d of (byId.get(id) || {}).depends_on || []) {
    if (byId.has(d)) visit(d, [...stack, id]);
  }
  color.set(id, 2);
}
for (const f of data.features || []) visit(f.id, []);

// 2.6d 非阻塞待确认必须带默认取值
for (const q of data.open_questions || []) {
  if (!q.blocking && q.status === 'open' && !q.assumption) {
    err(`[待确认] ${q.id} 标记为非阻塞但未给出 assumption`);
  }
}

// 2.7 模块容量软提醒
const byModule = {};
for (const f of data.features || []) {
  if (f.status === 'tombstone') continue;
  byModule[f.module] = (byModule[f.module] || 0) + 1;
}
for (const [m, n] of Object.entries(byModule)) {
  if (n > 20) warn(`[容量] 模块「${m}」已有 ${n} 个功能项，建议拆分`);
}

// 2.8 实现映射落地情况
let implTotal = 0;
let implMissing = 0;
for (const f of data.features || []) {
  for (const i of f.impl || []) {
    implTotal++;
    if (i.kind === 'api' || i.kind === 'table') continue; // 契约与表名不是文件路径
    if (!fs.existsSync(path.join(DIR, i.ref))) implMissing++;
  }
}
if (implTotal > 0) {
  info(`实现映射共 ${implTotal} 条，其中 ${implMissing} 条指向的源码文件尚未存在（项目未实施，属预期）`);
}

// 2.9 待确认事项
for (const q of data.open_questions || []) {
  if (q.blocking && q.status === 'open') {
    err(`[阻塞] ${q.id} 标记为 blocking 且未解决，将阻塞交付：${q.question}`);
  }
}

/* ---------- 输出 ---------- */

const pad = (s) => s;
console.log('=== PRD 事实源校验 ===');
console.log(`文件：${path.basename(dataPath)}`);
console.log(`功能项 ${(data.features || []).length} 个 · 实体 ${(data.entities || []).length} 个 · 待确认 ${(data.open_questions || []).length} 条`);
console.log('');

for (const m of infos) console.log(`  info  ${pad(m)}`);
for (const m of warnings) console.log(`  warn  ${pad(m)}`);
for (const m of errors) console.log(`  ERROR ${pad(m)}`);

console.log('');
console.log(`结论：${errors.length === 0 ? 'PASS' : 'BLOCKED'}（error ${errors.length} / warn ${warnings.length}）`);
process.exit(errors.length === 0 ? 0 : 1);
