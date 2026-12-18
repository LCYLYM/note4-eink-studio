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

## M3：三个新机候选的主机对照与目标构建

- 基线：`d20f323`（M2）。主机 Apple clang 21.0.0（arm64）、Node.js v24.21.0。目标 C/C++ SDK 0.5.1 / `note-app-4`，ESP-IDF 5.5.6、ELF Loader 2.1.0、Emscripten 4.0.15；SDK 的 LVGL 样例另需 9.6.0。

### 已实跑看到

| 命令 | 预期 | 实测与证据 |
| --- | --- | --- |
| `node tools/m3-run-host.mjs` | `clang -std=c11 -Wall -Wextra -Werror -Os` 构建 A/B/C；按 M2 固定事件逐步对照状态和显示。 | 三条路线均 8/8、每条 18 个检查点，100% 一致。应用堆峰值 A/B 5,304 B、C 4,536 B；最大 I/O A 1,024 B、B/C 696 B。[路线、细表及工具链审计](m3-abc-comparison.md)。 |
| `node tools/m3-run-host.mjs --prepare-sdk "$candidate" 1 "$app_dir"`；`clang -std=c11 -Wall -Wextra -Werror -fsyntax-only -I"$NOTE_SDK_ROOT/tools/note_app_sdk/cpp" -I"$NOTE_SDK_ROOT/tools/note_app_sdk" "$app_dir"/src/*.c` | 候选依次为 A/B/C，创建仓外工程，用 SDK 0.5.1 官方头文件核对回调签名，不写入 SDK 目录。 | 三项目均通过主机语法检查；未链接。 |
| `python3 -B "$sdk" doctor --language c`；`python3 -B "$sdk" build "$app_dir" --target both`；SDK `pack` 与 `node "${sdk%/*}/verify.mjs" "$app_dir/build/note_app.zxa"` | ESP-IDF 5.5.6、Emscripten 4.0.15 激活后，构建、打包及校验 A/B/C 的 v1/v2。 | SDK 0.5.1 成功生成六个 Xtensa ELF + 浏览器 Wasm 双载荷包；六次校验退出码均为 0。v1 整包分别为 35,928、35,723、34,491 B。[完整命令、版本、包和载荷大小、SHA-256 与校验输出](m3-abc-comparison.md)。 |
| `node tools/m3-replay-wasm.mjs "$NOTE_SDK_ROOT" "$M3_OUT" "$CHROME_BIN"` | Chrome 用 SDK 校验器加载真实 .zxa，重放 M2 的 8 个场景。 | 三条路线各 18 个状态/像素检查点；核对持久记录、写入次数、进度、焦点及逐步帧摘要。升级和回退使用真实 v2/v1 Wasm，保留数据。 |
| `node tools/m2-water-replay.mjs` | 既有声明、ES5 沙箱和旧机 WASM 回放不变。 | `M2 PASS: 8/8 scenarios; unified reference runtime + ES5 sandbox + legacy NOTE4 WASM`。 |
| `node tools/scan-templates.mjs --check`；`npm run check` | 旧库清单和 TypeScript 检查通过。 | 网站模板 48，缺失与重复均为空；`tsc --noEmit` 退出码 0。 |

### 测出失败

- 原先 SDK `doctor` 因 ESP-IDF 5.5.6 与 Emscripten 4.0.15 未激活而失败；仓外安装后对实际 C 工程的双目标诊断通过。
- 主机负例按预期拒绝损坏的声明载荷和状态文件；模拟写失败不改变状态。

### 未真跑过

- 实机待验：两代兼容、48 款作品、安装更新回退、断电持久化、墨水刷新与触控、录音质量、弱网重传、内存峰值、功耗和长时稳定性。
- 目标交叉构建和 SDK 校验不等于运行原生 ELF。Chrome 只验证 Wasm 与模拟的文件、时钟和像素输出；真实文件服务、中文字体、墨水刷新和实机安装均未验。

### 外部卡住

- 工具链已解锁。官方 LVGL 样例未跑（另需 LVGL 9.6.0，不是 A/B/C 的依赖）；实机验证仍需设备。

### 下一步：M4

实现服务端串行录音上传，按 64 ms 分片和请求总体 4,096 B 的约束重组与去重，覆盖超时、重传、乱序和丢片。用可替换 ASR 契约与离线测试；私密链接和二维码共用导入校验，真实服务与录音效果另验。

## M4：录音上传网关与私密导入

- 基线：`9b7f26e`（M3）；离线环境 Node.js `v24.21.0`。新增端点仅在 `/api/note-next/`，不改旧 NOTE4 固件协议。
- [录音网关](../server/src/note-next-voice.ts)：设备认证后以 `POST /api/note-next/voice/chunk` 串行上传。`X-Recording-Id`、`X-Request-Id`、`X-Seq`（从 0 起）放在请求头；最后一片带 `X-Eof: 1` 和 `X-Total-Chunks`。`application/octet-stream` 请求体为 16 kHz、16-bit LE 单声道 PCM，每片 64 ms / 2,048 B，末片可更短但必须为偶数字节。每段最多 250 片；同设备只允许一个前台流。末片到达后 ACK 带 `missing` 以便补齐；凑齐才打包 WAV 并交给 ASR。
- 4,096 B 限额按 Worker 可见的完整 URL、HTTP 请求行及头部（含换行）、实际流式读取正文合计；为缺失的 Host / Content-Length 预留额度。Worker 无法观察代理归一化前的头或底层帧，发送端仍须约束其实际 HTTP 请求。`POST /api/note-next/voice/cancel` 使用相同设备凭据和录音 ID，请求体为空。
- 上传空闲 60 秒、ASR 最多 20 秒；完成、取消或过期清理内存 PCM。相同录音及请求 ID 重传返回同一 ACK；终态 ACK 在进程内保留 60 秒，不持久化录音或文字。SQLite 只记 ASR 尝试的设备 ID、录音 ID 和 120 秒过期时间，避免进程重启后同录音再次提交；进程重启不会恢复尚未完成的 PCM 或文字。客户端不得复用录音 ID。
- [私密链接和 QR 导入](../server/src/note-next-share.ts)：同源 `POST /api/note-next/shares/create` 接收 `{kind:"declarative",definition,ttlSeconds}`，须持有者认证。返回 `link` 与完全相同的 `qrPayload`；客户端把此文本编码成二维码，粘贴或扫码均调用同一个 `POST /api/note-next/shares/import`（`{link}`）。`POST /api/note-next/shares/revoke` 只允许持有者。随机凭证放 URL 片段，不进入 HTTP URL，SQLite 只存凭证哈希。只接收配置来源且通过 M2 验证的最多 16 KiB 声明；能力限显示、按键、触控、应用本地 KV 和时钟，拒绝联网、麦克风、私有文件及原生载荷。不生成公开目录；本阶段不提供二维码图像或浏览器导入页面。

**V3.0 扩展**：创建另返回可直接打开的 `studioLink` 与 `N4-XXXX-XXXX-XXXX-XXXX` 分享码。旧 `link` 和 `qrPayload` 继续可用。新链接和 `{code}` 由同一个导入端点解析，沿用同一条记录的有效期和撤销；分享码也只存哈希。创作台优先接受粘贴；已授权的剪贴板才会在打开/切回页面时提示，不弹授权请求。扫码、图片与粘贴图片是导入窗口的备选，二维码在浏览器本地处理。导入创建独立本地副本，不携带源作品的状态或历史，也不覆盖原作品。

**SDK/API 边界**：[NOTE4 ABI3 清单](../web/note4-sdk.json) 同时为模拟器运行时检查、Finish Gate 使用的 WASM 以及 Agent 指南提供 API 签名。增加设备目标时应新增目标清单与运行时检查，不在 ABI3 中声明未经验证的新机 API。浏览器 [HTTP 适配器](../web/api-adapter.js) 沿用设备网络回调，统一超时、体积限制和错误分类；仅匿名 GET 遇到临时上游错误重试一次，不转发带自定义头的重定向，不新增凭证存储。设备端联网逻辑不变。

### 已实跑看到

| 命令 | 预期 | 实测与证据 |
| --- | --- | --- |
| `node tools/m4-gateway-share-test.mjs` | 同一 Worker 路由离线测试串行、预算、重传、乱序、丢片、清理、WAV 合约及私密导入策略。 | `M4 PASS: NOTE next Worker routes, offline ASR adapter/mock and private import policy; no live ASR.` [断言与输入](../tools/m4-gateway-share-test.mjs)；使用内存 SQLite、固定时钟、虚构凭据及模拟传输。 |
| `npm run check` | TypeScript 检查通过。 | `tsc --noEmit` 退出码 0。 |
| `node tools/m3-run-host.mjs` | 三条主机路线通过 M3。 | `M3 PASS: 8/8 scenarios, 18 state/display checkpoints per variant; Host C only.` |
| `node tools/m2-water-replay.mjs` | 统一声明 / 旧机 ES5 和 WASM 回放不变。 | `M2 PASS: 8/8 scenarios; unified reference runtime + ES5 sandbox + legacy NOTE4 WASM`。 |
| `node tools/scan-templates.mjs --check` | 旧库清单符合源码。 | 网站模板 48，README 一致，缺失与重复均为空。 |

### 测出失败

- 预期负例：4,097 B 和违规长度返回 413；并发 POST 返回 409；丢片报告缺失序号，过期或取消的录音不触发 ASR。越权来源、过期/撤销链接、组件/能力越权、原生、超长、篡改及畸形声明均被拒绝。
- 首次类型检查发现 Workers 类型要求显式 `ignoreBOM`，且空定时器不能传给 `clearTimeout`；已修正并复跑。

### 未真跑过

- 实机待验：两代兼容、48 款作品、安装更新回退、断电持久化、墨水刷新与触控、录音质量、弱网重传、内存峰值、功耗和长时稳定性。
- 尚未取得真实 ASR 转写，未部署 Worker，未用摄像头扫描实体二维码。离线仅验证 multipart WAV 合约和扫码文本与粘贴链接走同一校验。

### 外部卡住

- **在线冒烟未通过。** 对 `kfccrazythursday.com`、模型 `deepseek-flash`，网关串行接收四个 64 ms 合成 PCM 分片并提交完整 WAV；现有 `/v1/tools/asr` 合约和兼容性探测 `/v1/audio/transcriptions` 各发起一次上游请求，均为 HTTP 404；网关均返回 502，无转写。不能据此判断令牌授权或模型是否支持语音；需可用、明确支持音频转写的端点。未改生产适配器。
- 真实 ASR 需在可信服务端配置 `NOTE_NEXT_ASR_ENDPOINT`（HTTPS DeepSeek ASR 接口）及 `NOTE_NEXT_ASR_TOKEN`（部署密钥）；未配置时上传返回 503。生产私密导入需要固定的 HTTPS `NOTE_NEXT_SHARE_ORIGIN`，仅允许该来源；本地开发允许本机来源。

### 下一步：M5

只留「说」「写」两个许愿入口；用确定性本地 Agent 状态机管理草稿、组件选择及隔离前后预览，确认才写入、取消不改原作、保存可撤销，并覆盖离线手动流程及异常恢复。

## M5：本地许愿、手动编辑和隔离预览

- 基线：`56cf436`（M4）；Node.js `v24.21.0`、Chrome `154.0.8037.93`。独立入口 [`/wish.html`](../web/wish.html) 只显示「说」「写」及对应 SVG，不改 Studio 首页或旧设备端点。
- [本地状态机](../shared/unified-app/local-agent.mjs) 以 M2 喝水作品为起点：「写」或成功转写生成标题草稿，手动可选择与上下移动组件、添加/移除可选说明、调整默认目标和按键动作。结构化提案必须通过 M2 验证且与当前数据结构兼容，不执行远程模型或任意代码。
- 预览用打开时的时钟和独立临时 KV。改前/改后保持同一天、同杯数，切换后仍保留试按产生的临时计数；返回编辑后重新打开预览会丢弃试按。只在确认时原子保存声明和撤销副本，保留原作正式数据。取消不写，保存完成页可以撤销当次保存。
- 页面加载后，手动流程无需网络。浏览器 `localStorage` 是此独立页面的正式作品存储，不同步到服务器或设备。「说」仅在用户选择后请求浏览器语音识别，无法识别时可重试或改用「写」；手动路径不访问 ASR。[浏览器模块](../web/wish-agent.js) 由 `node tools/m5-local-agent-test.mjs --write-browser` 生成，测试核对与源码逐字节一致。

### 已实跑看到

| 命令 | 预期 | 实测与证据 |
| --- | --- | --- |
| `node tools/m5-local-agent-test.mjs` | 覆盖状态切换、草稿修改、预览与正式 KV 隔离、确认/取消/撤销、异常恢复、浏览器模块同步。 | `M5 PASS: deterministic local agent and browser module; manual flow offline.` [断言](../tools/m5-local-agent-test.mjs)记录手动流程 0 次网络调用。 |
| `node "$HOME/note4-m5-browser-smoke.mjs"`（仓外一次性 Chrome CDP 检查） | 仅显示两个 SVG 入口；页面加载后断网，继续语音失败转写、重排、预览和保存。 | `Chrome PASS: two SVG wish entries; offline voice fallback, edit/reorder, same-count comparison, isolated trial, save and undo; 0 requests after page load.` 截图位于 `$HOME/note4-m5-wish-blank.png` 与 `$HOME/note4-m5-wish-preview.png`。 |
| `node tools/m4-gateway-share-test.mjs` | 网关和私密导入行为保持。 | `M4 PASS: NOTE next Worker routes, offline ASR adapter/mock and private import policy; no live ASR.` |
| `node tools/m3-run-host.mjs` | 三路线状态和显示一致。 | `M3 PASS: 8/8 scenarios, 18 state/display checkpoints per variant; Host C only.` |
| `node tools/m2-water-replay.mjs` | 声明、ES5 沙箱和旧机 WASM 仍通过。 | `M2 PASS: 8/8 scenarios; unified reference runtime + ES5 sandbox + legacy NOTE4 WASM`。 |
| `node tools/scan-templates.mjs --check` | 48 款作品清单不变。 | 网站原始 48、去重 48，缺失/重复为空，与 README 一致。 |
| `npm run check` | TypeScript 检查通过。 | `tsc --noEmit` 退出码 0。 |

### 测出失败

- 首轮本地测试发现预览 KV 适配器把保存回调的应用 ID 当作值，已有记录无法打开预览；按 M2 的 `save(appId, value)` 签名修正并复跑。
- 预期负例：无效提案、超范围参数、坏的持久数据均被拒绝；模拟读取、保存、撤销失败和并发更改不覆盖正式记录。语音失败可重试或改用「写」，过时回调不改变草稿。

### 未真跑过

- 实机待验：两代兼容、48 款作品、安装更新回退、断电持久化、墨水刷新与触控、录音质量、弱网重传、内存峰值、功耗和长时稳定性。
- 未用真实麦克风验证成功转写；未用摄像头扫码。独立网页没有离线安装缓存，断网验证从已打开的页面开始。未部署 Worker；新机 .zxa / Wasm 已单独用 M3 喝水记录器验证，未完成 M5 设备集成。

### 外部卡住

- [M3 目标包和浏览器 Wasm](m3-abc-comparison.md) 已验证，仍需真实设备及能成功转写的上游 ASR。M5 手动流程不依赖这些前置条件。

### M1–M5 总结与下一步

| 阶段 | 已验证 | 尚未验证 |
| --- | --- | --- |
| M1 | 48 款作品清点、去重及旧机 WASM 回归。 | 48 款逐一实机验收。 |
| M2 | 统一声明、旧机 ES5 生成、8 场景固定时钟回放。 | 新机执行和双代安装回归。 |
| M3 | A/B/C 主机 C、六个双载荷 .zxa 校验、新机 Chrome Wasm 8 场景。 | 原生 ELF 执行和实机验收。 |
| M4 | Worker 路由离线录音合并、重传、清理及私密导入策略；在线冒烟已发起但上游返回 404。 | 成功转写、弱网、实物扫码和部署。 |
| M5 | 本地 Agent、隔离预览、确认/取消/撤销；已打开页面断网后可全手动完成。 | 成功的真实语音识别及设备集成。 |

下一步在设备上运行 M3 包，接通可用的语音转写服务，把录音、导入与本地编辑串入两代设备验收。不把主机或浏览器结果当作真机通过。

## V2.2-M4：虚拟项目、上下文锚点与绿灯版本

### 已实跑看到

- `node tools/v22-m4-agent-core-test.mjs`：覆盖旧单文件字节不变、最多 12 文件 / 128 KiB（`project.md` 4 KiB）、确定性 ES5 拼装、真实 NOTE4 WASM 运行及错误行号、按行读取和唯一文本替换、压缩/换轮保锚、计划与版本迁移。用固定模型回包驱动真实 Agent，校验通过后打点，故障时保留草稿并经历史恢复接口回到绿灯内容。设备的保留规则仅验证了最近三个绿灯节点的筛选函数。
- `npm run check`：Worker TypeScript 类型检查；`node tools/m5-local-agent-test.mjs`：既有本地 Agent 与离线流程回归。

### 测出失败

- 预期负例：非 ES5、无入口、超限文件、定位不唯一或过期版本被拒绝。故意引入未定义函数时，WASM 错误定位到 `ui.js` 原始行；连续两次同错提示缩小修改或换策略，持续重复暂停，不推进绿灯指针。

### 未真跑过

- 当前计划步骤使用既有 WASM Finish Gate；指定交互剧本、自动旧剧本回归及新机触控是 V2.2-M5/M6 的工作，不把当前绿灯当作多步 Playtest。网页历史提供恢复入口，未做人工视觉检查；设备尚未接入本地版本副本或离线切换。
- 本阶段不重新验证 ASR，沿用已有语音路径。本节 Agent 测试使用固定模型回包，不使用真实模型、录音或凭据。

### 外部卡住

- 无外部依赖阻塞 M4。虚拟项目允许 128 KiB 源文件与元数据，旧机生成后的可执行源码仍须遵守已有 64 KiB 包内源码上限。下一步接入 V2.2-M5 的确定性交互 Playtest 门禁。

## V2.2-M5：多步交互 Playtest 与自动回归锁

### 已实跑看到

- `node tools/v22-m5-playtest-gate-test.mjs`：用本地 Worker 跑真实 NOTE4 WASM，依次验证按键、触摸、固定时钟及离线网络桩；逐步检查状态、像素变化、ASCII 帧、测得回调耗时、预估设备耗时、WASM 内存／JS 堆容量和存储字节。绿灯验证自动重放标记的用例。
- `node tools/v22-m4-agent-core-test.mjs`、`npm run check`：回归 M4 虚拟项目／旧单文件 Agent 及 TypeScript。

### 测出失败

- 预期负例：重绘相同画面、空白画面、无限循环、越界绘制、旧计分行为改坏、锁定用例被删除或放宽。门禁不推进绿灯指针；失败修订保留为草稿。通过原有恢复入口可回到最近通过的版本。

### 未真跑过

- 触摸、`back` 和 `long_ok` 在 WASM 验证宿主中模拟，不代表旧机固件或新机驱动支持同一输入映射。750 ms 是回调预算的设备估计，不是实机测量。回传的 JS 堆数据是固定容量，不是分配峰值。没有访问真实网络或重新验证 ASR。

### 外部卡住

- 本阶段无外部阻塞；本地 WASM 使用 Emscripten 4.0.15 构建。下一步是 V2.2-M6 可玩的墨水屏小游戏。

### 剧本约定

- 虚拟文件 `tests/playtest.json` 格式：`{"cases":[{"id":"score","regression":true,"steps":[{"type":"key","key":"ok","expect":{"state":{"score":1}}}]}]}`。最多 8 个用例／总 64 步／16 KiB，每个用例 1–32 步。只自动重跑 `regression:true`；已经进绿灯版本的回归用例可追加但不能原地重写、取消标记或删除。
- `run_playtest` 可独立跑当前修订的临时步骤，不保存状态。每条剧本从空存储及固定日期重新启动。默认按键、触摸和 tick 应产生不同的非空画面；有意静默的步骤用 `expect.changed:false`。可用 `sketch:true` 为任意步骤保留 ASCII 帧。
- 触摸回调为 `on_touch(kind,x,y,endX,endY)`，tap 起止坐标相同；每个 tick 先推进指定的毫秒数再调用一次 `on_tick()`。`net_mock` 提供后续步骤使用的网络状态，不发出请求；在线响应通过请求键提供，离线回调状态码为 0。可选的 `on_playtest_state()` 返回不超过 1024 字节的 JSON 字符串，应只读；`expect.state` 比较指定顶层标量字段。

## V2.2-M6：ES5 游戏微运行时与三关推箱子

### 已实跑看到

- `node tools/v22-m6-sokoban-benchmark-test.mjs`：打包 `examples/sokoban-v22/`；独立搜索验证三关最少步数为 2、3、7。真实 NOTE4 WASM Worker 通过两份锁定剧本：三键独立通关，以及三键+触摸混合通关（含撤销、重开、结算、保存与继续）。逐步核对非空画面、耗时与越界；另用真实 WASM 像素比较验证局部重画范围，并把存档交给新应用实例验证冷启恢复。
- `node tools/v22-m5-playtest-gate-test.mjs`、`npm run check`：回归 Playtest 门禁与 TypeScript。

### 测出失败

- 预期负例：墙格不可进入、不提交画面；无效脏矩形、时长和存档槽被拒绝；损坏存档恢复为空进度；试玩存档不会修改正式槽。

### 未真跑过

- 旧机三键及新机 tap/drag 在 WASM 中回放，未在硬件或浏览器视觉验收。支持脏矩形的宿主收到合并后的最小包围矩形；现有 NOTE4 宿主不暴露区域提交，保留 `ui.present()` 兼容回退，未验证屏幕驱动的实际局部刷新、耗时或残影。
- 存档在 WASM 冷启测试中重新载入，未验证实机断电或 Flash 写入。不重新验证 ASR。

### 外部卡住

- 无软件侧阻塞。后续用实际设备验证触控映射、显示刷新与本地存档。

## V2.2-M7：端侧离线微调闭环

### 已实跑看到

- `node tools/v22-m7-offline-tweak-test.mjs`：真实状态机和网页模块使用本地存储测试替身，覆盖重新打开后保留最近三个本机绿灯版本、一键切换、历史版和草稿隔离试玩、建议胶囊与 Tab 补全、手调默认目标和确认保存；测试操作发出 0 个网络请求。绿灯指针指向当前启用版本；切换不改写杯数、日期或历史记录。
- 页面首次打开仍只有「说」「写」。进入「写」后可比对本机版本；有未保存草稿时仍可对比，直接切换需先保存或取消。离线建议是本机能执行的调整（例如目标增减、说明增减），不调用模型或解释任意云端建议。
- 仓库回归：`node tools/v22-m6-sokoban-benchmark-test.mjs`、`node tools/v22-m5-playtest-gate-test.mjs`、`node tools/v22-m4-agent-core-test.mjs`、`node tools/m5-local-agent-test.mjs`、`node tools/m4-gateway-share-test.mjs`、`node tools/m3-run-host.mjs`、`node tools/m2-water-replay.mjs`、`node tools/scan-templates.mjs --check`、`npm run check`。

### 测出失败

- 预期负例：被裁剪版本、损坏的修订记录、过长或过多的建议、超范围参数、并发冲突和本地写入失败均未修改正式数据；历史版试玩不能保存。取消丢弃试玩状态，保存后撤销仍遵守三版上限。

### 未真跑过

- 本机网页存储不等同于固件 Flash。未验证首次完全断网打开、真机界面、浏览器视觉、真机断电保持或跨设备同步。本地主线验证的是统一声明喝水示例，不执行任意云端生成的游戏代码或建议，也不重新验证 ASR。

### 外部卡住

- 离线软件路径无外部阻塞。要完成物理设备交付，仍需接入并验证设备上的输入、显示和持久化。

### V2.2 总结

| 里程碑 | 已验证的软件闭环 |
| --- | --- |
| M4 | 虚拟工程、ES5 拼装及行号映射、项目锚点、计划和绿灯回退 |
| M5 | NOTE4 WASM 交互剧本及自动回归锁，失败不会推进绿灯指针 |
| M6 | 三关推箱子，两套通关剧本，像素范围与冷启存档 |
| M7 | 本机三版绿灯历史、隔离试玩、建议与手调，加载后编辑流程零网络 |

## V2.2 Round 2：创作台接入

### 已实跑看到

- `node tools/v22-r2-studio-ui-test.mjs`：以任务与修订接口的固定回包驱动实际创作台渲染和事件处理。最多六步的计划显示已验证进度；展开可查看逐步状态和验证条件。源码面板按文件显示 UTF-8 字节数，文件与生成源码均只读；旧单文件作品仍可编辑。
- 当前草稿偏离绿灯且没有运行中的任务时，可从对话区或历史页一键恢复；请求携带当前修订号。当前绿灯版本最多显示三条后续建议；点胶囊按正常对话路径发送，Tab 只补全不发送。

### 测出失败

- 预期负例：无有效计划时不显示进度；无匹配建议、组合输入或反向 Tab 不劫持焦点；其他作品和过期建议不发送；任务运行中不能恢复。

### 未真跑过

- 未在浏览器做视觉检查，未调用在线模型或远程恢复接口。本轮不涉及固件与 ASR。

### 外部卡住

- 本轮无软件侧外部阻塞。

## V2.3：墨水屏回放预算与三层迷你地牢

### 已实跑看到

- Playtest 对比实际 400×300 灰阶帧，报告变化像素比例和最小包围矩形。包围矩形超过屏幕的 45% 算全刷候选；无变化的提交单独提示；连续超过八次局刷候选提示残影风险，空闲不重置计数。评分是确定性的启发式指标，不参与绿灯判定。
- [迷你地牢](../examples/dungeon-v22/)复用 ES5 游戏运行时；纯三键和三键加触摸两条锁定剧本各跑 28 步，覆盖三层通关、钥匙和门、战斗、药水、撤销／重开及得分。各记录 25 次局刷候选、3 次全刷候选、评分 70/100；两条都触发连续局刷提示。用实际 WASM 存档重启，最高分仍为 85。
- 创作台按当前修订运行具名用例，逐步查看帧差并在模拟器上标出坐标。Agent 回执携带预算与提示；未提供建议时用当前修订的证据生成建议，不覆盖模型已给出的建议。证据入口：`node tools/v23-eink-dungeon-test.mjs`。

### 测出失败

- 测试验证无用例时返回 404、过期修订返回 409；首次地牢布局被 Finish Gate 拒绝，重复绘制的文字改为静态底栏加局部光标及图形图标后通过。

### 未真跑过

- 残影、全刷／局刷次数、评分均由帧差估算，不是面板实测；本轮没有真机波形、功耗或触摸验收。创作台由 DOM 替身检查，未做浏览器视觉验收；标框是回放坐标，不表示当前模拟画面是该帧。

## V2.4：16 灰阶对比度、复杂示例与剧本录制

- **灰阶检查**：WASM 回放测量深色像素比例。深色灰阶 0–3 超过 65% 提示减少大面积深底；非空且中灰占比高、深色墨块不足时提示增强关键内容对比。首帧与后续画面都纳入提示；不扣分、不阻断绿灯。这些是帧缓冲启发式，不代表真机残影或功耗实测。
- **复杂示例**：从创作台模板区直接试玩《推箱子》或《迷你地牢》，创建独立虚拟作品。只读接口只提供这两项；源文件修改后运行 `node tools/generate-benchmark-catalog.mjs` 更新随服务打包的快照。
- **录制**：从空存档、固定时钟开始，录制期间暂停预览网络和定时刷新。支持按键、画布点按及拖动，并记录画面是否变化；上限沿用现有 Playtest 的 32 步。生成时服务端校验整份合并剧本，保留已有用例；可以复制，也可以显式追加保存，过期修订或无效旧剧本不能覆盖。录制不保存试玩数据。
- **验收**：`node tools/v24-recorder-benchmark-test.mjs` 用真实 WASM 验证对比度与保存后的剧本回放，同时覆盖目录白名单、异常路径、合并、旧修订和损坏剧本。录制 UI 使用 DOM 替身；未做浏览器视觉、在线模型或真机检查。

## V2.5：对比绿灯与《番茄专注》

- **对比绿灯**：源码和历史面板可查看当前虚拟文件相对最近绿灯快照的增删改、行数及简短预览；对大跨度修改使用有界的替换块估算，不阻塞创作台。
- **番茄专注**：示例目录增加三页生产力应用，验证 25／15／5 分钟预设、暂停／继续、任务添加与勾选、每日专注统计，而不依赖游戏运行时。旧引擎缺少 `ui.dirty` 时使用区域绘制再提交；日期按 UTC 分组。
- **已实跑**：真实 NOTE4 WASM 的 11 步混合输入锁定剧本通过 Finish Gate：7 次局刷候选、3 次全刷候选、1 步空闲，85/100。独立的 7 步锁定剧本仅使用上、下、确定，验证三个页面均可到达。重新启动 WASM 保留任务勾选及 5 分钟专注记录；次日仅重置统计。测试也覆盖三个目录条目和转义后的差异预览。未做视觉或真机验收。

## V2.6：工程文件与 Agent 自修复回归

- **工程导入和导出**：创作台可下载 `.note4proj.json`，从首页或源码区导入为新作品。格式为 `note4-virtual-project/v1`，按路径排序。导出仅包含标题与虚拟文件，不包含工作区的存档、账号、Relay 设置或设备绑定。拒绝错误格式、不安全路径和超限内容；导入失败不切换作品，也不清空录制。
- **已实跑**：三款基准工程往返后文件不变。离线模型替身驱动三轮 Agent，真实 NOTE4 WASM 先验证虚拟工程、再拦截破坏已有行为的草稿、最后验证定向修复。失败回放的状态错误和深色覆盖建议进入模型上下文，旧绿灯保持不变，修复后才推进绿灯。
- **验收边界**：Studio 下载和导入操作由 DOM 替身验证；未做真实浏览器视觉、在线模型或真机验收。

## V2.7：虚拟工程预检与串行回归

- **预检提示**：静态扫描按文件和行号提示常见 ES6+ 写法、缺少退出线索的无限循环，以及虚拟文件的文档和大小问题。提示只在 ES5 编译或 Playtest 失败时附加，不改变 NOTE4 WASM、Finish Gate 或绿灯判定。循环检查是文件级启发式，不证明循环一定会终止。
- **统一回归**：`npm run test:v2` 串行执行 V2.2–V2.7 的十项套件，避免并发争用设备时限；报告各套件耗时，任意一项失败则返回非零。
- **验收覆盖**：三个复杂应用基准无静态诊断；回归验证准确行号、跳过字符串／注释／正则字面量、UTF-8 阈值，以及真实 NOTE4 WASM 的失败回放提示和旧单文件错误兼容性。
