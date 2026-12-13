<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { EJSON } from 'bson'
import type { Document } from 'bson'
import { useAppStore } from '../stores/app'
import { api, errorText } from '../api'
import { cellText, collectColumns, formatBytes, formatNumber, idToEjson, parseLiteral, toEditorText } from '../lib/util'
import type { CollectionStats, FindResult } from '../types'

const store = useAppStore()

/** 查询条件（EJSON / mongosh 字面量均可） */
const filter = ref('{}')
const sort = ref('{}')
const projection = ref('{}')
const showAdvanced = ref(false)
const loading = ref(false)
const exporting = ref(false)

/** 查询结果 */
const docsText = ref<string[]>([])
const total = ref(0)
const took = ref(0)
const truncated = ref(false)
const page = ref(1)
const pageSize = ref(store.settings.pageSize)
const viewMode = ref<'table' | 'json'>('table')
const selected = ref<Document[]>([])
const stats = ref<CollectionStats | null>(null)
const error = ref('')

/** 编辑器状态 */
const drawerVisible = ref(false)
const editorMode = ref<'insert' | 'edit'>('insert')
const editorText = ref('')
const editorError = ref('')
const editingDoc = ref<Document | null>(null)
const saving = ref(false)

/** 解析后的文档；解析失败的行直接跳过而不是整页崩掉 */
const docs = computed<Document[]>(() =>
  docsText.value
    .map((text) => {
      try {
        return EJSON.parse(text, { relaxed: false }) as Document
      } catch {
        return null
      }
    })
    .filter((item): item is Document => !!item)
)

/** 表格列：所有文档顶层字段并集 */
const columns = computed(() => collectColumns(docs.value))

/** 当前集合的完整名 */
const fullName = computed(() => `${store.currentDb}.${store.currentColl}`)

/** 执行查询：分页 + 数量统计 + 集合状态 */
async function runQuery(resetPage = true): Promise<void> {
  if (!store.hasCollection) return
  if (resetPage) page.value = 1
  loading.value = true
  error.value = ''
  try {
    const result = await api.invoke<FindResult>('mongo:find', store.activeSessionId, {
      db: store.currentDb,
      coll: store.currentColl,
      filter: filter.value,
      sort: sort.value,
      projection: projection.value,
      skip: (page.value - 1) * pageSize.value,
      limit: pageSize.value
    })
    docsText.value = result.docs
    total.value = result.total
    took.value = result.took
    truncated.value = result.truncated
    selected.value = []
    await store.pushHistory(`db.${store.currentColl}.find(${filter.value || '{}'})`)
  } catch (err) {
    error.value = errorText(err)
    docsText.value = []
    total.value = 0
  } finally {
    loading.value = false
  }
}

/** 读取集合统计信息 */
async function loadStats(): Promise<void> {
  if (!store.hasCollection) return
  try {
    stats.value = await api.invoke<CollectionStats>(
      'mongo:stats',
      store.activeSessionId,
      store.currentDb,
      store.currentColl
    )
  } catch {
    stats.value = null
  }
}

/** 重置查询条件 */
async function resetQuery(): Promise<void> {
  filter.value = '{}'
  sort.value = '{}'
  projection.value = '{}'
  page.value = 1
  await runQuery()
}

/** 分页 / 每页条数变化 */
async function onPageChange(value: number): Promise<void> {
  page.value = value
  await runQuery(false)
}

async function onPageSizeChange(value: number): Promise<void> {
  pageSize.value = value
  page.value = 1
  await runQuery(false)
}

/** 打开新增文档编辑器 */
function openInsert(): void {
  editorMode.value = 'insert'
  editingDoc.value = null
  editorText.value = '{\n  \n}'
  editorError.value = ''
  drawerVisible.value = true
}

/** 打开编辑文档抽屉 */
function openEdit(row: Document): void {
  editorMode.value = 'edit'
  editingDoc.value = row
  editorText.value = toEditorText(row)
  editorError.value = ''
  drawerVisible.value = true
}

/** 保存：统一先做语法校验，再规范化成 canonical EJSON 发给主进程 */
async function saveDocument(): Promise<void> {
  editorError.value = ''
  let parsed: unknown
  try {
    parsed = parseLiteral(editorText.value, '文档')
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('文档必须是 JSON 对象')
    }
  } catch (err) {
    editorError.value = errorText(err)
    return
  }
  saving.value = true
  try {
    const canonical = EJSON.stringify(parsed as Document, { relaxed: false })
    if (editorMode.value === 'insert') {
      await api.invoke('mongo:insert', store.activeSessionId, {
        db: store.currentDb,
        coll: store.currentColl,
        doc: canonical
      })
      ElMessage.success('文档已插入')
    } else if (editingDoc.value) {
      await api.invoke('mongo:replace', store.activeSessionId, {
        db: store.currentDb,
        coll: store.currentColl,
        id: idToEjson(editingDoc.value),
        doc: canonical
      })
      ElMessage.success('文档已保存')
    }
    drawerVisible.value = false
    await runQuery(false)
    await loadStats()
  } catch (err) {
    editorError.value = errorText(err)
  } finally {
    saving.value = false
  }
}

/** 删除单条（编辑器里） */
async function deleteEditing(): Promise<void> {
  if (!editingDoc.value) return
  try {
    await ElMessageBox.confirm('确定删除这条文档？', '删除文档', { type: 'warning' })
  } catch {
    return
  }
  try {
    await api.invoke('mongo:delete', store.activeSessionId, {
      db: store.currentDb,
      coll: store.currentColl,
      ids: [idToEjson(editingDoc.value)]
    })
    drawerVisible.value = false
    ElMessage.success('已删除')
    await runQuery(false)
    await loadStats()
  } catch (err) {
    ElMessage.error(errorText(err))
  }
}

/** 批量删除选中 */
async function deleteSelected(): Promise<void> {
  if (!selected.value.length) return
  try {
    await ElMessageBox.confirm(`确定删除选中的 ${selected.value.length} 条文档？`, '批量删除', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消'
    })
  } catch {
    return
  }
  try {
    const count = await api.invoke<number>('mongo:delete', store.activeSessionId, {
      db: store.currentDb,
      coll: store.currentColl,
      ids: selected.value.map((row) => idToEjson(row))
    })
    ElMessage.success(`已删除 ${count} 条`)
    await runQuery(false)
    await loadStats()
  } catch (err) {
    ElMessage.error(errorText(err))
  }
}

/** 表格多选 */
function onSelectionChange(rows: Document[]): void {
  selected.value = rows
}

/** 导出当前页结果 */
async function exportDocs(format: 'json' | 'csv' | 'ndjson'): Promise<void> {
  if (!docsText.value.length) {
    ElMessage.warning('当前没有可导出的文档')
    return
  }
  exporting.value = true
  try {
    const result = await api.invoke<{ path: string; count: number } | null>('mongo:export', {
      db: store.currentDb,
      coll: store.currentColl,
      docs: docsText.value,
      format
    })
    if (result) ElMessage.success(`已导出 ${result.count} 条到 ${result.path}`)
  } catch (err) {
    ElMessage.error(errorText(err))
  } finally {
    exporting.value = false
  }
}

/** 导入 JSON / JSONL */
async function importDocs(): Promise<void> {
  try {
    const result = await api.invoke<{ path: string; inserted: number } | null>('mongo:import', {
      sessionId: store.activeSessionId,
      db: store.currentDb,
      coll: store.currentColl
    })
    if (result) {
      ElMessage.success(`已导入 ${result.inserted} 条`)
      await runQuery()
      await loadStats()
    }
  } catch (err) {
    ElMessage.error(errorText(err))
  }
}

/** 复制文档 JSON */
async function copyDoc(row: Document): Promise<void> {
  await navigator.clipboard.writeText(toEditorText(row))
  ElMessage.success('已复制 JSON')
}

onMounted(async () => {
  if (!store.hasCollection) return
  await Promise.all([runQuery(), loadStats()])
})
</script>

<template>
  <div v-if="!store.hasCollection" class="empty-state">
    <div>
      <el-icon :size="34" style="opacity: 0.4"><Document /></el-icon>
      <div style="margin-top: 10px">从左侧选择一个集合开始浏览</div>
    </div>
  </div>

  <div v-else class="doc-view">
    <!-- 集合信息条 -->
    <div class="coll-header">
      <div class="coll-title">
        <el-icon class="coll-icon"><Document /></el-icon>
        <span class="mono">{{ fullName }}</span>
        <el-tag v-if="stats?.capped" size="small" type="warning" effect="plain">capped</el-tag>
      </div>
      <div class="coll-stats">
        <span class="stat-pill">文档 {{ formatNumber(stats?.count ?? total) }}</span>
        <span class="stat-pill">数据 {{ formatBytes(stats?.size ?? 0) }}</span>
        <span class="stat-pill">存储 {{ formatBytes(stats?.storageSize ?? 0) }}</span>
        <span class="stat-pill">索引 {{ stats?.nindexes ?? 0 }} · {{ formatBytes(stats?.totalIndexSize ?? 0) }}</span>
      </div>
    </div>

    <!-- 查询栏 -->
    <div class="query-bar">
      <div class="query-row">
        <span class="query-label mono">filter</span>
        <el-input
          v-model="filter"
          placeholder='{ "status": "paid" }'
          class="mono query-input"
          @keyup.enter="runQuery()"
        />
        <el-button type="primary" :loading="loading" @click="runQuery()">
          <el-icon><Search /></el-icon> 查询
        </el-button>
        <el-button @click="showAdvanced = !showAdvanced">
          <el-icon><Operation /></el-icon> 排序/投影
        </el-button>
        <el-button text @click="resetQuery">重置</el-button>
      </div>

      <div v-if="showAdvanced" class="query-row advanced">
        <span class="query-label mono">sort</span>
        <el-input v-model="sort" placeholder='{ "createdAt": -1 }' class="mono query-input" />
        <span class="query-label mono">projection</span>
        <el-input v-model="projection" placeholder='{ "name": 1, "_id": 0 }' class="mono query-input" />
      </div>

      <div class="query-meta">
        <span class="stat-pill">{{ formatNumber(total) }} 条匹配</span>
        <span class="stat-pill">{{ took }} ms</span>
        <span v-if="truncated" class="stat-pill">未显示全部，可翻页继续</span>
        <div class="spacer" />
        <el-radio-group v-model="viewMode" size="small">
          <el-radio-button value="table">表格</el-radio-button>
          <el-radio-button value="json">JSON</el-radio-button>
        </el-radio-group>
        <el-button size="small" @click="openInsert">
          <el-icon><Plus /></el-icon> 新增文档
        </el-button>
        <el-button size="small" :disabled="!selected.length" @click="deleteSelected">
          <el-icon><Delete /></el-icon> 删除{{ selected.length ? `(${selected.length})` : '' }}
        </el-button>
        <el-dropdown trigger="click" @command="(cmd: string) => exportDocs(cmd as 'json')">
          <el-button size="small" :loading="exporting">
            <el-icon><Download /></el-icon> 导出
          </el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="json">JSON（保留类型）</el-dropdown-item>
              <el-dropdown-item command="ndjson">JSON Lines</el-dropdown-item>
              <el-dropdown-item command="csv">CSV（点号展开）</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
        <el-button size="small" @click="importDocs">
          <el-icon><Upload /></el-icon> 导入
        </el-button>
        <el-button size="small" text @click="runQuery(false)">
          <el-icon><Refresh /></el-icon>
        </el-button>
      </div>
    </div>

    <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" class="query-error" />

    <!-- 结果区 -->
    <div class="result-area" v-loading="loading">
      <el-table
        v-if="viewMode === 'table'"
        :data="docs"
        height="100%"
        size="small"
        @selection-change="onSelectionChange"
        @row-dblclick="openEdit"
      >
        <el-table-column type="selection" width="38" />
        <el-table-column
          v-for="column in columns"
          :key="column"
          :label="column"
          :width="column === '_id' ? 220 : undefined"
          :min-width="column === '_id' ? 220 : 160"
          show-overflow-tooltip
        >
          <template #default="{ row }">
            <span class="mono cell" :class="{ 'cell-id': column === '_id' }">{{ cellText(row, column) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="" width="122" fixed="right">
          <template #default="{ row }">
            <el-button size="small" text type="primary" @click.stop="openEdit(row)">编辑</el-button>
            <el-button size="small" text @click.stop="copyDoc(row)">复制</el-button>
          </template>
        </el-table-column>
        <template #empty>
          <div class="text-faint" style="padding: 40px">没有匹配的文档</div>
        </template>
      </el-table>

      <div v-else class="json-list">
        <div v-for="(doc, index) in docs" :key="index" class="json-card ms-card">
          <div class="json-card-head">
            <span class="text-faint mono">#{{ (page - 1) * pageSize + index + 1 }}</span>
            <div class="spacer" />
            <el-button size="small" text @click="copyDoc(doc)">复制</el-button>
            <el-button size="small" text type="primary" @click="openEdit(doc)">编辑</el-button>
          </div>
          <pre class="json-body mono">{{ toEditorText(doc) }}</pre>
        </div>
        <div v-if="!docs.length" class="text-faint" style="padding: 40px; text-align: center">没有匹配的文档</div>
      </div>
    </div>

    <div class="pager">
      <el-pagination
        :current-page="page"
        :page-size="pageSize"
        :page-sizes="[20, 50, 100, 200]"
        :total="Math.min(total, 1000000)"
        layout="total, sizes, prev, pager, next, jumper"
        background
        @current-change="onPageChange"
        @size-change="onPageSizeChange"
      />
    </div>

    <!-- 文档编辑器 -->
    <el-drawer
      v-model="drawerVisible"
      :title="editorMode === 'insert' ? `新增文档 · ${fullName}` : `编辑文档 · ${fullName}`"
      size="620px"
      :destroy-on-close="true"
    >
      <div class="editor-wrap">
        <div class="editor-hint text-faint">
          支持 mongosh 字面量：<code>ObjectId("...")</code>、<code>ISODate("2026-01-01")</code>、
          <code>NumberLong("1")</code>。对象键可省略引号。
        </div>
        <el-input
          v-model="editorText"
          type="textarea"
          class="mono editor-area"
          :style="{ fontSize: `${store.settings.editorFontSize}px` }"
          resize="none"
        />
        <el-alert v-if="editorError" :title="editorError" type="error" show-icon :closable="false" />
      </div>
      <template #footer>
        <div class="editor-footer">
          <el-button v-if="editorMode === 'edit'" type="danger" plain @click="deleteEditing">
            <el-icon><Delete /></el-icon> 删除
          </el-button>
          <div class="spacer" />
          <el-button @click="drawerVisible = false">取消</el-button>
          <el-button type="primary" :loading="saving" @click="saveDocument">
            {{ editorMode === 'insert' ? '插入' : '保存' }}
          </el-button>
        </div>
      </template>
    </el-drawer>
  </div>
</template>

<style scoped>
.doc-view {
  height: 100%;
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.coll-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 10px 16px 6px;
  flex-wrap: wrap;
}

.coll-title {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 13px;
  font-weight: 600;
}

.coll-icon {
  color: var(--ms-green);
}

.coll-stats {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.query-bar {
  padding: 6px 16px 8px;
  border-bottom: 1px solid var(--ms-border-soft);
}

.query-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.query-row.advanced {
  margin-top: 8px;
}

.query-label {
  color: var(--ms-text-faint);
  font-size: 11.5px;
  flex: 0 0 auto;
}

.query-input {
  flex: 1;
}

.query-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
  flex-wrap: wrap;
}

.stat-pill.warn {
  color: var(--ms-amber);
}

.spacer {
  flex: 1;
}

.query-error {
  margin: 8px 16px 0;
}

.result-area {
  flex: 1;
  min-height: 0;
  padding: 0 8px;
}

.cell {
  font-size: 12px;
  color: var(--ms-text-dim);
}

.cell-id {
  color: var(--ms-text);
}

.json-list {
  height: 100%;
  overflow-y: auto;
  padding: 8px;
  display: grid;
  gap: 8px;
  align-content: start;
}

.json-card {
  padding: 8px 10px 10px;
}

.json-card-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
}

.json-body {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-all;
  line-height: 1.6;
  color: var(--ms-text-dim);
  max-height: 320px;
  overflow: auto;
}

.pager {
  padding: 6px 16px 10px;
  display: flex;
  justify-content: flex-end;
  border-top: 1px solid var(--ms-border-soft);
}

.editor-wrap {
  height: 100%;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.editor-hint {
  font-size: 11.5px;
  line-height: 1.7;
}

.editor-hint code {
  font-family: var(--ms-mono);
  color: var(--ms-green);
}

.editor-area {
  flex: 1;
}

.editor-area :deep(.el-textarea__inner) {
  height: 100%;
  font-family: var(--ms-mono);
  line-height: 1.7;
}

.editor-footer {
  display: flex;
  align-items: center;
  width: 100%;
}
</style>