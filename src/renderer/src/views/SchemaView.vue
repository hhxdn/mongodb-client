<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { useAppStore } from '../stores/app'
import { api, errorText } from '../api'
import type { SchemaField } from '../types'

const store = useAppStore()

const sampleSize = ref(store.settings.schemaSampleSize)
const loading = ref(false)
const sampled = ref(0)
const total = ref(0)
const fields = ref<SchemaField[]>([])
const error = ref('')

/** 覆盖率分档配色：核心字段绿色，稀疏字段灰色 */
function coverageColor(coverage: number): string {
  if (coverage >= 0.95) return '#13aa52'
  if (coverage >= 0.5) return '#5b9dff'
  if (coverage >= 0.2) return '#f5a623'
  return '#6b7484'
}

/** 类型徽标样式复用全局 .type-xxx */
function typeClass(type: string): string {
  return `type-${type.toLowerCase()}`
}

const coverageRows = computed(() => fields.value.slice(0, 60))

/** 执行结构分析 */
async function analyze(): Promise<void> {
  if (!store.hasCollection) return
  loading.value = true
  error.value = ''
  try {
    const result = await api.invoke<{ sampled: number; total: number; fields: SchemaField[] }>(
      'mongo:schema',
      store.activeSessionId,
      { db: store.currentDb, coll: store.currentColl, size: sampleSize.value }
    )
    sampled.value = result.sampled
    total.value = result.total
    fields.value = result.fields
    if (!result.fields.length) ElMessage.info('采样结果为空，集合可能没有文档')
  } catch (err) {
    error.value = errorText(err)
    fields.value = []
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  if (store.hasCollection) void analyze()
})
</script>

<template>
  <div v-if="!store.hasCollection" class="empty-state">
    <div>从左侧选择一个集合后查看结构</div>
  </div>

  <div v-else class="schema-view">
    <div class="schema-head">
      <span class="ms-panel-title">字段结构</span>
      <span class="text-faint mono">{{ store.currentDb }}.{{ store.currentColl }}</span>
      <div class="spacer" />
      <span class="text-faint">采样</span>
      <el-input-number v-model="sampleSize" :min="20" :max="2000" :step="20" size="small" :controls="false" class="sample-input" />
      <el-button size="small" type="primary" :loading="loading" @click="analyze">
        <el-icon><Histogram /></el-icon> 分析
      </el-button>
    </div>

    <div class="schema-meta">
      <span class="stat-pill">采样 {{ sampled }} 条</span>
      <span class="stat-pill">集合约 {{ total }} 条</span>
      <span class="stat-pill">{{ fields.length }} 个字段路径</span>
      <span class="text-faint hint">覆盖率 = 出现该字段的文档数 / 采样文档数</span>
    </div>

    <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" />

    <div class="schema-body" v-loading="loading">
      <el-table :data="coverageRows" size="small" height="100%">
        <el-table-column prop="path" label="字段路径" min-width="220" show-overflow-tooltip>
          <template #default="{ row }"><span class="mono">{{ row.path }}</span></template>
        </el-table-column>
        <el-table-column label="类型" min-width="220">
          <template #default="{ row }">
            <span v-for="type in row.types" :key="type" class="type-tag" :class="typeClass(type)">{{ type }}</span>
          </template>
        </el-table-column>
        <el-table-column label="覆盖率" width="240">
          <template #default="{ row }">
            <div class="coverage">
              <el-progress
                :percentage="Math.round(row.coverage * 100)"
                :stroke-width="8"
                :show-text="false"
                :color="coverageColor(row.coverage)"
                class="coverage-bar"
              />
              <span class="coverage-text mono">{{ Math.round(row.coverage * 100) }}%</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column prop="count" label="出现次数" width="96" align="right" />
        <el-table-column prop="example" label="示例值" min-width="200" show-overflow-tooltip>
          <template #default="{ row }"><span class="mono text-dim">{{ row.example }}</span></template>
        </el-table-column>
        <template #empty>
          <div class="text-faint" style="padding: 40px">点击“分析”开始采样</div>
        </template>
      </el-table>
    </div>
  </div>
</template>

<style scoped>
.schema-view {
  height: 100%;
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 10px 12px 12px;
}

.schema-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.spacer {
  flex: 1;
}

.sample-input {
  width: 100px;
}

.schema-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 8px 0;
  flex-wrap: wrap;
}

.hint {
  font-size: 11.5px;
}

.schema-body {
  flex: 1;
  min-height: 0;
}

.coverage {
  display: flex;
  align-items: center;
  gap: 8px;
}

.coverage-bar {
  flex: 1;
}

.coverage-text {
  width: 38px;
  text-align: right;
  color: var(--ms-text-dim);
  font-size: 11.5px;
}
</style>