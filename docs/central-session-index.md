# NAS central session index

The NAS service is the cross-device SQLite/FTS boundary. Mac and work keep their local session stores and send normalized final turns over HTTPS or the private DSH network. The service does not call an LLM and never shares its SQLite file over SMB or NFS.

## Endpoints

- GET /healthz returns liveness only and does not expose indexed data.
- POST /v1/ingest accepts at most 100 bounded messages. The service replaces every body userId and deviceId with the principal authenticated by the bearer token.
- POST /v1/search accepts query, limit, cwd, profile, and excludeSessionId. There is no body-controlled user scope. Results are restricted to the token principal's user.

Remote binds require SESSIONS_CENTRAL_TOKENS, a JSON object mapping opaque bearer tokens to {"userId":"...","deviceId":"..."}. A single-token deployment may use SESSIONS_CENTRAL_TOKEN together with SESSIONS_CENTRAL_USER_ID and SESSIONS_CENTRAL_DEVICE_ID. With no token, the service may bind only to loopback.

Example process configuration:

    SESSIONS_CENTRAL_HOST=0.0.0.0
    SESSIONS_CENTRAL_DB=/data/dsh/sessions/central.sqlite
    SESSIONS_CENTRAL_PORT=8787
    SESSIONS_CENTRAL_TOKENS='{"token-for-mac":{"userId":"zzl","deviceId":"mac"},"token-for-work":{"userId":"zzl","deviceId":"work"}}'

Keep the token map in a mode-0600 environment file or service secret store. The application never logs tokens, authorization headers, request bodies, or indexed text.

## Storage and search

SQLite runs in WAL mode and creates messages, messages_fts, and the CJK side index. Ingest is idempotent by principal, session, turn, role, and content. Search uses parameterized FTS5 expressions and bm25(messages_fts)/bm25(messages_cjk_fts) with the real table names. FTS errors propagate as controlled request failures; there is no hidden LIKE fallback.

The database directory must be on persistent NAS storage. Backups should copy the SQLite database with its WAL handling or stop the service first. Restarting the process must retain messages and CJK search results.
