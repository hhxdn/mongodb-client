## Mongo Studio 0.1.0

跨平台 MongoDB 桌面客户端首个版本：Electron 33 + Vue 3 + TypeScript，官方 `mongodb` 驱动，**无原生模块**，同源代码产出 Windows 与 macOS（Intel / Apple Silicon）。

### 下载

GitHub 提供标准安装包：

| 平台 | 文件 | 说明 |
| --- | --- | --- |
| macOS Apple Silicon | `Mongo-Studio-0.1.0-mac-arm64.dmg` | M1/M2/M3/M4，拖入 Applications |
| macOS Intel | `Mongo-Studio-0.1.0-mac-x64.dmg` | x86_64，拖入 Applications |
| Windows x64 | `Mongo-Studio-0.1.0-win-x64.exe` | NSIS，可选安装目录 |

Gitee 附件单文件上限 100 MB，两个 dmg 分别为 115 / 119 MB，无法直接上传，因此 mac 端改挂 `.app.tar.xz`（78 / 85 MB）。解压后把 `Mongo Studio.app` 拖进“应用程序”即可：

```bash
tar -xJf Mongo-Studio-0.1.0-mac-arm64.app.tar.xz
mv "Mongo Studio.app" /Applications/
```

Windows 安装包在 Gitee 与 GitHub 上是同一个文件，可直接下载。

macOS 安装包未做代码签名与公证。首次打开若被拦截，在“系统设置 → 隐私与安全性”里选择“仍要打开”，或执行 `xattr -dr com.apple.quarantine "/Applications/Mongo Studio.app"`。

### 功能

- 连接管理：URI / 分项配置、SCRAM-SHA-256 / SHA-1 / X509、authSource、副本集、读偏好、直连、TLS（自定义 CA、允许无效证书），密码经系统钥匙串加密落盘
- SSH 隧道：密码 / 私钥（含 passphrase），本地端口仅监听 127.0.0.1
- 库表树：懒加载、视图标识、建删集合与数据库，隐藏 `system.*`
- 查询：mongosh 风格过滤 / 排序 / 投影，`ObjectId("…")`、`ISODate("…")` 字面量，分页、总数、耗时、`maxTimeMS` 与返回上限保护
- 文档 CRUD：表格 / JSON 双视图，EJSON 保留 ObjectId、Date、Long、Decimal128 类型
- 聚合管道：多阶段编辑、常用模板、结果表格 / JSON，`$out` / `$merge` 默认拦截
- 索引与 Explain：复合、唯一、稀疏、隐藏、TTL、部分索引；Explain 展示命中的索引、扫描/返回、阶段链
- 结构分析：`$sample` 采样统计字段类型、覆盖率、示例值
- 控制台：链式 find / 增删改 / aggregate / distinct / createIndex / `show dbs` / `use` / 只读 adminCommand 白名单
- 实时监控：serverStatus 指标、2 秒采样曲线、currentOp、慢查询
- 导入导出：JSON（canonical EJSON）/ JSON Lines / CSV

### 校验值（SHA-256）

```
f0402ff2e8adee04fdfed1b5b978bdeaccb7fb61c51dc99192fd0e201abe9e89  Mongo-Studio-0.1.0-mac-arm64.dmg
28ba5ae099d609c604df0dae8ec360aeea270aa4cb494dd00a8a3e1ec20267b8  Mongo-Studio-0.1.0-mac-x64.dmg
5a4aa147ea0ecde08b929f2a4f6b4ba6670ac5117363d3f29617d5f07608f5e3  Mongo-Studio-0.1.0-win-x64.exe
6441fe4c79f373e3db0d133415ca71564b3472c4cbd1b98e5205875d2d286880  Mongo-Studio-0.1.0-mac-arm64.app.tar.xz
4115f61faef2198fe1d17bb9cfd3a34556377603865bee9772b6716f26cd4481  Mongo-Studio-0.1.0-mac-x64.app.tar.xz
```

### 验证

- 真实 mongod 7.0.14 冒烟测试 19/19 通过（连接、库表、增删改查、聚合、索引、Schema、统计、监控、Shell）
- 打包后的 `.app` 本体复跑同一套冒烟，19/19 通过
- 六个功能页截图核对布局；dmg 已挂载校验，Windows 包为合法 NSIS 可执行文件

### 已知边界

SSH 隧道仅支持单节点；`mongodb+srv://` 不能与隧道同用；分页为 `skip/limit`；不提供用户 / 角色管理；安装包未签名。