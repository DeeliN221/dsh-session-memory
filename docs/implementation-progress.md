# Implementation status

Current state of the DSH session-memory work in this repository. This file
records what is implemented and what is still unverified; it is not a release
note.

## Implemented

- Native DSH plugin (`dsh-plugin/`): capture of direct user and final visible
  assistant text on accepted turns, and `agent/pre-step` recall that injects a
  bounded `session-reference` message with citations.
- Central index (`src/central-index.ts`, `src/central-server.ts` and the
  Node-only `service/central-node.mjs`): SQLite WAL, FTS5 with a CJK side
  index, token-principal identity, per-user scoping, current-session exclusion,
  bounded request bodies and bounded results.
- Client transport: bearer token, bounded timeout, durable `outbox.jsonl` with
  bounded exponential backoff, per-session cooldown, status counters, and a
  local `sessions recall-hook` fallback.
- CLI: `sessions recall-hook` and `sessions central-server` entry points.
- Deployment references: `deploy/nas/` (systemd unit and environment example)
  plus the central contract and acceptance documents.
- Tests: native hook tests, Node service tests, and the TypeScript central
  index/server tests.

## Verified locally

- Native hook tests, Node service tests and the TypeScript check pass in the
  development checkout.
- The central service answers `GET /healthz`, rejects unauthenticated
  ingest/search, isolates principals, excludes the current session, and keeps
  SQLite rows (including CJK search rows) across restart.

## Not yet verified

- A real cross-device recall: a turn written from one device and recalled from
  a different device. The acceptance table in `docs/end-to-end-acceptance.md`
  lists the pending rows.
- Failure and rollback paths on real devices.
- The network prerequisite itself is now documented in `dsh-plugin/README.md`:
  every device must reach the configured HTTPS endpoint (public reverse proxy
  or private VPN), and the plugin depends on no specific network.

## Notes

- The standalone `sessions` CLI keeps its own version line; see the version
  table in `dsh-plugin/README.md`.
- Nothing here should be read as a deployment or publication record for a
  particular host.
