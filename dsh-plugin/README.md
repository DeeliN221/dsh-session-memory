# dsh-session-memory

仓库：[DeeliN221/dsh-session-memory](https://github.com/DeeliN221/dsh-session-memory/tree/main/dsh-plugin) · 安装：`dsh plugin --profile web add @deelin221/dsh-session-memory@0.3.4`（GitHub Packages 私有 scope 包）。

Version 0.3.4 is a native DeepSeek Harness plugin. It installs two hooks:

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

## Version lines

This repository carries two products with two independent version lines. They do not track each other:

| Line | Manifest | Version | Tags | Managed by |
| --- | --- | --- | --- | --- |
| `sessions` — the standalone session search/resume CLI this fork came from (`nicknisi/sessions` upstream) | repository root `package.json` | `1.34.1-zzl.1` | `v1.34.x` | release-please (`.release-please-config.json`), plus `CHANGELOG.md` |
| `dsh-session-memory` — the DSH plugin in this directory | `dsh-plugin/package.json` | `0.3.4` | `v0.3.2`, `v0.3.4` | cut by hand; release-please ignores this path |

So `1.34.1-zzl.1` is not a newer build of the plugin, and `0.3.4` is not an older CLI. A `v0.3.x` tag releases this directory only.

## Published artifact

The installed package is `@deelin221/dsh-session-memory@0.3.4` from `npm.pkg.github.com`, not this directory as-is. It is built from `dsh-plugin/` by `dsh-nas-stack/scripts/publish-fork.sh`, which stages the declared `files` set and then stamps the private scope:

| Published path | Origin | Committed here? |
| --- | --- | --- |
| `lib/*.js`, `cordis.patch.yml`, `icon.svg`, `README.md`, `LICENSE`, `SHARED-RETRIEVAL.md`, `FOLLOWUP_VALIDATION.md` | this directory, byte for byte | yes |
| `index.js` | publish-time root mirror: `export * from './lib/index.js'` | no — publish-time |
| `cordis.patch.yml` `name:` | re-stamped to `@deelin221/dsh-session-memory`; the `id:` row stays flat (a scoped YAML id is a parse error) | yes, flat |
| `package.json` | scoped name, publish-time version, `publishConfig`, `main`/`exports` repointed at the root mirror, `files` recomputed, `@deepseek-ai/*` peers removed (host-provided) | yes, flat |

There is no build step: `lib/*.js` is hand-written runtime and is committed as-is, so the published runtime is the committed tree plus the transform above. Reproduce the artifact without publishing:

```sh
git archive HEAD:dsh-plugin | tar -x -C /tmp/smem-src
publish-fork.sh /tmp/smem-src @deelin221/dsh-session-memory 0.3.4 --dry-run --skip-build
```

That staging tree diffs against the published 0.3.4 install copy in one line only: the artifact carries an empty `"peerDependenciesMeta": {}` left by an older revision of the packaging script. Nothing else differs, and the 0.3.3 → 0.3.4 step changed no runtime file.

