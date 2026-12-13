/**
 * 演示数据脚本（本地自测 / 截图用）
 * 运行：node scripts/seed-demo.cjs
 * 会重建 studio_demo 库，请勿指向生产环境。
 */
const { MongoClient } = require('mongodb')

const uri = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017'
const dbName = 'studio_demo'

/** 固定种子，保证每次截图数据一致 */
let seed = 20261213
function random() {
  seed = (seed * 9301 + 49297) % 233280
  return seed / 233280
}
function pick(list) {
  return list[Math.floor(random() * list.length)]
}
function int(min, max) {
  return min + Math.floor(random() * (max - min + 1))
}

const cities = ['郑州', '北京', '上海', '深圳', '杭州', '成都', '武汉', '西安']
const names = ['张伟', '王芳', '李强', '刘洋', '陈静', '杨帆', '赵磊', '黄敏', '周涛', '吴倩']
const statuses = ['paid', 'pending', 'shipped', 'refunded']
const skus = ['SKU-A100', 'SKU-B220', 'SKU-C330', 'SKU-D440', 'SKU-E550']

async function main() {
  const client = new MongoClient(uri)
  await client.connect()
  const db = client.db(dbName)
  await db.dropDatabase()

  // 用户：200 条，含嵌套 profile 与数组 tags
  const users = []
  for (let i = 0; i < 200; i += 1) {
    users.push({
      name: `${pick(names)}${i}`,
      email: `user${i}@example.com`,
      age: int(18, 60),
      vip: random() > 0.7,
      city: pick(cities),
      tags: [pick(['新客', '老客', '高价值']), pick(['数码', '家居', '服饰'])],
      profile: { level: int(1, 5), points: int(0, 5000), lastLoginAt: new Date(Date.now() - int(0, 30) * 86400000) },
      createdAt: new Date(2026, 0, 1 + (i % 300))
    })
  }
  await db.collection('users').insertMany(users)
  await db.collection('users').createIndex({ email: 1 }, { unique: true, name: 'uniq_email' })
  await db.collection('users').createIndex({ city: 1, vip: -1 }, { name: 'idx_city_vip' })

  // 订单：1200 条，金额、状态、客户嵌套、明细数组、日期
  const orders = []
  for (let i = 0; i < 1200; i += 1) {
    const status = pick(statuses)
    const amount = int(1, 300) * 10
    const createdAt = new Date(2026, 9, 1 + (i % 60), int(0, 23), int(0, 59))
    orders.push({
      orderNo: `SO-2026-${String(i + 1).padStart(5, '0')}`,
      amount,
      status,
      quantity: int(1, 5),
      customer: { name: pick(names), city: pick(cities), level: int(1, 5) },
      tags: [status, pick(['线上', '门店', '小程序'])],
      items: [
        { sku: pick(skus), qty: int(1, 3), price: int(10, 200) },
        { sku: pick(skus), qty: int(1, 2), price: int(10, 200) }
      ],
      paidAt: status === 'paid' || status === 'shipped' ? new Date(createdAt.getTime() + 3600000) : null,
      remark: random() > 0.7 ? '客户要求工作日送达' : '',
      createdAt
    })
  }
  await db.collection('orders').insertMany(orders)
  await db.collection('orders').createIndex({ status: 1, createdAt: -1 }, { name: 'idx_status_created' })
  await db.collection('orders').createIndex({ 'customer.city': 1 }, { name: 'idx_customer_city' })

  // 商品：40 条，便于聚合 $lookup 演示
  const products = skus.map((sku, index) => ({
    sku,
    title: `示例商品 ${index + 1}`,
    price: int(20, 300),
    stock: int(0, 500),
    category: pick(['数码', '家居', '服饰']),
    onSale: random() > 0.2,
    createdAt: new Date(2026, 5, 1 + index)
  }))
  await db.collection('products').insertMany(products)

  // 审计日志：视图演示用普通集合
  const logs = []
  for (let i = 0; i < 300; i += 1) {
    logs.push({
      level: pick(['info', 'warn', 'error']),
      action: pick(['login', 'create_order', 'refund', 'export']),
      operator: `${pick(names)}${int(1, 30)}`,
      costMs: int(5, 800),
      at: new Date(Date.now() - int(0, 7) * 86400000)
    })
  }
  await db.collection('audit_logs').insertMany(logs)

  // 只读视图：聚合订单状态
  await db.createCollection('order_status_view', {
    viewOn: 'orders',
    pipeline: [{ $group: { _id: '$status', count: { $sum: 1 }, amount: { $sum: '$amount' } } }]
  })

  const counts = {}
  for (const name of ['users', 'orders', 'products', 'audit_logs']) {
    counts[name] = await db.collection(name).countDocuments()
  }
  console.log('seeded', dbName, counts)
  await client.close()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})