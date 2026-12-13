<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { EJSON } from 'bson'
import type { Document } from 'bson'
import type { EChartsOption } from 'echarts'
import { useAppStore } from '../stores/app'
import { api, errorText } from '../api'
import { formatBytes, formatNumber, formatUptime, toEditorText } from '../lib/util'
import EChart from '../components/EChart.vue'
import type { ServerSnapshot } from '../types'

const store = useAppStore()

const snapshot = ref<ServerSnapshot | null>(null)
const ops = ref<Document[]>([])
const slow = ref<Document[]>([])
const loading = ref(false)
const paused = ref(false)
const tab = ref<'ops' | 'slow'>('ops')

/** 采样曲线：最多保留 60 个点（约 2 分钟） */
const timeline = ref<Array<{ at: string; qps: number; conn: number; mem: number }>>([])
let timer: ReturnType<typeof setInterval> | null = null

/** 刷新快照 + currentOp */
async function refresh(): Promise<void> {
  if (!store.activeSessionId || paused.value) return
  loading.value = true
  try {
    const [status, current] = await Promise.all([
      api.invoke<ServerSnapshot>('mongo:serverStatus', store.activeSessionId),
      api.invoke<string[]>('mongo:currentOp', store.activeSessionId)
    ])
    snapshot.value = status
    ops.value = current.map((text) => EJSON.parse(text, { relaxed: false }) as Document)
    timeline.value.push({
      at: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
      qps: status.qps,
      conn: status.connections.current,
      mem: status.mem.resident
    })
    if (timeline.value.length > 60) timeline.value = timeline.value.slice(-60)
  } catch (err) {
    ElMessage.error(errorText(err))
  } finally {
    loading.value = false
  }
}

/** 读取当前库的慢查询（需要开启 profiling） */
async function loadSlow(): Promise<void> {
  try {
    const list = await api.invoke<string[]>('mongo:slowOps', store.activeSessionId, store.currentDb || 'admin')
    slow.value = list.map((text) => EJSON.parse(text, { relaxed: false }) as Document)
    if (!list.length) ElMessage.info('没有慢查询记录（需对目标库开启 profiling）')
  } catch (err) {
    ElMessage.error(errorText(err))
  }
}

/** 双轴折线：QPS 与连接数看左轴，内存看右轴（MB） */
const chartOption = computed<EChartsOption>(() => {
  const rows = timeline.value
  return {
    backgroundColor: 'transparent',
    grid: { left: 44, right: 48, top: 28, bottom: 26 },
    tooltip: { trigger: 'axis' },
    legend: { data: ['QPS', '连接数', '内存 MB'], right: 8, top: 0, textStyle: { fontSize: 11 } },
    xAxis: {
      type: 'category',
      data: rows.map((item) => item.at),
      axisLine: { lineStyle: { color: '#2b3340' } },
      axisLabel: { color: '#6b7484', fontSize: 10 }
    },
    yAxis: [
      {
        type: 'value',
        axisLabel: { color: '#6b7484', fontSize: 10 },
        splitLine: { lineStyle: { color: 'rgba(43,51,64,0.5)' } }
      },
      {
        type: 'value',
        axisLabel: { color: '#6b7484', fontSize: 10 },
        splitLine: { show: false }
      }
    ],
    series: [
      { name: 'QPS', type: 'line', smooth: true, showSymbol: false, data: rows.map((item) => item.qps), itemStyle: { color: '#3ddc97' }, areaStyle: { opacity: 0.08 } },
      { name: '连接数', type: 'line', smooth: true, showSymbol: false, data: rows.map((item) => item.conn), itemStyle: { color: '#5b9dff' } },
      { name: '内存 MB', type: 'line', smooth: true, showSymbol: false, yAxisIndex: 1, data: rows.map((item) => item.mem), itemStyle: { color: '#f5a623' } }
    ]
  }
})

/** 当前操作表格行 */
const opRows = computed(() =>
  ops.value.map((op) => ({
    opid: String(op.opid ?? ''),
    op: String(op.op ?? ''),
    ns: String(op.ns ?? ''),
    secs: Number(op.secs_running ?? 0),
    desc: String(op.desc ?? op.command?.find ?? op.command?.getMore ?? ''),
    raw: toEditorText(op)
  }))
)

const slowRows = computed(() =>
  slow.value.map((op) => ({
    ts: op.ts ? new Date(op.ts as Date).toLocaleString('zh-CN', { hour12: false }) : '',
    op: String(op.op ?? ''),
    ns: String(op.ns ?? ''),
    millis: Number(op.millis ?? 0),
    plan: String(op.planSummary ?? ''),
    raw: toEditorText(op)
  }))
)

onMounted(async () => {
  await refresh()
  timer = setInterval(() => void refresh(), 2000)
})

onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
})
</script>

<template>
  <div class="monitor-view">
    <div class="monitor-head">
      <span class="ms-panel-title">服务器监控</span>
      <span v-if="snapshot" class="text-faint mono">{{ snapshot.host }} · {{ snapshot.process }}</span>
      <el-tag v-if="snapshot?.replSet" size="small" effect="plain">{{ snapshot.replSet }}</el-tag>
      <div class="spacer" />
      <span class="text-faint">2 秒采样</span>
      <el-button size="small" @click="paused = !paused">{{ paused ? '继续' : '暂停' }}</el-button>
      <el-button size="small" :loading="loading" @click="refresh"><el-icon><Refresh /></el-icon></el-button>
    </div>

    <div class="metric-grid" v-if="snapshot">
      <div class="metric ms-card">
        <div class="ms-panel-title">运行时长</div>
        <div class="metric-value">{{ formatUptime(snapshot.uptime) }}</div>
        <div class="metric-sub text-faint">MongoDB {{ snapshot.version }}</div>
      </div>
      <div class="metric ms-card">
        <div class="ms-panel-title">连接数</div>
        <div class="metric-value">{{ formatNumber(snapshot.connections.current) }}</div>
        <div class="metric-sub text-faint">可用 {{ formatNumber(snapshot.connections.available) }}</div>
      </div>
      <div class="metric ms-card">
        <div class="ms-panel-title">平均 QPS</div>
        <div class="metric-value">{{ snapshot.qps }}</div>
        <div class="metric-sub text-faint">累计操作 / 运行秒</div>
      </div>
      <div class="metric ms-card">
        <div class="ms-panel-title">常驻内存</div>
        <div class="metric-value">{{ snapshot.mem.resident }} MB</div>
        <div class="metric-sub text-faint">虚拟 {{ formatNumber(snapshot.mem.virtual) }} MB</div>
      </div>
      <div class="metric ms-card">
        <div class="ms-panel-title">网络</div>
        <div class="metric-value">{{ formatBytes(snapshot.network.bytesIn) }}</div>
        <div class="metric-sub text-faint">出 {{ formatBytes(snapshot.network.bytesOut) }}</div>
      </div>
      <div class="metric ms-card">
        <div class="ms-panel-title">文档操作</div>
        <div class="metric-value">{{ formatNumber(snapshot.documents.inserted) }}</div>
        <div class="metric-sub text-faint">
          改 {{ formatNumber(snapshot.documents.updated) }} · 删 {{ formatNumber(snapshot.documents.deleted) }}
        </div>
      </div>
    </div>

    <div class="chart-card ms-card">
      <EChart :option="chartOption" height="190px" />
    </div>

    <div class="ops-pane">
      <div class="pane-head">
        <el-radio-group v-model="tab" size="small">
          <el-radio-button value="ops">当前操作 ({{ opRows.length }})</el-radio-button>
          <el-radio-button value="slow">慢查询</el-radio-button>
        </el-radio-group>
        <div class="spacer" />
        <el-button v-if="tab === 'slow'" size="small" @click="loadSlow">读取 {{ store.currentDb || 'admin' }} 慢查询</el-button>
      </div>

      <el-table v-if="tab === 'ops'" :data="opRows" size="small" height="100%">
        <el-table-column prop="op" label="操作" width="90" />
        <el-table-column prop="ns" label="命名空间" min-width="200" show-overflow-tooltip />
        <el-table-column prop="secs" label="运行秒" width="90" align="right" />
        <el-table-column prop="desc" label="描述" min-width="220" show-overflow-tooltip />
        <el-table-column type="expand" width="36">
          <template #default="{ row }">
            <pre class="mono op-json">{{ row.raw }}</pre>
          </template>
        </el-table-column>
        <template #empty>
          <div class="text-faint" style="padding: 30px">当前没有正在执行的操作</div>
        </template>
      </el-table>

      <el-table v-else :data="slowRows" size="small" height="100%">
        <el-table-column prop="ts" label="时间" width="170" />
        <el-table-column prop="op" label="操作" width="90" />
        <el-table-column prop="ns" label="命名空间" min-width="200" show-overflow-tooltip />
        <el-table-column prop="millis" label="耗时 ms" width="90" align="right" />
        <el-table-column prop="plan" label="计划" min-width="160" show-overflow-tooltip />
        <el-table-column type="expand" width="36">
          <template #default="{ row }">
            <pre class="mono op-json">{{ row.raw }}</pre>
          </template>
        </el-table-column>
        <template #empty>
          <div class="text-faint" style="padding: 30px">没有数据，点击右上角读取（需开启 profiling）</div>
        </template>
      </el-table>
    </div>
  </div>
</template>

<style scoped>
.monitor-view {
  height: 100%;
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 10px 12px 12px;
  gap: 8px;
  overflow-y: auto;
}

.monitor-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.spacer {
  flex: 1;
}

.metric-grid {
  display: grid;
  grid-template-columns: repeat(6, 1fr);
  gap: 8px;
}

.metric {
  padding: 9px 11px;
}

.metric-value {
  font-size: 17px;
  font-weight: 650;
  margin-top: 3px;
}

.metric-sub {
  font-size: 11px;
  margin-top: 2px;
}

.chart-card {
  padding: 8px;
  flex: 0 0 auto;
}

.ops-pane {
  flex: 1;
  min-height: 200px;
  display: flex;
  flex-direction: column;
}

.pane-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}

.op-json {
  margin: 0;
  padding: 8px 12px;
  white-space: pre-wrap;
  word-break: break-all;
  color: var(--ms-text-dim);
  background: var(--ms-bg-input);
}

@media (max-width: 1400px) {
  .metric-grid {
    grid-template-columns: repeat(3, 1fr);
  }
}
</style>