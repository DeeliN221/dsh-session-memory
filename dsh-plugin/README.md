# dsh-session-memory

Native DeepSeek Harness plugin: it records what you actually asked and what the
assistant finally answered, then pulls the relevant earlier turns back into a
new turn when you refer to them. Recall works across devices only when you run
the small central index described below; the plugin itself ships no hosted
service and no deployment-specific configuration.

Version 0.3.10 is a native DeepSeek Harness plugin. It installs two hooks:

- `session/event` buffers one direct human message and the last visible
  assistant text per turn. After a completed or max-tokens `turn/end` it sends
  the pair to the configured index. Synthetic agent context, tool results,
  reasoning blocks, recall messages, aborted turns and failed turns are
  excluded.
- `agent/pre-step` recognizes a historical reference in the current direct user
  message (`上次`, `之前`, `last time`, `remember`, ...), queries the index
  before downstream request admission, and appends a bounded
  `session-reference` / `form: recall` message with session and device
  citations. `/recall ...`, `/history ...`, or `DSH_MEMORY_FORCE_RECALL=1`
  force a lookup. Ordinary turns are not queried, and one session recalls at
  most once every three turns.

Recall merges two searches: the current working directory first, then the
same query without the cwd filter. Devices therefore do not need the same
absolute mount path for cross-device recall; the scoped pass only sharpens
ranking and keeps nearby turns first.

## How a turn is captured and recalled

```text
device A (DSH)                                   device B (DSH)
  session/event -> final user + assistant text     agent/pre-step: historical question
        |                                                |
        | POST /v1/ingest (Bearer token)                 | POST /v1/search (Bearer token)
        v                                                v
                   central index (your host, SQLite + FTS5)
                     principal = {userId, deviceId}
                     search is scoped to the token's userId
```

The service stores only the normalized final turns. It never calls an LLM,
never shares its SQLite file over SMB/NFS, and exposes only three endpoints:
`GET /healthz`, `POST /v1/ingest`, `POST /v1/search`. Identity comes from the
bearer token, so a request body cannot widen or forge the read scope.

## What cross-device recall requires

The repository does not embed a network, a VPN, or a hostname. Any transport
works as long as **every device can reach the same HTTPS endpoint** and the
endpoint can reach the service:

1. A host that can run Node 24 and SQLite persistently. It can be the same
   machine that runs DSH (the client then uses `http://127.0.0.1:8787`), a NAS,
   a VPS, or a mini PC. A NAS is not required.
2. One base URL that every device can reach, for example
   `https://central.example.com/session-memory`. Common shapes:
   - **Same host**: `http://127.0.0.1:8787` for the local DSH profile; other
     devices use the host's LAN address or a VPN address (for example its
     Tailscale IP).
   - **Public reverse proxy**: TLS-terminating proxy in front of
     `127.0.0.1:8787`, with the session-memory path protected by the bearer
     token (browser SSO can be skipped for that path only).
   - **Private network**: Tailscale, WireGuard, or any VPN that gives each
     device an address for the host; bind the service to that interface or to
     `127.0.0.1` behind a local proxy. No public exposure is needed.
     The plugin does not depend on Tailscale or on any specific provider.
3. One bearer token per device, mapped by the service to
   `{"userId": "...", "deviceId": "..."}`. The same `userId` on all devices is
   what makes the history shared; `deviceId` identifies where a turn came from.
4. The same `DSH_MEMORY_USER_ID` in every DSH profile and a unique
   `DSH_MEMORY_DEVICE_ID` per device.

When the session search plugin enables `crossDevice.devices`, it can also use this service for explicit searches of synchronized messages. Both plugins must agree on user, device and profile. The central service receives search terms, date bounds and up to 32 configured device IDs. It filters by device before ranking the first 20 matches. The token stays on the host. Registering this adapter leaves automatic recall and capture in their configured modes.

If you skip the service, the plugin still works locally: capture queues into
`outbox.jsonl`, and recall falls back to the local `sessions recall-hook` CLI
(the `sessions` index of Claude Code, Codex, Pi and OpenCode history). That
fallback does **not** index DSH's own sessions, so a laptop that never runs the
central service cannot recall its own earlier DSH turns.

## Configuration

Set these variables in the DSH profile or process environment. The bundle patch
reads them through `cordis.patch.yml`; an unset value stays unset instead of
overriding the environment with an empty string.

| Variable                        | Meaning                                                                                                                        |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `DSH_MEMORY_USER_ID`            | Stable user principal, identical on all devices.                                                                               |
| `DSH_MEMORY_DEVICE_ID`          | Stable per-device name such as `laptop` or `desktop`.                                                                          |
| `DSH_MEMORY_CENTRAL_URL`        | Base URL of your central index, for example `https://central.example.com/session-memory`. Unset means local-CLI fallback only. |
| `DSH_MEMORY_CENTRAL_TOKEN`      | Bearer token for this device (a single-token deployment).                                                                      |
| `DSH_MEMORY_CENTRAL_TOKEN_FILE` | Mode-0600 JSON token map; the client selects the token matching its user and device.                                           |
| `DSH_MEMORY_STATE_DIR`          | Durable local queue and cooldown state. Defaults to `~/.local/state/dsh-session-memory`.                                       |
| `DSH_MEMORY_LOCAL_CLI`          | Optional local `sessions` binary for search fallback. Defaults to `~/.local/bin/sessions`.                                     |
| `DSH_MEMORY_TIMEOUT_MS`         | Central and local fallback deadline, bounded to 100–10000 ms.                                                                  |
| `DSH_MEMORY_FORCE_RECALL`       | Set to `1` to query every direct user turn.                                                                                    |

The client queues failed ingest batches in `outbox.jsonl`, retries them with
bounded exponential backoff, and records counters and error codes in
`status.json`. If central search fails, it invokes the local `sessions
recall-hook` boundary when configured. Queue files are mode 0600 and contain
the indexed text because they are the durable delivery buffer.

## Central service contract

The service accepts `GET /healthz`, `POST /v1/ingest` and `POST /v1/search`. A
non-loopback bind requires bearer authentication from `SESSIONS_CENTRAL_TOKENS_FILE`
or `SESSIONS_CENTRAL_TOKENS_JSON`. The token principal supplies `userId` and
`deviceId`; request body identity fields are discarded and cannot broaden the
read scope. Search excludes the current session and can be restricted to the
current working directory.

The service stores SQLite in WAL mode, persists across restart, supports the
existing CJK side index, uses parameterized FTS5 queries, and surfaces FTS
failures instead of silently switching to LIKE.

## Security and limits

- Tokens are printed nowhere: not in logs, authorization headers, request
  bodies or indexed text. Keep the token file at mode 0600 and out of Git.
- A hosted endpoint must terminate TLS; the bearer token is the only access
  control for the API path.
- This plugin recalls and cites. It does not resume a session, and it does not
  write into another device's archive.
- Cross-device end-to-end acceptance (a real turn on device A recalled on
  device B) is still pending; see `docs/end-to-end-acceptance.md`. Do not treat
  the health/Bearer checks as that acceptance.

## Installation

The bundle is loaded by the DSH profile patch in `cordis.patch.yml`. The
standalone CLI remains available through the `sessions` binary, including:

```sh
sessions recall-hook
```

The plugin has no UI and does not send session text to an LLM.

## Version lines

This repository carries two products with two independent version lines. They
do not track each other:

| Line                                                                                                     | Manifest                       | Version        | Tags                         | Managed by                                                          |
| -------------------------------------------------------------------------------------------------------- | ------------------------------ | -------------- | ---------------------------- | ------------------------------------------------------------------- |
| `sessions` — the standalone session search/resume CLI this fork came from (`nicknisi/sessions` upstream) | repository root `package.json` | `1.35.2-zzl.1` | `v1.34.x`                    | release-please (`.release-please-config.json`), plus `CHANGELOG.md` |
| `dsh-session-memory` — the DSH plugin in this directory                                                  | `dsh-plugin/package.json`      | `0.3.6`        | `v0.3.2`, `v0.3.4`, `v0.3.6` | cut by hand; release-please ignores this path                       |

So `1.35.2-zzl.1` is not a newer build of the plugin, and `0.3.10` is not an
older CLI. A `v0.3.x` tag releases this directory only.
