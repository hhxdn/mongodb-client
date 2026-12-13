# 架构说明

## 进程边界

```
┌──────────────────────── Renderer（无 Node 权限）────────────────────────┐
│ Vue 3 / Element Plus / ECharts                                          │
│ 视图：文档、聚合、索引+Explain、结构、控制台、监控                        │
│ 工具：lib/util.ts（mongosh 字面量 → EJSON、表格展平、格式化）            │
│       lib/shell.ts（命令解析，只产出结构化参数）                          │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │ contextBridge: invoke / on（白名单 channel）
┌───────────────────────────────▼─────────────────────────────────────────┐
│ Preload：只暴露 invoke(channel, ...args) 与 on(channel)                  │
└───────────────────────────────┬─────────────────────────────────────────┘
┌───────────────────────────────▼─────────────────────────────────────────┐
│ Main                                                                    │
│  ipc.ts      参数校验入口、连接测试、文件选择                             │
│  session.ts  sessionId → MongoSession（client + tunnel + summary）        │
│  mongo.ts    所有数据库操作；EJSON canonical 字符串作为传输格式           │
│  store.ts    userData/mongo-studio.json；密码 safeStorage 加密            │
│  tunnel.ts   SSH 本地端口转发（仅 127.0.0.1）                             │
│  exporter.ts 系统保存/打开对话框 + JSON/JSONL/CSV 序列化                  │
│  smoke.ts    真实数据库冒烟测试                                           │
└─────────────────────────────────────────────────────────────────────────┘
```

渲染层没有 `require`、没有 `net`、没有文件系统；即使页面被注入脚本，也拿不到连接串与明文密码。密码只在主进程解密，`MongoClient` 也只在主进程创建。

## 类型保真：为什么用 EJSON 字符串

MongoDB 文档里有 `ObjectId`、`Date`、`Long`、`Decimal128`、`Binary`、`Timestamp` 等 BSON 类型。如果直接 `JSON.stringify`：

- `ObjectId` 变成 `"6b1e..."` 字符串，回写时类型就变了；
- `Date` 变成 ISO 字符串，排序/查询语义变化；
- `Long` 超过 2^53 会丢精度。

所以约定：**跨 IPC 的文档一律是 canonical EJSON 字符串**。

- 主进程返回：`EJSON.stringify(doc, { relaxed: false })`
- 渲染层展示/编辑：`JSON.parse(EJSON.stringify(doc))` 再 `JSON.stringify(..., 2)`，保留 `{"$oid": ...}` / `{"$date": ...}` 形式
- 渲染层回写：先用 `parseLiteral` 把 mongosh 字面量转成 Extended JSON（`ObjectId("...")` → `{"$oid":"..."}`），再用 `EJSON.deserialize` 还原成 BSON，最后以 canonical EJSON 发给主进程

控制台的统计类结果是例外：使用 relaxed EJSON，数字不再包一层 `$numberInt`，便于阅读。

## 查询与安全阈值

| 位置 | 限制 | 原因 |
| --- | --- | --- |
| `find` | `maxTimeMS 30s`、`limit ≤ maxDocs`（默认 500） | 误查百万文档时不把内存/界面拖死 |
| `countDocuments` | `maxTimeMS 15s` | 大集合计数可能很慢 |
| `aggregate` | `maxTimeMS 60s`、结果 `.limit(maxDocs)` | 管道可能返回巨量结果 |
| `$out` / `$merge` | 默认拒绝，必须显式勾选 | 防止预览管道时误写生产库 |
| `deleteOne/Many` | 空条件直接报错 | 防止控制台误删全表 |
| `dropIndex` | 禁止 `_id_` | 内置索引不可删 |
| `adminCommand` | 只允许 serverStatus / currentOp / listDatabases / buildInfo / hello / dbStats / ping | 避免控制台成为提权入口 |
| `db.command` | 拒绝 shutdown / drop / dropDatabase / 写入 / 用户管理 / setParameter | 同上 |

## 连接与隧道

`buildUri` 负责两种模式：

1. `mode=uri`：原样使用，只校验前缀；
2. `mode=fields`：拼 `mongodb://host1:port1,host2:port2`，账号密码通过 `options.auth` 传入，避免特殊字符在 URI 里转义出错。

SSH 隧道开启时：

- 只允许单节点，URI 改成 `mongodb://127.0.0.1:<本地端口>`；
- 强制 `directConnection: true`，否则驱动会按副本集配置去连内网主机名（隧道里不可达）；
- `mongodb+srv://` 与隧道互斥，UI 会直接提示。

会话关闭顺序是 `client.close()` → `tunnel.close()`；连接失败时同样先关 client 再关隧道，避免端口与句柄泄漏。

## Schema 分析

`$sample` 随机取 N 条（默认 200），逐层展开对象（数组不展开下标，避免字段爆炸），统计：

- `types`：该路径出现过的 BSON 类型；
- `coverage`：出现次数 / 采样条数；
- `example`：截断到 80 字符的示例值。

`ObjectId / Date / Decimal128 / Long / Binary / Timestamp` 视为标量，不再向下展开。

## 打包

`electron-builder` 三个目标：

| 平台 | 架构 | 产物 |
| --- | --- | --- |
| macOS | x64 | `Mongo-Studio-0.1.0-mac-x64.dmg` |
| macOS | arm64 | `Mongo-Studio-0.1.0-mac-arm64.dmg` |
| Windows | x64 | `Mongo-Studio-0.1.0-win-x64.exe`（NSIS） |

`npmRebuild: false` 的前提是依赖没有原生扩展：`mongodb` / `bson` / `ssh2` 都是纯 JS（`ssh2` 的 cpu-features 为可选依赖，本项目未启用）。因此 mac 上可以直接交叉打出 Windows 包，不需要 Wine 签名（`signAndEditExecutable: false`）。

## 测试策略

- **主进程冒烟**：`MONGO_STUDIO_SMOKE=1` 时不打开窗口，直接对真实 mongod 执行 19 项断言，覆盖连接、库表、增删改查、聚合、索引、Schema、统计、监控、Shell 与链式调用。
- **UI 截图**：`MONGO_STUDIO_TEST_SHOT` + `MONGO_STUDIO_TEST_STEPS` 注入脚本，`capture.cjs` 依次打开连接、选中集合、切换视图并截图，用来回归布局。
- 测试数据统一 `smoke_` 前缀或独立 `studio_demo` 库，结束即清理。