<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useAppStore } from './stores/app'
import { api, errorText } from './api'
import ConnectionDialog from './components/ConnectionDialog.vue'
import SettingsDialog from './components/SettingsDialog.vue'
import Welcome from './views/Welcome.vue'
import DocumentsView from './views/DocumentsView.vue'
import AggregationView from './views/AggregationView.vue'
import IndexesView from './views/IndexesView.vue'
import SchemaView from './views/SchemaView.vue'
import ConsoleView from './views/ConsoleView.vue'
import MonitorView from './views/MonitorView.vue'
import type { ConnectionProfile, ViewKey } from './types'

const store = useAppStore()

/** 连接编辑弹窗 */
const dialogVisible = ref(false)
const editingProfile = ref<ConnectionProfile | null>(null)
/** 设置弹窗 */
const settingsVisible = ref(false)

/** 工作区导航项 */
const views: Array<{ key: ViewKey; label: string; icon: string }> = [
  { key: 'documents', label: '文档', icon: 'Document' },
  { key: 'aggregation', label: '聚合', icon: 'MagicStick' },
  { key: 'indexes', label: '索引', icon: 'Connection' },
  { key: 'schema', label: '结构', icon: 'Histogram' },
  { key: 'console', label: '控制台', icon: 'Promotion' },
  { key: 'monitor', label: '监控', icon: 'Monitor' }
]

/** 当前视图组件 */
const currentView = computed(() => {
  switch (store.activeView) {
    case 'aggregation':
      return AggregationView
    case 'indexes':
      return IndexesView
    case 'schema':
      return SchemaView
    case 'console':
      return ConsoleView
    case 'monitor':
      return MonitorView
    default:
      return DocumentsView
  }
})

/** 打开新建连接 */
function openCreate(): void {
  editingProfile.value = null
  dialogVisible.value = true
}

/** 编辑已有连接 */
function openEdit(profile: ConnectionProfile): void {
  editingProfile.value = profile
  dialogVisible.value = true
}

/** 删除连接配置（二次确认） */
async function removeProfile(profile: ConnectionProfile): Promise<void> {
  try {
    await ElMessageBox.confirm(`确定删除连接「${profile.name}」？已打开的会话会一并关闭。`, '删除连接', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消'
    })
    await store.removeProfile(profile.id)
    ElMessage.success('连接已删除')
  } catch {
    // 用户取消
  }
}

/** 新建集合：库名取当前展开/选中的库 */
async function createCollection(db: string): Promise<void> {
  try {
    const result = await ElMessageBox.prompt('请输入集合名（可先建空集合，写入后库才会出现在列表中）', `在 ${db} 新建集合`, {
      confirmButtonText: '创建',
      cancelButtonText: '取消',
      inputPattern: /^[^\s$]+$/,
      inputErrorMessage: '集合名不能包含空格或 $'
    })
    await api.invoke('mongo:collection:create', store.activeSessionId, { db, coll: result.value })
    await store.refreshTree()
    ElMessage.success(`集合 ${result.value} 已创建`)
  } catch (err) {
    if (err instanceof Error) ElMessage.error(errorText(err))
  }
}

/** 删除集合 */
async function dropCollection(db: string, coll: string): Promise<void> {
  try {
    await ElMessageBox.confirm(`确定删除集合 ${db}.${coll}？该操作不可恢复。`, '删除集合', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消'
    })
    await api.invoke('mongo:collection:drop', store.activeSessionId, { db, coll })
    await store.refreshTree()
    ElMessage.success('集合已删除')
  } catch (err) {
    if (err instanceof Error) ElMessage.error(errorText(err))
  }
}

/** 删除数据库 */
async function dropDatabase(db: string): Promise<void> {
  try {
    await ElMessageBox.confirm(`确定删除数据库 ${db} 及其全部集合？该操作不可恢复。`, '删除数据库', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消'
    })
    await api.invoke('mongo:database:drop', store.activeSessionId, db)
    await store.refreshTree()
    ElMessage.success('数据库已删除')
  } catch (err) {
    if (err instanceof Error) ElMessage.error(errorText(err))
  }
}

/** 库节点命令分发 */
async function onDbCommand(command: string, db: string): Promise<void> {
  if (command === 'create') await createCollection(db)
  else if (command === 'drop') await dropDatabase(db)
  else if (command === 'expand') await store.toggleDb(db)
  else if (command === 'refresh') await store.loadCollections(db, true)
}

/** 集合节点命令分发 */
async function onCollCommand(command: string, db: string, coll: string): Promise<void> {
  if (command === 'open') await store.selectCollection(db, coll)
  else if (command === 'copy') {
    await navigator.clipboard.writeText(coll)
    ElMessage.success('集合名已复制')
  } else if (command === 'drop') await dropCollection(db, coll)
}

onMounted(() => {
  void store.init()
})
</script>

<template>
  <div class="app-shell">
    <!-- 左侧：连接 + 对象树 -->
    <aside class="sidebar">
      <div class="sidebar-brand">
        <div class="brand-mark">M</div>
        <div class="brand-text">
          <div class="brand-name">Mongo Studio</div>
          <div class="brand-sub">v0.1.0</div>
        </div>
      </div>

      <div class="sidebar-section">
        <span class="sidebar-label">连接</span>
        <el-tooltip content="新建连接" placement="top">
          <button class="icon-btn" @click="openCreate">
            <el-icon><Plus /></el-icon>
          </button>
        </el-tooltip>
      </div>

      <div class="conn-list">
        <div v-if="!store.profiles.length" class="conn-empty">
          <div class="text-faint">还没有连接</div>
          <el-button size="small" text type="primary" @click="openCreate">新建第一个连接</el-button>
        </div>

        <div
          v-for="profile in store.profiles"
          :key="profile.id"
          class="conn-item"
          :class="{ 'conn-item-active': store.sessions.some((s) => s.name === profile.name) }"
          @dblclick="store.openProfile(profile.id)"
        >
          <span class="conn-color" :style="{ background: profile.color }" />
          <div class="conn-main">
            <div class="conn-name">{{ profile.name }}</div>
            <div class="conn-addr mono">
              <template v-if="profile.mode === 'uri'">{{ profile.uri?.replace(/\/\/[^@]*@/, '//***@') }}</template>
              <template v-else>{{ profile.hosts[0]?.host }}:{{ profile.hosts[0]?.port }}</template>
              <span v-if="profile.ssh?.enabled" class="ssh-flag">SSH</span>
            </div>
          </div>
          <el-dropdown
            trigger="click"
            @command="(cmd: string) => (cmd === 'edit' ? openEdit(profile) : cmd === 'delete' ? removeProfile(profile) : store.openProfile(profile.id))"
          >
            <button class="icon-btn icon-btn-ghost" @click.stop>
              <el-icon><MoreFilled /></el-icon>
            </button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item command="connect">连接</el-dropdown-item>
                <el-dropdown-item command="edit">编辑</el-dropdown-item>
                <el-dropdown-item command="delete" divided>删除</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </div>
      </div>

      <!-- 对象浏览器 -->
      <div class="tree-section">
        <div class="sidebar-section">
          <span class="sidebar-label">对象浏览器</span>
          <el-tooltip content="刷新库列表" placement="top">
            <button class="icon-btn" :disabled="!store.activeSession" @click="store.refreshTree()">
              <el-icon><Refresh /></el-icon>
            </button>
          </el-tooltip>
        </div>

        <div v-if="!store.activeSession" class="tree-hint text-faint">连接后在这里浏览数据库与集合</div>
        <div v-else-if="store.loadingTree" class="tree-hint text-faint">正在读取数据库…</div>
        <div v-else class="tree-list">
          <div v-for="db in store.databases" :key="db.name" class="tree-db">
            <div class="tree-row tree-db-row" @click="store.toggleDb(db.name)">
              <el-icon class="tree-caret" :class="{ 'caret-open': store.expandedDbs.includes(db.name) }">
                <CaretRight />
              </el-icon>
              <el-icon class="tree-icon db-icon"><Coin /></el-icon>
              <span class="tree-name" :class="{ 'tree-name-active': store.currentDb === db.name && !store.currentColl }">
                {{ db.name }}
              </span>
              <span class="tree-meta">{{ db.empty ? '空' : '' }}</span>
              <el-dropdown trigger="click" @command="(cmd: string) => onDbCommand(cmd, db.name)">
                <button class="icon-btn icon-btn-ghost tree-more" @click.stop>
                  <el-icon><MoreFilled /></el-icon>
                </button>
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item command="create">新建集合</el-dropdown-item>
                    <el-dropdown-item command="refresh">刷新</el-dropdown-item>
                    <el-dropdown-item command="drop" divided>删除数据库</el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
            </div>

            <div v-if="store.expandedDbs.includes(db.name)" class="tree-children">
              <div v-if="!store.collections[db.name]?.length" class="tree-empty text-faint">暂无集合</div>
              <div
                v-for="coll in store.collections[db.name] || []"
                :key="coll.name"
                class="tree-row tree-coll-row"
                :class="{ 'tree-row-active': store.currentDb === db.name && store.currentColl === coll.name }"
                @click="store.selectCollection(db.name, coll.name)"
              >
                <el-icon class="tree-icon" :class="coll.type === 'view' ? 'view-icon' : 'coll-icon'">
                  <View v-if="coll.type === 'view'" />
                  <Document v-else />
                </el-icon>
                <span class="tree-name">{{ coll.name }}</span>
                <span v-if="coll.type === 'view'" class="tree-meta">视图</span>
                <el-dropdown trigger="click" @command="(cmd: string) => onCollCommand(cmd, db.name, coll.name)">
                  <button class="icon-btn icon-btn-ghost tree-more" @click.stop>
                    <el-icon><MoreFilled /></el-icon>
                  </button>
                  <template #dropdown>
                    <el-dropdown-menu>
                      <el-dropdown-item command="open">打开</el-dropdown-item>
                      <el-dropdown-item command="copy">复制名称</el-dropdown-item>
                      <el-dropdown-item command="drop" divided>删除集合</el-dropdown-item>
                    </el-dropdown-menu>
                  </template>
                </el-dropdown>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="sidebar-footer">
        <button class="icon-btn" @click="settingsVisible = true">
          <el-icon><Setting /></el-icon>
          <span>设置</span>
        </button>
      </div>
    </aside>

    <!-- 右侧：工作区 -->
    <main class="workspace">
      <header class="titlebar">
        <div class="tabs">
          <div
            v-for="session in store.sessions"
            :key="session.id"
            class="tab"
            :class="{ 'tab-active': session.id === store.activeSessionId }"
            @click="store.activeSessionId = session.id"
          >
            <span class="tab-dot" :style="{ background: session.color }" />
            <span class="tab-name">{{ session.name }}</span>
            <button class="tab-close" @click.stop="store.closeSession(session.id)">
              <el-icon><Close /></el-icon>
            </button>
          </div>
          <button class="tab-add" @click="openCreate">
            <el-icon><Plus /></el-icon>
          </button>
        </div>
        <div class="titlebar-actions">
          <template v-if="store.activeSession">
            <el-tag size="small" effect="plain" type="info">{{ store.activeSession.summary.topology }}</el-tag>
            <span v-if="store.activeSession.summary.tunneled" class="stat-pill">SSH 隧道</span>
            <span class="text-faint mono">{{ store.activeSession.summary.host }}</span>
            <span class="text-faint mono">v{{ store.activeSession.summary.version }}</span>
          </template>
        </div>
      </header>

      <template v-if="!store.activeSession">
        <Welcome @create="openCreate" @open="store.openProfile" />
      </template>

      <template v-else>
        <nav class="view-nav">
          <button
            v-for="view in views"
            :key="view.key"
            class="view-nav-item"
            :class="{ 'view-nav-active': store.activeView === view.key }"
            @click="store.activeView = view.key"
          >
            <el-icon><component :is="view.icon" /></el-icon>
            {{ view.label }}
          </button>
          <div class="view-context mono" v-if="store.currentDb">
            {{ store.currentDb }}<template v-if="store.currentColl">.{{ store.currentColl }}</template>
          </div>
        </nav>

        <section class="view-body">
          <component :is="currentView" :key="`${store.activeSessionId}:${store.currentDb}:${store.currentColl}`" />
        </section>
      </template>
    </main>

    <ConnectionDialog v-model="dialogVisible" :profile="editingProfile" />
    <SettingsDialog v-model="settingsVisible" />
  </div>
</template>

<style scoped>
.app-shell {
  display: flex;
  height: 100%;
  overflow: hidden;
}

/* ---------- 侧边栏 ---------- */
.sidebar {
  width: 258px;
  flex: 0 0 258px;
  background: var(--ms-bg-sidebar);
  border-right: 1px solid var(--ms-border-soft);
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.sidebar-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 18px 16px 14px;
}

.brand-mark {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  display: grid;
  place-items: center;
  font-weight: 800;
  color: #fff;
  background: linear-gradient(135deg, #16b45b, #0a6b34);
  box-shadow: 0 4px 12px rgba(19, 170, 82, 0.3);
}

.brand-name {
  font-size: 13px;
  font-weight: 600;
}

.brand-sub {
  font-size: 11px;
  color: var(--ms-text-faint);
}

.sidebar-section {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 12px 6px 16px;
}

.sidebar-label {
  font-size: 10.5px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--ms-text-faint);
}

.icon-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: none;
  background: transparent;
  color: var(--ms-text-dim);
  width: 26px;
  height: 26px;
  border-radius: 6px;
  cursor: pointer;
  font-size: 13px;
  justify-content: center;
}

.icon-btn:hover {
  background: rgba(255, 255, 255, 0.06);
  color: var(--ms-text);
}

.icon-btn:disabled {
  opacity: 0.35;
  cursor: default;
}

.icon-btn-ghost {
  width: 22px;
  opacity: 0;
  transition: opacity 0.15s;
}

.conn-item:hover .icon-btn-ghost,
.tree-row:hover .icon-btn-ghost {
  opacity: 1;
}

.conn-list {
  max-height: 30%;
  overflow-y: auto;
  padding: 2px 8px 6px;
  border-bottom: 1px solid var(--ms-border-soft);
}

.conn-empty {
  padding: 18px 8px;
  text-align: center;
  display: grid;
  gap: 6px;
}

.conn-item {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 8px;
  border-radius: 8px;
  cursor: pointer;
}

.conn-item:hover {
  background: rgba(255, 255, 255, 0.04);
}

.conn-item-active {
  background: rgba(19, 170, 82, 0.1);
}

.conn-color {
  width: 3px;
  height: 26px;
  border-radius: 2px;
  flex: 0 0 3px;
}

.conn-main {
  flex: 1;
  min-width: 0;
}

.conn-name {
  font-size: 12.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.conn-addr {
  color: var(--ms-text-faint);
  font-size: 11px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ssh-flag {
  margin-left: 5px;
  color: var(--ms-purple);
}

/* ---------- 对象树 ---------- */
.tree-section {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.tree-list {
  flex: 1;
  overflow-y: auto;
  padding: 2px 8px 10px;
}

.tree-hint {
  padding: 20px 16px;
  font-size: 12px;
  line-height: 1.7;
}

.tree-row {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 4px 0 6px;
  border-radius: 6px;
  cursor: pointer;
  font-size: 12.5px;
}

.tree-row:hover {
  background: rgba(255, 255, 255, 0.04);
}

.tree-row-active {
  background: rgba(19, 170, 82, 0.14);
  color: var(--ms-text);
}

.tree-caret {
  font-size: 11px;
  color: var(--ms-text-faint);
  transition: transform 0.15s;
}

.caret-open {
  transform: rotate(90deg);
}

.tree-icon {
  font-size: 13px;
}

.db-icon {
  color: var(--ms-amber);
}

.coll-icon {
  color: var(--ms-green);
}

.view-icon {
  color: var(--ms-blue);
}

.tree-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tree-name-active {
  color: var(--ms-text);
}

.tree-meta {
  font-size: 10.5px;
  color: var(--ms-text-faint);
}

.tree-children {
  padding-left: 18px;
}

.tree-empty {
  padding: 6px 8px;
  font-size: 11.5px;
}

.sidebar-footer {
  padding: 8px 12px 12px;
  border-top: 1px solid var(--ms-border-soft);
}

.sidebar-footer .icon-btn {
  width: 100%;
  justify-content: flex-start;
  padding: 0 8px;
}

/* ---------- 工作区 ---------- */
.workspace {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  background: var(--ms-bg);
}

.titlebar {
  height: 46px;
  flex: 0 0 46px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 12px 0 8px;
  border-bottom: 1px solid var(--ms-border-soft);
  background: var(--ms-bg-sidebar);
}

.tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  overflow-x: auto;
  scrollbar-width: none;
}

.tabs::-webkit-scrollbar {
  display: none;
}

.tab {
  display: flex;
  align-items: center;
  gap: 7px;
  height: 30px;
  padding: 0 8px 0 10px;
  border-radius: 7px;
  color: var(--ms-text-dim);
  cursor: pointer;
  white-space: nowrap;
  font-size: 12px;
}

.tab:hover {
  background: rgba(255, 255, 255, 0.04);
  color: var(--ms-text);
}

.tab-active {
  background: var(--ms-bg-elevated);
  color: var(--ms-text);
  box-shadow: inset 0 0 0 1px var(--ms-border);
}

.tab-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.tab-close {
  border: none;
  background: transparent;
  color: var(--ms-text-faint);
  display: grid;
  place-items: center;
  width: 16px;
  height: 16px;
  border-radius: 4px;
  cursor: pointer;
  font-size: 11px;
}

.tab-close:hover {
  background: rgba(229, 72, 77, 0.18);
  color: #ff8a8e;
}

.tab-add {
  border: none;
  background: transparent;
  color: var(--ms-text-faint);
  width: 26px;
  height: 26px;
  border-radius: 6px;
  cursor: pointer;
  display: grid;
  place-items: center;
}

.tab-add:hover {
  background: rgba(255, 255, 255, 0.06);
  color: var(--ms-text);
}

.titlebar-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.view-nav {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 8px 12px 0;
  border-bottom: 1px solid var(--ms-border-soft);
  background: var(--ms-bg);
}

.view-nav-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: none;
  background: transparent;
  color: var(--ms-text-dim);
  font-size: 12.5px;
  padding: 8px 12px 10px;
  cursor: pointer;
  border-bottom: 2px solid transparent;
  margin-bottom: -1px;
}

.view-nav-item:hover {
  color: var(--ms-text);
}

.view-nav-active {
  color: var(--ms-text);
  border-bottom-color: var(--ms-accent);
}

.view-context {
  margin-left: auto;
  color: var(--ms-text-faint);
  font-size: 11.5px;
  padding-bottom: 8px;
  max-width: 40%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.view-body {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
</style>