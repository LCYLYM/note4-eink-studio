# M3：新机路线 A / B / C 对照

基于 M2 的同一份[喝水记录器 v1](../shared/unified-app/water-tracker-v1.json)、[v2](../shared/unified-app/water-tracker-v2.json)及固定时钟和事件顺序。北京时间 2026-12-17 23:59 冷启动，随后跨过午夜。更新、回退通过重启并复用同一应用的记录。下文分别记录主机 C、实际目标包构建与校验、浏览器 Wasm。均不替代实机验收。

## 实测对照

命令：`node tools/m3-run-host.mjs`。编译器：Apple clang 21.0.0（arm64），`clang -std=c11 -Wall -Wextra -Werror -Os`。

| 路线 / 稳定应用 ID | 状态与显示 | v1 应用对象合计 | v1 主机二进制 | v1/v2 声明载荷 | v1 静态数据 | 峰值堆 | 静态数据 + 峰值堆 | 最大 I/O 请求 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A 共享播放器 / `dev.note4.water.shared` | 100% | 7,408 B | 36,472 B | 137 / 146 B（外置） | 60 B | 5,304 B | 5,364 B | 1,024 B |
| B 独立包 / `dev.note4.water.bundle` | 100% | 7,624 B | 36,504 B | 137 / 146 B（已内嵌） | 197 B | 5,304 B | 5,501 B | 696 B |
| C 纯原生 / `dev.note4.water.native` | 100% | 6,288 B | 36,360 B | 0 / 0 B（无解释层） | 225 B | 4,536 B | 4,761 B | 696 B |

- 每路线 **8/8 个场景，18 个显示及状态检查点**。三条路线都与 M2 的标题、文案、选中项、杯数、目标及持久记录一致；主机指示图像哈希也逐步相同。主机没有网络端口，断网步骤未访问网络。另验证应用 ID 隔离、损坏载荷或记录被拒绝、写失败不改变状态，以及关闭后释放全部申请。
- A 的 `InkPlayer` 在运行时解析由作品 JSON 生成的有界 `INK1` 资源；A 更新时复用同一主机二进制，只换资源。B 将播放器链接进独立二进制并内嵌声明，应用 ID 和状态隔离。C 仅从声明编译标签和数值常量，独立实现业务动作，不链接播放器。三者共用状态编解码和预览绘制；696 B 状态记录与 M2 JS 的 JSON **逻辑等价，编码不互通**。
- 对象大小是应用对象文件之和（含预览，不含测试驱动或 SDK 适配器）；主机二进制大小含驱动。静态数据是这些对象的只读常量、初始化数据和零初始化数据段之和。堆仪表只统计核心和渲染申请，不含宿主分配器开销、栈、SDK 交换区或适配器缓存，不能推算设备峰值。最大请求不是总 I/O。
- SDK 默认实例堆 **262,144 B**、最大 **524,288 B**；主机峰值均低于默认堆。文件及资源单请求上限 **2,048 B**。适配器状态读取请求 **697 B** 用于识别过长文件，写固定 **696 B**。整包上限 **4,194,304 B**；主机二进制不能替代下文的整包比较。
- [SDK 事件适配器](../device-next/m3-comparison/sdk-entry.c) 使用官方头文件的 `note_app_on_event`，按回包 ID 串行等待包资源、私有文件及设备时钟；写入回执成功后才提交指示画面。设备画面目前只实现进度和焦点指示；中文字体、触控、面板刷新及实际文件服务行为待验。

## SDK 0.5.1：目标工具链

补给包及官方头文件只在仓外读取。以下 `NOTE_SDK_ROOT` 指仓外解压后的 C/C++ SDK 根目录，`LVGL_SRC` 指 LVGL 9.6.0 源码根目录。不要在仓库或 SDK 目录下生成工程。

| 依赖 | SDK 锁定或最低版本 | 本机实测 |
| --- | --- | --- |
| ESP-IDF / Xtensa / Python | ESP-IDF **5.5.6**，Xtensa GNU `esp-14.2.0_20260121`，IDF Python 环境及 `pyelftools` | 实跑 IDF **v5.5.6**、GCC **14.2.0**、Python **3.9.6**、pyelftools **0.32**、CMake **3.30.2**、Ninja **1.12.1**。 |
| ELF Loader | **2.1.0** | 使用 SDK 随包提供的 ELF Loader 2.1.0，通过 IDF 实际链接。 |
| Node.js | **20+** | 已安装 **24.21.0**。 |
| Emscripten | **4.0.15**，首次执行 `embuilder build libc libdlmalloc` | 实跑 **4.0.15**，缓存准备成功：`Built 2 targets in (0.01s)`。 |
| LVGL | **9.6.0**，用于 SDK 的 LVGL 样例 | 未找到可用源码。A/B/C 直接提交像素，不编译 LVGL；SDK 样例需要。 |

原先 `doctor` 因缺少 ESP-IDF 和 Emscripten 失败；仓外安装并激活后，`python3 -B "$sdk" doctor --language c` 输出如下（ELF Loader 路径以变量表示）：

```text
ESP-IDF v5.5.6
ELF Loader $NOTE_SDK_ROOT/tools/note_app_sdk/third_party/elf_loader
clang version 22.0.0git (https:/github.com/llvm/llvm-project 3388d40684742e950b3c5d1d2dafe5a40695cfc1)
Node.js v24.21.0
```

### SDK README 第 33–39 行逐项核对

| 行 | 命令（SDK 根目录） | 本机状态 |
| --- | --- | --- |
| 33 | `sdk=tools/note_app_sdk/sdk.py` | 仓外脚本存在且可读。 |
| 34 | `app_dir="$PWD/../my-lvgl"` | 仓外路径变量；未创建该 LVGL 样例。 |
| 35 | `python3 -B "$sdk" doctor --language cpp` | 原诊断报缺工具链；激活后按候选语言运行 `--language c` 通过，同时检查 ELF 和 Wasm。 |
| 36 | `python3 -B "$sdk" new "$app_dir" --language cpp` | 未创建官方 LVGL 样例；三个候选由下列命令在仓外准备，已测试生成和头文件语法。 |
| 37 | `python3 -B "$sdk" build "$app_dir" --dependency "lvgl=$LVGL_SRC"` | 未跑 LVGL 样例；候选不依赖 LVGL，六个工程都通过 ELF + Wasm 构建。 |
| 38 | `python3 -B "$sdk" pack "$app_dir" --id dev.example.lvgl --name "LVGL 绘图" --gray-levels 4` | 六个候选包已用各自工程的同预算双载荷打包。 |
| 39 | `python3 -B "$sdk" verify "$app_dir/build/note_app.zxa"` | 直接运行其底层校验脚本 `node …/verify.mjs`，六包均通过。 |

### A / B / C 交叉构建与重放

从仓库根目录执行。`M3_OUT` 是已有的仓外空工作目录。每个候选沿用其 ID，v2 用版本号 2；不要为回退更换 ID。以下仅生成包，不执行安装。

```sh
set -e
export IDF_TOOLS_PATH="$HOME/toolchains/idf-tools"
. "$HOME/toolchains/esp-idf/export.sh"
. "$HOME/toolchains/emsdk/emsdk_env.sh"
embuilder build libc libdlmalloc
sdk="$NOTE_SDK_ROOT/tools/note_app_sdk/sdk.py"
python3 -B "$sdk" doctor --language c
for candidate in A B C; do
  case "$candidate" in
    A) app_id=dev.note4.water.shared ;;
    B) app_id=dev.note4.water.bundle ;;
    C) app_id=dev.note4.water.native ;;
  esac
  for version in 1 2; do
    app_dir="$M3_OUT/$candidate-v$version"
    node tools/m3-run-host.mjs --prepare-sdk "$candidate" "$version" "$app_dir"
    python3 -B "$sdk" build "$app_dir" --target both
    python3 -B "$sdk" pack "$app_dir" --id "$app_id" --name "喝水记录 $candidate" --version "$version.0.0" --version-code "$version" --locale zh-CN --gray-levels 4
    node "${sdk%/*}/verify.mjs" "$app_dir/build/note_app.zxa"
  done
done
node tools/m3-replay-wasm.mjs "$NOTE_SDK_ROOT" "$M3_OUT" "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
```

### 目标包实测

SDK 0.5.1 生成的 ESP32-S3 Xtensa ET_DYN ELF 与浏览器 Wasm 均由包内清单引用；六次 `verify.mjs` 退出码均为 0。下表列出包体实测、校验器的版本与 ABI 行，以及它输出的摘要（路径列以 ZIP 条目名表示）。

| 包 | 校验器版本行 | .zxa B | ELF B | Wasm B | .zxa SHA-256 |
| --- | --- | ---: | ---: | ---: | --- |
| A v1 | `dev.note4.water.shared 1.0.0 (note-app-4)` | 35,928 | 13,076 | 21,522 | `a42fee979e0724bebf45be1fdc4c44340d3509c0553c9a965ddb5fcc2b5938c4` |
| A v2 | `dev.note4.water.shared 2.0.0 (note-app-4)` | 35,937 | 13,076 | 21,522 | `93b863f677051e168859b3c29896747ef47f5753a312a5020c76273cfc30fff0` |
| B v1 | `dev.note4.water.bundle 1.0.0 (note-app-4)` | 35,723 | 13,076 | 21,674 | `e8c213e7b59a9b812514c4254a66cdfb8d1966d16453ba4c4091986d5cfda319` |
| B v2 | `dev.note4.water.bundle 2.0.0 (note-app-4)` | 35,732 | 13,076 | 21,683 | `3a61c6f88a88815b271af8da222be49b98d121eb127f6e14d2c9044aced1662f` |
| C v1 | `dev.note4.water.native 1.0.0 (note-app-4)` | 34,491 | 13,172 | 20,346 | `5a01cabd86bb4e5e950f590850bd723c93e1a937b0850a640518d6a1284d36f5` |
| C v2 | `dev.note4.water.native 2.0.0 (note-app-4)` | 34,499 | 13,172 | 20,354 | `9d74301aadc4e478ea2a215f8ac4d236e270b645cbb804726e7195c997c1a500` |

| 包 | `bin/note-s3.elf` SHA-256 | `bin/simulator.wasm` SHA-256 |
| --- | --- | --- |
| A v1/v2 | `0f3a3715c76d2a3bbf9f9d81d28bb434a9c9a7f84adc7441d2b1d1b6b1cc403f` | `3ff89ef029e6c4c0e797593725dae1703262604114b9e4e1bd8d577d445ee4ef` |
| B v1 | `8e19d113646f72298d4e0ac7a633f68275f1a8f77618d9ed1d4d4a2f44d51bae` | `3f0d7045154fc82c8b8c35f53caa525d1fe82a21a7e21885471f067d1d8b5a42` |
| B v2 | `4ab7b45b8ed0513109ad00e6a68b4aba2064be0269e39d8c979fac0a7a6a9867` | `97456ddd5c4eb2037dc0c813d29da8ed621b7b611e532afddb784c9b4a25449f` |
| C v1 | `684b12d2fe6a165655f1a44717d03e861bfec085410aa4cd40b71618c77ed469` | `d318a760502ffa306a6ffe7029657763d018f13d113d68d73c5491f9282abfe9` |
| C v2 | `0535456e49ff59e16f0abaf0dbbe2b0a203bdcb43102b77ee52b05d492434ca4` | `0abf57633263bf78014a8e8f62cabaf3dd2409f7f91c173bdf66dca1b26d41f7` |

A 的 `assets/water-tracker.ink` 摘要：v1 `e1af203aa4e051ebd429630d36d4ed3b8cedcb4bc353ae420f7209b9a791ec18`；v2 `e99442672ab576351413214d7a4fdbe308e5768f065638228b2deeb2455de2f5`。A v1/v2 两个可执行载荷字节相同，仅外置声明与包版本变化。B 没有外置资源，v1 整包比 A 小 205 B。C 的 v1 原生 ELF 比 A/B 大 96 B，但 Wasm 最小、整包最小（比 A 小 1,437 B）；这不能推导实机功耗或时延。六包都低于 4 MiB。

### Chrome Wasm 回放

Chrome **159.0.8154.112** 从 localhost 读取实际六个包。仓外 SDK 的 `zxa.js`、`app-preview-wasm.js` 解析、校验并编译包内 Wasm；回放脚本按 SDK ABI 驱动回调，模拟固定时钟、包资源和按应用 ID 隔离的私有文件，不提供网络服务。每条路线和 M2 比对 18 个检查点的持久状态及写入次数，检验每帧的进度、焦点和完整覆盖，且三条路线每一步的像素哈希一致。重启、v1 → v2 → v1 使用实际不同版本的包，保留跨日历史、杯数、目标及撤销栈。

```text
A: 18 state/frame checkpoints
B: 18 state/frame checkpoints
C: 18 state/frame checkpoints
BROWSER WASM PASS: 8 scenarios × 3 variants; 18 checkpoints each; SDK parser and real Wasm callbacks.
```

未验：中文文案渲染或人工视觉效果、真实文件服务或断电恢复、实机安装/更新/回退、运行原生 ELF、硬件录音、成功的在线 DeepSeek ASR（详见[进度](DEV-PREVIEW-PROGRESS.md)）。
