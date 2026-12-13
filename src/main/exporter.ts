/**
 * 导入 / 导出
 * ------------------------------------------------------------
 * - 导出格式：JSON 数组、JSON Lines、CSV（点号展开嵌套字段）
 * - 导入格式：JSON 数组或 JSON Lines，分批 insertMany，避免单批过大
 * - 文件选择走系统对话框，默认文件名带库.集合与时间戳
 */
import { dialog } from 'electron'
import { readFileSync, writeFileSync } from 'fs'
import { EJSON } from 'bson'
import type { Document } from 'mongodb'
import { getSession } from './session'

/** 导出支持的类型 */
export type ExportFormat = 'json' | 'ndjson' | 'csv'

/** 把 BSON 值转成 CSV 单元格文本 */
function cell(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'object') {
    const name = (value as object).constructor?.name
    if (name === 'ObjectId' || name === 'ObjectID') return String(value)
    if (name === 'Decimal128' || name === 'Long') return String(value)
    try {
      return JSON.stringify(JSON.parse(EJSON.stringify({ v: value } as Document, { relaxed: true })).v)
    } catch {
      return String(value)
    }
  }
  return String(value)
}

/** 把文档按点号展开成一层键值，用于 CSV 表头 */
function flatten(doc: Document, prefix = '', out: Record<string, string> = {}): Record<string, string> {
  for (const [key, value] of Object.entries(doc)) {
    const path = prefix ? `${prefix}.${key}` : key
    const isPlainObject =
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      !(value instanceof Date) &&
      !['ObjectId', 'ObjectID', 'Decimal128', 'Long', 'Int32', 'Double', 'Binary', 'Timestamp'].includes(
        (value as object).constructor?.name ?? ''
      )
    if (isPlainObject && prefix.split('.').length < 3) {
      flatten(value as Document, path, out)
    } else {
      out[path] = cell(value)
    }
  }
  return out
}

/** CSV 转义：包含逗号/引号/换行时加引号并双写引号 */
function csvEscape(text: string): string {
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/**
 * 导出当前查询结果到文件。
 * docs 为 EJSON 字符串（canonical），这里还原成 BSON 后再按格式序列化。
 */
export async function exportDocuments(input: {
  db: string
  coll: string
  docs: string[]
  format: ExportFormat
}): Promise<{ path: string; count: number } | null> {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const ext = input.format === 'csv' ? 'csv' : input.format === 'ndjson' ? 'ndjson' : 'json'
  const result = await dialog.showSaveDialog({
    title: '导出查询结果',
    defaultPath: `${input.db}.${input.coll}-${stamp}.${ext}`,
    filters: [{ name: ext.toUpperCase(), extensions: [ext] }]
  })
  if (result.canceled || !result.filePath) return null

  const docs = input.docs.map((item) => EJSON.parse(item, { relaxed: false }) as Document)
  if (input.format === 'json') {
    // canonical EJSON 保留类型信息，重新导入不会丢 ObjectId/Date
    // canonical 串再排版，EJSON.stringify 本身不支持 indent
    writeFileSync(
      result.filePath,
      JSON.stringify(JSON.parse(EJSON.stringify(docs, { relaxed: false })), null, 2),
      'utf8'
    )
  } else if (input.format === 'ndjson') {
    const lines = docs.map((doc) => EJSON.stringify(doc, { relaxed: false }))
    writeFileSync(result.filePath, `${lines.join('\n')}\n`, 'utf8')
  } else {
    // CSV 表头取所有文档字段的并集，顺序按首次出现
    const rows = docs.map((doc) => flatten(doc))
    const headers: string[] = []
    for (const row of rows) {
      for (const key of Object.keys(row)) if (!headers.includes(key)) headers.push(key)
    }
    const lines = [headers.map(csvEscape).join(',')]
    for (const row of rows) lines.push(headers.map((key) => csvEscape(row[key] ?? '')).join(','))
    writeFileSync(result.filePath, `${lines.join('\n')}\n`, 'utf8')
  }
  return { path: result.filePath, count: docs.length }
}

/**
 * 导入 JSON / JSONL 到集合。
 * 支持 canonical EJSON 与普通 JSON；单批 500 条，失败时返回已导入数量。
 */
export async function importDocuments(input: {
  sessionId: string
  db: string
  coll: string
}): Promise<{ path: string; inserted: number } | null> {
  const picked = await dialog.showOpenDialog({
    title: '导入文档',
    properties: ['openFile'],
    filters: [
      { name: 'JSON', extensions: ['json', 'jsonl', 'ndjson'] },
      { name: '所有文件', extensions: ['*'] }
    ]
  })
  if (picked.canceled || !picked.filePaths.length) return null
  const file = picked.filePaths[0]
  const text = readFileSync(file, 'utf8').trim()
  if (!text) throw new Error('文件内容为空')

  let docs: Document[] = []
  if (text.startsWith('[')) {
    const parsed = EJSON.parse(text, { relaxed: false })
    if (!Array.isArray(parsed)) throw new Error('JSON 文件根节点必须是数组')
    docs = parsed as Document[]
  } else {
    // JSON Lines：逐行解析，空行跳过
    docs = text
      .split(/\r?\n/)
      .filter((line) => line.trim())
      .map((line, index) => {
        try {
          return EJSON.parse(line, { relaxed: false }) as Document
        } catch (err) {
          throw new Error(`第 ${index + 1} 行解析失败：${err instanceof Error ? err.message : String(err)}`)
        }
      })
  }
  if (!docs.length) throw new Error('没有可导入的文档')

  const session = getSession(input.sessionId)
  const coll = session.client.db(input.db).collection(input.coll)
  let inserted = 0
  // 分批写入，单批 500 条，兼顾速度与失败时的可控性
  for (let i = 0; i < docs.length; i += 500) {
    const batch = docs.slice(i, i + 500)
    const result = await coll.insertMany(batch, { ordered: false })
    inserted += result.insertedCount
  }
  return { path: file, inserted }
}