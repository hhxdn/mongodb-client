<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useAppStore } from '../stores/app'
import { api, errorText } from '../api'
import { parseLiteral } from '../lib/util'

const store = useAppStore()

/** 索引列表 */
const indexes = ref<Array<Record<string, unknown>>>([])
const loading = ref(false)
const showCreate = ref(false)
const creating = ref(false)

/** 新建索引表单 */
const keysText = ref('{\n  "field": 1\n}')
const nameText = ref('')
const unique = ref(false)
const sparse = ref(false)
const hidden = ref(false)
const ttl = ref<number | null>(null)
const partialText = ref('')
const createError = ref('')

/** Explain */
const explainFilter = ref('{}')
const explainSort = ref('{}')
const explaining = ref(false)
const explainSummary = ref<Record<string, unknown> | null>(null)
const explainRaw = ref('')
const explainError = ref('')

/** 索引行里展示的键列表 */
const rows = computed(() =>
  indexes.value.map((item) => ({
    name: String(item.name ?? ''),
    keys: Object.entries((item.key as Record<string, unknown>) ?? {})
      .map(([field, direction]) => `${field}: ${direction}`)
      .join(', '),
    unique: !!item.unique,
    sparse: !!item.sparse,
    hidden: !!item.hidden,
    ttl: item.expireAfterSeconds as number | undefined,
    size: item.size as number | undefined,
    partial: item.partialFilterExpression ? JSON.stringify(item.partialFilterExpression) : ''
  }))
)

/** 加载索引 */
async function load(): Promise<void> {
  if (!store.hasCollection) return
  loading.value = true
  try {
    indexes.value = await api.invoke<Array<Record<string, unknown>>>(
      'mongo:indexes',
      store.activeSessionId,
      store.currentDb,
      store.currentColl
    )
  } catch (err) {
    ElMessage.error(errorText(err))
  } finally {
    loading.value = false
  }
}

/** 新建索引：字段与选项分别校验，避免把非法 JSON 发给服务端 */
async function create(): Promise<void> {
  createError.value = ''
  let keys: unknown
  try {
    keys = parseLiteral(keysText.value, '索引字段')
    if (!keys || typeof keys !== 'object' || Array.isArray(keys) || !Object.keys(keys).length) {
      throw new Error('索引字段必须是非空对象')
    }
  } catch (err) {
    createError.value = errorText(err)
    return
  }
  const options: Record<string, unknown> = {}
  if (nameText.value.trim()) options.name = nameText.value.trim()
  if (unique.value) options.unique = true
  if (sparse.value) options.sparse = true
  if (hidden.value) options.hidden = true
  if (ttl.value !== null && ttl.value !== undefined) options.expireAfterSeconds = ttl.value
  if (partialText.value.trim()) {
    try {
      options.partialFilterExpression = parseLiteral(partialText.value, '部分过滤条件')
    } catch (err) {
      createError.value = errorText(err)
      return
    }
  }
  creating.value = true
  try {
    const name = await api.invoke<string>('mongo:index:create', store.activeSessionId, {
      db: store.currentDb,
      coll: store.currentColl,
      keys: JSON.stringify(keys),
      options: JSON.stringify(options)
    })
    ElMessage.success(`索引 ${name} 已创建`)
    showCreate.value = false
    keysText.value = '{\n  "field": 1\n}'
    nameText.value = ''
    unique.value = false
    sparse.value = false
    hidden.value = false
    ttl.value = null
    partialText.value = ''
    await load()
  } catch (err) {
    createError.value = errorText(err)
  } finally {
    creating.value = false
  }
}

/** 删除索引 */
async function drop(name: string): Promise<void> {
  try {
    await ElMessageBox.confirm(`确定删除索引 ${name}？`, '删除索引', { type: 'warning' })
    await api.invoke('mongo:index:drop', store.activeSessionId, {
      db: store.currentDb,
      coll: store.currentColl,
      name
    })
    ElMessage.success('索引已删除')
    await load()
  } catch (err) {
    if (err instanceof Error) ElMessage.error(errorText(err))
  }
}

/** 执行 Explain */
async function runExplain(): Promise<void> {
  explaining.value = true
  explainError.value = ''
  explainSummary.value = null
  explainRaw.value = ''
  try {
    const result = await api.invoke<{ summary: Record<string, unknown>; raw: string }>(
      'mongo:explain',
      store.activeSessionId,
      {
        db: store.currentDb,
        coll: store.currentColl,
        filter: explainFilter.value,
        sort: explainSort.value,
        projection: '{}'
      }
    )
    explainSummary.value = result.summary
    explainRaw.value = result.raw
  } catch (err) {
    explainError.value = errorText(err)
  } finally {
    explaining.value = false
  }
}

onMounted(() => {
  if (store.hasCollection) void load()
})
</script>

<template>
  <div v-if="!store.hasCollection" class="empty-state">
    <div>从左侧选择一个集合后管理索引</div>
  </div>

  <div v-else class="index-view">
    <div class="index-main">
      <div class="pane-head">
        <span class="ms-panel-title">索引</span>
        <span class="text-faint mono">{{ store.currentDb }}.{{ store.currentColl }}</span>
        <div class="spacer" />
        <el-button size="small" @click="load"><el-icon><Refresh /></el-icon> 刷新</el-button>
        <el-button size="small" type="primary" @click="showCreate = true">
          <el-icon><Plus /></el-icon> 新建索引
        </el-button>
      </div>

      <el-table :data="rows" size="small" height="100%" v-loading="loading">
        <el-table-column prop="name" label="名称" min-width="180" show-overflow-tooltip>
          <template #default="{ row }">
            <span class="mono">{{ row.name }}</span>
            <el-tag v-if="row.name === '_id_'" size="small" effect="plain" style="margin-left: 6px">内置</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="keys" label="字段" min-width="220" show-overflow-tooltip>
          <template #default="{ row }"><span class="mono text-dim">{{ row.keys }}</span></template>
        </el-table-column>
        <el-table-column label="属性" min-width="200">
          <template #default="{ row }">
            <el-tag v-if="row.unique" size="small" type="success" effect="plain">unique</el-tag>
            <el-tag v-if="row.sparse" size="small" type="info" effect="plain">sparse</el-tag>
            <el-tag v-if="row.ttl !== undefined" size="small" type="warning" effect="plain">TTL {{ row.ttl }}s</el-tag>
            <el-tag v-if="row.hidden" size="small" effect="plain">hidden</el-tag>
            <span v-if="row.partial" class="text-faint mono partial">{{ row.partial }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="90" fixed="right">
          <template #default="{ row }">
            <el-button
              size="small"
              text
              type="danger"
              :disabled="row.name === '_id_'"
              @click="drop(row.name)"
            >删除</el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <div class="explain-pane">
      <div class="pane-head">
        <span class="ms-panel-title">执行计划 Explain</span>
        <div class="spacer" />
        <el-button size="small" type="primary" :loading="explaining" @click="runExplain">分析</el-button>
      </div>
      <div class="explain-inputs">
        <el-input v-model="explainFilter" placeholder='filter: { "status": "paid" }' class="mono" />
        <el-input v-model="explainSort" placeholder='sort: { "createdAt": -1 }' class="mono" />
      </div>

      <el-alert v-if="explainError" :title="explainError" type="error" show-icon :closable="false" />

      <template v-if="explainSummary">
        <div class="explain-cards">
          <div class="explain-card ms-card">
            <div class="ms-panel-title">索引</div>
            <div class="explain-value mono">{{ explainSummary.indexName }}</div>
          </div>
          <div class="explain-card ms-card">
            <div class="ms-panel-title">耗时</div>
            <div class="explain-value">{{ explainSummary.executionTimeMillis }} ms</div>
          </div>
          <div class="explain-card ms-card">
            <div class="ms-panel-title">扫描 / 返回</div>
            <div class="explain-value">
              {{ explainSummary.totalDocsExamined }} / {{ explainSummary.nReturned }}
            </div>
          </div>
          <div class="explain-card ms-card">
            <div class="ms-panel-title">选择性</div>
            <div class="explain-value" :class="{ warn: Number(explainSummary.selectivity) > 10 }">
              {{ explainSummary.selectivity ?? '—' }}
            </div>
          </div>
        </div>
        <div class="stage-tags">
          <el-tag
            v-for="stage in (explainSummary.stages as string[]) || []"
            :key="stage"
            size="small"
            effect="plain"
          >{{ stage }}</el-tag>
        </div>
        <el-collapse class="raw">
          <el-collapse-item title="完整执行计划" name="raw">
            <pre class="mono raw-json">{{ explainRaw }}</pre>
          </el-collapse-item>
        </el-collapse>
      </template>
      <div v-else class="text-faint explain-placeholder">
        输入过滤条件后点击“分析”，可看到使用的是哪个索引、扫描了多少文档。
      </div>
    </div>

    <!-- 新建索引弹窗 -->
    <el-dialog v-model="showCreate" title="新建索引" width="520px">
      <el-form label-width="96px" label-position="left">
        <el-form-item label="字段" required>
          <el-input v-model="keysText" type="textarea" :rows="4" class="mono" placeholder='{ "email": 1 }' />
        </el-form-item>
        <el-form-item label="索引名">
          <el-input v-model="nameText" placeholder="留空由服务端生成" />
        </el-form-item>
        <el-form-item label="选项">
          <div class="option-row">
            <el-checkbox v-model="unique">唯一</el-checkbox>
            <el-checkbox v-model="sparse">稀疏</el-checkbox>
            <el-checkbox v-model="hidden">隐藏</el-checkbox>
          </div>
        </el-form-item>
        <el-form-item label="TTL(秒)">
          <el-input-number v-model="ttl" :min="0" :controls="false" placeholder="可留空" class="ttl-input" />
        </el-form-item>
        <el-form-item label="部分索引">
          <el-input
            v-model="partialText"
            type="textarea"
            :rows="2"
            class="mono"
            placeholder='{ "status": "active" }（仅对满足条件的文档建索引）'
          />
        </el-form-item>
        <el-alert v-if="createError" :title="createError" type="error" show-icon :closable="false" />
      </el-form>
      <template #footer>
        <el-button @click="showCreate = false">取消</el-button>
        <el-button type="primary" :loading="creating" @click="create">创建</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.index-view {
  height: 100%;
  display: grid;
  grid-template-rows: 58% 42%;
  min-height: 0;
}

.index-main,
.explain-pane {
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 10px 12px;
}

.index-main {
  border-bottom: 1px solid var(--ms-border-soft);
}

.pane-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}

.spacer {
  flex: 1;
}

.partial {
  margin-left: 6px;
  font-size: 11px;
}

.explain-inputs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  margin-bottom: 8px;
}

.explain-cards {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
  margin-top: 8px;
}

.explain-card {
  padding: 8px 10px;
}

.explain-value {
  margin-top: 4px;
  font-size: 13px;
  font-weight: 600;
}

.explain-value.warn {
  color: var(--ms-amber);
}

.stage-tags {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 8px;
}

.raw {
  margin-top: 6px;
}

.raw-json {
  max-height: 180px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-all;
  margin: 0;
  color: var(--ms-text-dim);
  line-height: 1.6;
}

.explain-placeholder {
  margin-top: 10px;
  font-size: 12px;
  line-height: 1.7;
}

.option-row {
  display: flex;
  gap: 14px;
}

.ttl-input {
  width: 140px;
}
</style>