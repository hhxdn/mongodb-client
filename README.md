# Mongo Studio

跨平台 MongoDB 桌面客户端（Windows / macOS），Electron + Vue 3 + TypeScript 实现。协议层直接用官方 `mongodb` 驱动，**没有任何原生模块**，因此 macOS 的 Intel、Apple Silicon 与 Windows x64 共用一套代码和安装包构建流程，不需要本地编译环境。

![文档浏览](docs/screenshots/documents.png)

## 功能

- **连接管理**：主机分项（多节点）或完整 URI；SCRAM-SHA-256 / SHA-1 / X509；authSource、副本集、读偏好、直连模式；TLS（自定义 CA、允许无效证书）；密码用系统钥匙串（macOS Keychain / Windows DPAPI）加密后落盘。
- **SSH 隧道**：经跳板机访问内网 mongod，支持密码与私钥（含 passphrase），本地随机端口只监听 `127.0.0.1`。
- **对象浏览器**：侧边栏库 → 集合树，懒加载、视图单独标识，双击打开；支持新建/删除集合与数据库，服务端内部集合（`system.*`）自动隐藏。
- **查询栏**：mongosh 风格过滤/排序/投影（`ObjectId("...")`、`ISODate("...")` 都能识别），分页与总数、耗时、`maxTimeMS` 与返回条数上限保护。
- **文档 CRUD**：表格 / JSON 双视图；新增、整条替换、单条与批量删除；EJSON 编辑器保留 ObjectId / Date / Long / Decimal128 类型，不把日期变成字符串。
- **聚合管道**：多阶段编辑、常用阶段模板、结果表格/JSON；`$out` / `$merge` 默认拦截，必须显式勾选“允许写回”。
- **索引与执行计划**：复合索引、唯一/稀疏/隐藏/TTL/部分索引；Explain 展示使用的索引、扫描与返回条数、选择性、阶段链与完整计划。
- **结构分析**：`$sample` 随机采样，统计每个字段路径的类型集合、覆盖率、出现次数与示例值（与 Compass 的 Schema 分析同一思路）。
- **控制台**：`db.users.find({...}).sort({...}).limit(20)` 链式调用、增删改、`aggregate`、`distinct`、`createIndex`、`show dbs`、`use <db>`、`db.stats()`、`db.adminCommand(...)`（只读白名单）。
- **实时监控**：serverStatus 指标卡（连接、QPS、内存、网络、文档操作）、2 秒采样曲线、currentOp 与慢查询（需开启 profiling）。
- **导入导出**：JSON（canonical EJSON，保留类型）、JSON Lines、CSV（点号展开嵌套字段）；导入支持数组或 JSONL，分批 500 条。

| 聚合管道 | 索引与 Explain |
| --- | --- |
| ![聚合](docs/screenshots/aggregation.png) | ![索引](docs/screenshots/indexes.png) |

| 结构分析 | 控制台 |
| --- | --- |
| ![结构](docs/screenshots/schema.png) | ![控制台](docs/screenshots/console.png) |

| 实时监控 |
| --- |
| ![监控](docs/screenshots/monitor.png) |

## 技术架构

```
Renderer (Vue 3 + Element Plus + ECharts + bson EJSON)
        │  受控 IPC（contextBridge，只暴露 invoke / on）
Preload │
        ▼
Main process
 ├── store.ts      连接配置 / 设置 / 历史（safeStorage 加密密码）
 ├── tunnel.ts     SSH 本地端口转发（密码 / 私钥）
 ├── mongo.ts      MongoClient 封装：查询、CRUD、聚合、索引、Schema、监控、Shell
 ├── session.ts    sessionId → MongoClient（多标签、独立隧道）
 ├── exporter.ts   JSON / JSONL / CSV 导入导出（系统保存对话框）
 ├── ipc.ts        IPC 白名单 + 连接测试
 └── smoke.ts      真实数据库冒烟测试（19 项断言）
```

关键实现说明见 [docs/architecture.md](docs/architecture.md)。

## 开发

```bash
npm install          # 首次安装（驱动为纯 JS，无需 node-gyp）
npm run dev          # 开发模式（electron-vite HMR）
npm run typecheck    # 主进程 + 渲染层类型检查
npm run build        # 产出 out/
```

本地起一个 MongoDB（或用 Docker）：

```bash
mongod --dbpath ./.tmp/db --port 27017 --bind_ip 127.0.0.1
node scripts/seed-demo.cjs     # 写入演示数据 studio_demo
```

## 打包

```bash
npm run build:mac    # macOS dmg，x64 + arm64
npm run build:win    # Windows nsis 安装包，x64
npm run dist:all     # 两个平台一起出
```

- `electron-builder.yml` 里 `npmRebuild: false`：依赖全部是纯 JS，跨平台打包不需要在目标机器上重编译。
- macOS 产物：`dist/Mongo-Studio-0.1.0-mac-x64.dmg`、`dist/Mongo-Studio-0.1.0-mac-arm64.dmg`（未签名，内部分发需在“隐私与安全性”里放行）。
- Windows 产物：`dist/Mongo-Studio-0.1.0-win-x64.exe`（NSIS，可选安装目录、桌面与开始菜单快捷方式）。

已发布的安装包见 [GitHub Releases](https://github.com/hhxdn/mongodb-client/releases) 与 [Gitee Releases](https://gitee.com/hhxdn/mongodb-client/releases)。Gitee 单附件上限 100 MB，mac 端以 `.app.tar.xz` 形式提供（解压后拖入“应用程序”）。

## 自测

```bash
# 1. 真实数据库冒烟：连接、库表、增删改查、聚合、索引、Schema、统计、监控、Shell
MONGO_STUDIO_SMOKE=1 npx electron out/main/index.js

# 2. UI 截图（需要本地 mongod + 演示数据）
node scripts/capture.cjs documents aggregation indexes schema console monitor
```

冒烟测试使用独立集合 `smoke_<随机>` 并在结束时删除，不会动已有业务数据。

## 与 GitHub 开源项目的关系

实现前对比了以下项目的能力清单与代码组织，功能取舍以它们为参考，代码全部自行实现：

- [mongodb-js/compass](https://github.com/mongodb-js/compass)：官方 GUI，参考了侧边栏树 + 查询栏 + Schema + Explain + 聚合 + 实时监控的插件划分。注意其许可证为 SSPL，本项目**未复制其代码**。
- [mongo-express/mongo-express](https://github.com/mongo-express/mongo-express)：MIT，参考了库/集合浏览与文档编辑的交互路径。
- [mongodb-js/mongosh](https://github.com/mongodb-js/mongosh)：Apache-2.0，参考了控制台命令语法与 `ObjectId(...)` / `ISODate(...)` 字面量习惯。
- [geek-fun/dockit](https://github.com/geek-fun/dockit)：Apache-2.0，多数据库桌面客户端的连接管理与布局参考。

## 已知边界

- SSH 隧道只支持单节点直连；副本集多节点需要每个节点网络可达（驱动做拓扑发现时拿不到隧道内的地址）。
- `mongodb+srv://` 依赖 DNS 解析多节点，不能与 SSH 隧道同时使用。
- 文档分页使用 `skip/limit`，超大偏移会变慢；单次最多返回条数受设置限制（默认 500）。
- 控制台不提供用户/角色管理与 `$out` / `$merge`，写操作仅限文档与索引级别，删除空条件会被拒绝。
- 安装包未做代码签名与公证，仅适合内部使用与二次分发。

## License

MIT