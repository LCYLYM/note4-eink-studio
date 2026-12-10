# Device wire protocol

`../shared/protocol.json` is the single wire-state list. `tools/generate_protocol.py` creates `main/protocol.hpp`; production receipt enqueue/acknowledgements validate it and `runtime_snapshot` uses the generated running/stopped/completed names. `tests/protocol_dump.cpp` can be host-compiled to exercise that same contract.

## Transport

Verified HTTPS, per-device Bearer, exact configured origin for artifact downloads, no automatic redirects. Device-local templates do not depend on phone foreground or socket heartbeat. HTTP keepalive, default idle 15s / pending 2s polls, network/reconnect backoff up to 60s. Hello includes new random boot_id, connection_epoch, capabilities/readiness, `firmware` OTA identity, actual `observed` state, and bounded telemetry in readiness. `/api/device/hello` returns `server_time_ms` for fail-closed STOP cutoff when the device clock was unset, plus one-use short pairing code when unbound.

GET `/api/device/next?boot_id=...&connection_epoch=...` returns `{poll_after_ms,command}`. Work command fields: command_id/build_id/run_id/op(install/run/stop), scope, artifact_url, byte_length, created_at. System OTA is a separate `op:"ota"` command. Local emergency STOP rejects install/run/OTA commands whose creation time is no later than the persisted STOP cutoff; an interrupted pending ID also cannot resume. After explicit new command, local high-load policy still applies.

POST `/api/device/receipts`: original command/build/run plus boot/epoch/state/detail. Work producer sends actual sequence **created→downloading→verified→staged→activating→running**, with failure/cancel/stop/completed/duplicate branches. Offline spool is bounded; bad nonretryable 4xx are quarantined, not permanently placed at the head. Consumer must retain late history without state regression. OTA direct ack requires **accepted:true and late:false**; mere HTTP 200 never confirms readiness.

Runtime `completed` means a finished game, not lost device connection. Current state/last-known state differ; offline is never proof it is still running. A fresh local OK retry generates local-run identity and reports observation, not a fabricated cloud command.

## System OTA

Command `op:"ota"`, normal command/run IDs, build_id:null, `release:{release_id,version,model:"NOTE4-ESP32-S3",layout:"note4-16m-ota-v1",abi:1,url,byte_length,sha256}`. See `OTA.md` for slots and checks. User cancellation is polled through `/api/device/ota-status?command_id=...`; local STOP independently cancels even offline. New boot self-check → gateway-acknowledged ready → IDF valid → confirmed. Only the actually restored old firmware reports `rolled_back`. Initial artifacts and app-only OTA manifest are distinct.

## Work `.nd4a` container

Header is 12 bytes: ASCII `ND4A`, uint32LE manifest length, uint32LE payload length. Firmware validation currently requires manifest length 2..65536 bytes, exact total length `12 + manifest + payload`, and total payload bounded so the complete package is at most 4 MiB. `stage_download` also rejects declared lengths outside 14..4,194,304 bytes.

| ABI | template/kind | Payload contract |
| --- | --- | --- |
| 1 | `runner` | Payload exactly empty; character `fox` or `penguin`; jump input must allow `ok.short` and/or `gesture.wave`; fixed 50ms integer runner semantics. |
| 1 | `card` | 1..8 consecutive 400×300 4bpp pages; every page is exactly 60000 bytes; high nibble is the left pixel, 0 black / 15 white. |
| 2 | `reader` / `quiz` | 1..1024 pages encoded as `deflate4`; each compressed page is 1..65536 bytes and offsets are consecutive. `quiz` additionally allows at most 64 questions and derives its page count from the question count. |
| 3 | `js` | MicroQuickJS ES5 source at most 65536 bytes after subtracting optional frame assets; `app_id` is exactly 8 lowercase alphanumeric characters. Optional `ui.frame` assets allow at most 128 frames, with raw frame size exactly 30000 or 60000 bytes; compressed asset bytes occupy the payload tail. |

Runner numeric bounds are enforced by firmware: speed 1..16, jump 6..30, gravity 1..8, obstacle_every 160..800, lease_ms 1000..900000. Input mapping gates jump and acoustic capture; STOP cannot be remapped. UI sprites share `../shared/characters.json/.hpp` with web. System OTA SHA256 is image-integrity validation, not an application package hash.

## Enrollment and device setup

Maintainer prepares a unique short-lived enrollment per physical device; USB enroll stores service/id/code and generates the private device token locally before TLS registration. `/api/device/register` retries the same token idempotently and success clears the code.

The firmware-owned system page exposes Wi-Fi setup/status independent of the installed app. Wi-Fi AP setup changes only Wi-Fi configuration. Neither the AP page nor NFC contains device credentials. No production enrollment keys are shipped in this repository.
