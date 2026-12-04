# Second-round acceptance — 2026-11-20

This candidate preserves the first-round runtime implementation. Its version
identifies expanded cross-device/native-tool evidence, not an extra daemon, an
extra API, or a claimed fix to the installed DSH core.

## What is verified

Two physical devices participated: a macOS laptop (Node 26) and a Linux
container on the central host (Node 24). Each ran an actual DSH
Cordis/AgentLoop with native JSONL persistence, session-query, FTS and memory
plugins. A deterministic LlmAdapter produced model responses; no paid or
provider model was called. The central host owned the isolated SQLite worker.
Loopback ephemeral ports were connected by temporary SSH forwarding; this is a
real network path, not a production network benchmark.

Both devices produced the same session id and user-event seq. Different
device/user identities retained distinct evidence IDs. Matching workspace names
did not authorize remote access. Explicit device/cwd mappings enabled
retrieval; workspace/time restrictions, same-device current-session exclusion,
cross-user denial, disconnected local-only fallback, authentication failure
without fallback, reconnect outbox delivery, replay idempotence, absence of
recursive capture, and cooldown/no duplicate injection were checked. Other-user
ingestion is confirmed as accepted before asserting that another principal
cannot find it.

Real pre-step session-reference events were persisted on both endpoints. Their
device/session/seq/evidenceId matched the originating endpoint's human FTS HTTP
search. This verifies the human HTTP service contract, not production browser
login or navigation. The custom FTS tool and the native session-query tools are
separate providers.

## Native failure and scoped core candidate

A read-only production SDK probe found a corrupt cold archive in an unrelated
workspace. Native SQLite search cold-decodes every persisted candidate before
filtering. A request-scoped cold-read patch reproduces and fixes this failure
mechanism in an isolated real SDK fixture, using the actual native tool
registrations. Corruption inside the requested scope still fails; unauthorized
reads remain rejected. Non-target persisted rows remain indexed and cursor
pagination works. Production runtime is not patched.

The source patch needs upstream review, target-version typecheck and full core
regression before a real runtime release. A JavaScript-equivalent patch and an
executable SDK regression are included in the internal evidence bundle. This
plugin version alone does not fix native `session_search`.

## Reproduction and evidence

The full evidence bundle (final report, frozen measurement plan, per-call JSON
outputs, performance arrays and the isolated configuration) belongs to the
deployment and is not shipped with the package. The public parts can be
reproduced with:

```sh
node --test dsh-plugin/test/
node --test service/
```

Fresh-process cold, local wrapped retrieval, local human HTTP, and
laptop→central paths are measured separately. The corpus and sample counts are
declared in the internal measurement plan. Remote latency includes actual
transport; it is not comparable to an in-process cache lookup.

## Remaining limits

No production switch, worker restart, live GUI/login test, merge, publish,
source retirement, archive repair, long-duration soak, full-production-scale
corpus, or multi-producer shared-state run. The semantic test uses a
pre-existing offline model cache; it does not time a download. Old
CLI/importers remain for corpora and devices not covered by shared native
capture. Old configuration and data paths are preserved for rollback.
