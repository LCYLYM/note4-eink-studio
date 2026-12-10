# NOTE4 Web

这是 NOTE4 创作台的浏览器端。当前入口是 `index.html` + `studio.js`，必须通过服务端访问，因为它依赖真实 `/api` 与 `/mcp` 接口；直接双击打开 HTML 不是受支持用法。

## 当前运行文件

| 文件 | 作用 |
| :--- | :--- |
| `index.html` / `studio.css` | 创作台 shell、响应式布局与视觉样式 |
| `studio.js` | 首页、模板库、应用编辑、AI 对话状态、WASM 预览、发布与 Relay UI |
| `vm.js` | `note4_vm.wasm` 的浏览器宿主：JS 执行、画布、store、网络队列、按键、帧资源注入 |
| `voice-ui.js` | DeepSeek 扫码/API Key 登录、本地凭证管理、语音模拟器、USB 凭证同步 |
| `usb.js` | WebSerial 设备连接、`.nd4a` 写入、Wi-Fi/同步等 USB JSON 操作 |
| `flasher.js` | esptool 备份、首次安装和应用槽固件更新流程 |
| `demo.js` | 首页一分钟自动演示 |

`vendor/` 中的 WASM、字体与 esptool  bundle 由服务端启动脚本同步/生成，不应手改生成物。

## 合约与兼容测试文件

以下文件不一定挂在当前 Studio 主界面里，但仍被 `tools/` 中的契约测试使用：

- `core.js`：ABI 1 runner/cards 的 50ms 固定步进逻辑，对应固件侧固定模板语义；
- `preview.js`：旧版/独立 preview 管线，用于输入策略与 runner 合约测试；
- `interactive.js`：reader/quiz 分页交互；
- `input-policy.js`、`gesture-icons.js`、`characters.js`：输入、手势图标和角色像素资源。

修改这些文件时，应同时运行对应 `tools/verify-*.mjs`，不要只看 Studio 首页是否能打开。

## 数据与凭证边界

- 作品、revision、build 与 Relay 状态以服务端记录为准；浏览器不是作品的唯一数据库。
- 个人 DeepSeek 授权/API Key 默认保存在当前浏览器 `localStorage`；可通过 USB 明确同步到自有设备。不要把导出的作品包当作凭证备份。
- Relay token、第三方 API Key、内网 URL 会进入 `.nd4a` 或设备配置；不要提交到公开仓库。
- USB 首次刷机依赖服务端 artifacts；fresh clone 不含固件二进制，详见 `../firmware/README.md`。

## 验证边界

网页模拟器与固件共享 WASM VM，因此适合检查 ES5、首屏、按键、网络回调、store、布局和 400×300 像素越界。它不证明真实屏幕波形、残影、声学、无线、NFC 场强、温度或断电恢复。

常用检查：

```bash
node --check web/studio.js
node --check web/voice-ui.js
node --check web/demo.js
node tools/verify-templates.mjs
```
