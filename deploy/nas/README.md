# NAS central session memory service

service/central-node.mjs is the production Node entry for NAS hosts that expose node:sqlite but do not run Bun. It keeps the SQLite database under the persistent /data/dsh/state volume and reads bearer token principals from a mode 0600 JSON file.

## Configuration

Copy dsh-session-memory-central.env.example to the profile secret directory as dsh-session-memory-central.env. Create dsh-session-memory.tokens.json in the same directory with this shape:

    {
      "token-value": { "userId": "zzl", "deviceId": "mac" }
    }

Generate token values with a local cryptographic random source and do not put them in Git, shell history, logs, or the acceptance document. The service rejects a remote bind when the token file is absent, malformed, or group/world readable.

## Startup

Install dsh-session-memory-central.service in the host's service supervisor only after confirming the host's Node path and the persistent volume. The service must listen on the NAS address reachable from Mac and work; GET /healthz is unauthenticated, while /v1/ingest and /v1/search require Authorization: Bearer ... .

For the current DSH container deployment, use the existing NAS supervisor or compose entry that owns nas-dsh-zzl; do not start a second untracked server. Record the owner, bind, volume, token-file path, health result, and rollback command in docs/end-to-end-acceptance.md.

## Rollback

Stop and disable only this central service, restore the previous plugin bundle and profile pin from the deployment record, then restart nas-dsh-zzl if the plugin was loaded there. The SQLite file is retained for rollback and must not be deleted as part of a code rollback.
