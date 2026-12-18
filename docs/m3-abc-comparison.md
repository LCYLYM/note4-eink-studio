# M3：新机路线 A / B / C 对照

基于 M2 的同一份[喝水记录器 v1](../shared/unified-app/water-tracker-v1.json)、[v2](../shared/unified-app/water-tracker-v2.json)及固定时钟和事件顺序。北京时间 2026-12-17 23:59 冷启动，随后跨过午夜。更新、回退通过重启并复用同一应用的记录。这里验证的是**主机 C 逻辑、内存请求量及主机构建大小**，不算 .zxa、新机浏览器 Wasm 或实机通过。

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
- SDK 默认实例堆 **262,144 B**、最大 **524,288 B**；主机峰值均低于默认堆。文件及资源单请求上限 **2,048 B**。适配器状态读取请求 **697 B** 用于识别过长文件，写固定 **696 B**。整包上限 **4,194,304 B**；**没有测得 .zxa 大小**，主机二进制不能替代整包比较。
- [SDK 事件适配器](../device-next/m3-comparison/sdk-entry.c) 使用官方头文件的 `note_app_on_event`，按回包 ID 串行等待包资源、私有文件及设备时钟；写入回执成功后才提交指示画面。三个生成工程均用仓外 SDK 头文件通过主机语法检查，未链接 SDK 运行库。设备画面目前只实现进度和焦点指示；中文字体、触控、面板刷新及实际文件服务行为待验。

## SDK 0.5.1：工具链缺口

补给包及官方头文件只在仓外读取。以下 `NOTE_SDK_ROOT` 指仓外解压后的 C/C++ SDK 根目录，`LVGL_SRC` 指 LVGL 9.6.0 源码根目录。不要在仓库或 SDK 目录下生成工程。

| 依赖 | SDK 锁定或最低版本 | 本机实测 |
| --- | --- | --- |
| ESP-IDF / Xtensa / Python | ESP-IDF **5.5.6**，Xtensa GNU `esp-14.2.0_20260121`，IDF Python 环境及 `pyelftools` | 当前环境未激活；`idf.py` 和 Xtensa GCC 不在 PATH。系统 Python 3.9.6 未安装 `pyelftools`。Apple clang 仅用于主机。 |
| ELF Loader | **2.1.0** | SDK 随包提供构建脚本，组件清单版本为 2.1.0；未通过 IDF 实际执行。 |
| Node.js | **20+** | 已安装 **24.21.0**。 |
| Emscripten | **4.0.15**，首次执行 `embuilder build libc libdlmalloc` | 当前未激活；`emcc` / `emcmake` 不在 PATH，未构建缓存。 |
| LVGL | **9.6.0**，用于 SDK 的 LVGL 样例 | 未找到可用源码。A/B/C 直接提交像素，不编译 LVGL；SDK 样例需要。 |

实跑的诊断（从仓外 SDK 根目录运行；`-B` 防止写 Python 字节码）：

```sh
sdk=tools/note_app_sdk/sdk.py
python3 -B "$sdk" doctor --language cpp
python3 -B "$sdk" doctor --language cpp --target wasm
```

```text
NOTE App SDK doctor 失败：请先激活 ESP-IDF 5.5.6
NOTE App SDK doctor 失败：请激活 Emscripten SDK，或通过 --emsdk 指定其安装目录
```

### SDK README 第 33–39 行逐项核对

| 行 | 命令（SDK 根目录） | 本机状态 |
| --- | --- | --- |
| 33 | `sdk=tools/note_app_sdk/sdk.py` | 仓外脚本存在且可读。 |
| 34 | `app_dir="$PWD/../my-lvgl"` | 仓外路径变量；未创建该 LVGL 样例。 |
| 35 | `python3 -B "$sdk" doctor --language cpp` | 实跑，先报 ESP-IDF；单独检查 Wasm 又报 Emscripten 缺失。 |
| 36 | `python3 -B "$sdk" new "$app_dir" --language cpp` | 未创建官方 LVGL 样例；三个候选由下列命令在仓外准备，已测试生成和头文件语法。 |
| 37 | `python3 -B "$sdk" build "$app_dir" --dependency "lvgl=$LVGL_SRC"` | 未跑样例或候选交叉构建；样例还缺 LVGL 9.6.0，候选无需 LVGL，但缺原生和 Wasm 工具链。 |
| 38 | `python3 -B "$sdk" pack "$app_dir" --id dev.example.lvgl --name "LVGL 绘图" --gray-levels 4` | 未跑；要求同一预算和工程的两个载荷。 |
| 39 | `python3 -B "$sdk" verify "$app_dir/build/note_app.zxa"` | Node 版本满足；无包可校验。此命令调用 SDK 的 `verify.mjs`。 |

### A / B / C 交叉构建命令（前置满足后执行，未运行 build/pack/verify）

从仓库根目录执行。`M3_OUT` 是已有的仓外空工作目录。每个候选沿用其 ID，v2 用版本号 2；不要为回退更换 ID。以下仅生成包，不执行安装。

```sh
set -e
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
    python3 -B "$sdk" pack "$app_dir" --id "$app_id" --name "喝水记录器 $candidate" --version "$version.0.0" --version-code "$version" --gray-levels 4
    python3 -B "$sdk" verify "$app_dir/build/note_app.zxa"
  done
done
```

工具链解锁后，记录各包的 SHA-256、包体积、两个载荷尺寸和新机浏览器 Wasm 回放；另行验证实机安装、更新与回退，以及中断写入后的恢复。
