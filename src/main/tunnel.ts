/**
 * SSH 隧道（本地端口转发）
 * ------------------------------------------------------------
 * 场景：MongoDB 只监听内网 / 只允许通过跳板机访问，本工具先建立 SSH 连接，
 * 再在 127.0.0.1 上开一个临时端口，把流量 forwardOut 到目标 mongod。
 *
 * - 一条 SSH 连接可以复用给多个目标地址（副本集多节点各开一个本地端口）
 * - 支持密码与私钥（含 passphrase）两种认证
 * - 本地端口随机分配、只监听 127.0.0.1，退出时统一关闭
 */
import net from 'node:net'
import fs from 'node:fs'
import { Client } from 'ssh2'

/** SSH 配置（密码不落库明文，由 store 加密后传入解密结果） */
export interface SshConfig {
  host: string
  port: number
  username: string
  password?: string
  /** 私钥文件绝对路径 */
  privateKeyPath?: string
  /** 私钥口令 */
  passphrase?: string
}

/** 建立 SSH 连接的超时时间 */
const SSH_TIMEOUT = 15000

export class SshTunnel {
  private client = new Client()
  /** 目标 host:port → 已建立的本地端口 */
  private ports = new Map<string, number>()
  private servers = new Map<string, net.Server>()
  private connected = false
  private closed = false

  constructor(private readonly cfg: SshConfig) {}

  /** 建立 SSH 连接；失败时抛出可读错误（认证失败 / 主机不可达 / 超时） */
  async connect(): Promise<void> {
    if (this.connected) return
    const privateKey = this.cfg.privateKeyPath ? fs.readFileSync(this.cfg.privateKeyPath) : undefined

    await new Promise<void>((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        this.client.end()
        reject(new Error(`SSH 连接超时（${this.cfg.host}:${this.cfg.port}）`))
      }, SSH_TIMEOUT)

      this.client
        .on('ready', () => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          this.connected = true
          resolve()
        })
        .on('error', (err) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          reject(new Error(`SSH 连接失败：${err.message}`))
        })
        .on('close', () => {
          this.connected = false
        })
        .connect({
          host: this.cfg.host,
          port: this.cfg.port || 22,
          username: this.cfg.username,
          password: this.cfg.password || undefined,
          privateKey,
          passphrase: this.cfg.passphrase || undefined,
          readyTimeout: SSH_TIMEOUT,
          keepaliveInterval: 15000
        })
    })
  }

  /** 取得（或创建）到目标地址的本地转发端口 */
  async forwardPort(host: string, port: number): Promise<number> {
    const key = `${host}:${port}`
    const cached = this.ports.get(key)
    if (cached) return cached
    if (!this.connected) await this.connect()

    const server = net.createServer((socket) => {
      // 每个本地连接对应一条 SSH direct-tcpip 通道
      this.client.forwardOut('127.0.0.1', 0, host, port, (err, stream) => {
        if (err) {
          socket.destroy()
          return
        }
        socket.pipe(stream).pipe(socket)
        stream.on('close', () => socket.destroy())
        socket.on('error', () => stream.destroy())
      })
    })

    const localPort = await new Promise<number>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        const address = server.address()
        if (address && typeof address === 'object') resolve(address.port)
        else reject(new Error('无法分配本地转发端口'))
      })
    })

    this.ports.set(key, localPort)
    this.servers.set(key, server)
    return localPort
  }

  /** 关闭全部本地监听与 SSH 连接 */
  close(): void {
    if (this.closed) return
    this.closed = true
    for (const server of this.servers.values()) server.close()
    this.servers.clear()
    this.ports.clear()
    this.client.end()
  }
}