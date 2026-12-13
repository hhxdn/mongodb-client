<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { EJSON } from 'bson'
import type { Document } from 'bson'
import { useAppStore } from '../stores/app'
import { api, errorText } from '../api'
import { cellText, collectColumns, formatNumber, parseLiteral, toEditorText } from '../lib/util'
import type { FindResult } from '../types'

const store = useAppStore()

/** 默认给一个可运行的分组示例，降低上手成本 */
const pipeline = ref(`[
  { "$match": {} },
  { "$group": { "_id": "$status", "count": { "$sum": 1 } } },
  { "$sort": { "count": -1 } },
  { "$limit": 20 }
]`)
const allowWrite = ref(false)
const running = ref(false)
const docsText = ref<string[]>([])
const took = ref(0)
const stageCount = ref(0)
const error = ref('')
const viewMode = ref<'table' | 'json'>('table')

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
const columns = computed(() => collectColumns(docs.value))

/** 常用阶段模板，点击插入到管道末尾 */
const snippets = [
  { label: '$match', text: '{ "$match": { "status": "paid" } }' },
  { label: '$group', text: '{ "$group": { "_id": "$status", "count": { "$sum": 1 } } }' },
  { label: '$sort', text: '{ "$sort": { "createdAt": -1 } }' },
  { label: '$project', text: '{ "$project": { "name": 1, "amount": 1 } }' },
  { label: '$unwind', text: '{ "$unwind": "$tags" }' },
  { label: '$lookup', text: '{ "$lookup": { "from": "users", "localField": "userId", "foreignField": "_id", "as": "user" } }' },
  { label: '$limit', text: '{ "$limit": 50 }' }
]

/** 运行聚合 */
async function run(): Promise<void> {
  running.value = true
  error.value = ''
  try {
    const result = await api.invoke<FindResult>('mongo:aggregate', store.activeSessionId, {
      db: store.currentDb,
      coll: store.currentColl,
      pipeline: pipeline.value,
      allowWrite: allowWrite.value
    })
    docsText.value = result.docs
    took.value = result.took
    stageCount.value = result.stages ?? 0
    await store.pushHistory(`db.${store.currentColl}.aggregate([...])`)
  } catch (err) {
    error.value = errorText(err)
    docsText.value = []
  } finally {
    running.value = false
  }
}

/** 格式化 JSON（用 JSON5 解析后回写，保留用户写的字面量语义） */
function formatPipeline(): void {
  try {
    // 支持 ObjectId(...) 等 mongosh 字面量，再统一排版成 canonical EJSON
    const value = parseLiteral(pipeline.value, '聚合管道')
    pipeline.value = JSON.stringify(JSON.parse(EJSON.stringify(value as Document, { relaxed: false })), null, 2)
  } catch (err) {
    ElMessage.error(errorText(err))
  }
}

/** 追加阶段模板到数组末尾 */
function insertSnippet(text: string): void {
  const trimmed = pipeline.value.trim()
  if (trimmed.endsWith(']')) {
    const before = trimmed.slice(0, trimmed.lastIndexOf(']')).trimEnd()
    const comma = before.endsWith('[') ? '' : ','
    pipeline.value = `${before}${comma}\n  ${text}\n]`
  } else {
    pipeline.value = `[\n  ${text}\n]`
  }
}

/** 复制结果 */
async function copyResult(): Promise<void> {
  await navigator.clipboard.writeText(docsText.value.map((text) => toEditorText(JSON.parse(text))).join('\n'))
  ElMessage.success('已复制')
}

onMounted(() => {
  if (store.hasCollection) void run()
})
</script>

<template>
  <div v-if="!store.hasCollection" class="empty-state">
    <div>从左侧选择一个集合后再编辑聚合管道</div>
  </div>

  <div v-else class="agg-view">
    <div class="agg-left">
      <div class="pane-head">
        <span class="ms-panel-title">Pipeline</span>
        <span class="text-faint mono">{{ store.currentDb }}.{{ store.currentColl }}</span>
      </div>
      <el-input
        v-model="pipeline"
        type="textarea"
        class="mono pipeline-input"
        :style="{ fontSize: `${store.settings.editorFontSize}px` }"
        resize="none"
        spellcheck="false"
      />
      <div class="snippet-row">
        <el-button v-for="item in snippets" :key="item.label" size="small" text @click="insertSnippet(item.text)">
          {{ item.label }}
        </el-button>
      </div>
      <div class="agg-actions">
        <el-checkbox v-model="allowWrite" size="small">允许写回 ($out/$merge)</el-checkbox>
        <div class="spacer" />
        <el-button size="small" @click="formatPipeline">格式化</el-button>
        <el-button type="primary" size="small" :loading="running" @click="run">
          <el-icon><VideoPlay /></el-icon> 运行
        </el-button>
      </div>
    </div>

    <div class="agg-right">
      <div class="pane-head">
        <span class="ms-panel-title">结果</span>
        <span class="stat-pill">{{ formatNumber(docs.length) }} 条</span>
        <span class="stat-pill">{{ took }} ms</span>
        <span class="stat-pill">{{ stageCount }} 阶段</span>
        <div class="spacer" />
        <el-radio-group v-model="viewMode" size="small">
          <el-radio-button value="table">表格</el-radio-button>
          <el-radio-button value="json">JSON</el-radio-button>
        </el-radio-group>
        <el-button size="small" text @click="copyResult">复制</el-button>
      </div>

      <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" class="agg-error" />

      <div class="agg-result" v-loading="running">
        <el-table v-if="viewMode === 'table'" :data="docs" height="100%" size="small">
          <el-table-column
            v-for="column in columns"
            :key="column"
            :label="column"
            min-width="150"
            show-overflow-tooltip
          >
            <template #default="{ row }">
              <span class="mono result-cell">{{ cellText(row, column) }}</span>
            </template>
          </el-table-column>
          <template #empty>
            <div class="text-faint" style="padding: 40px">管道没有返回文档</div>
          </template>
        </el-table>

        <div v-else class="json-list">
          <pre v-for="(doc, index) in docs" :key="index" class="json-block ms-card mono">{{ toEditorText(doc) }}</pre>
          <div v-if="!docs.length" class="text-faint" style="padding: 40px; text-align: center">管道没有返回文档</div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.agg-view {
  height: 100%;
  display: grid;
  grid-template-columns: 44% 56%;
  min-height: 0;
}

.agg-left {
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--ms-border-soft);
  padding: 10px 12px 12px;
  min-height: 0;
}

.agg-right {
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 10px 12px 12px;
}

.pane-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}

.pipeline-input {
  flex: 1;
}

.pipeline-input :deep(.el-textarea__inner) {
  height: 100%;
  font-family: var(--ms-mono);
  line-height: 1.65;
}

.snippet-row {
  display: flex;
  flex-wrap: wrap;
  gap: 2px;
  padding: 6px 0;
}

.agg-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.spacer {
  flex: 1;
}

.agg-error {
  margin-bottom: 8px;
}

.agg-result {
  flex: 1;
  min-height: 0;
}

.result-cell {
  font-size: 12px;
  color: var(--ms-text-dim);
}

.json-list {
  height: 100%;
  overflow-y: auto;
  display: grid;
  gap: 8px;
  align-content: start;
}

.json-block {
  margin: 0;
  padding: 10px;
  white-space: pre-wrap;
  word-break: break-all;
  color: var(--ms-text-dim);
  line-height: 1.6;
  max-height: 300px;
  overflow: auto;
}
</style>