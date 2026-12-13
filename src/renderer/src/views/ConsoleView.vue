<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { EJSON } from 'bson'
import type { Document } from 'bson'
import { useAppStore } from '../stores/app'
import { api, errorText } from '../api'
import { parseShellLine, SHELL_HELP } from '../lib/shell'
import { toEditorText } from '../lib/util'
import type { ShellResult } from '../types'

const store = useAppStore()

/** 控制台当前库，可用 use <db> 切换 */
const currentDb = ref(store.currentDb || 'test')
const input = ref('')
const running = ref(false)
const historyIndex = ref(-1)

/** 输出条目 */
interface LogEntry {
  kind: 'input' | 'output' | 'error' | 'info'
  text: string
  meta?: string
}
const logs = ref<LogEntry[]>([
  { kind: 'info', text: 'Mongo Studio Shell · 输入 help 查看支持的命令，Enter 执行，Shift+Enter 换行' }
])
const outputEl = ref<HTMLElement | null>(null)

/** 追加输出并滚到底部 */
async function push(entry: LogEntry): Promise<void> {
  logs.value.push(entry)
  // 限制日志长度，长会话不至于吃满内存
  if (logs.value.length > 300) logs.value = logs.value.slice(-300)
  await nextTick()
  if (outputEl.value) outputEl.value.scrollTop = outputEl.value.scrollHeight
}

/** 把驱动返回值转成可读文本 */
function formatResult(result: ShellResult): string {
  if (result.kind === 'docs') {
    const docs = (result.docs ?? []).map((text) => {
      try {
        return EJSON.parse(text, { relaxed: false }) as Document
      } catch {
        return text
      }
    })
    return docs.map((doc) => toEditorText(doc)).join('\n\n')
  }
  try {
    const parsed = JSON.parse(result.value ?? '{}') as { value?: unknown }
    // 控制台的标量/统计结果用普通 JSON 展示，数字不再包一层 $numberInt
    return JSON.stringify(parsed.value, null, 2)
  } catch {
    return result.value ?? ''
  }
}

/** 执行一段输入（按行拆分，逐条执行） */
async function run(): Promise<void> {
  const text = input.value.trim()
  if (!text || running.value) return
  await push({ kind: 'input', text })
  input.value = ''
  historyIndex.value = -1
  running.value = true

  for (const line of text.split(/\r?\n/)) {
    const statement = line.trim()
    if (!statement) continue
    try {
      const parsed = parseShellLine(statement)
      if (parsed.kind === 'empty') continue
      if (parsed.kind === 'help') {
        await push({ kind: 'info', text: SHELL_HELP })
        continue
      }
      if (parsed.kind === 'use') {
        currentDb.value = parsed.db
        await push({ kind: 'output', text: `已切换到数据库 ${parsed.db}` })
        continue
      }
      const command = parsed.command
      const result = await api.invoke<ShellResult>('mongo:shell', store.activeSessionId, {
        db: currentDb.value,
        ...command
      })
      const meta =
        result.kind === 'docs'
          ? `${result.count ?? 0} 条 · ${result.took} ms`
          : `${result.took} ms`
      await push({ kind: 'output', text: formatResult(result), meta })
      await store.pushHistory(statement)
    } catch (err) {
      await push({ kind: 'error', text: errorText(err) })
      break
    }
  }
  running.value = false
}

/** ↑↓ 调历史 */
function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    void run()
    return
  }
  const history = store.history
  if (!history.length) return
  if (event.key === 'ArrowUp' && !input.value.includes('\n')) {
    event.preventDefault()
    historyIndex.value = Math.min(historyIndex.value + 1, history.length - 1)
    input.value = history[historyIndex.value] ?? ''
  } else if (event.key === 'ArrowDown' && historyIndex.value >= 0) {
    event.preventDefault()
    historyIndex.value -= 1
    input.value = historyIndex.value >= 0 ? history[historyIndex.value] ?? '' : ''
  }
}

/** 清屏 */
function clear(): void {
  logs.value = []
}

/** 复制某段输出 */
async function copy(text: string): Promise<void> {
  await navigator.clipboard.writeText(text)
  ElMessage.success('已复制')
}
</script>

<template>
  <div class="console-view">
    <div class="console-head">
      <span class="ms-panel-title">Shell</span>
      <el-tag size="small" effect="plain" class="mono">{{ currentDb }}</el-tag>
      <span class="text-faint">集合：{{ store.currentColl || '未选择（可用 db.xxx 指定）' }}</span>
      <div class="spacer" />
      <el-button size="small" text @click="clear">清屏</el-button>
      <el-button size="small" text @click="push({ kind: 'info', text: SHELL_HELP })">帮助</el-button>
    </div>

    <div ref="outputEl" class="console-output">
      <div v-for="(entry, index) in logs" :key="index" class="log-line" :class="`log-${entry.kind}`">
        <template v-if="entry.kind === 'input'">
          <span class="prompt mono">mongo&gt;</span>
          <span class="mono">{{ entry.text }}</span>
        </template>
        <template v-else>
          <div class="log-body">
            <pre class="mono">{{ entry.text }}</pre>
            <div v-if="entry.meta || entry.kind === 'output'" class="log-meta">
              <span v-if="entry.meta" class="text-faint">{{ entry.meta }}</span>
              <el-button size="small" text @click="copy(entry.text)">复制</el-button>
            </div>
          </div>
        </template>
      </div>
    </div>

    <div class="console-input">
      <el-input
        v-model="input"
        type="textarea"
        :rows="3"
        class="mono"
        :style="{ fontSize: `${store.settings.editorFontSize}px` }"
        placeholder='db.users.find({ status: "paid" }).sort({ createdAt: -1 }).limit(20)'
        resize="none"
        @keydown="onKeydown"
      />
      <div class="console-actions">
        <span class="text-faint hint">Enter 执行 · Shift+Enter 换行 · ↑↓ 历史</span>
        <div class="spacer" />
        <el-button type="primary" :loading="running" @click="run">
          <el-icon><VideoPlay /></el-icon> 执行
        </el-button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.console-view {
  height: 100%;
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 10px 12px 12px;
}

.console-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}

.spacer {
  flex: 1;
}

.console-output {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  background: var(--ms-bg-input);
  border: 1px solid var(--ms-border);
  border-radius: 10px;
  padding: 10px 12px;
  font-size: 12px;
}

.log-line {
  padding: 3px 0;
}

.log-input {
  display: flex;
  gap: 8px;
  margin-top: 10px;
  color: var(--ms-green);
}

.prompt {
  color: var(--ms-accent);
  flex: 0 0 auto;
}

.log-output pre,
.log-info pre,
.log-error pre {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-all;
  line-height: 1.65;
  color: var(--ms-text-dim);
}

.log-error pre {
  color: #ff8a8e;
}

.log-info pre {
  color: var(--ms-text-faint);
}

.log-body {
  position: relative;
}

.log-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  justify-content: flex-end;
  font-size: 11px;
  margin-top: 2px;
}

.console-input {
  margin-top: 8px;
}

.console-input :deep(.el-textarea__inner) {
  font-family: var(--ms-mono);
  line-height: 1.6;
}

.console-actions {
  display: flex;
  align-items: center;
  margin-top: 6px;
}

.hint {
  font-size: 11.5px;
}
</style>