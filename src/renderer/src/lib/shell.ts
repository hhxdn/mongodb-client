/**
 * mongosh 风格命令解析（只解析，不执行）
 * ------------------------------------------------------------
 * 支持：
 *   db.users.find({ age: { $gt: 18 } }).sort({ age: -1 }).limit(20)
 *   db.getCollection("users").countDocuments({})
 *   db.stats() / db.getCollectionNames() / db.createCollection("x") / db.dropDatabase()
 *   db.adminCommand({ serverStatus: 1 })
 *   show dbs / show collections / use demo
 * 参数里的 ObjectId(...)、ISODate(...) 由 util.parseLiteral 还原成 BSON 类型。
 */
import { parseLiteral, splitTopLevelArgs } from './util'

/** 一条可执行的命令 */
export interface ShellCommand {
  target: 'collection' | 'db' | 'admin'
  collection?: string
  method: string
  args: unknown[]
  /** 链式调用，如 find 后面的 sort/limit/skip/project */
  chain: Array<{ method: string; args: unknown[] }>
}

/** 解析结果 */
export type ParsedLine =
  | { kind: 'empty' }
  | { kind: 'help' }
  | { kind: 'use'; db: string }
  | { kind: 'command'; command: ShellCommand }

/** 找到与起始 '(' 匹配的 ')'，跳过字符串内部 */
function matchParen(text: string, start: number): number {
  let depth = 0
  let quote = ''
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]
    if (quote) {
      if (ch === quote && text[i - 1] !== '\\') quote = ''
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      continue
    }
    if (ch === '(') depth += 1
    if (ch === ')') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

/** 解析一个调用 `name(args)`，返回方法名、参数文本与剩余串 */
function readCall(text: string): { name: string; argsText: string; rest: string } | null {
  const open = text.indexOf('(')
  if (open <= 0) return null
  const name = text.slice(0, open).trim()
  if (!/^[A-Za-z_$][\w$]*$/.test(name)) return null
  const close = matchParen(text, open)
  if (close < 0) return null
  return { name, argsText: text.slice(open + 1, close), rest: text.slice(close + 1).trim() }
}

/** 把参数文本解析成 BSON 值数组 */
function parseArgs(argsText: string): unknown[] {
  const text = argsText.trim()
  if (!text) return []
  return splitTopLevelArgs(text).map((part, index) => parseLiteral(part, `第 ${index + 1} 个参数`))
}

/** 解析一行命令 */
export function parseShellLine(line: string): ParsedLine {
  const raw = line.replace(/\/\/.*$/, '').trim()
  if (!raw) return { kind: 'empty' }
  if (['help', '?', 'help()'].includes(raw.toLowerCase())) return { kind: 'help' }

  const lower = raw.toLowerCase()
  if (lower === 'show dbs' || lower === 'show databases') {
    return { kind: 'command', command: { target: 'admin', method: 'listDatabases', args: [], chain: [] } }
  }
  if (lower === 'show collections' || lower === 'show tables') {
    return { kind: 'command', command: { target: 'db', method: 'getCollectionNames', args: [], chain: [] } }
  }
  const useMatch = raw.match(/^use\s+([\w.-]+)$/i)
  if (useMatch) return { kind: 'use', db: useMatch[1] }

  if (!lower.startsWith('db.')) {
    throw new Error('只支持 db.xxx / show dbs / use <db> 形式')
  }

  let rest = raw.slice(3)
  let collection: string | undefined

  // getCollection("name") 形式
  if (/^getCollection\s*\(/.test(rest)) {
    const call = readCall(rest)
    if (!call) throw new Error('getCollection(...) 括号不匹配')
    const name = String(call.argsText).trim().replace(/^['"`]|['"`]$/g, '')
    if (!name) throw new Error('getCollection 需要集合名')
    collection = name
    rest = call.rest
  } else {
    // db.<collection>.<method>(...)
    const dot = rest.indexOf('.')
    if (dot < 0) {
      // db.stats() / db.dropDatabase() 这类库级方法
      const call = readCall(rest)
      if (!call) throw new Error('无法识别的命令')
      return { kind: 'command', command: { target: 'db', method: call.name, args: parseArgs(call.argsText), chain: [] } }
    }
    collection = rest.slice(0, dot).trim()
    rest = rest.slice(dot + 1)
  }

  // adminCommand 需要走 admin 目标
  if (/^adminCommand\s*\(/.test(rest)) {
    const call = readCall(rest)
    if (!call) throw new Error('adminCommand 括号不匹配')
    return {
      kind: 'command',
      command: { target: 'admin', method: 'command', args: parseArgs(call.argsText), chain: [] }
    }
  }

  const first = readCall(rest)
  if (!first) throw new Error(`无法识别的方法：${rest}`)

  // 链式调用：.sort(...).limit(...)
  const chain: Array<{ method: string; args: unknown[] }> = []
  let tail = first.rest
  while (tail.startsWith('.')) {
    const next = readCall(tail.slice(1))
    if (!next) throw new Error(`链式调用解析失败：${tail}`)
    chain.push({ method: next.name, args: parseArgs(next.argsText) })
    tail = next.rest
  }
  if (tail) throw new Error(`命令末尾存在无法识别的内容：${tail}`)

  return {
    kind: 'command',
    command: {
      target: 'collection',
      collection,
      method: first.name,
      args: parseArgs(first.argsText),
      chain
    }
  }
}

/** 控制台帮助文本 */
export const SHELL_HELP = [
  '支持的命令：',
  '  show dbs | show collections',
  '  use <db>',
  '  db.users.find({ status: "paid" }).sort({ createdAt: -1 }).limit(20)',
  '  db.users.findOne({ _id: ObjectId("...") })',
  '  db.users.countDocuments({})',
  '  db.users.insertOne({ name: "张三", age: 28 })',
  '  db.users.updateMany({ level: 1 }, { $set: { vip: true } })',
  '  db.users.deleteOne({ name: "张三" })',
  '  db.users.aggregate([{ $group: { _id: "$status", n: { $sum: 1 } } }])',
  '  db.users.createIndex({ email: 1 }, { unique: true })',
  '  db.users.distinct("status")',
  '  db.stats() | db.getCollectionNames() | db.serverStatus()',
  '  db.adminCommand({ currentOp: 1 })'
].join('\n')