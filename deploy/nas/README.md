# NAS central session memory service

service/central-node.mjs is the production Node entry for NAS hosts that expose node:sqlite but do not run Bun. It keeps the SQLite database under the persistent /data/dsh/state volume and reads bearer token principals from a mode 0600 JSON file.

## Configuration

Copy dsh-session-memory-central.env.example to the profile secret directory as dsh-session-memory-central.env. Create dsh-session-memory.tokens.json in the same directory with this shape:

    {
      "token-value": { "userId": "zzl", "deviceId": "mac" }
    }

Generate token values with a local cryptographic random source and do not put them in Git, shell history, logs, or the acceptance document. The service rejects a remote bind when the token file is absent, malformed, or group/world readable.

## Startup on the current NAS

The production owner is Dockge Compose project `nas-dsh-zzl`, service `dsh`, using `/usr/local/bin/docker` and the persistent bind `/volume1/docker/dockge/nas-dsh-zzl/data:/data`. The DSH plugin starts `service/central-node.mjs` in the same Node process when `DSH_MEMORY_CENTRAL_SERVER=1`; it listens on `0.0.0.0:8787`, stores SQLite at `/data/dsh/state/dsh-session-memory.sqlite`, and reads `/run/secrets/dsh-session-memory.tokens.json`. The Compose environment also sets the NAS client URL to `http://127.0.0.1:8787`.

The external Mac/work URL is `https://hermes-agent.nas.xbugs.site/session-memory`. The existing Caddy gateway routes this path to `nas-dsh-zzl:8787`. A request carrying a Bearer token skips browser SSO at this path and is authenticated by the central service; requests without a Bearer token continue through Authelia. GET /healthz is unauthenticated at the central service, while /v1/ingest and /v1/search require Authorization: Bearer ... .

Validate the expanded Compose file, run `dsh --profile web --dump-config`, validate/reload Caddy, and probe the endpoint from inside the DSH container before recording a restart as successful. The systemd unit in this directory is a reference for a host-owned deployment; it is not installed on this NAS. Do not start a second untracked server.

## Rollback

Stop and disable only this central service, restore the previous plugin bundle and profile pin from the deployment record, then restart nas-dsh-zzl if the plugin was loaded there. The SQLite file is retained for rollback and must not be deleted as part of a code rollback.
