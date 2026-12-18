# 高级教程：架构、`.nd4a`、部署与排障

> 这份文档面向想把项目跑稳、改明白、部署到 VPS/Cloudflare 或继续开发固件的人。它只描述当前仓库已经实现的行为；未验证的硬件能力会明确标出边界。

## 1. 源码阅读地图

| 目录/文件 | 负责什么 | 先读哪里 |
| :--- | :--- | :--- |
| `web/` | 创作台 UI、WASM 预览、USB WebSerial、语音模拟器 | `web/studio.js`、`web/vm.js` |
| `server/src/index.ts` | API 路由、MCP 工具、作品/构建/设备模型 | `Platform.fetch()` 与 `route()` |
| `server/src/compiler.ts` | `.nd4a` 编译器、Spec schema、帧资源打包 | `compile()` |
| `server/src/vm-check.ts` | 服务端 WASM Finish Gate / `check_work` | `checkJs()` |
| `server/src/js-templates.ts` | 基础 KIT、无头 `voice()` shim、4 个手工模板入口 | 文件顶部 |
| `server/src/gallery.ts` | 48 款展示模板 | 按模板 id 搜索 |
| `server/src/relay.ts` | 电脑/脚本数据推送与按键回传中转 | `publicRoute()` |
| `wasm/` | 与固件同构的 WASM VM | `note4_vm.c` |
| `firmware/main/js_app.c` | MicroQuickJS 应用运行时、帧资源、KV、输入回调 | `start_source()` |
| `firmware/main/net_api.cpp` | 设备端网络队列、离线持久化重试 | `n4_net_enqueue()` / `net_api_drain()` |
| `firmware/main/peripherals.cpp` | 音频、NFC、超声波、按键等硬件抽象 | 按外设名搜索 |

## 2. 本地开发与校验闭环

```bash
# 安装锁定依赖
npm --prefix server ci

# 启动本地创作台；默认 8799，可用 PORT 覆盖
PORT=8788 npm --prefix server run studio

# TypeScript 严格检查
npm --prefix server run check

# 全部内置模板在 WASM VM 中跑固定按键/离线网络脚本，检查首屏与像素越界
node tools/verify-templates.mjs

# 前端模块语法检查
node --check web/studio.js && node --check web/voice-ui.js && node --check web/demo.js
```

注意两条边界：

- `verify-templates.mjs` 会对联网模板真实请求公开 API，外网失败会导致脚本失败；这验证的是“模板 + 当前外部 API 可用性”，不是纯离线单元测试。
- 服务端 `check_work` 使用固定按键序列、可选 `mock_net` 和已声明的 Playtest 回归用例。新建的 Agent JS 应用还会回放布局中声明的页面动作；未声明的路径和实机行为仍需另测。

### NOTE4 UI SDK 与页面验收

用 `get_ui_kit` 获取可复制到 ES5 源码的图标与布局函数（不是固件全局函数）。图标占 16×16 像素；不用 Emoji。SDK 提供 header、list、tabs、stat_card、dialog 和 key_hints。优先用熟悉的图标，含义不明确时加一个短动词。

`layout_spec` 的第一项是首屏；每屏要有一个 `primary: true` 的实体键动作（`up`、`down`、`ok`）。动作 `target` 是目标屏 ID。同屏目标表示一个可见的状态变化。所有屏都要能通过实体键从首屏到达并返回；可选的 `tap` 动作仅用于触控预览，不代替实体键。实现 `on_playtest_state()` 并返回含当前 `screen` ID 的 JSON 字符串。门禁会从首屏回放每个声明动作并检查画面变化和目标 ID。

## 3. `.nd4a` 容器格式

`.nd4a` 是设备安装包，不是 ZIP，也不是固件系统镜像。结构非常小：

| 偏移 | 含义 |
| :--- | :--- |
| `0..3` | `ND4A` magic |
| `4..7` | little-endian manifest JSON 长度 `m` |
| `8..11` | little-endian payload 长度 `p` |
| `12..12+m` | manifest JSON |
| `12+m..12+m+p` | payload |

用 Python 可以快速检查一个包：

```bash
python3 - <<'PY'
import struct, json, pathlib
p = pathlib.Path('examples/runner-buttons.nd4a')
b = p.read_bytes()
assert b[:4] == b'ND4A'
m, payload_len = struct.unpack_from('<II', b, 4)
manifest = json.loads(b[12:12+m])
print({'manifest_bytes': m, 'payload_bytes': payload_len, 'total': len(b), 'manifest': manifest})
PY
```

### ABI 对照

| ABI | 类型 | payload 含义 | 什么时候用 |
| :--- | :--- | :--- | :--- |
| 1 | `runner` | 可为空；游戏参数在 manifest | 50ms 固定节奏跑酷 |
| 1 | `cards` | 1–8 页 4-bit 画面帧 | 海报、画报、卡片 |
| 2 | `reader` | `deflate4` 压缩分页文本 | 长文本阅读 |
| 2 | `quiz` | `deflate4` 压缩分页题目 | 刷题卡 |
| 3 | `js` | MicroQuickJS 源码 + 可选帧资源 | 绝大多数新应用 |

设备端会校验 magic、manifest、payload、页表、帧数、尺寸和包大小，再切换 `/data/a.nd4` / `/data/b.nd4` 激活指针。普通应用安装不改写系统固件槽位。

## 4. JS 应用运行时

### 4.1 语言子集

固件使用 MicroQuickJS，目标是小内存嵌入式设备，不是完整浏览器 JS。实践时按严格 ES5 写：

推荐：

```js
var items = [];
function draw() { ui.present(); }
function on_key(k) { if (k === 'ok') draw(); }
```

避免：

- `let` / `const` / 箭头函数 / class / template literal / destructuring；
- `async` / `await` / Promise 链式异步（网络本来就是回调式）；
- 未声明的全局变量、`with`、稀疏数组洞；
- DOM、BOM、Node.js API。

### 4.2 生命周期

| 回调 | 何时触发 | 建议 |
| :--- | :--- | :--- |
| `on_start()` | 应用编译加载后 | 初始化状态、发起首个网络请求、画首屏 |
| `on_key(k)` | `up` / `down` / `ok` / `wave` | 只做轻量状态变更并调用 `draw()` |
| `on_net(key,status,body)` | 网络回复到达 | 先检查 `status >= 200 && status < 300` 再 `JSON.parse` |
| `on_tick()` | `ui.tick(ms)` 开启后按周期触发 | 不要做高频全屏刷新；墨水屏适合低频更新 |

### 4.3 UI API 摘要

| API | 作用/签名 |
| :--- | :--- |
| `ui.clear(g=15)` | 清屏；0 黑、15 白 |
| `ui.rect(x,y,w,h,g=0)` | 实心矩形 |
| `ui.text(x,y,str,scale=1,g=0,maxWidth=400-x)` | 文本；返回下一行 y |
| `ui.font(name,size?)` | `pixel` / `sans` / `serif` / `display` / `display_lg`；返回行高 |
| `ui.measure(str,scale=1)` | 测量当前字体下文本宽度 |
| `ui.rrect(x,y,w,h,r=8,g=0)` | 抗锯齿实心圆角矩形 |
| `ui.rbox(x,y,w,h,r=8,g=0,th=1)` | 抗锯齿圆角描边 |
| `ui.circle(cx,cy,r,g=0)` | 抗锯齿圆 |
| `ui.line(x0,y0,x1,y1,g=0,th=1)` | 抗锯齿线段 |
| `ui.grad(x,y,w,h,g0=15,g1=10,dir=0)` | Bayer 微抖动渐变 |
| `ui.glass(x,y,w,h,r=14,tint=14,blur=6)` | 液态玻璃卡片 |
| `ui.present()` / `ui.present('clear')` | 提交刷新；后者强制一次 16 灰全刷 |
| `ui.tick(ms)` | 启动/停止 tick；最小约 100ms，实际受显示回压影响 |
| `ui.mode()` | 查询当前刷新模式 |
| `ui.frame()` / `ui.frame(i)` | 查询/拷贝 `.nd4a` 附加帧资源 |

所有像素最终都不能越过 400×300。服务端/浏览器会记录越界坐标，但裁剪不等于设计正确；布局时应主动用 `ui.measure()` 和最大宽度防溢出。

### 4.4 KV 存储

```js
store.set('state', JSON.stringify({count: 1}));
var raw = store.get('state');
var state = raw === null ? {count: 0} : JSON.parse(raw);
```

限制与行为：

- key：1–16 位，只允许 `a-z0-9_`；
- value：字符串，单个 ≤4096 字节；
- 每应用总 quota：256KiB；
- 固件会把多次 `store.set` 先放在内存 pending 队列，输入安静后批量原子写入 SPIFFS；不要在 `on_tick` 里每秒写 flash。

`load()` / `save()` 是模板 KIT 里的 helper，不是平台内建函数。手写空白应用时要么直接用 `store.get/store.set`，要么自己定义 helper。

### 4.5 网络请求

```js
net.request({
  key: 'weather',
  url: 'https://example.com/api',
  method: 'GET',
  headers: 'Accept: application/json',
  keep: false
});

function on_net(key, status, body) {
  if (key !== 'weather') return;
  if (status < 200 || status >= 300) { /* 展示缓存或错误态 */ return; }
  var data = JSON.parse(body);
}
```

约束：

- key：1–16 位 `a-z0-9_`；
- url：必须以 `http://` 或 `https://` 开头，≤1024B；
- headers ≤2048B；body ≤16KiB；设备端响应体上限 128KiB；
- 回复异步进入 `on_net`，不要在 `net.request` 后假设数据立即可用；
- `keep:false` 适合普通刷新，同 key 未发送请求会被新请求替换；
- `keep:true` 是“必须送达”的持久队列，离线/重启后仍会重试，适合按键回传；不要拿它做高频轮询。

编译期还会按连接模式注入变量：

| 模式 | 注入/使用方式 |
| :--- | :--- |
| `local` | 无外部依赖 |
| `public` | 代码直接请求免密钥公开 API |
| `relay` | `N4_RELAY` 为通道 URL；未另配 secret 时 `SECRET` 也会等于该 URL |
| `apikey` / `url` | 用户在工作台填写的值注入为 `SECRET`；模板常把它复制到 `KEY` |

这些值会进入 `.nd4a`，所以 Relay token、第三方 Key、内网 URL 都不应分享给不可信的人。

### 4.6 帧资源 `ui.frame(i)`

`.nd4a` 可附加最多 128 帧：

- `frame_bytes=30000`：解压后 2bpp / 4 灰阶画布；
- `frame_bytes=60000`：解压后 4bpp / 16 灰阶画布；
- zlib 资源在头部保存 `(frames+1)` 个 little-endian offset，设备逐帧 seek + inflate；
- 单个压缩帧固件读取上限 32KiB；
- `ui.frame(i)` 只拷贝到画布，不会自动 `ui.present()`。

内置 `ink-reveal` 有 64 帧，每帧 30000B，适合展示“不占 JS heap 的墨水屏动画”。模板里的照片相框则使用最多 8 张 60000B 原始帧。

## 5. 无头 `voice()` 与 Agent 组件

`voice()` 的职责是把语音状态机与视觉 UI 解耦：应用只声明角色、当前状态和工具，不需要自己管理录音、上传、打断和播报。

```js
var S = {total: 0};
function save(k, v) { store.set(k, JSON.stringify(v)); }

var V = voice({
  role: '你是简洁的墨水屏记账助手',
  state: function() { return S; },
  tools: [{
    name: 'add_expense',
    desc: '记录一笔支出',
    params: {amount: 'number', category: 'string'},
    run: function(a) {
      S.total += Number(a.amount) || 0;
      save('state', S);
      return {ok: true, total: S.total};
    }
  }]
});
```

工程细节：

- 如果源码调用了 `voice(...)` 但没有自己定义 `function voice(...)`，编译器会自动注入 `VOICE_COMPONENT_SHIM`；这部分也计入 64KiB 源码上限。
- shim 最终调用固件/WASM 暴露的 `agent.config({role,state,tools,on_event})`。
- 工具 `run` 应保持快速、确定、无网络长阻塞；改完状态后重绘。
- 语音键位与 `ok` 普通点击共存：短按仍触发应用逻辑，按住确认键进入 PTT，双击进入长录（具体触发模式由 manifest 的 voice spec 决定）。
- 语音能力依赖固件、网络、ASR/LLM/TTS 配置；WASM 画面通过不代表真机声学和无线链路已验收。

## 6. Relay 数据推送协议

Relay 是本站提供的“电脑/脚本 ↔ 墨水屏”中转通道。 token 形如 `n4r_[hex]`，完整 URL：

```text
https://your-domain/api/relay/<token>
```

### 电脑推给设备

```bash
curl -X POST "$RELAY" \
  -H 'Content-Type: application/json' \
  -d '{"title":"构建完成","progress":100,"text":"全部测试已通过"}'
```

服务端行为：

- 单次 push 最大 24KB；
- 顶层字段默认合并进 `state`；累计 state 最大 12KB；
- 可用 `{"state": {...}, "replace_state": true}` 显式替换；
- `messages` 最多保留 12 条，每条 `text` 截到 200 字符；
- 设备 GET `$RELAY` 得到 `{ok,state,messages,...}`。

### 设备回传给电脑

设备应用通常：

```js
net.request({
  key: 'ack',
  url: RELAY + '/outbox',
  method: 'POST',
  headers: 'Content-Type: application/json',
  body: JSON.stringify({action:'ack', text:'已收到'}),
  keep: true
});
```

电脑读取：

```bash
curl "$RELAY/outbox"
# 消费某条后可 ack 删除
curl "$RELAY/outbox?ack=<outbox_id>"
```

outbox 最多保留 20 条。token 即权限，泄露后任何人都能推读/推写该通道；工作台提供 rotate/reset 能力。

## 7. 生产部署

### 7.1 VPS / 本机 Node.js（参考路径）

`server/scripts/local.mjs` 是同一份业务核心的 Node 宿主：SQLite 文件存储、静态文件、SSE、WebSerial 固件文件接口都在一个进程内。

最小启动：

```bash
cp .env.example .env
# 编辑 .env
set -a; . ./.env; set +a
npm --prefix server start
```

重要事实：

- `local.mjs` 不自动读取 `.env`；必须导出环境变量，或使用 systemd `EnvironmentFile`。
- npm 脚本已经传入 `node --max-old-space-size=192`。
- 默认 `HOST=127.0.0.1`，适合反向代理；直接监听公网时必须设置 `BOOTSTRAP_TOKEN`。
- `PUBLIC_ORIGIN` 必须是 HTTPS。
- 未设置 `APP_SEAL_KEY` 时会在 state dir 生成 `seal.key`；备份 state dir 时必须一起备份，且不能泄露。
- 默认生产 state dir 是 `server/.local/production`；studio 脚本使用 `server/.local/studio`。

systemd 示例：

```ini
[Unit]
Description=NOTE4 Creation Platform
After=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/note4-eink-studio
EnvironmentFile=/opt/note4-eink-studio/.env
ExecStart=/usr/bin/npm --prefix server start
Restart=always
RestartSec=3
User=note4

[Install]
WantedBy=multi-user.target
```

`.env` 在 systemd 中应是纯 `KEY=value` 行，不写 `export`，尽量不包含 shell 展开语法。

### 7.2 HTTPS 反向代理

推荐只让 Node 监听 loopback，由 Nginx/Caddy/Cloudflare Tunnel 终止 TLS。代理需要保留：

- `Host` 头；
- WebSocket 不需要，但 SSE `/events` 需要禁用缓冲/长连接超时；
- 请求体大小至少覆盖固件/图片上传场景；应用 API 自身仍有更严格限制。

### 7.3 Cloudflare Workers（存在代码路径，先验收再生产）

仓库包含 `server/wrangler.jsonc`，使用 Workers static assets + Durable Object SQLite：

```bash
cd server
npx wrangler deploy --env production --dry-run
npm run deploy
```

当前仓库未附带一份 Cloudflare 生产验收报告；部署前至少验证：首页静态资源、登录、AI 生成、WASM 检查、`.nd4a` 构建、Relay、设备 hello/安装链路。对可控性和 USB/固件文件服务要求高的部署，优先使用 VPS/Node 参考路径。

### 7.4 备份与恢复

VPS 最小备份单元：

```text
server/.local/production/platform.sqlite
server/.local/production/platform.sqlite-wal   # 存在时一起备份
server/.local/production/platform.sqlite-shm   # 存在时一起备份
server/.local/production/seal.key
```

恢复时保持 `NOTE4_STATE_DIR` 指向同一目录。不要在服务运行时只复制 SQLite 主文件；先停服务，或使用 SQLite 在线备份方式。`runtime.json` 和 `host.lock` 是运行时元数据，通常不需要备份。

## 8. AI Harness / Finish Gate

服务端 `check_work` 和浏览器预览共享 `wasm/note4_vm.wasm` 暴露的设备引擎。它检查：

- JS 能否编译加载；
- `on_start` 是否画出内容；
- 固定按键序列是否报错；
- 回调是否超出时间预算；
- 离线网络回调是否稳定；
- 是否有 400×300 像素越界；
- 布局是否存在重叠、遮挡、贴边和对比度风险。

`check_work` 可传 `mock_net` 模拟指定 key 的网络回复，例如：

```json
{"rb":{"status":200,"body":"{\"state\":{\"progress\":80},\"messages\":[]}"}}
```

边界：当前不是多场景剧本测试，也不会自动执行你应用里每个分支。复杂应用应至少人工走查：空状态、满数据/长文本、网络失败、子菜单、结算页、极端尺寸字体。

## 9. 固件构建与硬件验收边界

固件目标：ESP32-S3，ESP-IDF `5.5.2`，当前 `PROJECT_VER=2.0.0`。

```bash
cd firmware
. /path/to/esp-idf/export.sh
python tools/generate_protocol.py
idf.py set-target esp32s3   # 干净 checkout 或 target 不存在时
idf.py build
python tools/package_release.py \
  --build build \
  --out artifacts \
  --url https://YOUR_SERVICE/api/releases/note4-2.0.0/artifact
```

`package_release.py` 会生成：

- `ota-release.json`：系统 OTA 应用镜像元数据；
- `initial-install-manifest.json`：首次安装文件清单，不是普通 OTA payload；
- `works-initial-only.bin`：空白 works 初始镜像，会覆盖既有应用数据，绝不能当普通升级包。

注意：仓库本身不提交编译好的固件 artifacts。Web USB 首次刷机接口还依赖服务端预置的 artifacts 目录； fresh clone 不能直接把“首次刷机”当作已可生产使用的能力，维护者应先构建、审计 manifest、备份原机 flash/NVS/works。

硬件验收仍必须覆盖：显示波形/残影、STOP 键、Wi-Fi、TLS、NFC、麦克风/功放、超声波、温度降额、断电恢复、OTA ready→confirm/rollback。host 仿真不证明这些物理行为。

## 10. 常见排障矩阵

| 症状 | 先看哪里 | 常见原因 |
| :--- | :--- | :--- |
| `node:sqlite` 报错 | `node -v` | Node <24 |
| 启动报 `State directory already has a running host` | state dir 的 `host.lock` / 旧进程 | 上次进程未退出；确认 PID 不存在后才可删锁 |
| 创作台打不开静态资源 | 是否通过 `server/scripts/local.mjs` 启动 | 直接静态打开 HTML 没有 `/api` |
| AI 不生成但模板能玩 | 右上角模型状态 / `/api/config` | 未登录个人 Key，服务端也未配置兜底模型 |
| `App source exceeds 64KiB` | 编译日志 | 注入 voice/font/relay preamble 后总源码超限 |
| 应用黑屏 | 浏览器模拟器错误、是否调用 `ui.present()` | 首屏未提交、ES5 语法错误、回调异常 |
| 文字右边被裁 | `ui.measure()` | 没传 maxWidth 或字号过大 |
| 网络无回调 | `on_net` 是否定义、status 是否非 2xx | 异步请求失败、TLS/跨域（仅浏览器预览受 CORS 影响） |
| Relay 返回 401 | token 是否 rotate、URL 是否完整 | token 重置或格式错误 |
| USB 找不到设备 | Chrome/Edge、数据线、占用串口 | 浏览器不支持 WebSerial 或线只能充电 |
| 刷机文件 404 | 服务端 artifacts 目录 | fresh clone 没有预置固件构建产物 |

## 11. 贡献前检查清单

提交文档或代码前至少跑：

```bash
npm --prefix server run check
node tools/verify-templates.mjs
node --check web/studio.js
```

如果改了 `.nd4a`、模板、字体或 WASM：

- 用模拟器实际走一遍首屏和至少两组按键路径；
- 检查长中文/长英文/空数据/网络失败四种状态；
- 不把“WASM 通过”写成“硬件已验证”；
- 不提交 Relay token、API Key、设备 token、完整备份或私有 provisioning 数据。
