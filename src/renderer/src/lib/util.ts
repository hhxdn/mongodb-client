/**
 * 渲染层通用工具：mongosh 字面量解析、EJSON 展示、表格展开、数值格式化
 * ------------------------------------------------------------
 * 用户在查询栏/控制台写的是 mongosh 风格：{ _id: ObjectId("..."), d: ISODate() }
 * 这里先转成 Extended JSON，再用 json5 解析（支持单引号、无引号键、尾逗号），
 * 最后交给 bson EJSON 还原类型，保证 ObjectId/Date 不会退化成字符串。
 */
import JSON5 from 'json5'
import { EJSON } from 'bson'
import type { Document } from 'bson'

/** 解析失败时抛出带上下文的可读错误 */
export function parseLiteral(text: string, label = '表达式'): unknown {
  const raw = text.trim()
  if (!raw) return {}
  const expanded = expandMongoshLiterals(raw)
  let plain: unknown
  try {
    plain = JSON5.parse(expanded)
  } catch (err) {
    throw new Error(`${label} 解析失败：${err instanceof Error ? err.message : String(err)}`)
  }
  try {
    // Extended JSON → BSON 类型（ObjectId / Date / Long / Decimal128）
    return EJSON.deserialize(plain as Document, { relaxed: false })
  } catch (err) {
    throw new Error(`${label} 类型还原失败：${err instanceof Error ? err.message : String(err)}`)
  }
}

/** 把 mongosh 构造函数替换成 Extended JSON */
function expandMongoshLiterals(text: string): string {
  return text
    .replace(/ObjectId\(\s*(['"])([0-9a-fA-F]{24})\1\s*\)/g, '{"$oid":"$2"}')
    .replace(/(?:ISODate|new\s+Date)\(\s*(['"])([^'"]+)\1\s*\)/g, '{"$date":"$2"}')
    .replace(/NumberLong\(\s*(['"]?)(-?\d+)\1\s*\)/g, '{"$numberLong":"$2"}')
    .replace(/NumberInt\(\s*(['"]?)(-?\d+)\1\s*\)/g, '{"$numberInt":"$2"}')
    .replace(/NumberDecimal\(\s*(['"])([^'"]+)\1\s*\)/g, '{"$numberDecimal":"$2"}')
    .replace(/Timestamp\(\s*\{[^}]*\}\s*\)/g, '{"$timestamp":{"t":0,"i":0}}')
}

/** BSON 值 → 可编辑的 EJSON 文本（保留 $oid / $date 形式，带缩进） */
export function toEditorText(value: unknown): string {
  try {
    // EJSON.stringify 不支持 indent 参数，先取 canonical 串再交给 JSON.stringify 排版
    return JSON.stringify(JSON.parse(EJSON.stringify(value as Document, { relaxed: false })), null, 2)
  } catch {
    return JSON.stringify(value, null, 2)
  }
}

/** 读取 _id 的 EJSON 文本，用于按主键更新/删除 */
export function idToEjson(doc: Document): string {
  // EJSON.serialize 把 ObjectId/Date 等转成 {$oid}/{$date}，再序列化成字符串
  return JSON.stringify(EJSON.serialize(doc._id))
}

/** 表格单元格展示：字符串原样，对象压缩成一行 JSON */
export function displayValue(value: unknown, max = 120): string {
  if (value === null) return 'null'
  if (value === undefined) return 'undefined'
  if (typeof value === 'string') return value.length > max ? `${value.slice(0, max)}…` : value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (value instanceof Date) return value.toISOString()
  const name = (value as object)?.constructor?.name
  if (name === 'ObjectId' || name === 'ObjectID') return String(value)
  if (name === 'Decimal128') return `${String(value)} (Decimal128)`
  if (name === 'Long') return `${String(value)} (Long)`
  if (name === 'Binary') return `<Binary ${(value as { length?: () => number }).length?.() ?? 0} bytes>`
  if (name === 'Timestamp') return `Timestamp(${String(value)})`
  try {
    const text = JSON.stringify(JSON.parse(EJSON.stringify({ v: value } as Document, { relaxed: true })).v)
    return text.length > max ? `${text.slice(0, max)}…` : text
  } catch {
    return String(value)
  }
}

/** 值类型名，表格里用彩色标签区分 */
export function typeOfValue(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  if (value instanceof Date) return 'date'
  const name = (value as object)?.constructor?.name
  if (name === 'ObjectId' || name === 'ObjectID') return 'objectId'
  if (name === 'Decimal128') return 'decimal'
  if (name === 'Long') return 'long'
  if (name === 'Binary') return 'binary'
  if (name === 'Timestamp') return 'timestamp'
  if (typeof value === 'number') return Number.isInteger(value) ? 'int' : 'double'
  return typeof value
}

/** 表格列：取所有文档顶层字段的并集，_id 永远第一列 */
export function collectColumns(docs: Document[]): string[] {
  const set = new Set<string>()
  for (const doc of docs) for (const key of Object.keys(doc)) set.add(key)
  const rest = [...set].filter((key) => key !== '_id').sort((a, b) => a.localeCompare(b))
  return set.has('_id') ? ['_id', ...rest] : rest
}

/** 依赖字段值的展示文本（嵌套对象压成单行） */
export function cellText(doc: Document, column: string): string {
  return displayValue(doc[column])
}

/** 字节数转可读单位 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${(bytes / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`
}

/** 整数千分位 */
export function formatNumber(value: number): string {
  return Number(value || 0).toLocaleString('en-US')
}

/** 时长：秒 → 1d 2h / 3h 4m / 5m 6s */
export function formatUptime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (d) return `${d}d ${h}h`
  if (h) return `${h}h ${m}m`
  return `${m}m ${s % 60}s`
}

/**
 * 解析方法参数：把 `{...}, "field", 10` 拆成顶层片段。
 * 需要跳过字符串与括号内部的逗号，否则 {a:1,b:2} 会被拆坏。
 */
export function splitTopLevelArgs(text: string): string[] {
  const args: string[] = []
  let depth = 0
  let quote = ''
  let current = ''
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quote) {
      current += ch
      if (ch === quote && text[i - 1] !== '\\') quote = ''
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      current += ch
      continue
    }
    if (ch === '{' || ch === '[' || ch === '(') depth += 1
    if (ch === '}' || ch === ']' || ch === ')') depth -= 1
    if (ch === ',' && depth === 0) {
      args.push(current.trim())
      current = ''
      continue
    }
    current += ch
  }
  if (current.trim()) args.push(current.trim())
  return args
}