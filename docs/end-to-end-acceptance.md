# End-to-end acceptance

This document is the release evidence record for the native DSH memory hook. Fill each row with the command, timestamp, and observed output during deployment.

| Check | Required evidence | Status |
| --- | --- | --- |
| Source tests | Native hook tests, TypeScript check, central SQLite/FTS tests | verified: 9/9 Node tests; TypeScript, syntax, diff checks pass |
| NAS service | Persistent database path, authenticated health check, restart retention | verified: health 200, anonymous 401, scoped Bearer 200, WAL and restart retention |
| Mac capture | A real DSH turn writes unique text from a direct user message | pending |
| Work recall | A new DSH session asks for the unique text and receives a cited session-reference snippet | pending |
| Isolation | A different principal cannot search or ingest into the first principal's scope | pending |
| Failure path | Central outage queues ingest and normal turns continue; local recall fallback is observable | pending |
| Rollback | Previous plugin/profile artifact and restore procedure verified | pending |
| Delivery | Commit and Gitea push contain source, bundle, deployment records, and this file | pending |

## Real DSH acceptance procedure

1. Set distinct stable DSH_MEMORY_DEVICE_ID values on Mac and work, the same DSH_MEMORY_USER_ID, the NAS URL `https://hermes-agent.nas.xbugs.site/session-memory`, and each device's scoped bearer token loaded from a local `0600` token file. The NAS service itself uses `http://127.0.0.1:8787`.
2. Confirm NAS persistence and run the source acceptance checks before touching a DSH profile.
3. In a Mac DSH session, send a unique sentence containing a project term that is unlikely to occur elsewhere. Complete the turn and record the session id and time from the committed event log.
4. Start a new work DSH session, use /recall followed by the unique project term or a natural historical question, and save the model request or pre-step decision showing the injected session-reference source, cross_session_recall block, source session id, device id, and snippet.
5. Repeat with an ordinary non-historical question and verify no search request is issued.
6. Stop or firewall the NAS service, complete a normal turn, and verify the local outbox.jsonl counter/status. Restore the service and verify delivery after retry.

The NAS health, Bearer auth, SQLite WAL, restart, and Caddy route checks above are protocol/deployment evidence. Synthetic HTTP requests are useful for protocol checks but do not satisfy the Mac-to-work acceptance row. The final release is accepted only when the cited snippet comes from a real committed DSH event in the new work session.

## Rollback

Keep the previous plugin bundle, profile patch, and service unit beside the release artifact. To roll back, stop the affected DSH profile, restore the previous bundle and patch under the profile edit protocol, verify dsh --profile web --dump-config, then restart the profile. Leave the SQLite database in place; the previous read-only CLI can continue using it.
