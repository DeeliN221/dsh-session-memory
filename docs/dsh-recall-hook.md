# DSH recall-hook

This fork adds a small, deterministic recall boundary for DSH Host integration.

## Protocol

Run:

    bun run index.ts recall-hook

The command reads one JSON object from stdin and writes one JSON object to stdout.
The minimum request is:

    {"message":"查一下我们上次为什么采用这个方案"}

Optional fields are sessionId, profile, cwd, turnIndex, lastRecallTurn, force,
scope (all or repo) and limit.

The response contains triggered, reason, query, hits and context.
context is empty when no historical lookup is needed or no result is found.
When results exist, it is wrapped in <cross_session_recall> and includes the
session id, date, source path and at most two matching message snippets per hit.

## Trigger policy

The hook uses local lexical rules and never calls an LLM to decide whether to
search. It recognizes Chinese and English historical references, skips generic
messages such as 继续, and applies a three-turn cooldown unless force is set.
Search uses the fork's existing message-level SQLite FTS5 index.

## DSH Host integration

The Host should call this command immediately before turn/start, passing the
current user message and the current session metadata. If context is non-empty,
append it as a bounded historical-reference block for that turn. The call must
be best-effort: malformed input, an unavailable index, or a timeout should produce
an empty result and must never block the normal turn.

The command does not install itself into a DSH profile or mutate any running DSH
instance. Host wiring remains a separate deployment step.
