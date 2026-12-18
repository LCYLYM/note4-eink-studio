# Studio Agent state

Read optional `task.agent_state` from `GET /api/ai/tasks/:id` or the
SSE `message` events at `GET /api/ai/tasks/:id/events`. It becomes available
as soon as the server Agent checkpoints.
It is a snapshot, not a separate event stream. Older tasks and local/offline
adapters may omit it; keep the current UI fallback.

| Field | Meaning |
| --- | --- |
| `round` | Current model call number (0 before the first call). |
| `context.{used_tokens,budget_tokens,compactions,pinned}` | Estimated input usage and limit in tokens for the round, cumulative compactions, and whether project memory was pinned. |
| `context.deduped_tokens?` | Estimated tokens saved in this round's retained window by replacing older identical read receipts with short markers. The latest full receipt and all tool-call IDs remain in the model window. |
| `wiki.{revision,files,has_notes}` | Revision represented by the pinned wiki, manifest file count, and whether project notes exist. |
| `project_wiki` | Durable wiki snapshot: `revision`, `purpose` (work title), `documents[]` with `path,bytes`, `files[]` with `path,role,bytes,hash,last_changed_round?`, and `last_green_rev?`. For a virtual project without an active task, use `project_wiki` on `GET /api/works/:id`. |
| `plan[]` | Same step objects as existing `task.plan`: `id,title,verify_case,status,verified_rev?`, plus optional human-readable `acceptance`. Use `verify_case` when `acceptance` is absent. |
| `changeset.{base_rev,revision,status,files}` | Latest atomic operation, its resulting revision if saved, and manifest of `{path,action}` entries. Status: `checking`, `applied`, `rejected`, or `rolled_back`. |
| `checkpoint.{revision,at}` | Persisted work revision and Unix time in milliseconds. |
| `recovery[]` | Latest recovery events, oldest first. An event is `{round,at,kind,code?}`; `code` is machine-readable, not display copy. |
| `follow_up?` | Post-completion evidence for the exact saved `target.{work_id,revision,evidence,require_green}`. Includes `status` (`pending`, `verified`, `blocked`, `stopped`), `last_known`, `stop_when`, `observe_until`, and optional `next_check_at`, `checked_at`, and `proposal`. Timestamps are Unix milliseconds. |
| `repair?` | A paused editing task's bounded contract repair: `proposal_id`, `target.{work_id,revision}`, `status` (`guidance`, `pending`, `applied`, `rejected`, `stopped`), `requires_approval:true`, `files[]` (path/action), `diagnostics[]`, `evidence`, `proposed_at`, `expires_at`, and optional `applied_revision`. Independent of `follow_up`. |

Event kinds: `context_compacted`, `model_retry`, `tool_failed`,
`changeset_rejected`, `changeset_rolled_back`, `interrupted`, `resumed`, and
`stalled`. Continue to use the top-level task state for running, paused,
completed and failed. See [AgentState](../server/src/agent-state.ts) for types.
File hashes are opaque content fingerprints. An absent `last_changed_round`
means the file change wasn't attributed to an Agent round.
JavaScript files may include up to 12 top-level `symbols`, not their source.
Virtual-project wikis may include up to 24 `contracts` with
`{kind,from,to,line,symbol?}` describing cross-file ES5 globals, virtual file
references, and store reader/writer links. Store keys and values are not
included. Atomic changesets check for references to removed project symbols or
files and store readers left without their previous writer before the WASM
gate. This is static analysis of shared ES5 globals and statically identifiable
paths and keys, not a resolver for computed references or external modules.
The snapshot has at most 12 files/documents and 12 recovery events. It does not
include prompts, project file bodies, tool arguments, or credentials.

Follow-up does not change the top-level `completed` state or add a chat reply.
The task SSE still closes on completion; read later follow-up changes from
`GET /api/ai/tasks/:id`. A client that is already showing the task can refresh
at `next_check_at` and announce only materially new outcomes. Do not treat
`pending` or a moved check time as a new progress message.

The platform rechecks only the saved revision using fixture-only WASM/compile
and, where relevant, its green marker. Task completion schedules the first
check; temporary engine failures use bounded retry delays. It stops on a confirmed outcome, a
replaced/cancelled/archived target, or the end of the five-minute local
observation window. `POST /api/ai/tasks/:id/cancel` stops a pending check
without cancelling the completed task. A `review_repair` proposal requires a
new, explicit user request; the scheduler never edits, publishes, or performs
external actions.

## SDK context and read-only migration proposals

Optional `task.agent_state.sdk` and `project_wiki.sdk` record resolved
`source_abi`, registry `current_abi`, and `registry_version` when available
(`abi` and `version` are aliases). This is `spec.js.sdk_abi`, not the ND4A
container ABI. Agent rounds pin the SDK identity even without virtual files.
If the SDK identity changes on resume or between rounds, the Agent drops the
old model transcript and summary, retains user requirements, and emits
`resumed` with code `SDK_CONTEXT_REBUILT`. It does not replay old tool calls.

The Wiki projects `work.lineage` (including verified root, parent and immutable
import ABI when present) and `work.sdk_migration` from the shared
`docs/v35-sdk-adapters-lineage-api.md` contract. It does not infer verified
ancestry from content digests. For statically identifiable public
`net.request` calls, `project_wiki.adapters` lists matching registry IDs,
browser permission, method, response schema and limits; computed requests
are not inferred. None of these fields include credentials, request URLs,
payloads, or import/remix tokens.

`preview_sdk_migration` takes exact `work_id`, `base_rev` and `to_abi` (the
registry's current ABI). Optional `task.agent_state.sdk_migration` publishes
the read-only planner's `source_rev`, `from_abi`, `to_abi`, affected
files, compatibility guidance and local Finish Gate evidence. There is no
apply token or Agent apply tool; use the explicit Studio SDK migration flow.
When the SDK planner is not wired in, the Agent returns guidance with
`verification_unavailable` and does not guess at a candidate. Ordinary
Agent writes reject unknown/removed direct SDK references before saving;
supported aliases are advisory, and SDK ABI changes require the Studio flow.

## Contract repair

Each diagnostic is `{kind,path,line,related_paths,symbol?}`. The kind is
`symbol`, `file`, or `store`; paths and 1-based source lines are evidence
for the affected reference. At most 12 files and eight diagnostics are public;
no file contents or store keys are returned. Evidence is `not_checked`,
`finish_gate_passed`, `finish_gate_failed`, or `verification_unavailable`.
The server can prepare a candidate for one unambiguous identifier-only rename
and its static direct callers. Other contract failures provide guidance; no
replacement is guessed for ambiguous symbols, file paths or storage keys.

Read the proposal via normal task GET/SSE. Only `pending` with
`finish_gate_passed` is approvable. An explicit user decision sends
`POST /api/ai/tasks/:id/repair/approve` or
`POST /api/ai/tasks/:id/repair/reject` with `{"base_rev": N, "proposal_id": "..."}`
(both must match the snapshot). Both return the normal task snapshot; stale or
otherwise inapplicable decisions return HTTP 409. A `guidance` proposal has
diagnostics only and can be dismissed, not automatically applied. An expired
proposal is not actionable, even if the last snapshot still says `pending`.
Approval reruns the isolated gate before saving one revision. The task stays
`paused` with `repair.status: "applied"` and `applied_revision`; refresh the
work explicitly and offer resume for any outstanding acceptance. Rejection
leaves the task paused with `repair.status: "rejected"` and no work change.
Never approve from a poll or an Agent tool. Existing `follow_up.proposal`
remains advisory.

## V4.0 target-scoped verification and recovery

`task.agent_state.targets` and `work.project_wiki.targets` are optional maps
keyed by `note4-nd4a` and `next-zxa`. Every entry includes
`{work_id, rev, target}`. Only join an entry to the exact selected work
and revision. The map covers at most the two known targets. A missing entry
means the Agent did not report that target, not that the target passed.
The entry's `verification` is `reported` when the shared inspector
returned a matching target snapshot, or `verification_unavailable` when
the hook is absent, fails, or returns mismatched coordinates. `reported`
alone does not mean any check passed.

The optional `capability` reports build support independently from proof,
omitting toolchain details. Build and execution `evidence` uses the canonical
[`v40-dual-target-api.md`](v40-dual-target-api.md) shape:
`{target, rev, level, checks, digest, recorded_at}`, retrieved by
`{work_id, rev, target}`. Agent/Wiki only copies the proof when it matches
the selected build's full key and artifact digest. It includes at most 32
checks with bounded IDs/status/codes, no free-text diagnostics, artifact URLs
or device authority. Use the SDK target routes for full build records and
delivery status. Match all three coordinates, not just the revision.
`static`, `simulated` and `browser_wasm` are never `native_device` evidence.
Do not infer build or device evidence from Agent checkpoint or recovery metadata.

Opted-in unified works may carry `semantic_state: {schema_version, digest}`
from the shared inspector, not a copy of model data or private runtime state.
Their one plan uses the exact same named acceptance case on both targets,
including namespaced replay IDs such as `daily-counter.undo`. The NOTE4
Finish Gate still runs. NOTE4 can prove a case through a local Playtest or
an exact-artifact execution replay. Next must prove it through execution,
and both reports must agree on the semantic-state identity. The inspector's
`CHECKS_BLOCKED` appears as `checks_blocked: true` next to matching evidence:
a failed or incomplete required replay blocks acceptance even if the plan's
named case passed. Static/package checks do not satisfy it. Verified
unified plan steps add `verified_targets` (up to two exact target keys);
each target verified through replay includes its artifact `digest`.
If the artifact changes at the same revision, the old proof is historical,
not verification of the replacement build. The Agent never edits generated target sources or opts
an ES5 project into the unified model; make model changes through Studio.

Each Agent target entry may include `last_green_rev` (the target's last known
good **local check**, not a device receipt), `migration` (the revision-bound
SDK migration record summary), and `rollback: {source_rev, requires_approval:true}`
(a historical candidate, not an executable decision or a publish receipt).
Scoped entries in `task.agent_state.recovery` include
`target: {work_id, rev, target}`. Unscoped events concern the conversation
only. Existing V3.x gate, follow-up, repair, migration and last-green fields
remain compatible and apply only to the legacy NOTE4 path; never use them
to populate Next evidence or approve a Next rollback. The Agent adds no
device authority, build credentials, raw source, or confirmation tokens.
