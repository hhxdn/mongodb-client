import { defineStore } from 'pinia'
import { ElMessage } from 'element-plus'
import { api, errorText } from '../api'
import type { AppSettings, CollectionInfo, ConnectionProfile, SessionTab, ViewKey } from '../types'

/** 全局状态：连接、会话标签、库表树、当前视图与设置 */
export const useAppStore = defineStore('app', {
  state: () => ({
    profiles: [] as ConnectionProfile[],
    sessions: [] as SessionTab[],
    activeSessionId: '',
    /** 当前工作区视图 */
    activeView: 'documents' as ViewKey,
    /** 库列表 */
    databases: [] as Array<{ name: string; sizeOnDisk: number; empty: boolean }>,
    /** 库名 → 集合列表（懒加载缓存） */
    collections: {} as Record<string, CollectionInfo[]>,
    /** 侧边栏展开的库 */
    expandedDbs: [] as string[],
    /** 当前选中的库 / 集合 */
    currentDb: '',
    currentColl: '',
    loadingTree: false,
    settings: {
      theme: 'dark',
      pageSize: 50,
      maxDocs: 500,
      schemaSampleSize: 200,
      historyLimit: 200,
      editorFontSize: 12
    } as AppSettings,
    history: [] as string[],
    connecting: false
  }),

  getters: {
    activeSession(state): SessionTab | null {
      return state.sessions.find((item) => item.id === state.activeSessionId) ?? null
    },
    /** 当前库下的集合，供视图使用 */
    currentCollections(state): CollectionInfo[] {
      return state.collections[state.currentDb] ?? []
    },
    /** 是否已经选中集合 */
    hasCollection(state): boolean {
      return !!state.currentDb && !!state.currentColl
    }
  },

  actions: {
    /** 启动加载配置与设置 */
    async init(): Promise<void> {
      this.profiles = await api.invoke<ConnectionProfile[]>('profiles:list')
      this.settings = await api.invoke<AppSettings>('app:settings:get')
      this.history = await api.invoke<string[]>('app:history:list')
      this.applyTheme()
    },

    /** 主题切换：同时驱动 Element Plus 与自定义变量 */
    applyTheme(): void {
      const theme = this.settings.theme
      const dark =
        theme === 'dark' ||
        (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
      document.documentElement.classList.toggle('dark', dark)
      document.documentElement.classList.toggle('light', !dark)
    },

    async refreshProfiles(): Promise<void> {
      this.profiles = await api.invoke<ConnectionProfile[]>('profiles:list')
    },

    /** 保存连接（新增 / 编辑） */
    async saveProfile(
      payload: Partial<ConnectionProfile> & { name: string; password?: string; sshPassword?: string }
    ): Promise<void> {
      await api.invoke('profiles:save', payload)
      await this.refreshProfiles()
    },

    /** 删除连接：先关闭对应会话，再删配置 */
    async removeProfile(id: string): Promise<void> {
      const profile = this.profiles.find((item) => item.id === id)
      if (profile) {
        for (const session of this.sessions.filter((item) => item.name === profile.name)) {
          await this.closeSession(session.id)
        }
      }
      await api.invoke('profiles:delete', id)
      await this.refreshProfiles()
    },

    /** 打开连接：建会话、载入库列表、按默认库展开 */
    async openProfile(profileId: string): Promise<void> {
      if (this.connecting) return
      this.connecting = true
      try {
        const session = await api.invoke<SessionTab>('conn:open', profileId)
        if (!this.sessions.some((item) => item.id === session.id)) this.sessions.push(session)
        this.activeSessionId = session.id
        this.activeView = 'documents'
        this.currentDb = ''
        this.currentColl = ''
        this.collections = {}
        await this.loadDatabases()
        const profile = this.profiles.find((item) => item.id === profileId)
        const preferred = profile?.defaultDatabase || this.databases.find((db) => db.name === 'test')?.name || this.databases[0]?.name
        if (preferred) {
          this.expandedDbs = [preferred]
          this.currentDb = preferred
          await this.loadCollections(preferred)
          this.currentColl = this.collections[preferred]?.[0]?.name ?? ''
        }
        ElMessage.success(`已连接 ${session.name}`)
      } catch (err) {
        ElMessage.error(errorText(err))
      } finally {
        this.connecting = false
      }
    },

    /** 关闭会话并清理树状态 */
    async closeSession(id: string): Promise<void> {
      try {
        await api.invoke('conn:close', id)
      } catch {
        // 会话可能已因网络中断消失，忽略
      }
      this.sessions = this.sessions.filter((item) => item.id !== id)
      if (this.activeSessionId === id) {
        this.activeSessionId = this.sessions[0]?.id ?? ''
        this.databases = []
        this.collections = {}
        this.currentDb = ''
        this.currentColl = ''
      }
    },

    /** 载入库列表 */
    async loadDatabases(): Promise<void> {
      if (!this.activeSessionId) return
      this.loadingTree = true
      try {
        this.databases = await api.invoke('mongo:databases', this.activeSessionId)
      } catch (err) {
        ElMessage.error(errorText(err))
      } finally {
        this.loadingTree = false
      }
    },

    /** 载入某个库的集合（有缓存则跳过） */
    async loadCollections(db: string, force = false): Promise<void> {
      if (!this.activeSessionId || !db) return
      if (!force && this.collections[db]) return
      try {
        const list = await api.invoke<CollectionInfo[]>('mongo:collections', this.activeSessionId, db)
        this.collections = { ...this.collections, [db]: list }
      } catch (err) {
        ElMessage.error(errorText(err))
      }
    },

    /** 展开/收起库节点 */
    async toggleDb(db: string): Promise<void> {
      if (this.expandedDbs.includes(db)) {
        this.expandedDbs = this.expandedDbs.filter((item) => item !== db)
        return
      }
      this.expandedDbs = [...this.expandedDbs, db]
      await this.loadCollections(db)
    },

    /** 选中集合 */
    async selectCollection(db: string, coll: string): Promise<void> {
      this.currentDb = db
      this.currentColl = coll
      if (!this.expandedDbs.includes(db)) this.expandedDbs = [...this.expandedDbs, db]
      await this.loadCollections(db)
      this.activeView = 'documents'
    },

    /** 结构变化后刷新树（建/删集合、删库） */
    async refreshTree(): Promise<void> {
      await this.loadDatabases()
      if (this.currentDb) {
        await this.loadCollections(this.currentDb, true)
        if (!this.collections[this.currentDb]?.some((item) => item.name === this.currentColl)) {
          this.currentColl = this.collections[this.currentDb]?.[0]?.name ?? ''
        }
      }
    },

    async updateSettings(patch: Partial<AppSettings>): Promise<void> {
      this.settings = await api.invoke<AppSettings>('app:settings:set', patch)
      this.applyTheme()
    },

    async pushHistory(entry: string): Promise<void> {
      this.history = await api.invoke<string[]>('app:history:push', entry)
    },

    async clearHistory(): Promise<void> {
      await api.invoke('app:history:clear')
      this.history = []
    }
  }
})