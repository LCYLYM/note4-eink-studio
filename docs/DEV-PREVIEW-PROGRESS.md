# dev-preview 开发进度

## M1：全量盘点旧机模板

- 基线：`origin/main` 的 `33ab33028dcb538ebbe6769d431e03c7aa5df326`。旧平台 Web / Server v2.1、旧固件 2.0.0、模板 ABI 3 / ES5；本次使用 Node.js v24.21.0、npm 10.8.3。
- 新机目标版本：C/C++ SDK 0.5.1、ESP-IDF 5.5.6、ELF Loader 2.1.0。Rust SDK 0.5.1 仅作参考。本里程碑未编译新机包。

### 已实跑看到

| 命令 | 预期 | 实测与证据 |
| --- | --- | --- |
| `node tools/scan-templates.mjs` | 不抽样，逐条核对定义、注册、README 和资产；网站模板去重后为 48 款 | 网站模板原始 48、去重 48、缩略图 48 张；全部 JS 注册原始 52、去重 52，另 4 项是 Agent 源码范例。README 一致，无缺失、重复 ID 或重复模板体。见 [JSON](template-inventory-48.json) 和 [中文清单](template-inventory-48.md)。 |
| `node tools/scan-templates.mjs --check` | 校验两份生成物与当前仓库一致 | 两份文件均逐字节一致。另用一次性 Node 检查逐项对照 52 条运行时注册的名称、源码位置、字节数、SHA-256 和资产，并验证了过期清单、重复条目、缺失资产和空库会报错。 |
| `npm --prefix server ci`；`npm run check` | 从锁文件安装，再做 TypeScript 类型检查 | 安装 66 个包；`tsc --noEmit` 退出码 0。npm 审计提示见下。 |
| `node tools/verify-templates.mjs` | 现有 WASM 回归逐条启动、首屏、按键及越界检查 | 52 条 `ok`，退出码 0；该轮发出的 14 个公开 HTTP 请求均返回 200。不涵盖需配置的连接，也不能替代物理设备验收。 |
| `node --check tools/scan-templates.mjs`；`node --check web/studio.js && node --check web/voice-ui.js && node --check web/demo.js` | 扫描脚本和既有前端入口符合 Node 语法检查 | 全部退出码 0。 |

### 测出失败

- M1 盘点、类型检查、WASM 回归和语法检查未见失败。服务器依赖安装的 npm 审计报告 8 个漏洞（2 中、6 高）；本阶段未变更锁文件或依赖，未做漏洞复现或修复。

### 未真跑过

- 实机待验：两代兼容、48 款作品、安装更新回退、断电持久化、墨水刷新与触控、录音质量、弱网重传、内存峰值、功耗和长时稳定性。以上各项均未真跑过；WASM 回归不抵扣实机项目。
- 新机作品声明、播放器和浏览器新机 Wasm，以及需配置凭据或中转的真实联网路径，均未在本阶段验证。

### 外部卡住

- M1 无外部阻塞。上述实机项目仍需接入两代设备；不阻塞 M2 的离线回放。

### 下一步：M2

以清单中的 `water`（喝水和起身）为起点，定义新旧统一作品 Schema 和旧机 ES5 垫片生成器。固定时钟和事件顺序，逐步断言冷启动、加一、撤销、改目标、断网保存、跨日、更新与回退后的显示及持久状态。
