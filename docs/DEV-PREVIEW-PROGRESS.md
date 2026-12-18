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

## M2：统一作品声明与喝水记录器回放

- 基线：`51e9fbf`（M1）；Node.js v24.21.0、npm 10.8.3、Acorn 8.14.0。作品声明 Schema 1、持久状态 Schema 1；喝水记录器作品版本 1.0.0 和 2.0.0。旧机目标固件 2.0.0（ES5 / ABI 3），新机本阶段为 JS 参考运行时 1.0.0，不是新机固件。新机目标仍为 C/C++ SDK 0.5.1、ESP-IDF 5.5.6、ELF Loader 2.1.0。

### 已实跑看到

| 命令 | 预期 | 实测与证据 |
| --- | --- | --- |
| `node tools/m2-water-replay.mjs` | 固定时钟与按键序列，逐步断言显示、焦点、杯数、目标和本地状态；旧机关联的 ES5 还能在仓库 WASM 中运行。 | `M2 PASS: 8/8 scenarios; unified reference runtime + ES5 sandbox + legacy NOTE4 WASM`。[回放源码](../tools/m2-water-replay.mjs)逐步比对 JS 声明显示模型、ES5 绘制指令和三端 KV；WASM 真正执行脚本并检查像素、重绘和越界，回退后像素与 v1 一致。 |
| `node tools/scan-templates.mjs --check` | 旧库依然是 48 款，生成物未过期。 | 原始 48、去重 48、README 一致；缺失和重复均为空，另有 4 个 Agent 范例。见 [M1 清单](template-inventory-48.md)。 |
| `npm run check` | 仓库 TypeScript 类型检查通过。 | `tsc --noEmit` 退出码 0。 |

冷启动为 0/8；加一、撤销后为 0/8；改目标后为 0/9；断网写入并重启后为 1/9。北京时间跨过午夜后为 0/9，前日 1/9 只归档一次。次日加一后从 v1 更新到 v2，显示切换而当日 1/9、历史、目标和撤销栈原样保留；回退 v1 恢复旧画面，不重写 KV。无网络调用。[声明、状态和运行接口说明](../shared/unified-app/README.md)。

### 测出失败

- 回放、M1 清单校验和类型检查均未见失败。负例按预期被拒绝：无效声明、新语法或超长脚本、过低运行时版本、损坏的 KV 和存储写入失败。现有依赖未变更。

### 未真跑过

- 实机待验：两代兼容、48 款作品、安装更新回退、断电持久化、墨水刷新与触控、录音质量、弱网重传、内存峰值、功耗和长时稳定性。
- 更新与回退在本阶段仅指加载对应作品版本并复用持久 KV，未运行实机安装器，也未验证断电后的闪存落盘。旧机 WASM 验证不等于新机 Wasm 或实机验证。

### 外部卡住

- M2 无外部阻塞。实机项目仍需接入两代设备；本阶段未运行新机工具链。

### 下一步：M3

用相同的喝水声明与事件序列实现 A 共用播放器、B 独立包、C 纯原生三套最小 C/C++ 骨架，比较状态、包大小和内存。能实编时验证三个新机包并回放新机 Wasm；不能实编则先验证主机 C 逻辑，单列工具链与依赖缺口。

## M3：三个新机候选的主机对照

- 基线：`d20f323`（M2）。主机 Apple clang 21.0.0（arm64）、Node.js v24.21.0。目标 C/C++ SDK 0.5.1 / `note-app-4`，ESP-IDF 5.5.6、ELF Loader 2.1.0、Emscripten 4.0.15；SDK 的 LVGL 样例另需 9.6.0。

### 已实跑看到

| 命令 | 预期 | 实测与证据 |
| --- | --- | --- |
| `node tools/m3-run-host.mjs` | `clang -std=c11 -Wall -Wextra -Werror -Os` 构建 A/B/C；按 M2 固定事件逐步对照状态和显示。 | 三条路线均 8/8、每条 18 个检查点，100% 一致。应用堆峰值 A/B 5,304 B、C 4,536 B；最大 I/O A 1,024 B、B/C 696 B。[路线、细表及工具链审计](m3-abc-comparison.md)。 |
| `node tools/m3-run-host.mjs --prepare-sdk "$candidate" 1 "$app_dir"`；`clang -std=c11 -Wall -Wextra -Werror -fsyntax-only -I"$NOTE_SDK_ROOT/tools/note_app_sdk/cpp" -I"$NOTE_SDK_ROOT/tools/note_app_sdk" "$app_dir"/src/*.c` | 候选依次为 A/B/C，创建仓外工程，用 SDK 0.5.1 官方头文件核对回调签名，不写入 SDK 目录。 | 三项目均通过主机语法检查；未链接。 |
| `node tools/m2-water-replay.mjs` | 既有声明、ES5 沙箱和旧机 WASM 回放不变。 | `M2 PASS: 8/8 scenarios; unified reference runtime + ES5 sandbox + legacy NOTE4 WASM`。 |
| `node tools/scan-templates.mjs --check`；`npm run check` | 旧库清单和 TypeScript 检查通过。 | 网站模板 48，缺失与重复均为空；`tsc --noEmit` 退出码 0。 |

### 测出失败

- SDK `python3 -B tools/note_app_sdk/sdk.py doctor --language cpp`：`NOTE App SDK doctor 失败：请先激活 ESP-IDF 5.5.6`。
- SDK `python3 -B tools/note_app_sdk/sdk.py doctor --language cpp --target wasm`：`NOTE App SDK doctor 失败：请激活 Emscripten SDK，或通过 --emsdk 指定其安装目录`。
- 主机负例按预期拒绝损坏的声明载荷和状态文件；模拟写失败不改变状态。

### 未真跑过

- 实机待验：两代兼容、48 款作品、安装更新回退、断电持久化、墨水刷新与触控、录音质量、弱网重传、内存峰值、功耗和长时稳定性。
- 未实编或验证新机 .zxa，未运行新机浏览器 Wasm。主机 C 只验证逻辑及主机资源指标；SDK 回调只核对了 C 签名和语法，文件服务、中文字体、显示及实机安装均未验。

### 外部卡住

- 两条新机交叉编译工具链未激活：ESP-IDF 5.5.6（含 Xtensa、IDF Python 与 pyelftools）及 Emscripten 4.0.15。外部 SDK 已含 ELF Loader 2.1.0 脚本，Node 版本满足；官方 LVGL 样例另缺 LVGL 9.6.0。各候选的解锁步骤和准确命令见[工具链审计](m3-abc-comparison.md)，不阻塞 M4 的离线服务测试。

### 下一步：M4

实现服务端串行录音上传，按 64 ms 分片和请求总体 4,096 B 的约束重组与去重，覆盖超时、重传、乱序和丢片。用可替换 ASR 契约与离线测试；私密链接和二维码共用导入校验，真实服务与录音效果另验。
