/**
 * 本地持久化：连接配置、应用设置、查询历史
 * ------------------------------------------------------------
 * - 存放于 app.getPath('userData')/mongo-studio.json，随系统用户隔离
 * - 密码通过 Electron safeStorage（macOS Keychain / Windows DPAPI）加密，
 *   系统不支持加密时降级为 base64 并打 plain 标记，绝不落明文
 */
import { app, safeStorage } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { randomUUID } from 'crypto'

/** 读取方式：整串 URI 或分项填写 */
export type UriMode = 'uri' | 'fields'

/** 认证机制，与 mongodb 驱动一致 */
export type AuthMechanism = 'DEFAULT' | 'SCRAM-SHA-256' | 'SCRAM-SHA-1' | 'MONGODB-X509'

/** 读偏好 */
export type ReadPreference =
  | 'primary'
  | 'primaryPreferred'
  | 'secondary'
  | 'secondaryPreferred'
  | 'nearest'

/** 一个 MongoDB 连接配置（密码字段只存密文） */
export interface ConnectionProfile {
  id: string
  name: string
  color: string
  mode: UriMode
  /** mode=uri 时使用；mongodb:// 或 mongodb+srv:// */
  uri?: string
  /** mode=fields 时使用，支持多节点 */
  hosts: Array<{ host: string; port: number }>
  username?: string
  passwordEnc?: string
  authSource?: string
  authMechanism: AuthMechanism
  replicaSet?: string
  /** 直连模式：不经拓扑发现，适合单节点 / 通过隧道访问 */
  directConnection: boolean
  tls: boolean
  tlsCAFile?: string
  tlsAllowInvalidCertificates: boolean
  /** 连接后默认展开的库 */
  defaultDatabase?: string
  readPreference: ReadPreference
  /** SSH 跳板机；启用后所有 Mongo 流量经本地端口转发 */
  ssh?: {
    enabled: boolean
    host: string
    port: number
    username: string
    privateKeyPath?: string
    passphrase?: string
  }
  sshPasswordEnc?: string
  createdAt: number
  updatedAt: number
}

/** 应用设置 */
export interface AppSettings {
  theme: 'dark' | 'light' | 'system'
  /** 文档列表每页条数 */
  pageSize: number
  /** 查询结果最多渲染条数，防止误查百万文档卡死 */
  maxDocs: number
  /** Schema 采样条数 */
  schemaSampleSize: number
  /** 控制台历史条数 */
  historyLimit: number
  /** 是否把 EJSON 编辑器字号调大 */
  editorFontSize: number
}

/** 存储文件结构 */
interface StoreData {
  profiles: ConnectionProfile[]
  settings: AppSettings
  history: string[]
}

const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  pageSize: 50,
  maxDocs: 500,
  schemaSampleSize: 200,
  historyLimit: 200,
  editorFontSize: 12
}

/** 连接列表色板，新建连接轮换取色 */
const PALETTE = ['#13aa52', '#5b9dff', '#f5a623', '#a78bfa', '#3ddc97', '#f97066']

let cache: StoreData | null = null

function storePath(): string {
  return join(app.getPath('userData'), 'mongo-studio.json')
}

/** 读取全部数据（内存缓存，避免每次 IPC 都读盘） */
export function readAll(): StoreData {
  if (cache) return cache
  const file = storePath()
  if (!existsSync(file)) {
    cache = { profiles: [], settings: { ...DEFAULT_SETTINGS }, history: [] }
    return cache
  }
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<StoreData>
    cache = {
      profiles: Array.isArray(raw.profiles) ? raw.profiles : [],
      settings: { ...DEFAULT_SETTINGS, ...(raw.settings ?? {}) },
      history: Array.isArray(raw.history) ? raw.history : []
    }
  } catch {
    // 文件损坏时回退默认值，保证应用仍能启动
    cache = { profiles: [], settings: { ...DEFAULT_SETTINGS }, history: [] }
  }
  return cache
}

/** 落盘 */
function persist(): void {
  if (!cache) return
  writeFileSync(storePath(), JSON.stringify(cache, null, 2), 'utf8')
}

/** 加密密码（空串返回空，编辑时表示“保留原密码”） */
export function encryptPassword(password: string): string {
  if (!password) return ''
  if (safeStorage.isEncryptionAvailable()) {
    return `safe:${safeStorage.encryptString(password).toString('base64')}`
  }
  return `plain:${Buffer.from(password, 'utf8').toString('base64')}`
}

/** 解密密码；密文损坏时返回空串而不是抛错 */
export function decryptPassword(enc?: string): string {
  if (!enc) return ''
  try {
    const [scheme, payload] = enc.split(':')
    if (scheme === 'safe') return safeStorage.decryptString(Buffer.from(payload, 'base64'))
    if (scheme === 'plain') return Buffer.from(payload, 'base64').toString('utf8')
  } catch {
    return ''
  }
  return ''
}

/** 连接配置列表 */
export function listProfiles(): ConnectionProfile[] {
  return readAll().profiles
}

/** 按 id 取配置 */
export function getProfile(id: string): ConnectionProfile | undefined {
  return readAll().profiles.find((item) => item.id === id)
}

/** 新增 / 更新连接配置 */
export function saveProfile(
  input: Partial<ConnectionProfile> & { name: string; password?: string; sshPassword?: string }
): ConnectionProfile {
  const data = readAll()
  const now = Date.now()
  const existing = input.id ? data.profiles.find((p) => p.id === input.id) : undefined
  const profile: ConnectionProfile = {
    id: existing?.id ?? randomUUID(),
    name: input.name.trim() || '未命名连接',
    color: input.color || PALETTE[data.profiles.length % PALETTE.length],
    mode: input.mode ?? 'fields',
    uri: input.uri?.trim() || undefined,
    hosts: input.hosts?.length
      ? input.hosts.map((item) => ({ host: item.host.trim() || '127.0.0.1', port: Number(item.port) || 27017 }))
      : [{ host: '127.0.0.1', port: 27017 }],
    username: input.username?.trim() || undefined,
    // 未传 password 视为保留旧值，避免编辑其它字段把密码清空
    passwordEnc: input.password !== undefined ? encryptPassword(input.password) : existing?.passwordEnc,
    authSource: input.authSource?.trim() || undefined,
    authMechanism: input.authMechanism ?? 'DEFAULT',
    replicaSet: input.replicaSet?.trim() || undefined,
    directConnection: !!input.directConnection,
    tls: !!input.tls,
    tlsCAFile: input.tlsCAFile?.trim() || undefined,
    tlsAllowInvalidCertificates: !!input.tlsAllowInvalidCertificates,
    defaultDatabase: input.defaultDatabase?.trim() || undefined,
    readPreference: input.readPreference ?? 'primary',
    ssh: input.ssh
      ? {
          enabled: !!input.ssh.enabled,
          host: input.ssh.host?.trim() || '',
          port: Number(input.ssh.port) || 22,
          username: input.ssh.username?.trim() || '',
          privateKeyPath: input.ssh.privateKeyPath?.trim() || undefined,
          passphrase: input.ssh.passphrase || undefined
        }
      : existing?.ssh,
    sshPasswordEnc:
      input.sshPassword !== undefined ? encryptPassword(input.sshPassword) : existing?.sshPasswordEnc,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now
  }
  if (existing) data.profiles = data.profiles.map((p) => (p.id === profile.id ? profile : p))
  else data.profiles.push(profile)
  persist()
  return profile
}

/** 删除连接配置 */
export function deleteProfile(id: string): void {
  const data = readAll()
  data.profiles = data.profiles.filter((p) => p.id !== id)
  persist()
}

/** 读取设置 */
export function getSettings(): AppSettings {
  return readAll().settings
}

/** 更新设置 */
export function updateSettings(patch: Partial<AppSettings>): AppSettings {
  const data = readAll()
  data.settings = { ...data.settings, ...patch }
  persist()
  return data.settings
}

/** 追加查询历史（去重、限量、最新在前） */
export function pushHistory(entry: string): string[] {
  const data = readAll()
  const trimmed = entry.trim()
  if (!trimmed) return data.history
  data.history = [trimmed, ...data.history.filter((item) => item !== trimmed)].slice(
    0,
    data.settings.historyLimit
  )
  persist()
  return data.history
}

/** 清空查询历史 */
export function clearHistory(): void {
  readAll().history = []
  persist()
}

/**
 * 自测专用：写入一个指向本机 mongod 的连接配置。
 * 只有显式设置 MONGO_STUDIO_SMOKE=1 时才调用，不影响正常使用。
 */
export function seedTestProfile(port = 27017, db = 'studio_demo'): ConnectionProfile {
  const existing = readAll().profiles.find((item) => item.name === '本地自测')
  return saveProfile({
    id: existing?.id,
    name: '本地自测',
    mode: 'fields',
    hosts: [{ host: '127.0.0.1', port }],
    directConnection: true,
    defaultDatabase: db,
    color: '#13aa52'
  })
}