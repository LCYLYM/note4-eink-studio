# 统一作品声明 v1

M2 实现的是每日计数器：显示、三键、时钟和本地存储。两份喝水记录器 JSON 是同一作品的两个版本。声明只含数据，不携带任意脚本。Schema 保留触控、网络和语音能力名称，但 M2 没有对应的操作类型。TypeScript/JS 工作台和固件入口不变。

- `schema.json` / `validate.mjs`：验证声明字段、目标与最低运行时映射、参数边界和组件到动作的引用。
- `createUnifiedRuntime(app, host, runtimeVersion)` 是新机声明的 JS 参考运行时，不是原生播放器。宿主提供 `now()`（毫秒）、`load(appId)`（无记录时返回 `null`）及 `save(appId, json)`。调用 `key('up'|'down'|'ok')` 或 `tick()`，通过 `screen()` 获取显示模型。
- `generateLegacyShim(app, runtimeVersion)` 返回 `{ source, refresh, appId }`。使用已锁定的 Acorn 以 ES5 模式校验；需先运行 `npm --prefix server ci`。安装时应保留生成的 `appId`，不要用每次构建生成的新 ID；旧机按应用 ID 隔离 KV，工作状态位于 `unified_state`。仅替换源码不需要清理该键。

两端共用每日计数器解释规则。可调参数、计数、撤销及历史是独立于作品 JSON 的本地状态。日界线由 `utcOffsetMinutes` 定义；`lastDate` 记录按该偏移计算的整数纪元日。一旦进入更晚日期，归档上次活动日的日期、杯数和当时目标，再清空今日计数与撤销栈；跳过的日期不补空记录，时钟倒退不改档。最多保留声明指定的历史条数（1–60）和 99 次撤销。目标可调范围独立于计数上限（999）。

更新及回退应保持同一作品 ID、状态版本、日界线和兼容的参数定义。新默认值只用于无状态的安装；当前状态与声明不兼容或 JSON 损坏时显式报错，不覆盖原始数据。回放验证的是逻辑 KV 写入，不等同于旧机闪存已经落盘。

## V4.0 双目标界面起点（有限状态界面）

`quality-project.mjs` 是独立于上述每日计数器的界面起点，不扩展已发布的声明 Schema。每行 `[title, value, up, down, ok]` 表示一个状态；模型使用命名键和命名目标，编译后才转换为行索引。目标指向当前状态表示无操作。额外的每状态仪表视图元组 `[label, unit, amount, max, icon, note, okIcon]` 记录两端共享的显示语义；`max=0` 表示状态文本而非仪表。三个实体键在两端有相同的语义；预览不依赖触控、网络或新机独有能力。标签目前限显式支持的 ASCII 子集。NOTE4 使用紧凑面板，NOTE Next 使用纵向仪表、独立状态区和可用动作区，不比较两端像素是否相等。

小游戏另支持房间网格视图。模型在命名状态之外提供 3×4 地图（房间字母、`#` 墙），`resolveRoomGrid` 从中派生玩家、宝箱与获胜状态；移动须经过邻接格，上/下键与屏幕方向一致，获胜后的重新开始不受邻接限制。两端回放检查玩家图元确实换格并到达宝箱，而非仅检查标题变化。仪表视图仍由起点提供。

先用可编译到 wasm32 的 Clang（包含 wasm-ld），并创建输出目录：

```sh
NOTE_WASM_CC=/path/to/clang node tools/dual-quality-benchmark.mjs --output=<existing-directory>
```

加 `--live` 并通过进程环境提供 `MODEL_NAME`、`MODEL_API_KEY`、`MODEL_BASE_URL` 可评估弱模型生成状态表，模型不需要重写任何目标渲染器。可同时加 `--diagnose-numeric` 记录旧数字索引提示的拒绝原因。离线回放从真正的 `.nd4a` 载荷取出 ES5 在 NOTE4 WASM 运行，第二端执行独立的 C/Wasm 帧核心；两端检查声明中的每个按键结果、画面变化、非空白、边界和关键内容区是否有墨迹。另输出独立的 `*-sdk` 源码目录，供 [SDK 0.5.1 构建流程](../../docs/m3-abc-comparison.md)使用：对目录执行 SDK 的 `build --target both`、`pack`、`verify`。独立 `*-preview.wasm` 不是 SDK 包浏览器载荷，不能用于安装。

这三个界面起点验证内存状态与渲染；不声称持久化、升级、断网重启或回退已通过，也不替代每日计数器的 8 场景测试。
