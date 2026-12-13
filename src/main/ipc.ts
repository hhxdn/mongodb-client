/**
 * IPC 白名单
 * ------------------------------------------------------------
 * 渲染层只能调用这里注册的 channel；主进程捕获异常后抛出可读 message，
 * 由渲染层统一转成 ElMessage 展示。
 */
import { BrowserWindow, dialog, ipcMain } from 'electron'
import { randomUUID } from 'crypto'
import {
  aggregateDocuments,
  analyzeSchema,
  collectionStats,
  createCollection,
  createIndex,
  currentOperations,
  databaseStats,
  deleteDocuments,
  dropCollection,
  dropDatabase,
  dropIndex,
  explainQuery,
  findDocuments,
  insertDocument,
  listCollections,
  listDatabases,
  listIndexes,
  replaceDocument,
  runShellCommand,
  serverSnapshot,
  slowOperations
} from './mongo'
import { closeSession, getSession, openSession } from './session'
import {
  deleteProfile,
  getSettings,
  listProfiles,
  pushHistory,
  clearHistory,
  readAll,
  saveProfile,
  updateSettings,
  type ConnectionProfile
} from './store'
import { exportDocuments, importDocuments, type ExportFormat } from './exporter'
import { connectSession } from './mongo'
import { SshTunnel } from './tunnel'
import { decryptPassword } from './store'

/** 测试连接：建立后立即断开，不进入会话表 */
async function testConnection(input: Partial<ConnectionProfile> & { password?: string; sshPassword?: string }) {
  const profile: ConnectionProfile = {
    id: randomUUID(),
    name: input.name || '测试连接',
    color: '#13aa52',
    mode: input.mode ?? 'fields',
    uri: input.uri,
    hosts: input.hosts?.length ? input.hosts : [{ host: '127.0.0.1', port: 27017 }],
    username: input.username,
    passwordEnc: input.password ? `plain:${Buffer.from(input.password, 'utf8').toString('base64')}` : undefined,
    authSource: input.authSource,
    authMechanism: input.authMechanism ?? 'DEFAULT',
    replicaSet: input.replicaSet,
    directConnection: !!input.directConnection,
    tls: !!input.tls,
    tlsCAFile: input.tlsCAFile,
    tlsAllowInvalidCertificates: !!input.tlsAllowInvalidCertificates,
    defaultDatabase: input.defaultDatabase,
    readPreference: input.readPreference ?? 'primary',
    ssh: input.ssh,
    sshPasswordEnc: input.sshPassword
      ? `plain:${Buffer.from(input.sshPassword, 'utf8').toString('base64')}`
      : undefined,
    createdAt: Date.now(),
    updatedAt: Date.now()
  }
  // 测试连接只复用加密解密的同一路径，不写配置文件
  let tunnel: SshTunnel | null = null
  try {
    if (profile.ssh?.enabled) {
      tunnel = new SshTunnel({
        host: profile.ssh.host,
        port: profile.ssh.port || 22,
        username: profile.ssh.username,
        password: decryptPassword(profile.sshPasswordEnc) || undefined,
        privateKeyPath: profile.ssh.privateKeyPath,
        passphrase: profile.ssh.passphrase
      })
      await tunnel.connect()
    }
    const port = tunnel ? await tunnel.forwardPort(profile.hosts[0].host, profile.hosts[0].port) : undefined
    const session = await connectSession(randomUUID(), profile, tunnel, port)
    const summary = session.summary
    await session.client.close()
    tunnel?.close()
    return summary
  } catch (err) {
    tunnel?.close()
    throw err
  }
}

/** 注册全部 IPC；getWindow 用于需要父窗口的对话框 */
export function registerIpc(getWindow: () => BrowserWindow | null): void {
  // ---------- 连接配置 ----------
  ipcMain.handle('profiles:list', () => listProfiles())
  ipcMain.handle('profiles:save', (_event, payload) => saveProfile(payload))
  ipcMain.handle('profiles:delete', (_event, id: string) => deleteProfile(id))
  ipcMain.handle('conn:test', (_event, payload) => testConnection(payload))
  ipcMain.handle('conn:open', async (_event, profileId: string) => {
    const profile = readAll().profiles.find((item) => item.id === profileId)
    if (!profile) throw new Error('连接配置不存在，请刷新后重试')
    const session = await openSession(profile)
    return {
      id: session.id,
      name: session.name,
      color: session.color,
      summary: session.summary
    }
  })
  ipcMain.handle('conn:close', (_event, sessionId: string) => closeSession(sessionId))

  // ---------- 设置 / 历史 ----------
  ipcMain.handle('app:settings:get', () => getSettings())
  ipcMain.handle('app:settings:set', (_event, patch) => updateSettings(patch))
  ipcMain.handle('app:history:list', () => readAll().history)
  ipcMain.handle('app:history:push', (_event, entry: string) => pushHistory(entry))
  ipcMain.handle('app:history:clear', () => clearHistory())

  // ---------- 结构浏览 ----------
  ipcMain.handle('mongo:databases', (_event, sessionId: string) => listDatabases(getSession(sessionId)))
  ipcMain.handle('mongo:collections', (_event, sessionId: string, db: string) =>
    listCollections(getSession(sessionId), db)
  )
  ipcMain.handle('mongo:stats', (_event, sessionId: string, db: string, coll: string) =>
    collectionStats(getSession(sessionId), db, coll)
  )
  ipcMain.handle('mongo:dbStats', (_event, sessionId: string, db: string) =>
    databaseStats(getSession(sessionId), db)
  )

  // ---------- 文档 ----------
  ipcMain.handle('mongo:find', (_event, sessionId: string, input) =>
    findDocuments(getSession(sessionId), input, getSettings().maxDocs)
  )
  ipcMain.handle('mongo:aggregate', (_event, sessionId: string, input) =>
    aggregateDocuments(getSession(sessionId), input, getSettings().maxDocs)
  )
  ipcMain.handle('mongo:explain', (_event, sessionId: string, input) =>
    explainQuery(getSession(sessionId), input)
  )
  ipcMain.handle('mongo:insert', (_event, sessionId: string, input) =>
    insertDocument(getSession(sessionId), input)
  )
  ipcMain.handle('mongo:replace', (_event, sessionId: string, input) =>
    replaceDocument(getSession(sessionId), input)
  )
  ipcMain.handle('mongo:delete', (_event, sessionId: string, input) =>
    deleteDocuments(getSession(sessionId), input)
  )
  ipcMain.handle('mongo:schema', (_event, sessionId: string, input) =>
    analyzeSchema(getSession(sessionId), input)
  )

  // ---------- 索引 ----------
  ipcMain.handle('mongo:indexes', (_event, sessionId: string, db: string, coll: string) =>
    listIndexes(getSession(sessionId), db, coll)
  )
  ipcMain.handle('mongo:index:create', (_event, sessionId: string, input) =>
    createIndex(getSession(sessionId), input)
  )
  ipcMain.handle('mongo:index:drop', (_event, sessionId: string, input) =>
    dropIndex(getSession(sessionId), input)
  )

  // ---------- 集合 / 库管理 ----------
  ipcMain.handle('mongo:collection:create', (_event, sessionId: string, input) =>
    createCollection(getSession(sessionId), input)
  )
  ipcMain.handle('mongo:collection:drop', (_event, sessionId: string, input) =>
    dropCollection(getSession(sessionId), input)
  )
  ipcMain.handle('mongo:database:drop', (_event, sessionId: string, db: string) =>
    dropDatabase(getSession(sessionId), db)
  )

  // ---------- 监控 ----------
  ipcMain.handle('mongo:serverStatus', (_event, sessionId: string) =>
    serverSnapshot(getSession(sessionId))
  )
  ipcMain.handle('mongo:currentOp', (_event, sessionId: string) =>
    currentOperations(getSession(sessionId))
  )
  ipcMain.handle('mongo:slowOps', (_event, sessionId: string, db: string) =>
    slowOperations(getSession(sessionId), db)
  )

  // ---------- Shell ----------
  ipcMain.handle('mongo:shell', (_event, sessionId: string, input) =>
    runShellCommand(getSession(sessionId), input)
  )

  // ---------- 导入导出 ----------
  ipcMain.handle('mongo:export', (_event, input: { db: string; coll: string; docs: string[]; format: ExportFormat }) =>
    exportDocuments(input)
  )
  ipcMain.handle('mongo:import', (_event, input: { sessionId: string; db: string; coll: string }) =>
    importDocuments(input)
  )

  // ---------- 文件选择（TLS CA / SSH 私钥） ----------
  ipcMain.handle('app:pickFile', async (_event, title: string) => {
    const win = getWindow()
    const result = await dialog.showOpenDialog(win ?? undefined!, {
      title,
      properties: ['openFile']
    })
    return result.canceled ? null : result.filePaths[0]
  })
}