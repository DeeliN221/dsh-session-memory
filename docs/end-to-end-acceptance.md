# End-to-end acceptance

This document is the release evidence record for the native DSH memory hook.
Fill each row with the command, timestamp, and observed output during
deployment.

Prerequisite: every device must be able to reach the same central endpoint
(public TLS reverse proxy or private VPN), with one bearer token per device
mapped to the same `userId`. See `dsh-plugin/README.md`.

| Check            | Required evidence                                                                           | Status                                                                            |
| ---------------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Source tests     | Native hook tests, TypeScript check, central SQLite/FTS tests                               | verified: hook + service tests and the TypeScript check pass                      |
| Central service  | Persistent database path, authenticated health check, restart retention                     | verified: health 200, anonymous 401, scoped Bearer 200, WAL and restart retention |
| Device A capture | A real DSH turn writes unique text from a direct user message                               | pending                                                                           |
| Device B recall  | A new DSH session asks for the unique text and receives a cited session-reference snippet   | pending                                                                           |
| Isolation        | A different principal cannot search or ingest into the first principal's scope              | pending                                                                           |
| Failure path     | Central outage queues ingest and normal turns continue; local recall fallback is observable | pending                                                                           |
| Rollback         | Previous plugin/profile artifact and restore procedure verified                             | pending                                                                           |
| Delivery         | Commit and push contain source, bundle, deployment records, and this file                   | pending                                                                           |

## Real DSH acceptance procedure

1. Set distinct stable `DSH_MEMORY_DEVICE_ID` values on Device A and Device B,
   the same `DSH_MEMORY_USER_ID`, the shared central URL (for example
   `https://central.example.com/session-memory`), and each device's scoped
   bearer token loaded from a local `0600` token file.
2. Confirm the central service persists data and run the source acceptance
   checks before touching a DSH profile.
3. In a Device A DSH session, send a unique sentence containing a project term
   that is unlikely to occur elsewhere. Complete the turn and record the
   session id and time from the committed event log.
4. Start a new Device B DSH session, use `/recall` followed by the unique
   project term or a natural historical question, and save the model request or
   pre-step decision showing the injected session-reference source,
   `cross_session_recall` block, source session id, device id, and snippet.
5. Repeat with an ordinary non-historical question and verify no search request
   is issued.
6. Stop or firewall the central service, complete a normal turn, and verify the
   local outbox counter/status. Restore the service and verify delivery after
   retry.

The health, Bearer auth, SQLite WAL, restart, and reverse-proxy checks above are
protocol/deployment evidence. Synthetic HTTP requests are useful for protocol
checks but do not satisfy the cross-device acceptance rows. The final release
is accepted only when the cited snippet comes from a real committed DSH event
in the Device B session.

## Rollback

Keep the previous plugin bundle, profile patch, and service unit beside the
release artifact. To roll back, stop the affected DSH profile, restore the
previous bundle and patch under the profile edit protocol, verify
`dsh --profile web --dump-config`, then restart the profile. Leave the SQLite
database in place; the previous read-only CLI can continue using it.
