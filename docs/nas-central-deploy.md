# NAS 中央会话索引部署记录

- 部署时间：2026-11-18 19:07–19:21 +08:00
- 结果：已部署，容器 healthy，中央索引 healthz/鉴权/查询均通过
- 本文不含任何 token、Authorization 头或请求正文

## 1. 结论与入口

| 项目 | 值 |
| --- | --- |
| 持久入口 | 现有 Dockge Compose 项目 `nas-dsh-zzl` / 服务 `dsh` |
| 容器 | `nas-dsh-zzl`，镜像 `local/dsh-nas:0.2.2-rc.1-home-20261108-r3` |
| 中央服务 | 由 DSH 进程内加载的 `dsh-session-memory` bundle 启动，监听 `0.0.0.0:8787` |
| 容器内健康检查 | `http://127.0.0.1:8787/healthz` → `200 {"ok":true}` |
| 跨设备入口 | `https://hermes-agent.nas.xbugs.site/session-memory`（Caddy → `nas-dsh-zzl:8787`） |
| SQLite | `/data/dsh/state/dsh-session-memory.sqlite`（WAL），重启前后均为 15 条消息 |
| token 文件 | `/data/dsh/profiles/web/secrets/dsh-session-memory.tokens.json`，mode `0600` |
| token principal | 3 个：`zzl/nas`、`zzl/mac`、`zzl/work` |
| 服务状态 | `healthy`，`RestartCount=0`，启动于 `2026-11-18T19:15:10+08:00` |

没有启动第二个无记录的 server：中央服务与 `nas-dsh-zzl` 的 DSH 进程同生命周期，随容器重建启动，受 Compose 的 restart/healthcheck 管理。

```text
Mac / work DSH
      |
      | Bearer token
      v
https://hermes-agent.nas.xbugs.site/session-memory
      |
      v
Caddy (nas-gateway-caddy-1)  --/session-memory-->  nas-dsh-zzl:8787
                                                      |
                                                      v
                                      /data/dsh/state/dsh-session-memory.sqlite
```

## 2. 版本与构建

- 仓库：`https://gitea.xbugs.site/zzl/dsh-session-memory.git`
- 部署起点：`1bad007`（请求时的 Gitea main）
- 部署期间 origin/main 前移到 `705f789`；实际同步到 NAS 的插件文件为 **705f789**。中央服务入口 `lib/central-node.mjs` 在 1bad007 与 705f789 内容相同。
- 本机在 1bad007 上执行并通过：

```bash
bun install --frozen-lockfile
bun run build
```

- 写本记录时 origin/main 已到 `de06b49`；后续提交只涉及客户端 token principal 解析和 bundle memory 配置，未再次重启 NAS。NAS 中央服务代码没有变化。

同步后的插件目录：`/data/dsh/plugins/dsh-session-memory`

| 文件 | SHA-256 |
| --- | --- |
| `lib/index.js` | `e638418e555529af4d4ab585bec8b342079891f1a522db65569b537e19781a94` |
| `lib/memory.js` | `43dfe62ef5ed5deea8b2304ae7580801a38713bf89684496545fa6336bae8bbf` |
| `lib/central-node.mjs` | `cdf61e21ea6ffd6ff4c7589dd76012b081f1519b9db5c20e88bc053d0d05e76f` |
| `package.json` | `44a4f402166874193e2f6525f7d2a6c37305e1e8ba07d2631e40b0b14c9f020a` |
| `cordis.patch.yml` | `e0b7c3aefac91864c5f9e59ea092fdd21cc37a0491b1b682772188536661fb5a` |
| `icon.svg` | `2b4edd675e55bf42b178feb01835adb0a7e85620e7f9181105d17f734e28ecbe` |

插件版本：`0.2.0-zzl.1`。

## 3. NAS 归属与为什么没有使用 systemd

只读检查结果：

- 主机：`homeNAS`，Synology DSM；主机上 **不存在** `/data/dsh`，它是容器内路径。
- `/data/dsh` 的实际宿主目录：`/volume1/docker/dockge/nas-dsh-zzl/data/dsh`。
- Docker：`/usr/local/bin/docker`；Compose：`v2.20.1`。
- `systemctl` 存在，但 `sudo -n` 不可用（需要密码），且 `/data/dsh` 只在 `nas-dsh-zzl` 容器内可见。
- 现有 `nas-dsh-zzl` 由 Dockge Compose 管理：

```text
project: nas-dsh-zzl
service: dsh
container: nas-dsh-zzl
compose: /volume1/docker/dockge/nas-dsh-zzl/compose.yaml
data bind: ./data -> /data
secrets bind: ./secrets -> /run/secrets (ro)
```

因此没有安装 `deploy/nas/dsh-session-memory-central.service`，避免在主机上再起一个不受现有 Compose/healthcheck 管理的 Node 进程。正式入口就是现有的 `nas-dsh-zzl` Compose 服务。

## 4. 配置与文件

### 4.1 Compose 环境

`compose.yaml` 在原有 `DSH_MEMORY_CENTRAL_*` 之外增加了服务端显式配置：

```yaml
SESSIONS_CENTRAL_HOST: 0.0.0.0
SESSIONS_CENTRAL_PORT: '8787'
SESSIONS_CENTRAL_DB: /data/dsh/state/dsh-session-memory.sqlite
SESSIONS_CENTRAL_TOKENS_FILE: /data/dsh/profiles/web/secrets/dsh-session-memory.tokens.json
```

注意：`central-node.mjs` 读取的是 `SESSIONS_CENTRAL_PORT` / `SESSIONS_CENTRAL_DB`；单独的 `PORT` / `DB` 不会被读取。修改前备份：

```text
/volume1/docker/dockge/nas-dsh-zzl/compose.yaml.bak-session-memory-20261118-190709
```

### 4.2 持久目录与 token

容器内：

```text
/data/dsh/plugins/dsh-session-memory/          插件 bundle
/data/dsh/state/dsh-session-memory.sqlite      SQLite（WAL）
/data/dsh/profiles/web/secrets/dsh-session-memory.tokens.json   0600 root:root
/data/dsh/profiles/web/secrets/dsh-session-memory-central.env   0600 root:root
```

token 文件为同批部署已生成的 43 字符随机 token，沿用而未轮换，以免打断已配置的 Mac/work 客户端。本文只记录 principal 数量和身份：

```text
count = 3
principals = zzl/nas, zzl/mac, zzl/work
token values = 未输出（不在日志、shell 历史、Git 或本记录中）
```

`/run/secrets/dsh-session-memory.tokens.json` 仍保留，作为客户端 `DSH_MEMORY_CENTRAL_TOKEN_FILE` 的现有路径；服务端使用上面 `SESSIONS_CENTRAL_TOKENS_FILE` 指向的新路径。两份内容一致，mode 均为 0600。

### 4.3 Caddy

`/session-memory` 在 `hermes-agent.nas.xbugs.site` 上按路径跳过 Authelia，由中央服务的 Bearer token 独立鉴权；其他路径的 Authelia 行为保持不变。修改前备份：

```text
/volume1/docker/dockge/nas-gateway/caddy/Caddyfile.bak-session-memory-bearer-20261118-192004
```

## 5. 启动 / 重载记录

1. 插件同步（容器内解包，避免 owner 变更）：

```bash
tar czf - -C dsh-plugin LICENSE README.md cordis.patch.yml icon.svg package.json lib \
  | ssh nas '/usr/local/bin/docker exec -i nas-dsh-zzl tar xzf - --no-same-owner -C /data/dsh/plugins/dsh-session-memory'
```

2. 写入 EDIT_LOG 后仅重建该服务：

```bash
cd /volume1/docker/dockge/nas-dsh-zzl
/usr/local/bin/docker compose -p nas-dsh-zzl -f compose.yaml up -d --no-deps dsh
```

3. 验证：

```bash
/usr/local/bin/docker inspect nas-dsh-zzl \
  --format 'health={{.State.Health.Status}} restarts={{.RestartCount}} started={{.State.StartedAt}}'
/usr/local/bin/docker exec nas-dsh-zzl python3 /app/service/health.py
/usr/local/bin/docker exec nas-dsh-zzl sh -c \
  'cd /data/dsh/profiles/web && /app/runtime/node_modules/.bin/dsh --profile web --dump-config >/tmp/dump.json'
```

结果：

- `health=healthy`，`restarts=0`，`started=2026-11-18T11:15:10Z`（19:15 +08:00）
- `health.py` 退出码 0
- `dump-config` 退出码 0，输出 49503 字节；仍有 4 个既有的 bundle 解析告警（`dsh-agent-persona`、`@vectorize-io/hindsight-coding-agents`、`@xmanrui/dsh-im`、`dsh-plugin-workbench`），部署前即存在，不是本次引入。

EDIT_LOG 追加了两条记录（插件/compose 收尾、Caddy 鉴权路径），位置：

```text
/data/dsh/profiles/EDIT_LOG.md
```

## 6. 验收证据

在容器内用 token 文件发起请求；输出只保留状态码和命中数。

| 检查 | 结果 |
| --- | --- |
| 容器内 `GET /healthz` | `200 {"ok":true}` |
| 公网 `GET /session-memory/healthz`，无 Authorization | `200 {"ok":true}` |
| 公网 `POST /session-memory/v1/ingest`，无 Authorization | `401 {"error":"unauthorized"}` |
| 公网 `POST /session-memory/v1/search`，无 Authorization | `401 {"error":"unauthorized"}` |
| 公网 ingest/search，无效 Bearer | `401` |
| 公网 search，有效 Bearer（mac principal） | `200`，3 hits |
| 容器内 search，无 Authorization | `401` |
| 容器内 search，有效 Bearer | `200`，3 hits |
| 容器内 ingest，有效 Bearer | `202 {"accepted":0,"skipped":1}`（幂等去重） |
| SQLite 重启保留 | 重建前后均 `messages=15`，`journal_mode=wal` |

说明：公网无 Bearer 的 401 是本次 Caddy 调整后的行为；在本记录之前，无 Bearer 会先被 Authelia 302 到 SSO。现在 `/session-memory` 的 API 鉴权完全由 Bearer token 承担。

## 7. 回滚

只回滚本次改动，不删除 SQLite。

```bash
# 1) Compose 环境回滚
cd /volume1/docker/dockge/nas-dsh-zzl
cp compose.yaml.bak-session-memory-20261118-190709 compose.yaml
/usr/local/bin/docker compose -p nas-dsh-zzl -f compose.yaml up -d --no-deps dsh

# 2) 插件回滚到 1bad007（容器内）
/usr/local/bin/docker exec nas-dsh-zzl sh -c \
  'cd /data/dsh/plugins/dsh-session-memory && \
   tar xzf /data/dsh/state/deploy-backups/dsh-plugin-1bad007.tgz --strip-components=1 --no-same-owner'

# 3) 再次重建使插件生效
cd /volume1/docker/dockge/nas-dsh-zzl
/usr/local/bin/docker compose -p nas-dsh-zzl -f compose.yaml up -d --no-deps dsh

# 4) Caddy 回滚（恢复 SSO 前置行为）
cp /volume1/docker/dockge/nas-gateway/caddy/Caddyfile.bak-session-memory-bearer-20261118-192004 \
   /volume1/docker/dockge/nas-gateway/caddy/Caddyfile
/usr/local/bin/docker exec nas-gateway-caddy-1 caddy validate --config /etc/caddy/Caddyfile
/usr/local/bin/docker exec nas-gateway-caddy-1 caddy reload --config /etc/caddy/Caddyfile
```

回滚后保留：

- `/data/dsh/state/dsh-session-memory.sqlite` 及其 WAL，不删除。
- 旧插件备份：`/data/dsh/state/deploy-backups/dsh-plugin-1bad007.tgz`。
- Compose 备份：`compose.yaml.bak-session-memory-20261118-190709`。
- Caddy 备份：`Caddyfile.bak-session-memory-bearer-20261118-192004`。

## 8. 未验证 / 注意事项

- 本次只验证 NAS 中央服务的协议与持久化；没有在 Mac/work 上执行真实的跨设备 `/recall` 端到端会话。该验收需要客户端配置各自的 device token 后另做。
- `/session-memory` 现在对公网跳过 Authelia，安全性完全依赖 Bearer token；token 文件必须保持 0600，且不要写入日志或 Git。
- 4 个 bundle 解析告警是部署前既有问题，与本次中央索引无关。
