# dsh-session-memory

仓库：[DeeliN221/dsh-session-memory](https://github.com/DeeliN221/dsh-session-memory/tree/main/dsh-plugin) · 安装：`dsh plugin --profile web add ./dsh-session-memory-0.3.2.tgz`（Release 产物）。

Version 0.3.2 is a native DeepSeek Harness plugin. It installs two hooks:

- session/event buffers a direct human message and the last visible assistant text for a turn. On a successful turn/end, it sends the pair to the central index. Synthetic agent context, tool results, reasoning blocks, recall messages, aborted turns, and failed turns are excluded.
- agent/pre-step recognizes a historical reference in the current direct user message, queries the central index before downstream request admission, and appends a bounded form: recall user message with session and device citations. /recall ..., /history ..., or DSH_MEMORY_FORCE_RECALL=1 force a lookup.

The injected message is returned through the agent decision and is not appended as a new direct user turn. Its source is session-reference with form: recall, so the capture hook does not recurse.

## Configuration

Set these variables in the DSH profile or process environment:

| Variable | Meaning |
| --- | --- |
| DSH_MEMORY_USER_ID | Stable user principal used for client metadata. |
| DSH_MEMORY_DEVICE_ID | Stable device name such as mac or work. |
| DSH_MEMORY_CENTRAL_URL | NAS service base URL, for example https://hermes-agent.nas.xbugs.site/session-memory. |
| DSH_MEMORY_CENTRAL_TOKEN | Bearer token scoped by the NAS service to one user principal. |
| DSH_MEMORY_CENTRAL_TOKEN_FILE | Optional mode 0600 JSON token-principal map; the client selects the token matching its user and device. |
| DSH_MEMORY_STATE_DIR | Durable local queue and cooldown state. Defaults to ~/.local/state/dsh-session-memory. |
| DSH_MEMORY_LOCAL_CLI | Optional local sessions binary for search fallback. |
| DSH_MEMORY_TIMEOUT_MS | Central and local fallback deadline, bounded to 100–10000 ms. |
| DSH_MEMORY_FORCE_RECALL | Set to 1 to query every direct user turn. |

The client queues failed ingest batches in outbox.jsonl, retries them with bounded exponential backoff, and records counters and error codes in status.json. If central search fails, it invokes the local sessions recall-hook boundary when configured. Queue files are mode 0600 and contain the indexed text because they are the durable delivery buffer.

## Central service contract

The NAS service accepts GET /healthz, POST /v1/ingest, and POST /v1/search. A remote bind requires bearer authentication. The token principal supplies userId and deviceId; request body identity fields are discarded and cannot broaden the read scope. Search excludes the current session and can be restricted to the current working directory.

The service stores SQLite in WAL mode, persists across restart, supports the existing CJK side index, uses parameterized FTS5 queries, and surfaces FTS failures instead of silently switching to LIKE.

## Installation

The bundle is loaded by the DSH profile patch in cordis.patch.yml. The standalone CLI remains available at /data/dsh/bin/sessions, including:

    /data/dsh/bin/sessions recall-hook

The plugin has no UI and does not send session text to an LLM.
