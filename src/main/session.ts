/**
 * 会话管理：连接配置 → 真实 MongoClient 实例
 * ------------------------------------------------------------
 * 渲染层只拿 sessionId，不接触连接串与密码；同一配置可多次打开（多标签）。
 * 每个会话独占一条 SSH 隧道，关闭会话时一并释放。
 */
import { randomUUID } from 'crypto'
import { connectSession, type MongoSession } from './mongo'
import { SshTunnel } from './tunnel'
import { decryptPassword, type ConnectionProfile } from './store'

/** 会话表：sessionId → session */
const sessions = new Map<string, MongoSession>()

/** 按配置建立 SSH 隧道；未启用返回 null */
async function openTunnel(profile: ConnectionProfile): Promise<SshTunnel | null> {
  const cfg = profile.ssh
  if (!cfg?.enabled) return null
  if (!cfg.host || !cfg.username) throw new Error('SSH 隧道已启用，请填写跳板机地址与用户名')
  const tunnel = new SshTunnel({
    host: cfg.host,
    port: cfg.port || 22,
    username: cfg.username,
    password: decryptPassword(profile.sshPasswordEnc) || undefined,
    privateKeyPath: cfg.privateKeyPath,
    passphrase: cfg.passphrase
  })
  await tunnel.connect()
  return tunnel
}

/** 打开会话 */
export async function openSession(profile: ConnectionProfile): Promise<MongoSession> {
  const tunnel = await openTunnel(profile)
  let tunnelPort: number | undefined
  try {
    if (tunnel) {
      const target = profile.hosts?.[0] ?? { host: '127.0.0.1', port: 27017 }
      tunnelPort = await tunnel.forwardPort(target.host, target.port)
    }
    const id = randomUUID()
    const session = await connectSession(id, profile, tunnel, tunnelPort)
    sessions.set(id, session)
    return session
  } catch (err) {
    tunnel?.close()
    throw err
  }
}

/** 取会话，不存在时报可读错误（前端可能持有已关闭的 tab） */
export function getSession(id: string): MongoSession {
  const session = sessions.get(id)
  if (!session) throw new Error('会话已关闭，请重新连接')
  return session
}

/** 关闭会话：先关 MongoClient 再关隧道，顺序反了会让驱动报连接重置 */
export async function closeSession(id: string): Promise<void> {
  const session = sessions.get(id)
  if (!session) return
  sessions.delete(id)
  await session.client.close().catch(() => undefined)
  session.tunnel?.close()
}

/** 退出应用时关闭全部会话 */
export async function closeAllSessions(): Promise<void> {
  const list = [...sessions.values()]
  sessions.clear()
  await Promise.all(
    list.map(async (session) => {
      await session.client.close().catch(() => undefined)
      session.tunnel?.close()
    })
  )
}

/** 会话列表（调试与自测用） */
export function listSessions(): MongoSession[] {
  return [...sessions.values()]
}