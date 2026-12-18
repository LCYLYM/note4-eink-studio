# Studio Agent state

Read optional `task.agent_state` from the existing task response and task updates.
It is a snapshot, not a separate event stream. Older tasks and local/offline
adapters may omit it; keep the current UI fallback.

| Field | Meaning |
| --- | --- |
| `round` | Current model call number (0 before the first call). |
| `context.{used,limit,compactions}` | Estimated input usage and limit in tokens for the round, and cumulative compactions during this run. |
| `wiki.{revision,files,has_notes}` | Revision represented by the pinned wiki, manifest file count, and whether project notes exist. |
| `changeset.{base_rev,revision,status,files}` | Latest atomic operation, its resulting revision if saved, and manifest of `{path,action}` entries. Status: `checking`, `applied`, `rejected`, or `rolled_back`. |
| `checkpoint.{revision,at}` | Persisted work revision and Unix time in milliseconds. |
| `recovery[]` | Latest recovery events, oldest first. An event is `{round,at,kind,code?}`; `code` is machine-readable, not display copy. |

Event kinds: `context_compacted`, `model_retry`, `tool_failed`,
`changeset_rejected`, `changeset_rolled_back`, `interrupted`, `resumed`, and
`stalled`. Continue to use the top-level task state for running, paused,
completed and failed. See [AgentState](../server/src/agent-state.ts) for types.
