# 统一作品声明 v1

M2 实现的是每日计数器：显示、三键、时钟和本地存储。两份喝水记录器 JSON 是同一作品的两个版本。声明只含数据，不携带任意脚本。Schema 保留触控、网络和语音能力名称，但 M2 没有对应的操作类型。TypeScript/JS 工作台和固件入口不变。

- `schema.json` / `validate.mjs`：验证声明字段、目标与最低运行时映射、参数边界和组件到动作的引用。
- `createUnifiedRuntime(app, host, runtimeVersion)` 是新机声明的 JS 参考运行时，不是原生播放器。宿主提供 `now()`（毫秒）、`load(appId)`（无记录时返回 `null`）及 `save(appId, json)`。调用 `key('up'|'down'|'ok')` 或 `tick()`，通过 `screen()` 获取显示模型。
- `generateLegacyShim(app, runtimeVersion)` 返回 `{ source, refresh, appId }`。使用已锁定的 Acorn 以 ES5 模式校验；需先运行 `npm --prefix server ci`。安装时应保留生成的 `appId`，不要用每次构建生成的新 ID；旧机按应用 ID 隔离 KV，工作状态位于 `unified_state`。仅替换源码不需要清理该键。

两端共用每日计数器解释规则。可调参数、计数、撤销及历史是独立于作品 JSON 的本地状态。日界线由 `utcOffsetMinutes` 定义；`lastDate` 记录按该偏移计算的整数纪元日。一旦进入更晚日期，归档上次活动日的日期、杯数和当时目标，再清空今日计数与撤销栈；跳过的日期不补空记录，时钟倒退不改档。最多保留声明指定的历史条数（1–60）和 99 次撤销。目标可调范围独立于计数上限（999）。

更新及回退应保持同一作品 ID、状态版本、日界线和兼容的参数定义。新默认值只用于无状态的安装；当前状态与声明不兼容或 JSON 损坏时显式报错，不覆盖原始数据。回放验证的是逻辑 KV 写入，不等同于旧机闪存已经落盘。
