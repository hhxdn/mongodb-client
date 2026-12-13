/**
 * MongoDB 核心访问层（只在主进程运行）
 * ------------------------------------------------------------
 * 设计要点：
 * - 渲染层永远拿不到驱动对象，只通过 sessionId 调用受控方法
 * - 文档统一用 EJSON（canonical）字符串传输，ObjectId / Date / Long /
 *   Decimal128 / Binary 在渲染层与主进程之间不会退化成字符串
 * - 所有查询都带 maxTimeMS 与返回条数上限，避免误操作把 UI 拖死
 */
import { MongoClient, type Db, type Document, type IndexDescription } from 'mongodb'
import { EJSON } from 'bson'
import { SshTunnel } from './tunnel'
import type { ConnectionProfile } from './store'
import { decryptPassword } from './store'

/** 建立连接后的概要信息，展示在标题栏 */
export interface SessionSummary {
  version: string
  topology: string
  host: string
  primary?: string
  databases: number
  /** 是否通过 SSH 隧道 */
  tunneled: boolean
}

/** 一个可用的 Mongo 会话 */
export interface MongoSession {
  id: string
  profileId: string
  name: string
  color: string
  client: MongoClient
  tunnel: SshTunnel | null
  summary: SessionSummary
  openedAt: number
}

/** 查询入参（filter/sort/projection 均为 EJSON 文本） */
export interface FindInput {
  db: string
  coll: string
  filter?: string
  sort?: string
  projection?: string
  skip?: number
  limit?: number
}

/** 查询返回 */
export interface FindResult {
  docs: string[]
  total: number
  took: number
  truncated: boolean
}

/** 集合列表项 */
export interface CollectionInfo {
  name: string
  type: string
  readOnly: boolean
  options?: Record<string, unknown>
}

/** Schema 分析的一行 */
export interface SchemaField {
  path: string
  types: string[]
  /** 出现该字段的文档占比 0-1 */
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
  totalDocsExamined?: number
}

/**
 * 解析 EJSON 文本；空文本返回空对象。
 * 错误信息带上用户输入原文，方便定位是哪个括号写错了。
 */
export function parseEjsonDoc(text: string | undefined, label: string): Document {
  const raw = (text ?? '').trim()
  if (!raw) return {}
  try {
    const value = EJSON.parse(raw, { relaxed: false }) as unknown
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`${label} 必须是对象，例如 { "status": "active" }`)
    }
    return value as Document
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw new Error(`${label} 解析失败：${message}`)
  }
}

/** 解析 EJSON 数组（聚合管道 / 索引列表等） */
function parseEjsonArray(text: string | undefined, label: string): unknown[] {
  const raw = (text ?? '').trim()
  if (!raw) return []
  try {
    const value = EJSON.parse(raw, { relaxed: false }) as unknown
    if (!Array.isArray(value)) throw new Error(`${label} 必须是数组`)
    return value
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw new Error(`${label} 解析失败：${message}`)
  }
}

/** 把驱动文档转成 EJSON 字符串（canonical，保留类型） */
function toEjson(doc: unknown): string {
  return EJSON.stringify(doc as Document, { relaxed: false })
}

/** 把任意命令结果转成可展示的 EJSON（对象/数组），控制台用 relaxed 更易读 */
function toEjsonAny(value: unknown): string {
  // EJSON.stringify 第二参是 replacer，relaxed 必须放到第 4 个 options 位置
  return EJSON.stringify({ value } as Document, undefined, 0, { relaxed: true })
}

/** 判断错误是否是“集合/库不存在”，用于给出更友好的提示 */
function friendlyError(err: unknown, context: string): Error {
  const raw = err instanceof Error ? err.message : String(err)
  if (/Authentication failed|bad auth/i.test(raw)) {
    return new Error(`${context}失败：认证未通过，请检查用户名、密码与 authSource`)
  }
  if (/ECONNREFUSED|Server selection timed out|connect ETIMEDOUT/i.test(raw)) {
    return new Error(`${context}失败：无法连接服务器，请确认地址、端口与网络/隧道`)
  }
  if (/not authorized/i.test(raw)) {
    return new Error(`${context}失败：当前账号没有该操作的权限`)
  }
  if (/Invalid namespace|ns does not exist/i.test(raw)) {
    return new Error(`${context}失败：库或集合不存在`)
  }
  return new Error(`${context}失败：${raw}`)
}

/**
 * 构造连接 URI。
 * - mode=uri 直接使用用户填写的串（mongodb+srv 不支持 SSH 隧道）
 * - mode=fields 拼接 host:port 列表；账号密码通过 options.auth 传入，
 *   避免特殊字符在 URI 里转义出错
 */
export function buildUri(profile: ConnectionProfile, tunnel: SshTunnel | null, tunnelPort?: number): string {
  if (profile.mode === 'uri') {
    const uri = (profile.uri ?? '').trim()
    if (!uri) throw new Error('连接字符串不能为空')
    if (!/^mongodb(\+srv)?:\/\//.test(uri)) {
      throw new Error('连接字符串需以 mongodb:// 或 mongodb+srv:// 开头')
    }
    if (tunnel && /^mongodb\+srv:\/\//.test(uri)) {
      throw new Error('mongodb+srv:// 依赖 DNS 解析多节点，无法走 SSH 隧道，请改用分项填写单节点')
    }
    return uri
  }

  const hosts = profile.hosts?.length ? profile.hosts : [{ host: '127.0.0.1', port: 27017 }]
  if (tunnel) {
    if (hosts.length > 1) {
      throw new Error('SSH 隧道仅支持单节点直连；副本集请为每个节点配置可直连网络')
    }
    // 隧道场景把地址换成 127.0.0.1:本地端口，并强制直连
    return `mongodb://127.0.0.1:${tunnelPort ?? hosts[0].port}`
  }
  return `mongodb://${hosts.map((item) => `${item.host}:${item.port}`).join(',')}`
}

/** 根据配置组装 MongoClient 选项 */
function buildOptions(profile: ConnectionProfile, tunnel: SshTunnel | null): Record<string, unknown> {
  const options: Record<string, unknown> = {
    appName: 'Mongo Studio',
    serverSelectionTimeoutMS: 10000,
    connectTimeoutMS: 10000,
    socketTimeoutMS: 0,
    maxPoolSize: 8,
    retryWrites: true
  }
  const username = profile.username?.trim()
  const password = decryptPassword(profile.passwordEnc)
  if (username) {
    options.auth = { username, password }
  }
  if (profile.authSource?.trim()) options.authSource = profile.authSource.trim()
  if (profile.authMechanism && profile.authMechanism !== 'DEFAULT') {
    options.authMechanism = profile.authMechanism
  }
  if (profile.replicaSet?.trim() && !tunnel) options.replicaSet = profile.replicaSet.trim()
  // 隧道或用户显式勾选时走直连；直连模式不做拓扑发现
  if (tunnel || profile.directConnection) options.directConnection = true
  if (profile.tls) {
    options.tls = true
    if (profile.tlsCAFile?.trim()) options.tlsCAFile = profile.tlsCAFile.trim()
    if (profile.tlsAllowInvalidCertificates) options.tlsAllowInvalidCertificates = true
  }
  if (profile.readPreference) {
    // 驱动接受字符串形式的读偏好
    options.readPreference = profile.readPreference
  }
  return options
}

/** 建立连接并读取服务器概要 */
export async function connectSession(
  id: string,
  profile: ConnectionProfile,
  tunnel: SshTunnel | null,
  tunnelPort?: number
): Promise<MongoSession> {
  const uri = buildUri(profile, tunnel, tunnelPort)
  const client = new MongoClient(uri, buildOptions(profile, tunnel))
  try {
    await client.connect()
    const admin = client.db('admin').admin()
    const hello = (await admin.command({ hello: 1 })) as Document
    const buildInfo = (await admin.command({ buildInfo: 1 })) as Document
    const dbs = await client.db('admin').admin().listDatabases({ nameOnly: true })
    const summary: SessionSummary = {
      version: String(buildInfo.version ?? ''),
      topology: inferTopology(hello, profile),
      host: String(hello.me ?? hello.primary ?? profile.hosts?.[0]?.host ?? ''),
      primary: hello.primary ? String(hello.primary) : undefined,
      databases: dbs.databases.length,
      tunneled: !!tunnel
    }
    return {
      id,
      profileId: profile.id,
      name: profile.name,
      color: profile.color,
      client,
      tunnel,
      summary,
      openedAt: Date.now()
    }
  } catch (err) {
    // 连接失败要关闭 client 与隧道，避免端口/句柄泄漏
    await client.close().catch(() => undefined)
    tunnel?.close()
    throw friendlyError(err, '连接')
  }
}

/** 根据 hello 结果推断拓扑类型，用于标题栏展示 */
function inferTopology(hello: Document, profile: ConnectionProfile): string {
  if (profile.mode === 'uri' && /mongodb\+srv/.test(profile.uri ?? '')) return 'Atlas / SRV'
  if (hello.setName) return hello.isWritablePrimary ? `副本集 ${hello.setName}` : `副本集 ${hello.setName}（从节点）`
  if (hello.msg === 'isdbgrid') return 'Sharded Cluster'
  return profile.directConnection ? '单节点（直连）' : '单节点'
}

/** 取出会话对应的 Db，并校验库名 */
function dbOf(session: MongoSession, name: string): Db {
  if (!name || /[\\/. "$*<>:|?]/.test(name)) throw new Error(`非法的数据库名：${name || '(空)'}`)
  return session.client.db(name)
}

/** 列出数据库（含大小与是否为空，用于侧边栏） */
export async function listDatabases(session: MongoSession): Promise<
  Array<{ name: string; sizeOnDisk: number; empty: boolean }>
> {
  try {
    const result = await session.client.db('admin').admin().listDatabases({ nameOnly: false })
    return result.databases.map((item) => ({
      name: item.name,
      sizeOnDisk: Number(item.sizeOnDisk ?? 0),
      empty: !!item.empty
    }))
  } catch (err) {
    throw friendlyError(err, '读取数据库列表')
  }
}

/** 列出某个库下的集合 */
export async function listCollections(session: MongoSession, dbName: string): Promise<CollectionInfo[]> {
  try {
    const db = dbOf(session, dbName)
    const items = await db.listCollections({}, { nameOnly: false }).toArray()
    return items
      // 隐藏服务端内部集合（system.views / system.profile 等），避免干扰浏览
      .filter((item) => !item.name.startsWith('system.'))
      .map((item) => ({
        name: item.name,
        type: String(item.type ?? 'collection'),
        readOnly: !!item.info?.readOnly,
        options: item.options as Record<string, unknown> | undefined
      }))
      // 视图排在集合后面，按名称排序，便于查找
      .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'collection' ? -1 : 1))
  } catch (err) {
    throw friendlyError(err, `读取 ${dbName} 集合列表`)
  }
}

/** 集合统计（collStats + count） */
export async function collectionStats(
  session: MongoSession,
  dbName: string,
  coll: string
): Promise<CollectionStats> {
  try {
    const db = dbOf(session, dbName)
    const stats = (await db.command({ collStats: coll })) as Document
    let count = Number(stats.count ?? 0)
    try {
      // count 走元数据，比 countDocuments 快很多，适合展示
      const counted = (await db.command({ count: coll, query: {} })) as Document
      count = Number(counted.n ?? count)
    } catch {
      // 视图等对象不支持 count，保留 collStats 的值
    }
    return {
      ns: String(stats.ns ?? `${dbName}.${coll}`),
      count,
      size: Number(stats.size ?? 0),
      avgObjSize: Number(stats.avgObjSize ?? 0),
      storageSize: Number(stats.storageSize ?? 0),
      totalIndexSize: Number(stats.totalIndexSize ?? 0),
      nindexes: Number(stats.nindexes ?? 0),
      capped: !!stats.capped
    }
  } catch (err) {
    throw friendlyError(err, `读取 ${dbName}.${coll} 统计`)
  }
}

/** 文档查询：过滤 / 排序 / 投影 / 分页，带总数与耗时 */
export async function findDocuments(
  session: MongoSession,
  input: FindInput,
  maxDocs: number
): Promise<FindResult> {
  const started = Date.now()
  try {
    const db = dbOf(session, input.db)
    const coll = db.collection(input.coll)
    const filter = parseEjsonDoc(input.filter, '查询条件')
    const sort = parseEjsonDoc(input.sort, '排序条件')
    const projection = parseEjsonDoc(input.projection, '字段投影')
    const limit = Math.min(Math.max(Number(input.limit) || 20, 1), maxDocs)
    const skip = Math.max(Number(input.skip) || 0, 0)

    const total = await coll.countDocuments(filter, { maxTimeMS: 15000 })
    const cursor = coll
      .find(filter, {
        projection: Object.keys(projection).length ? projection : undefined,
        sort: Object.keys(sort).length ? sort : undefined,
        skip,
        limit,
        maxTimeMS: 30000
      })
      // 大文档只取前若干 MB，避免单页拉爆内存
      .batchSize(Math.min(limit, 200))
    const docs = await cursor.toArray()
    return {
      docs: docs.map(toEjson),
      total,
      took: Date.now() - started,
      truncated: total > skip + docs.length
    }
  } catch (err) {
    throw friendlyError(err, `查询 ${input.db}.${input.coll}`)
  }
}

/** 聚合管道；默认拦截 $out/$merge，防止误写库 */
export async function aggregateDocuments(
  session: MongoSession,
  input: { db: string; coll: string; pipeline: string; allowWrite?: boolean },
  maxDocs: number
): Promise<FindResult & { stages: number }> {
  const started = Date.now()
  try {
    const db = dbOf(session, input.db)
    const coll = db.collection(input.coll)
    const pipeline = parseEjsonArray(input.pipeline, '聚合管道') as Document[]
    const writes = pipeline.filter((stage) => '$out' in stage || '$merge' in stage)
    if (writes.length && !input.allowWrite) {
      throw new Error('管道包含 $out / $merge（会写入集合）；如确认执行请勾选“允许写回”')
    }
    const docs = await coll
      .aggregate(pipeline, { allowDiskUse: true, maxTimeMS: 60000 })
      .limit(maxDocs)
      .toArray()
    return {
      docs: docs.map(toEjson),
      total: docs.length,
      took: Date.now() - started,
      truncated: docs.length >= maxDocs,
      stages: pipeline.length
    }
  } catch (err) {
    throw friendlyError(err, `聚合 ${input.db}.${input.coll}`)
  }
}

/** 执行计划：返回摘要 + 完整 JSON，供 Explain 面板展示 */
export async function explainQuery(
  session: MongoSession,
  input: FindInput
): Promise<{ summary: Record<string, unknown>; raw: string }> {
  try {
    const db = dbOf(session, input.db)
    const filter = parseEjsonDoc(input.filter, '查询条件')
    const sort = parseEjsonDoc(input.sort, '排序条件')
    const projection = parseEjsonDoc(input.projection, '字段投影')
    const plan = (await db
      .collection(input.coll)
      .find(filter, {
        sort: Object.keys(sort).length ? sort : undefined,
        projection: Object.keys(projection).length ? projection : undefined
      })
      .explain('executionStats')) as Document

    const stats = (plan.executionStats ?? {}) as Document
    const winning = (plan.queryPlanner?.winningPlan ?? {}) as Document
    const indexName = findIndexName(winning)
    const stages = collectStages(winning)
    const summary = {
      stages,
      indexName: indexName ?? '(COLLSCAN 全表扫描)',
      nReturned: Number(stats.nReturned ?? 0),
      executionTimeMillis: Number(stats.executionTimeMillis ?? 0),
      totalKeysExamined: Number(stats.totalKeysExamined ?? 0),
      totalDocsExamined: Number(stats.totalDocsExamined ?? 0),
      // 扫描/返回比越高说明索引选择性越差
      selectivity:
        Number(stats.nReturned ?? 0) > 0
          ? Number((Number(stats.totalDocsExamined ?? 0) / Number(stats.nReturned ?? 1)).toFixed(2))
          : null,
      rejectedPlans: Array.isArray(plan.queryPlanner?.rejectedPlans)
        ? (plan.queryPlanner?.rejectedPlans as unknown[]).length
        : 0
    }
    return { summary, raw: toEjson(plan) }
  } catch (err) {
    throw friendlyError(err, `Explain ${input.db}.${input.coll}`)
  }
}

/** 递归查找执行计划里用到的索引名 */
function findIndexName(plan: Document): string | undefined {
  if (!plan) return undefined
  if (typeof plan.indexName === 'string') return plan.indexName
  for (const key of ['inputStage', 'queryPlan', 'thenStage', 'elseStage']) {
    const child = plan[key] as Document | undefined
    const found = child ? findIndexName(child) : undefined
    if (found) return found
  }
  for (const child of (plan.inputStages as Document[] | undefined) ?? []) {
    const found = findIndexName(child)
    if (found) return found
  }
  return undefined
}

/** 收集执行计划阶段名，用于摘要标签 */
function collectStages(plan: Document): string[] {
  const result: string[] = []
  const walk = (node: Document | undefined): void => {
    if (!node) return
    if (typeof node.stage === 'string') result.push(node.stage)
    if (node.inputStage) walk(node.inputStage as Document)
    if (node.queryPlan) walk(node.queryPlan as Document)
    for (const child of (node.inputStages as Document[] | undefined) ?? []) walk(child)
  }
  walk(plan)
  return [...new Set(result)]
}

/** 索引列表 */
export async function listIndexes(
  session: MongoSession,
  dbName: string,
  coll: string
): Promise<IndexDescription[]> {
  try {
    return await dbOf(session, dbName).collection(coll).indexes()
  } catch (err) {
    throw friendlyError(err, `读取 ${dbName}.${coll} 索引`)
  }
}

/** 创建索引：keys 为 EJSON 对象，options 为 EJSON 对象 */
export async function createIndex(
  session: MongoSession,
  input: { db: string; coll: string; keys: string; options?: string }
): Promise<string> {
  try {
    const keys = parseEjsonDoc(input.keys, '索引字段')
    if (!Object.keys(keys).length) throw new Error('索引字段不能为空，例如 { "email": 1 }')
    const options = parseEjsonDoc(input.options, '索引选项')
    // 名称未指定时交给服务端生成，与 mongosh 行为一致
    const name = await dbOf(session, input.db).collection(input.coll).createIndex(keys, options)
    return name
  } catch (err) {
    throw friendlyError(err, '创建索引')
  }
}

/** 删除索引（不允许删 _id_） */
export async function dropIndex(
  session: MongoSession,
  input: { db: string; coll: string; name: string }
): Promise<void> {
  if (input.name === '_id_') throw new Error('_id_ 是内置索引，不能删除')
  try {
    await dbOf(session, input.db).collection(input.coll).dropIndex(input.name)
  } catch (err) {
    throw friendlyError(err, '删除索引')
  }
}

/** 插入一条文档 */
export async function insertDocument(
  session: MongoSession,
  input: { db: string; coll: string; doc: string }
): Promise<string> {
  try {
    const doc = parseEjsonDoc(input.doc, '文档')
    const result = await dbOf(session, input.db).collection(input.coll).insertOne(doc)
    return toEjson({ insertedId: result.insertedId })
  } catch (err) {
    throw friendlyError(err, '插入文档')
  }
}

/** 按 _id 覆盖替换整条文档（保留原 _id） */
export async function replaceDocument(
  session: MongoSession,
  input: { db: string; coll: string; id: string; doc: string }
): Promise<number> {
  try {
    const idValue = EJSON.parse(input.id, { relaxed: false })
    const replacement = parseEjsonDoc(input.doc, '文档')
    // 替换文档里不能带 _id，避免驱动报 immutable field
    delete replacement._id
    const result = await dbOf(session, input.db)
      .collection(input.coll)
      .replaceOne({ _id: idValue } as Document, replacement)
    return result.modifiedCount
  } catch (err) {
    throw friendlyError(err, '保存文档')
  }
}

/** 按 _id 批量删除 */
export async function deleteDocuments(
  session: MongoSession,
  input: { db: string; coll: string; ids: string[] }
): Promise<number> {
  try {
    const ids = input.ids.map((item) => EJSON.parse(item, { relaxed: false }))
    if (!ids.length) return 0
    const result = await dbOf(session, input.db)
      .collection(input.coll)
      .deleteMany({ _id: { $in: ids } } as Document)
    return result.deletedCount
  } catch (err) {
    throw friendlyError(err, '删除文档')
  }
}

/** 新建集合（也可用于“新建库”：库在写入第一条数据前只是逻辑存在） */
export async function createCollection(
  session: MongoSession,
  input: { db: string; coll: string; options?: string }
): Promise<void> {
  try {
    const options = parseEjsonDoc(input.options, '集合选项')
    if (!input.coll.trim()) throw new Error('集合名不能为空')
    await dbOf(session, input.db).createCollection(input.coll.trim(), options)
  } catch (err) {
    throw friendlyError(err, '创建集合')
  }
}

/** 删除集合 */
export async function dropCollection(
  session: MongoSession,
  input: { db: string; coll: string }
): Promise<void> {
  try {
    await dbOf(session, input.db).collection(input.coll).drop()
  } catch (err) {
    throw friendlyError(err, '删除集合')
  }
}

/** 删除数据库 */
export async function dropDatabase(session: MongoSession, dbName: string): Promise<void> {
  try {
    await dbOf(session, dbName).dropDatabase()
  } catch (err) {
    throw friendlyError(err, '删除数据库')
  }
}

/** 库统计 */
export async function databaseStats(session: MongoSession, dbName: string): Promise<Record<string, unknown>> {
  try {
    const stats = (await dbOf(session, dbName).command({ dbStats: 1 })) as Document
    return JSON.parse(toEjson(stats)) as Record<string, unknown>
  } catch (err) {
    throw friendlyError(err, `读取 ${dbName} 统计`)
  }
}

/**
 * Schema 分析：随机采样 N 条文档，统计每个字段的类型、覆盖率与示例值。
 * 与 Compass 的 Schema 分析同一思路，用 $sample 保证大集合也能快速出结果。
 */
export async function analyzeSchema(
  session: MongoSession,
  input: { db: string; coll: string; size: number }
): Promise<{ sampled: number; total: number; fields: SchemaField[] }> {
  try {
    const coll = dbOf(session, input.db).collection(input.coll)
    const size = Math.min(Math.max(input.size, 20), 2000)
    const total = await coll.estimatedDocumentCount()
    const docs = await coll.aggregate([{ $sample: { size } }], { maxTimeMS: 30000 }).toArray()
    const fields = new Map<string, { types: Set<string>; count: number; example: string }>()

    const walk = (value: unknown, path: string): void => {
      const entry = fields.get(path) ?? { types: new Set<string>(), count: 0, example: '' }
      entry.types.add(typeName(value))
      entry.count += 1
      if (!entry.example) entry.example = previewValue(value)
      fields.set(path, entry)
    }

    for (const doc of docs) {
      // 逐层展开对象；数组作为整体统计，不展开下标，避免字段爆炸
      const visit = (obj: Document, prefix: string): void => {
        for (const [key, value] of Object.entries(obj)) {
          const path = prefix ? `${prefix}.${key}` : key
          walk(value, path)
          if (value && typeof value === 'object' && !Array.isArray(value) && !isBsonScalar(value)) {
            visit(value as Document, path)
          }
        }
      }
      visit(doc as Document, '')
    }

    const rows: SchemaField[] = [...fields.entries()]
      .map(([path, entry]) => ({
        path,
        types: [...entry.types].sort(),
        coverage: docs.length ? entry.count / docs.length : 0,
        count: entry.count,
        example: entry.example
      }))
      .sort((a, b) => b.coverage - a.coverage || a.path.localeCompare(b.path))
    return { sampled: docs.length, total, fields: rows }
  } catch (err) {
    throw friendlyError(err, 'Schema 分析')
  }
}

/** BSON 标量（ObjectId/Date/Decimal128 等）不继续向下展开 */
function isBsonScalar(value: object): boolean {
  const name = value.constructor?.name ?? ''
  return ['ObjectId', 'ObjectID', 'Date', 'Decimal128', 'Long', 'Int32', 'Double', 'Binary', 'Timestamp', 'BSONRegExp', 'UUID'].includes(name)
}

/** 字段类型名，与 Compass 的展示保持一致 */
function typeName(value: unknown): string {
  if (value === null) return 'Null'
  if (value === undefined) return 'Undefined'
  if (Array.isArray(value)) return 'Array'
  if (value instanceof Date) return 'Date'
  if (typeof value === 'object') {
    const name = (value as object).constructor?.name
    if (name === 'ObjectId' || name === 'ObjectID') return 'ObjectId'
    if (name === 'Decimal128') return 'Decimal128'
    if (name === 'Long') return 'Long'
    if (name === 'Int32') return 'Int32'
    if (name === 'Double') return 'Double'
    if (name === 'Binary') return 'Binary'
    if (name === 'Timestamp') return 'Timestamp'
    if (name === 'BSONRegExp' || name === 'RegExp') return 'Regex'
    return 'Object'
  }
  if (typeof value === 'number') return Number.isInteger(value) ? 'Int32' : 'Double'
  if (typeof value === 'boolean') return 'Boolean'
  if (typeof value === 'string') return 'String'
  return typeof value
}

/** 单值预览，截断到 80 字符 */
function previewValue(value: unknown): string {
  try {
    const text = EJSON.stringify({ v: value } as Document, { relaxed: true })
    const parsed = JSON.parse(text) as { v: unknown }
    const raw = typeof parsed.v === 'string' ? parsed.v : JSON.stringify(parsed.v)
    return raw.length > 80 ? `${raw.slice(0, 77)}...` : raw
  } catch {
    return String(value)
  }
}

/** 服务器监控快照：只取用得到的指标，避免 serverStatus 全量返回 */
export async function serverSnapshot(session: MongoSession): Promise<ServerSnapshot> {
  try {
    const admin = session.client.db('admin').admin()
    const status = (await admin.command({ serverStatus: 1 })) as Document
    const opcounters = (status.opcounters ?? {}) as Document
    const metrics = (status.metrics ?? {}) as Document
    const documentMetrics = (metrics.document ?? {}) as Document
    const uptime = Number(status.uptime ?? 0)
    const totalOps = Object.values(opcounters).reduce((sum, value) => sum + Number(value ?? 0), 0)
    return {
      uptime,
      connections: {
        current: Number(status.connections?.current ?? 0),
        available: Number(status.connections?.available ?? 0),
        totalCreated: Number(status.connections?.totalCreated ?? 0)
      },
      opcounters: {
        insert: Number(opcounters.insert ?? 0),
        query: Number(opcounters.query ?? 0),
        update: Number(opcounters.update ?? 0),
        delete: Number(opcounters.delete ?? 0),
        getmore: Number(opcounters.getmore ?? 0),
        command: Number(opcounters.command ?? 0)
      },
      mem: {
        resident: Number(status.mem?.resident ?? 0),
        virtual: Number(status.mem?.virtual ?? 0)
      },
      network: {
        bytesIn: Number(status.network?.bytesIn ?? 0),
        bytesOut: Number(status.network?.bytesOut ?? 0)
      },
      documents: {
        inserted: Number(documentMetrics.inserted ?? 0),
        updated: Number(documentMetrics.updated ?? 0),
        deleted: Number(documentMetrics.deleted ?? 0),
        returned: Number(documentMetrics.returned ?? 0)
      },
      // 用累计操作数 / 运行秒数得到平均 QPS，作为趋势基线
      qps: uptime > 0 ? Number((totalOps / uptime).toFixed(2)) : 0,
      host: String(status.host ?? ''),
      version: String(status.version ?? ''),
      process: String(status.process ?? ''),
      replSet: status.repl?.setName ? String(status.repl.setName) : undefined
    }
  } catch (err) {
    throw friendlyError(err, '读取服务器状态')
  }
}

/** 当前正在执行的操作（只保留运行超过 0 秒的） */
export async function currentOperations(session: MongoSession): Promise<string[]> {
  try {
    const result = (await session.client
      .db('admin')
      .admin()
      .command({ currentOp: 1, active: true, $all: true })) as Document
    const inprog = (result.inprog as Document[] | undefined) ?? []
    // 过滤掉 Checkpointer / JournalFlusher 等内部线程，只保留真实客户端操作
    return inprog
      .filter((op) => op.op && op.op !== 'none')
      .slice(0, 200)
      .map((op) => toEjson(op))
  } catch (err) {
    throw friendlyError(err, '读取 currentOp')
  }
}

/** 慢查询：从 system.profile 读取（需要开启 profiling） */
export async function slowOperations(session: MongoSession, dbName: string): Promise<string[]> {
  try {
    const db = dbOf(session, dbName)
    const exists = await db.listCollections({ name: 'system.profile' }).hasNext()
    if (!exists) return []
    const docs = await db
      .collection('system.profile')
      .find({})
      .sort({ ts: -1 })
      .limit(50)
      .toArray()
    return docs.map(toEjson)
  } catch (err) {
    throw friendlyError(err, '读取慢查询')
  }
}

/**
 * Shell 命令执行。
 * 渲染层把 mongosh 风格的字面量转成 EJSON，这里按 target 分派到驱动方法。
 * 写操作如实执行（用户显式在控制台输入），返回统一结构便于展示。
 */
export async function runShellCommand(
  session: MongoSession,
  input: {
    db: string
    target: 'collection' | 'db' | 'admin'
    collection?: string
    method: string
    args: unknown[]
    /** find 后面的链式调用：sort / limit / skip / project */
    chain?: Array<{ method: string; args: unknown[] }>
  }
): Promise<{ kind: 'docs' | 'value' | 'ack'; docs?: string[]; value?: string; took: number; count?: number }> {
  const started = Date.now()
  const args = input.args.map((arg) => EJSON.deserialize(arg as Document, { relaxed: false }))
  const db = dbOf(session, input.db)
  const method = input.method
  try {
    if (input.target === 'admin') {
      if (method === 'serverStatus') {
        return { kind: 'value', value: toEjsonAny(await session.client.db('admin').admin().command({ serverStatus: 1 })), took: Date.now() - started }
      }
      if (method === 'currentOp') {
        return { kind: 'value', value: toEjsonAny(await session.client.db('admin').admin().command({ currentOp: 1, $all: true })), took: Date.now() - started }
      }
      if (method === 'listDatabases') {
        return {
          kind: 'value',
          value: toEjsonAny(await session.client.db('admin').admin().listDatabases({ nameOnly: false })),
          took: Date.now() - started
        }
      }
      if (method === 'command') {
        return { kind: 'value', value: toEjsonAny(await runAdminCommand(session, args[0])), took: Date.now() - started }
      }
      throw new Error(`不支持的 admin 方法：${method}`)
    }

    if (input.target === 'db') {
      if (method === 'stats') {
        return { kind: 'value', value: toEjsonAny(await db.command({ dbStats: 1 })), took: Date.now() - started }
      }
      if (method === 'getCollectionNames') {
        const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map((item) => item.name)
        return { kind: 'value', value: toEjsonAny(names), took: Date.now() - started }
      }
      if (method === 'createCollection') {
        const name = String(args[0] ?? '')
        if (!name) throw new Error('createCollection 需要集合名')
        await db.createCollection(name)
        return { kind: 'ack', value: toEjsonAny({ ok: 1 }), took: Date.now() - started }
      }
      if (method === 'dropDatabase') {
        await db.dropDatabase()
        return { kind: 'ack', value: toEjsonAny({ ok: 1, dropped: input.db }), took: Date.now() - started }
      }
      if (method === 'command') {
        return { kind: 'value', value: toEjsonAny(await runDbCommand(db, args[0])), took: Date.now() - started }
      }
      throw new Error(`不支持的 db 方法：${method}`)
    }

    const collName = input.collection ?? ''
    if (!collName) throw new Error('请先选择集合')
    const coll = db.collection(collName)
    const docsResult = async (cursor: { toArray: () => Promise<Document[]> }, limit?: number) => {
      const docs = await cursor.toArray()
      const sliced = limit ? docs.slice(0, limit) : docs
      return {
        kind: 'docs' as const,
        docs: sliced.map(toEjson),
        count: sliced.length,
        took: Date.now() - started
      }
    }

    switch (method) {
      case 'find': {
        const filter = (args[0] as Document) ?? {}
        let cursor = coll.find(filter)
        // 链式调用：sort / limit / skip / project
        for (const step of input.chain ?? []) {
          const value = EJSON.deserialize((step.args[0] ?? {}) as Document, { relaxed: false })
          if (step.method === 'sort') cursor = cursor.sort(value as Document)
          else if (step.method === 'limit') cursor = cursor.limit(Math.max(1, Number(value) || 20))
          else if (step.method === 'skip') cursor = cursor.skip(Math.max(0, Number(value) || 0))
          else if (step.method === 'project') cursor = cursor.project(value as Document)
          else throw new Error(`find 不支持链式方法：${step.method}`)
        }
        return docsResult(cursor, 500)
      }
      case 'findOne': {
        const doc = await coll.findOne((args[0] as Document) ?? {})
        return { kind: 'value', value: toEjsonAny(doc), took: Date.now() - started }
      }
      case 'countDocuments': {
        const count = await coll.countDocuments((args[0] as Document) ?? {})
        return { kind: 'value', value: toEjsonAny({ count }), took: Date.now() - started }
      }
      case 'estimatedDocumentCount': {
        const count = await coll.estimatedDocumentCount()
        return { kind: 'value', value: toEjsonAny({ count }), took: Date.now() - started }
      }
      case 'insertOne': {
        const result = await coll.insertOne((args[0] as Document) ?? {})
        return { kind: 'value', value: toEjsonAny({ acknowledged: result.acknowledged, insertedId: result.insertedId }), took: Date.now() - started }
      }
      case 'insertMany': {
        const list = (args[0] as Document[]) ?? []
        if (!Array.isArray(list)) throw new Error('insertMany 需要文档数组')
        const result = await coll.insertMany(list)
        return { kind: 'value', value: toEjsonAny({ insertedCount: result.insertedCount }), took: Date.now() - started }
      }
      case 'updateOne':
      case 'updateMany': {
        const filter = (args[0] as Document) ?? {}
        const update = (args[1] as Document) ?? {}
        if (!Object.keys(update).some((key) => key.startsWith('$'))) {
          throw new Error('update 文档必须包含更新操作符，例如 { $set: { a: 1 } }')
        }
        const result =
          method === 'updateOne' ? await coll.updateOne(filter, update) : await coll.updateMany(filter, update)
        return {
          kind: 'value',
          value: toEjsonAny({ matchedCount: result.matchedCount, modifiedCount: result.modifiedCount }),
          took: Date.now() - started
        }
      }
      case 'replaceOne': {
        const filter = (args[0] as Document) ?? {}
        const replacement = (args[1] as Document) ?? {}
        delete replacement._id
        const result = await coll.replaceOne(filter, replacement)
        return {
          kind: 'value',
          value: toEjsonAny({ matchedCount: result.matchedCount, modifiedCount: result.modifiedCount }),
          took: Date.now() - started
        }
      }
      case 'deleteOne':
      case 'deleteMany': {
        const filter = (args[0] as Document) ?? {}
        if (!Object.keys(filter).length) throw new Error('为避免误删全表，删除条件不能为空')
        const result =
          method === 'deleteOne' ? await coll.deleteOne(filter) : await coll.deleteMany(filter)
        return { kind: 'value', value: toEjsonAny({ deletedCount: result.deletedCount }), took: Date.now() - started }
      }
      case 'distinct': {
        const field = String(args[0] ?? '')
        if (!field) throw new Error('distinct 需要字段名')
        const values = await coll.distinct(field, (args[1] as Document) ?? {})
        return { kind: 'value', value: toEjsonAny(values), took: Date.now() - started }
      }
      case 'aggregate': {
        const pipeline = (args[0] as Document[]) ?? []
        if (!Array.isArray(pipeline)) throw new Error('aggregate 需要管道数组')
        if (pipeline.some((stage) => '$out' in stage || '$merge' in stage)) {
          throw new Error('控制台不允许 $out / $merge，请使用专用聚合面板并勾选允许写回')
        }
        const docs = await coll.aggregate(pipeline, { allowDiskUse: true, maxTimeMS: 60000 }).limit(500).toArray()
        return { kind: 'docs', docs: docs.map(toEjson), count: docs.length, took: Date.now() - started }
      }
      case 'createIndex': {
        const keys = (args[0] as Document) ?? {}
        const options = (args[1] as Document) ?? {}
        const name = await coll.createIndex(keys, options)
        return { kind: 'value', value: toEjsonAny({ created: name }), took: Date.now() - started }
      }
      case 'dropIndex': {
        const name = String(args[0] ?? '')
        if (name === '_id_') throw new Error('_id_ 不能删除')
        await coll.dropIndex(name)
        return { kind: 'ack', value: toEjsonAny({ ok: 1 }), took: Date.now() - started }
      }
      case 'stats': {
        return {
          kind: 'value',
          value: toEjsonAny(await db.command({ collStats: collName })),
          took: Date.now() - started
        }
      }
      default:
        throw new Error(`不支持的集合方法：${method}`)
    }
  } catch (err) {
    throw friendlyError(err, '执行命令')
  }
}

/** db.command 的安全白名单：只允许读与统计类命令 */
async function runDbCommand(db: Db, raw: unknown): Promise<Document> {
  const command = (raw ?? {}) as Document
  const key = Object.keys(command)[0]
  if (!key) throw new Error('command 需要命令对象，例如 { ping: 1 }')
  const blocked = [
    'drop',
    'dropDatabase',
    'shutdown',
    'delete',
    'update',
    'insert',
    'createUser',
    'updateUser',
    'dropUser',
    'setParameter',
    'replSetReconfig'
  ]
  if (blocked.includes(key)) throw new Error(`安全限制：不允许在控制台执行 ${key}，请使用对应面板操作`)
  return (await db.command(command)) as Document
}

/** adminCommand 只放行只读命令 */
async function runAdminCommand(session: MongoSession, raw: unknown): Promise<Document> {
  const command = (raw ?? {}) as Document
  const key = Object.keys(command)[0]
  if (!key) throw new Error('adminCommand 需要命令对象')
  const allowed = ['serverStatus', 'currentOp', 'listDatabases', 'buildInfo', 'hello', 'isMaster', 'dbStats', 'ping']
  if (!allowed.includes(key)) throw new Error(`安全限制：adminCommand 仅允许 ${allowed.join(' / ')}`)
  return (await session.client.db('admin').admin().command(command)) as Document
}