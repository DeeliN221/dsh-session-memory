# Central session index

The central service is the cross-device SQLite/FTS boundary. Each device keeps
its local session store and sends only normalized final turns to the service
over HTTPS. The service does not call an LLM and never shares its SQLite file
over SMB or NFS.

## Reachability

Every device must be able to reach one base URL for the service. The plugin
ships no network assumption; any transport works:

- **Public TLS reverse proxy** in front of `127.0.0.1:8787` (Caddy, nginx, ...),
  with only the session-memory API path exempted from browser SSO and
  authenticated by the bearer token. This is the shape of the reference
  deployment.
- **Private network** (Tailscale, WireGuard, ...): bind the service to the VPN
  address or keep it on loopback behind a local proxy; no public exposure is
  required.

For the bundled Node service the endpoint is configured by the client's
`DSH_MEMORY_CENTRAL_URL`; the service itself only listens on the address given
by `SESSIONS_CENTRAL_HOST`. The service does not need a shared filesystem, a
particular VPN vendor, or a fixed hostname.

## Endpoints

- GET /healthz returns liveness only and does not expose indexed data.
- POST /v1/ingest accepts at most 100 bounded messages. The service replaces every body userId and deviceId with the principal authenticated by the bearer token.
- POST /v1/search accepts query, limit, cwd, profile, and excludeSessionId. There is no body-controlled user scope. Results are restricted to the token principal's user.

A non-loopback bind requires bearer authentication. The service reads the token
map from `SESSIONS_CENTRAL_TOKENS_FILE` (a mode-0600 JSON file) or from the
inline `SESSIONS_CENTRAL_TOKENS_JSON`. Each token maps to
`{"userId":"...","deviceId":"..."}`. A single-token deployment may use
`SESSIONS_CENTRAL_TOKEN` together with `SESSIONS_CENTRAL_USER_ID` and
`SESSIONS_CENTRAL_DEVICE_ID`. With no token, the service may bind only to
loopback.

Example process configuration:

    SESSIONS_CENTRAL_HOST=127.0.0.1
    SESSIONS_CENTRAL_DB=/srv/dsh-session-memory/central.sqlite
    SESSIONS_CENTRAL_PORT=8787
    SESSIONS_CENTRAL_TOKENS_FILE=/etc/dsh-session-memory/tokens.json

```json
{
  "token-for-laptop":  { "userId": "alice", "deviceId": "laptop" },
  "token-for-desktop": { "userId": "alice", "deviceId": "desktop" }
}
```

Keep the token map in a mode-0600 file or service secret store. The application
never logs tokens, authorization headers, request bodies, or indexed text.

## Storage and search

SQLite runs in WAL mode and creates messages, messages_fts, and the CJK side index. Ingest is idempotent by principal, session, turn, role, and content. Search uses parameterized FTS5 expressions and bm25(messages_fts)/bm25(messages_cjk_fts) with the real table names. FTS errors propagate as controlled request failures; there is no hidden LIKE fallback.

The database directory must be on persistent storage. Backups should copy the
SQLite database with its WAL handling or stop the service first. Restarting the
process must retain messages and CJK search results.
