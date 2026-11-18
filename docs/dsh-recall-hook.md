# DSH native recall hook

The DSH plugin in dsh-plugin/lib/index.js is the production integration boundary. It uses the Host's committed event stream and agent waterfall; no wrapper process is required for normal DSH turns.

## Native lifecycle

1. session/event records turn/start, direct user/message, visible assistant/message, and turn/end.
2. A completed or max-token turn is normalized into user and assistant records. Only source.kind === "user" is accepted as direct human input. Assistant content keeps text blocks and drops reasoning, tool-call, and other blocks.
3. At agent/pre-step, the hook reads direct user messages, applies lexical history signals and the three-turn cooldown, then searches the central service with the current session excluded.
4. If hits exist, it appends a session-reference message with form: recall, bounded snippets, and per-hit citations. The downstream decision contains this message before the model request is admitted.

Transport errors are best effort. Capture writes to the durable outbox when ingest is unavailable. Recall falls back to the local sessions recall-hook boundary and then returns an ordinary turn if no index is available. No token, raw request body, or session text is written to logs.

## Explicit CLI boundary

The standalone command remains useful for testing and local fallback:

    bun run index.ts recall-hook

It reads one JSON object and emits one JSON object. The minimum request is:

    {"message":"查一下我们上次为什么采用这个方案"}

Optional fields are sessionId, profile, cwd, turnIndex, lastRecallTurn, force, scope (all or repo), and limit. The response contains triggered, reason, query, hits, and context.

A /recall or /history prefix is the native explicit entry point. The old CLI force field remains supported for deterministic checks.

## Safety properties

The hook excludes the current session from retrieval, does not index synthetic context or its own recall message, and does not block the model turn on central or local index failure. Cooldown state is persisted by session id in the plugin state directory so a restart cannot reset it.
