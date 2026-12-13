/**
 * 主进程冒烟测试（真实数据库，不 mock）
 * ------------------------------------------------------------
 * 运行方式：MONGO_STUDIO_SMOKE=1 npx electron out/main/index.js
 * 覆盖：连接、库表列表、增删改查、聚合、索引、Schema、统计、监控、Shell。
 * 测试数据集统一用 smoke_ 前缀并在结束时清理，不触碰已有业务数据。
 */
import { EJSON } from 'bson'
import { randomUUID } from 'crypto'
import {
  aggregateDocuments,
  analyzeSchema,
  collectionStats,
  createCollection,
  createIndex,
  deleteDocuments,
  dropCollection,
  dropIndex,
  findDocuments,
  insertDocument,
  listCollections,
  listDatabases,
  listIndexes,
  replaceDocument,
  runShellCommand,
  serverSnapshot
} from './mongo'
import { closeSession, openSession } from './session'
import { seedTestProfile } from './store'

/** 断言计数 */
let passed = 0
let failed = 0

/** 简单断言：失败也继续跑，最后统一返回退出码 */
function check(name: string, condition: unknown, detail = ''): void {
  if (condition) {
    passed += 1
    console.log(`PASS  ${name}${detail ? `  (${detail})` : ''}`)
  } else {
    failed += 1
    console.log(`FAIL  ${name}${detail ? `  (${detail})` : ''}`)
  }
}

/** 执行冒烟测试，返回是否全部通过 */
export async function runSmoke(): Promise<boolean> {
  const profile = seedTestProfile(27017, 'studio_demo')
  const session = await openSession(profile)
  const collName = `smoke_${randomUUID().slice(0, 8)}`
  console.log(`session opened: ${session.summary.version} / ${session.summary.topology}`)
  check('连接成功并读取版本', !!session.summary.version, session.summary.version)

  try {
    // 1. 库列表
    const dbs = await listDatabases(session)
    check('读取数据库列表', dbs.length > 0, `${dbs.length} 个库`)

    // 2. 集合列表
    const collections = await listCollections(session, 'studio_demo')
    check('读取集合列表', Array.isArray(collections), `${collections.length} 个集合`)

    // 3. 建集合
    await createCollection(session, {
      db: 'studio_demo',
      coll: collName,
      options: '{ "validator": { "amount": { "$gte": 0 } } }'
    })
    check('创建带校验规则的集合', true)

    // 4. 插入 120 条文档，包含嵌套对象/数组/日期
    for (let i = 0; i < 120; i += 1) {
      await insertDocument(session, {
        db: 'studio_demo',
        coll: collName,
        doc: JSON.stringify({
          orderNo: `SO-${String(i).padStart(4, '0')}`,
          amount: i * 10,
          status: i % 3 === 0 ? 'paid' : i % 3 === 1 ? 'pending' : 'shipped',
          customer: { name: `客户${i % 10}`, level: i % 5 },
          tags: ['smoke', `batch-${i % 4}`],
          createdAt: { $date: new Date(2026, 0, 1 + (i % 28)).toISOString() }
        })
      })
    }
    check('批量插入 120 条文档', true)

    // 5. 查询 + 排序 + 投影 + 分页
    const page = await findDocuments(
      session,
      {
        db: 'studio_demo',
        coll: collName,
        filter: '{ "status": "paid" }',
        sort: '{ "amount": -1 }',
        projection: '{ "orderNo": 1, "amount": 1, "status": 1 }',
        skip: 0,
        limit: 10
      },
      500
    )
    check('条件查询返回条数正确', page.docs.length === 10, `total=${page.total}`)
    const first = EJSON.parse(page.docs[0], { relaxed: true }) as { status?: string }
    check('查询结果字段正确', first.status === 'paid')

    // 6. 改一条 / 删一条
    const target = EJSON.parse(page.docs[0], { relaxed: false }) as { _id: unknown }
    // _id 本身序列化成 EJSON 文本，作为替换/删除的定位条件
    const idText = JSON.stringify(EJSON.serialize(target._id))
    const updated = await replaceDocument(session, {
      db: 'studio_demo',
      coll: collName,
      id: idText,
      doc: JSON.stringify({ orderNo: 'SO-UPDATED', amount: 999, status: 'paid' })
    })
    check('覆盖更新文档', updated === 1)
    const afterUpdate = await findDocuments(
      session,
      { db: 'studio_demo', coll: collName, filter: '{ "orderNo": "SO-UPDATED" }', limit: 5 },
      500
    )
    check('更新后可查询到新值', afterUpdate.docs.length === 1)

    const deleted = await deleteDocuments(session, {
      db: 'studio_demo',
      coll: collName,
      ids: [idText]
    })
    check('按 _id 删除文档', deleted === 1)

    // 7. 聚合
    const agg = await aggregateDocuments(
      session,
      {
        db: 'studio_demo',
        coll: collName,
        pipeline: `[
          { "$group": { "_id": "$status", "count": { "$sum": 1 }, "total": { "$sum": "$amount" } } },
          { "$sort": { "count": -1 } }
        ]`
      },
      500
    )
    check('聚合分组统计', agg.docs.length === 3, `${agg.docs.length} 组`)

    // 8. 索引
    const indexName = await createIndex(session, {
      db: 'studio_demo',
      coll: collName,
      keys: '{ "status": 1, "amount": -1 }',
      options: '{ "name": "idx_status_amount" }'
    })
    check('创建复合索引', indexName === 'idx_status_amount', indexName)
    const indexes = await listIndexes(session, 'studio_demo', collName)
    check('读取索引列表', indexes.some((item) => item.name === 'idx_status_amount'), `${indexes.length} 个索引`)
    await dropIndex(session, { db: 'studio_demo', coll: collName, name: 'idx_status_amount' })
    const afterDrop = await listIndexes(session, 'studio_demo', collName)
    check('删除索引', !afterDrop.some((item) => item.name === 'idx_status_amount'))

    // 9. Schema 采样
    const schema = await analyzeSchema(session, { db: 'studio_demo', coll: collName, size: 100 })
    const amountField = schema.fields.find((item) => item.path === 'amount')
    check('Schema 分析识别字段类型', !!amountField && amountField.types.includes('Int32'), amountField?.types.join(','))

    // 10. 集合统计
    const stats = await collectionStats(session, 'studio_demo', collName)
    check('集合统计文档数', stats.count === 119, `count=${stats.count}`)

    // 11. 服务器监控
    const snapshot = await serverSnapshot(session)
    check('服务器状态快照', snapshot.connections.current >= 1 && !!snapshot.version, `conn=${snapshot.connections.current}`)

    // 12. Shell 命令
    const shell = await runShellCommand(session, {
      db: 'studio_demo',
      target: 'collection',
      collection: collName,
      method: 'countDocuments',
      args: [{ status: 'paid' }]
    })
    const countValue = JSON.parse(shell.value ?? '{}') as { value?: { count?: number } }
    check('Shell countDocuments', (countValue.value?.count ?? 0) > 0, `count=${countValue.value?.count}`)

    // 13. Shell 链式调用 find().sort().limit()
    const chained = await runShellCommand(session, {
      db: 'studio_demo',
      target: 'collection',
      collection: collName,
      method: 'find',
      args: [{}],
      chain: [
        { method: 'sort', args: [{ amount: -1 }] },
        { method: 'limit', args: [5] }
      ]
    })
    check('Shell find 链式 sort/limit', chained.docs?.length === 5, `${chained.docs?.length} 条`)
  } catch (err) {
    failed += 1
    console.log(`FAIL  冒烟测试异常：${err instanceof Error ? err.stack ?? err.message : String(err)}`)
  } finally {
    // 清理测试集合，避免污染
    await dropCollection(session, { db: 'studio_demo', coll: collName }).catch(() => undefined)
    await closeSession(session.id)
  }

  console.log(`\nSMOKE RESULT: ${passed} passed, ${failed} failed`)
  return failed === 0
}