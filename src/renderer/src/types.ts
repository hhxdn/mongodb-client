/** 渲染层共享类型，与主进程返回结构一一对应 */

export type UriMode = 'uri' | 'fields'
export type AuthMechanism = 'DEFAULT' | 'SCRAM-SHA-256' | 'SCRAM-SHA-1' | 'MONGODB-X509'
export type ReadPreference =
  | 'primary'
  | 'primaryPreferred'
  | 'secondary'
  | 'secondaryPreferred'
  | 'nearest'

/** 连接配置（不含明文密码） */
export interface ConnectionProfile {
  id: string
  name: string
  color: string
  mode: UriMode
  uri?: string
  hosts: Array<{ host: string; port: number }>
  username?: string
  authSource?: string
  authMechanism: AuthMechanism
  replicaSet?: string
  directConnection: boolean
  tls: boolean
  tlsCAFile?: string
  tlsAllowInvalidCertificates: boolean
  defaultDatabase?: string
  readPreference: ReadPreference
  ssh?: {
    enabled: boolean
    host: string
    port: number
    username: string
    privateKeyPath?: string
    passphrase?: string
  }
  createdAt: number
  updatedAt: number
}

/** 连接概要 */
export interface SessionSummary {
  version: string
  topology: string
  host: string
  primary?: string
  databases: number
  tunneled: boolean
}

/** 已打开的标签 */
export interface SessionTab {
  id: string
  name: string
  color: string
  summary: SessionSummary
}

/** 集合信息 */
export interface CollectionInfo {
  name: string
  type: string
  readOnly: boolean
  options?: Record<string, unknown>
}

/** 查询结果 */
export interface FindResult {
  docs: string[]
  total: number
  took: number
  truncated: boolean
  stages?: number
}

/** Schema 字段行 */
export interface SchemaField {
  path: string
  types: string[]
  coverage: number
  count: number
  example: string
}

/** 监控快照 */
export interface ServerSnapshot {
  uptime: number
  connections: { current: number; available: number; totalCreated: number }
  opcounters: Record<string, number>
  mem: { resident: number; virtual: number }
  network: { bytesIn: number; bytesOut: number }
  documents: { inserted: number; updated: number; deleted: number; returned: number }
  qps: number
  host: string
  version: string
  process: string
  replSet?: string
}

/** 集合统计 */
export interface CollectionStats {
  ns: string
  count: number
  size: number
  avgObjSize: number
  storageSize: number
  totalIndexSize: number
  nindexes: number
  capped: boolean
}

/** 应用设置 */
export interface AppSettings {
  theme: 'dark' | 'light' | 'system'
  pageSize: number
  maxDocs: number
  schemaSampleSize: number
  historyLimit: number
  editorFontSize: number
}

/** 工作区视图 key */
export type ViewKey = 'documents' | 'aggregation' | 'indexes' | 'schema' | 'console' | 'monitor'

/** Shell 执行结果 */
export interface ShellResult {
  kind: 'docs' | 'value' | 'ack'
  docs?: string[]
  value?: string
  count?: number
  took: number
}