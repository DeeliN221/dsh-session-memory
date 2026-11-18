# NAS central session index

The first cross-device phase keeps a small HTTP service on NAS. Workers retain their local session files and asynchronously POST normalized user and assistant turns to the service. The service stores raw turns in SQLite WAL mode and indexes the text with FTS5. It never shares the SQLite file over SMB or NFS and does not call an LLM on the ingest or search path.

Endpoints:
- GET /healthz — liveness, no auth required.
- POST /v1/ingest — body contains a messages array; idempotent by device, session, turn, role and content.
- POST /v1/search — body contains query, optional userId and limit.

Set SESSIONS_CENTRAL_TOKEN on NAS and workers use Authorization: Bearer. The service should bind to the private DSH network, keep the database under /data/dsh, and expose only health publicly if a reverse proxy is needed. Worker ingestion and search are best-effort.
