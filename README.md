<div align="center">

# NOTE4 E-Ink Studio · 墨水屏对话创作台

**说一句话，给桌面墨水屏铸造一枚常显小应用。**

面向 **ZECTRIX NOTE4（4.2" 400×300 E-Ink · ESP32-S3 · 三键 + 超声波挥手 + 驻极体麦 / 扬声器）** 的端云一体开源创作平台<br>
1:1 机身硬件与语音真机模拟 · 无头 `voice()` Agent 组件 · 6,917 全字库双字体排版 · 浏览器隔离自负盈亏直连 · 48 款内置模板

<p>
  <img src="https://img.shields.io/badge/Studio-v2.1-24231F?style=flat-square" alt="Studio v2.1">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-24231F?style=flat-square" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/Node.js-24%2B-265947?style=flat-square" alt="Node.js 24+">
  <img src="https://img.shields.io/badge/Display-400%C3%97300%2016--Gray%20E--Ink-5C574D?style=flat-square" alt="400x300 16-Gray E-Ink">
  <img src="https://img.shields.io/badge/Hardware-ESP32--S3-3D3B35?style=flat-square" alt="ESP32-S3">
  <img src="https://img.shields.io/badge/Templates-48%20Built--in-7A4F21?style=flat-square" alt="48 Built-in Templates">
</p>

<p>
  <a href="#效果展示">效果展示</a> ·
  <a href="#v21-核心架构与特性">核心特性</a> ·
  <a href="#无头语音与-agent-标准组件">无头语音组件</a> ·
  <a href="#系统架构与硬件交互链路">系统架构</a> ·
  <a href="#关键技术说明">关键技术</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="docs/quickstart.md">小白教程</a> ·
  <a href="docs/advanced-guide.md">高级教程</a> ·
  <a href="#电脑推送数据用法">电脑推送</a> ·
  <a href="#致谢与参考仓库">致谢</a>
</p>

</div>

---

## 效果展示

<p align="center">
  <a href="https://cdn.jsdelivr.net/gh/LCYLYM/note4-eink-studio@main/docs/video/note4-promo.mp4">
    <img src="docs/screenshots/note4-promo.gif" alt="NOTE4 端侧语音与对话创作实机演示动图" width="100%">
  </a>
  <br>
  <sub><b>62 秒完整实机与工作台演示</b> · 点击动图在线播放 1080p 有声正片（<a href="https://raw.githubusercontent.com/LCYLYM/note4-eink-studio/main/docs/video/note4-promo.mp4">GitHub Raw 直链</a> ｜ <a href="docs/video/note4-promo.mp4">仓库文件</a>）</sub>
</p>

<p align="center">
  <img src="docs/screenshots/workspace-voice.png" alt="NOTE4 v2.1 语音与视觉工作台" width="100%">
  <br>
  <sub><b>v2.1 对话创作与 1:1 真机模拟工作台</b> · 左侧支持咨询秒答与增量改码双模分流，右侧完整复刻物理三键长按说话、双击长录、字体切换与五档刷新波形</sub>
</p>

<p align="center">
  <img src="docs/screenshots/eink-craft-showcase.png" alt="400x300 端侧真实渲染画质实拍拼图" width="100%">
  <br>
  <sub><b>端侧同构 WASM 400×300 像素实拍</b> · 左上：16 灰液态玻璃天气画报 ｜ 右上：AI 独立生成的「星轨声场」 ｜ 左下：无头语音组件驱动的「饮水咖啡因管家」 ｜ 右下：6,917 全字库粗宋排版的「读书摘录本」</sub>
</p>

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/home-hero.png" alt="NOTE4 创作台首页与实时模拟器" width="100%">
      <br>
      <sub><b>即开即玩双栏首页</b> · 一句话从零生成或基于现有模板改装</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/push-doc-modal.png" alt="一键获取 AI 推送接入文档" width="100%">
      <br>
      <sub><b>免穿透电脑数据推送</b> · 一键复制 Markdown 接口文档交由本地 AI 编写同步脚本</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <img src="docs/screenshots/template-gallery.png" alt="内置墨水屏应用模板库" width="100%">
      <br>
      <sub><b>48 款内置开箱即用应用</b> · 覆盖端侧语音看板、16 灰液态玻璃视觉、电脑同步盯盘、效率专注、实时行情与桌面奇物，仓库提供全量模板零越界回归脚本</sub>
    </td>
  </tr>
</table>

---

## v2.1 核心架构与特性

| 核心模块 | 技术细节与工程边界 |
| :--- | :--- |
| **端侧语音 + Agent 微内核** | ESP32-S3 固件内置双槽 PSRAM 环形录音缓冲（16kHz PCM WAV 边录边传、断网落盘重传、静音谷底智能切分）、24kHz 自适应预缓冲流式人声播报、动态 80MHz–240MHz DFS 调频，以及独立 DMA 静态帧缓冲防并发刷新故障 |
| **无头 `voice()` 标准组件** | 彻底解耦 UI 视觉与语音状态机：任意画风的应用只需声明 `role / state / tools`，一键接入「按住确认键短录或插话打断、双击免提长录、单击与上下键及挥手原交互零冲突保留」，内置单轮最多 4 次工具调用熔断保护 |
| **1:1 机身硬件模拟器** | 网页端运行与固件同源的 `note4_vm.wasm`；右侧黑框机身完整还原「单击确认 / 按住拉起真实麦克风说话 / 双击免提长录 / 播报中途按住打断」、5 柱实时音量波形与呼吸状态灯 |
| **6,917 全字库与字体自选** | 启动时一次性解压到 PSRAM、运行时零动态分配的抗锯齿字库包：`sans`（20px 现代黑体）与 `serif`（24px 书卷粗宋）各收录 6,917 个字符（GB2312 一二级全部 6,763 汉字 + 常用口语字/标点/ASCII），配合 36px/48px 等宽大数字与 16px 像素字；支持玩家在应用设置中一键切换全局字体 |
| **零服务器落盘 · 自负盈亏直连** | 个人 DeepSeek 授权令牌或 API Key **严格仅保存在用户本机浏览器 `localStorage` 与自有硬件 NVS 分区**，服务端数据库零落盘；登录后自动接管创作台 AI 与语音通道（默认 `deepseek-flash`，支持官方模型下拉切换），具备无轮询低频官网退出同步清态机制 |
| **Finish Gate 真机门禁与问答分流** | 每次代码变更均经服务端 WASM 引擎自动核验 ES5 语法、单帧回调预算、按键响应、断网容错、图层遮挡与 `400×300` 零像素越界；纯咨询问题（如询问平台玩法）自动分流，零工具调用直答不误改代码 |
| **极简电脑推送通道（Relay）** | 无需公网 IP 或内网穿透；按源码首行 `// RELAY_JSON: {...}` 自动签发带独立令牌的推送入口与 Markdown 接入文档，同时支持墨水屏按键或挥手动作回传 `/outbox` |

---

## 无头语音与 Agent 标准组件

平台将端侧录音、流式转写、工具调用循环与人声播报封装为无头标准组件 `voice({ role, state, tools })`。AI 生成应用或开发者手写 ES5 脚本时无需绑定任何固定界面模板，十余行代码即可为任意自定义画面赋予自然语音操控：

```javascript
// load/save 是内置模板 KIT 中常见的两个小帮手；手写空白应用时可直接使用 store.get/store.set。
function load(k, d) { var v = store.get(k); if (v === null) return d; try { return JSON.parse(v); } catch (e) { return d; } }
function save(k, v) { store.set(k, JSON.stringify(v)); }

var S = load('drink', { ml: 0, goal: 2000, step: 250 });

var V = voice({
  role: '干练贴心的桌面饮水管家',
  state: function () { return S; },
  tools: [
    {
      name: 'log_water',
      desc: '记录喝水量（毫升）',
      params: { type: 'object', properties: { ml: { type: 'number' } }, required: ['ml'] },
      run: function (a) {
        S.ml += Math.max(50, Math.min(2000, Number(a.ml) || 250));
        save('drink', S);
        return { total_ml: S.ml, remain_ml: Math.max(0, S.goal - S.ml) };
      }
    }
  ]
});

function draw() {
  ui.clear(15);
  ui.font('sans');
  ui.text(16, 12, '饮水管家', 1, 0);
  ui.text(340, 12, V.badge(), 1, 5);        // 右上角短状态：就绪 / 录音中 / 思考中 / 播报中
  ui.font('display_lg');
  ui.text(16, 56, String(S.ml), 1, 0);      // 48px 等宽大数字表盘
  ui.font('sans');
  V.bar(16, 268, 368, '按住确认键说喝了多少水'); // 底部单行反馈，超长回复自动平滑滚屏
  ui.present();
}
```

---

## 系统架构与硬件交互链路

```mermaid
flowchart LR
  subgraph Browser["用户浏览器 (纯本地凭证隔离)"]
    UI["Web 创作台 + 1:1 机身模拟器"]
    LS[("localStorage 个人凭证")]
    WASM["note4_vm.wasm (400x300 同构引擎)"]
    UI <--> WASM
    UI <--> LS
  end

  subgraph Edge["Node.js + SQLite 服务端 (零用户密钥落盘)"]
    Agent["受约束 AI Harness (问答/改码分流)"]
    Gate["ND4A 编译器 + Finish Gate 零越界门禁"]
    Relay["Relay 推送信箱 (/api/relay/:token)"]
    Agent --> Gate
  end

  subgraph Cloud["上游模型与语音网关"]
    DS["OpenAI 兼容接口 / DeepSeek ASR·LLM·TTS"]
  end

  subgraph HW["ZECTRIX NOTE4 硬件 (ESP32-S3)"]
    NVS[("NVS 独立凭证区")]
    Kernel["端侧语音微内核 + MicroQuickJS + 16 灰驱动"]
    NVS --> Kernel
  end

  UI -->|"当次请求头内存透传"| Agent
  Agent -->|"自负盈亏直连"| DS
  UI -->|"WebSerial USB 直写固件/应用/凭证"| HW
  Relay <-->|"Wi-Fi 同步 / 按键回传"| HW
  Kernel <-->|"端侧 TLS Keep-Alive 直连"| DS
```

### 机身按键与手势无冲突契约

- **上下键（`up` / `down`）**：始终 100% 交由当前应用处理（翻页、选档、切视图）。
- **超声波隔空挥手（`wave`）**：始终 100% 交由当前应用处理（快捷打卡、切声景、盖章回传）。
- **中间确认键（`ok`）**：
  - **短按单击**：触发应用原有 `on_key('ok')`（若正处于免提长录中，则单击结束长录并提交）。
  - **按住不放**：打断正在播放的语音并启动按住短录（PTT），松手即识别执行。
  - **快速双击**：切入免提锁存长录（支持会议纪要或连续口述，最长 60 分钟分段流式上传）。
- **下键长按（800ms）**：全局硬件级安全停止（切断屏幕高压与功放并保持 USB 调试常通）。

---

## 关键技术说明

### 版本与验证事实

README 中的 **v2.1** 指当前工作台/平台功能代际；仓库内不同层有各自版本字段，不能混读：

| 层 | 当前仓库事实 | 说明 |
| :--- | :--- | :--- |
| Web/Server 平台 | MCP `serverInfo.version = 2.1.0` | 对话创作台、AI Harness、Relay 与 `.nd4a` 编译链路 |
| ESP32-S3 固件 | `PROJECT_VER = 2.0.0` | 端侧语音、MicroQuickJS、显示/按键/NFC/音频硬件抽象 |
| 根 `package.json` | `1.1.3` | 私有 workspace 元数据，不是对外产品 Release 号 |
| 验证状态 | host/WASM 已自动化，硬件分项验收需实机 | WASM 零越界/布局门禁不能替代屏幕光学、无线、热与断电测试 |

### `.nd4a` 应用容器与 ABI

`.nd4a` 是平台自有的最小应用容器：头部、JSON manifest、payload 三段式，设备端先完整校验再激活，避免半截包直接运行。

| 偏移 | 内容 |
| :--- | :--- |
| `0..3` | ASCII magic：`ND4A` |
| `4..7` | little-endian manifest JSON 字节长度 `m` |
| `8..11` | little-endian payload 字节长度 `p` |
| `12..12+m` | manifest（`abi/template/build_id/app_id/refresh/frames/...`） |
| `12+m..` | payload（固定模板页面、压缩文本/题库，或 JS 源码 + 可选帧资源） |

| ABI | 模板/类型 | payload 形态 |
| :--- | :--- | :--- |
| 1 | `runner` | manifest 中的游戏参数；payload 可为空 |
| 1 | `cards`（固件内 kind 为 `card`） | manifest 页表 + 4-bit 页面帧 payload |
| 2 | `reader`、`quiz` | `deflate4` 分页压缩文本/题目 |
| 3 | `js` | MicroQuickJS ES5 源码（≤64KiB）+ 可选 `ui.frame` 帧资源；设备校验单包上限约 4MiB |

### JS 应用运行时契约

| 项 | 真实限制/行为 |
| :--- | :--- |
| 语言与引擎 | MicroQuickJS 严格 ES5 子集；不是浏览器 DOM，也不是 Node.js API |
| 生命周期 | `on_start()` 首屏；`on_key('up'/'down'/'ok'/'wave')` 输入；`on_net(key,status,body)` 网络回调；`on_tick()` 定时刷新 |
| 内存与源码 | JS heap 512KiB；打包后源码最大 64KiB；按键/绘制回调按秒级硬预算中断 |
| 本地 KV | `store.get(key)` / `store.set(key,string)`；key 为 1–16 位 `a-z0-9_`，单值 ≤4096B，每应用总额 256KiB |
| 网络 | `net.request({key,url,method,headers,body,keep})`；key ≤16 位，url ≤1024B，headers ≤2048B，body ≤16KiB，回复异步进入 `on_net` |
| 绘图 | `ui.clear/rect/text/rrect/rbox/circle/line/grad/glass/present`；坐标必须落在 400×300 内，文字排版建议用 `ui.measure()` |
| 字体 | `sans` 20px、`serif` 24px、`display` 36px、`display_lg` 48px 与 16px 像素字；AA 字体请使用 `scale=1` |
| 帧资源 | `ui.frame()` 返回帧数，`ui.frame(i)` 将第 i 帧拷入画布；仍需 `ui.present()` 提交刷新 |

注意：`load()` / `save()` 不是系统全局 API，而是内置模板 KIT 中常见的两行 JSON helper。手写空白应用时可以直接使用 `store.get/store.set`，或像 README 示例一样自行定义这两个 helper。

### `ui.frame(i)` 帧资源流

固件不要求把整张动图放进 JS heap：`.nd4a` 尾部可附加最多 128 帧资源。未压缩帧按固定 `frame_bytes` 随机寻址；zlib 帧则在资源头部放置 offset table，设备每次只 `fseek` 并解压当前帧。

- `frame_bytes=30000`：解压后对应 2bpp/4 灰阶画布帧；
- `frame_bytes=60000`：解压后对应 4bpp/16 灰阶画布帧；
- 单个 zlib 压缩帧固件上限 32KiB；
- 内置 64 帧「墨迹显影」素材原始 1.83MiB，per-frame zlib 后约 280KiB。

这就是为什么墨水屏可以做相框、短篇动画和纸质海报，而不牺牲 JS 应用的 512KiB 运行内存。

### Finish Gate 与模拟边界

浏览器预览与服务端 `check_work` 都运行与固件同源的 `note4_vm.wasm`，因此能提前发现绝大多数真实问题：ES5 语法错误、首屏空白、按键无响应、回调超时、网络回调异常、400×300 像素越界、文字重叠/遮挡/对比度不足和贴边风险。

但它不是物理硬件验收：屏幕真实刷新波形、残影、射频/网络波动、NFC 场强、麦克风声学、功放温度、断电恢复与长期 flash 磨损仍必须在 NOTE4 实机上验证。README 中的“1:1 模拟”指输入契约、WASM 执行与画面像素尽量同构，不表示替代硬件测试。

### 两种部署形态

| 部署 | 入口 | 适用场景 |
| :--- | :--- | :--- |
| VPS / 本机 Node.js | `server/scripts/local.mjs` + SQLite 文件 | 完全自托管、USB WebSerial、内网/小 VPS、可查看宿主进程指标 |
| Cloudflare Workers | `server/wrangler.jsonc` + Durable Object SQLite + static assets | 托管边缘部署路径；生产使用前应先完成端到端部署验收 |

当前 VPS 启动入口会在启动时执行 esbuild 打包并同步 WASM/字体/esptool 静态资源；`--max-old-space-size=192` 是主进程 V8 heap 软上限，不是整个进程树的 RSS 上限。评估资源占用时应分别记录构建峰值、fresh boot 常驻、执行 `check_work` 后的常驻，而不是只看这一个参数。

---

## 快速开始

### 环境要求

- **Node.js 24+**（使用内置 `node:sqlite`，零外部数据库依赖）
- **Chrome / Edge 桌面浏览器**（如需使用 WebSerial USB 直写设备、配网或首次刷入固件）

### 1. 安装依赖并启动本地创作台

```bash
npm --prefix server ci
PORT=8788 npm --prefix server run studio
```

启动后打开浏览器访问 `http://127.0.0.1:8788`。

> 第一次使用请按 [小白教程：10 分钟做出第一个墨水屏应用](docs/quickstart.md) 操作；需要理解 ABI、部署、API 约束与排障时阅读 [高级教程](docs/advanced-guide.md)。

> 首次启动时，`server/scripts/local.mjs` 会自动打包服务端代码，并将 `wasm/note4_vm.wasm`、`firmware/main/js_font16.bin` 与 `firmware/main/js_fonts_aa.bin` 同步到 `web/vendor/`。

### 2. 绑定 AI 账号（支持零服务端配置的个人浏览器直连）

- **推荐方式（个人自负盈亏，服务端零配置）**：直接打开网页右上角 **「登录 DeepSeek」**，扫码或填入个人 `sk-...` API Key。凭证仅保存在当前浏览器本地，立即接管应用生成与右侧 1:1 语音模拟器；插上 USB 数据线即可一键将凭证直写进你自己的 NOTE4 硬件。
- **可选方式（服务端公共兜底通道）**：参考 [`.env.example`](.env.example) 配置 `MODEL_BASE_URL`、`MODEL_NAME` 与 `MODEL_API_KEY`，为未登录个人账号的访客提供公共生成通道。

### 3. 生产环境自托管

#### VPS / 本机 Node.js

```bash
cp .env.example .env
# 编辑 .env：设 NOTE4_LEGACY_DEV=false，按需填写 PUBLIC_ORIGIN、BOOTSTRAP_TOKEN 与模型参数
set -a; . ./.env; set +a   # local.mjs 不会自动读取 .env，必须导出到进程环境
npm --prefix server start
```

- `server` 的 npm 脚本已经传入 `node --max-old-space-size=192`；通常不需要再额外设置 `NODE_OPTIONS`。
- `HOST` 默认只监听 `127.0.0.1`，适合放在 Nginx/Caddy/Cloudflare Tunnel 后面；若直接绑定公网地址，必须配置 `BOOTSTRAP_TOKEN`。
- `PUBLIC_ORIGIN` 一旦填写就必须是 HTTPS URL；systemd 部署建议使用 `EnvironmentFile=/path/to/.env` 代替手动 source。
- 生产首次启动仍会现场构建并同步静态资源，启动峰值内存高于稳定常驻内存。

#### Cloudflare Workers（可选）

```bash
npm --prefix server run dev      # 本地 workerd 开发
npm --prefix server run deploy   # 部署 production 环境（需先完成 Cloudflare/Wrangler 登录）
```

---

## 电脑推送数据用法

开启数据推送通道后，在工作台点击 **「获取推送文档」** 即可一键复制包含当前应用精确 JSON 字段的说明文档，发给本地 AI 自动编写定时同步脚本，或直接通过 `curl` 推送：

```bash
# 推送 JSON 状态或卡片数据到墨水屏
curl -X POST "https://your-domain/api/relay/<token>" \
  -H "Content-Type: application/json" \
  -d '{"title":"构建完成","status":"DONE","progress":100,"text":"全部测试已通过"}'

# 读取墨水屏按「确定 / 挥手」回传的动作队列
curl "https://your-domain/api/relay/<token>/outbox"
```

---

## 常用开发与校验命令

```bash
# TypeScript 严格类型检查
npm --prefix server run check

# 在 WASM 引擎中逐一核验全部内置模板（ES5 语法、回调耗时、按键响应、400x300 零像素越界）
node tools/verify-templates.mjs

# 前端模块语法检查
node --check web/studio.js && node --check web/voice-ui.js && node --check web/demo.js

# 重新生成 6,917 全字库抗锯齿多字体包（输出 .bin 与 .bin.zz）
python3 tools/build-aa-fonts.py
```

---

## 目录结构

```text
.
├── web/                 # 纸感 Web 创作台（1:1 硬件语音模拟器、WASM 画布、WebSerial 直写与刷机）
├── server/
│   ├── src/             # 平台核心（AI Harness、无头语音组件注入、WASM Finish Gate、ND4A 编译器、48 款模板）
│   └── scripts/         # Node.js + SQLite 本地与生产宿主入口（local.mjs）
├── wasm/                # 浏览器与服务端同构运行的 NOTE4 WASM 虚拟机源码与编译产物
├── shared/              # 前后端与固件共享的通信协议与图形常量定义
├── firmware/            # ESP32-S3 端侧固件源码（语音 Agent 微内核、MicroQuickJS、多刷显示管线）
├── examples/            # 示例作品规范与预编译 .nd4a 应用包
├── tools/               # 全字库构建器、全量模板核验与边界契约测试脚本
└── docs/                # 小白/高级教程、README 实机与工作台展示素材
```

---

## 致谢与参考仓库

本项目的显示驱动适配、墨水屏刷新策略、JS 沙箱执行引擎与网页端交互节奏参考或使用了以下 **MIT License** 开源项目，在此致谢：

- **[ZECTRIX NOTE4 EPD Demo](https://github.com/itopinion/zectrix-note4-epd-demo)** (`MIT`) — 官方 NOTE4 墨水屏硬件显示驱动与外设参考
- **[InkBoy](https://github.com/kuslota/InkBoy)** (`MIT`) — 墨水屏高刷运动规划与刷新策略研究参考
- **[QuickJS](https://bellard.org/quickjs/) / [MicroQuickJS](https://bellard.org/mquickjs/)** (`MIT`) — 嵌入式受限 ES5 JavaScript 沙箱引擎
- **[Emil Kowalski Web Motion Skills](https://github.com/emilkowalski/skills)** (`MIT`) — Web 创作台克制动效与交互阻尼设计参考

---

## License

本项目基于 [MIT License](LICENSE) 开源。
