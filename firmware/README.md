# NOTE4 firmware — ESP32-S3 / ESP-IDF 5.5.2

当前源码的固件工程版本为 **2.0.0**（`CMakeLists.txt` 中的 `PROJECT_VER`）。本文描述当前源码树；早期 v1.x 验收记录不作为当前硬件状态证明。

> **验证边界**：仓库中的 WASM/host 检查可以验证协议、布局和应用逻辑，但不能证明真实屏幕波形、无线链路、声学、NFC、温度、断电恢复或 OTA 回滚。涉及这些能力时仍需 NOTE4 实机验收。

## 当前固件能力

- `.nd4a` 应用安装包校验、双文件交替激活与损坏包拒绝；普通应用安装不改写系统 OTA 槽位。
- ABI 1：`runner` / `cards`；ABI 2：`reader` / `quiz`；ABI 3：MicroQuickJS `js` 应用。
- JS 应用运行时：64KiB 源码、512KiB heap、400×300 16 灰画布、本地 KV、异步网络、`ui.frame` 逐帧资源流。
- 端侧语音 Agent：麦克风采集、PTT/长录、ASR/LLM/TTS 链路、播报打断、工具调用事件回灌 JS。
- 输入：三键、超声波挥手、NFC field-present 事件；当前 JS 层将 NFC bit 映射为 `ok`，没有独立的 `nfc` 键名。
- 网络队列：`keep:true` 请求可持久化并在离线/重启后重试；普通请求按 key 合并。
- 安全停止：下键长按触发全局停止，停止当前工作、静音音频并切断/锁定显示高压；USB 调试仍保留。

## 构建

安装官方 ESP-IDF `v5.5.2`，目标芯片 `esp32s3`：

```sh
cd firmware
. /path/to/esp-idf/export.sh
python tools/generate_protocol.py
idf.py set-target esp32s3   # 如果当前 checkout 还没有 target 配置
idf.py build
```

生成交付物元数据（不会自动刷机）：

```sh
python tools/package_release.py \
  --build build \
  --out artifacts \
  --url https://YOUR_SERVICE/api/releases/note4-2.0.0/artifact
```

输出包括：

- `ota-release.json`：系统 OTA 应用镜像元数据；
- `initial-install-manifest.json`：首次安装清单；
- `works-initial-only.bin`：空白 works 初始镜像。

`works-initial-only.bin` 会覆盖既有应用数据，**不是**普通 OTA 包。`initial-install-manifest.json` 也不是“允许直接擦写”的证明：首次安装前必须备份原 flash/NVS/works 并确认分区布局。

## Web USB 刷机 artifacts 边界

仓库不提交编译好的固件二进制。根目录下也不保证存在 `artifacts/usb-production-v2.0.0/`；而 Web USB 首次刷机接口会从该目录（或旧 fallback 目录）读取 manifest 与镜像。

因此 fresh clone 可以先完成网页创作、WASM 模拟和 `.nd4a` 构建，但不能把“首次刷机”视为开箱即用的生产能力。维护者需要先构建固件、审计 manifest/地址/摘要、按服务端预期位置准备 artifacts，再做实机备份和安装。

## 常用 USB JSON 操作

通过 USB 串行 JSON 可进行维护操作。常用命令：

```json
{"op":"status"}
{"op":"stop"}
{"op":"run","command_id":"new-id","build_id":"active-build","run_id":"new-run"}
{"op":"wifi_setup"}
{"op":"wifi_setup_stop"}
{"op":"nfc_url","url":"https://YOUR_PUBLIC_WEB/device/ID"}
{"op":"nfc_restore"}
{"op":"sync"}
{"op":"set_sync","sync_minutes":60}
```

设备身份有两种准备方式：

1. 独立 enrollment：服务端先创建一次性 enrollment，再通过 USB `op=enroll` 写入 base URL、device id 和短期 code，设备自行生成长期 token 并注册。
2. 显式 provisioning：USB `op=provision` 写入 Wi-Fi、base URL、device token 和 device id。不要把共享 fleet token 写入多台设备。

NVS 默认不等于加密存储。批量生产或失窃威胁模型下，需要单独审计 secure boot / flash encryption；不要因本文而假设这些保护已经启用。

## OTA 与数据区

- 系统 OTA 使用 ESP-IDF 双 app slot，与应用 `works` 数据区分离。
- 普通系统 OTA 不应改写 bootloader、partition table、NVS、works 或 NFC backup。
- 新版本必须向实际 gateway 报告 ready 后才可确认；未确认路径应回滚或保持管理态，不能伪造成功。
- 真实 Wi-Fi OTA、断电恢复、flash 耐久和 rollback 仍必须以实机测试为准。

权威 wire-state 列表是 `../shared/protocol.json`，分区布局以 `partitions.csv` 为准。`PROTOCOL.md` 与 `OTA.md` 保留了协议/OTA 设计细节，但其中版本号和历史验收表述不代表现状；与当前源码冲突时，以源码、`CMakeLists.txt` 和 `partitions.csv` 为准。

## 最小实机验收建议

在任何“已验证”表述前，至少覆盖：

1. 首次备份、分区确认、恢复路径；
2. 静态页、JS 应用、字体、帧资源和 STOP 键；
3. Wi-Fi 配网、hello、应用安装、离线重试、Relay；
4. 语音 PTT/长录/打断、麦克风和功放热状态；
5. NFC backup/write/tap/restore；
6. 兼容 OTA 成功、取消、损坏镜像、未确认 rollback；
7. 温度降额、断电恢复和长时间运行。
