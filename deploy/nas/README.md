# Central session memory service

`service/central-node.mjs` (with `central-worker.mjs`) is the production Node
entry for a host that exposes `node:sqlite` and may not run Bun. It keeps the
SQLite database on persistent storage and reads bearer-token principals from a
mode-0600 JSON file.

The same code is bundled into the plugin as `lib/central-node.mjs`; the two
copies are byte-identical and must be changed together.

A NAS is not required: the same entry point runs on the machine that runs DSH
(loopback), or on any other Node host. This directory name only reflects the
reference deployment.
Copy `central-node.mjs` and `central-worker.mjs` next to each other, for example
into `/opt/dsh-session-memory/`.

## What it needs

- Node 24+ with `node:sqlite`.
- A persistent directory for the SQLite database and the token file.
- A base URL that **every device** can reach. Any transport works: a TLS
  reverse proxy in front of `127.0.0.1:8787` (Caddy, nginx, ...), or a private
  network such as Tailscale/WireGuard. The service does not depend on any
  specific provider, VPN or hostname.
- One bearer token per device. A token maps to `{"userId":"...","deviceId":"..."}`.
  The shared `userId` is what makes history common across devices.

## Configuration

Copy `dsh-session-memory-central.env.example` to your secret directory and set:

```text
SESSIONS_CENTRAL_HOST=127.0.0.1      # keep loopback behind a reverse proxy
SESSIONS_CENTRAL_PORT=8787
SESSIONS_CENTRAL_DB=/var/lib/dsh-session-memory/central.sqlite
SESSIONS_CENTRAL_TOKENS_FILE=/etc/dsh-session-memory/tokens.json
```

Token file shape (mode 0600, never in Git):

```json
{
  "token-for-laptop":  { "userId": "alice", "deviceId": "laptop" },
  "token-for-desktop": { "userId": "alice", "deviceId": "desktop" }
}
```

A remote bind (`0.0.0.0`) is refused when the token file is missing, malformed
or group/world readable. A single-token deployment may use
`SESSIONS_CENTRAL_TOKEN` together with `SESSIONS_CENTRAL_USER_ID` and
`SESSIONS_CENTRAL_DEVICE_ID` instead.

## Startup

- **systemd**: `dsh-session-memory-central.service` in this directory is a
  reference unit. It assumes the entry is at `/opt/dsh-session-memory/` and the
  environment file at `/etc/dsh-session-memory/central.env`; adjust both.
- **Container**: start the same entry point in a container with a persistent
  bind mount for the database and a read-only secret mount for the token file.
  Run exactly one instance per database. Do not start a second, untracked
  server next to it.
- After deployment, validate the host configuration and probe the endpoint from
  inside the network before declaring success.

## Security

`GET /healthz` is unauthenticated; `/v1/ingest` and `/v1/search` require
`Authorization: Bearer ...`. Remote binds without tokens are refused. The
service never logs tokens, authorization headers, request bodies or indexed
text. Terminate TLS at the proxy and keep the token file at mode 0600.

## Rollback

Stop only this service, restore the previous plugin bundle and profile pin
from the deployment record, then restart the profile that loaded it. Leave the
SQLite file in place; a previous read-only CLI can keep using it.
