# NAS 中央会话索引部署记录

> 历史参考：本记录是迁移前在 NAS 主机上的一次部署。中央索引也可以和 DSH
> 跑在同一台机器上（客户端用 `http://127.0.0.1:8787`），不需要 NAS。

> 参考部署记录：域名 `central.example.com`、路径 `/srv`、Compose 项目
> `dsh-central`、用户名 `alice` 均为占位，实际部署时替换。跨设备并不依赖特定
> 网络：每台设备只要能访问同一个 HTTPS 端点即可。本记录使用公网域名 + 反向
> 代理；也可以换成 Tailscale、WireGuard 等内网地址。

- 部署时间：2026-11-18 19:07–19:55 +08:00
- 结果：已部署，容器 healthy，中央索引 healthz/鉴权/查询均通过
- 本文不含任何 token、Authorization 头或请求正文

## 1. 结论与入口

| 项目            | 值                                                                                                                                           |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 持久入口        | 现有 Dockge Compose 项目 `dsh-central` / 服务 `dsh`                                                                                          |
| 容器            | `dsh-central`，镜像 `dsh-nas:latest`                                                                                                         |
| 中央服务        | 同容器独立进程 `/usr/local/bin/node /opt/dsh-session-memory/lib/central-node.mjs`，监听 `0.0.0.0:8787`                                       |
| 启动方式        | Compose entrypoint `/app/service/start-with-central.sh` 同时拉起 central-node 与 `run.py`；插件内自启已关闭（`DSH_MEMORY_CENTRAL_SERVER=0`） |
| 实例数          | 验证时仅 1 个 `central-node.mjs` 进程、1 个 `00000000:2253` LISTEN socket                                                                    |
| 容器内健康检查  | `http://127.0.0.1:8787/healthz` → `200 {"ok":true}`                                                                                          |
| 跨设备入口      | `https://central.example.com/session-memory`（Caddy → `dsh-central:8787`）                                                                   |
| SQLite          | `/srv/dsh-session-memory/central.sqlite`（WAL），重建前后均为 17 条消息                                                                      |
| token 文件      | `/etc/dsh-session-memory/tokens.json`，mode `0600`                                                                                           |
| token principal | 3 个：`alice/nas`、`alice/laptop`、`alice/desktop`                                                                                           |
| 服务状态        | `healthy`，`RestartCount=0`，启动于 `2026-11-18T19:50:00+08:00`                                                                              |

没有启动第二个无记录的 server：central-node、DSH 和入口脚本都在现有 `dsh-central` 容器内，由同一个 Compose 服务管理。插件内 `centralServer` 自启已关闭，避免与独立进程争抢 8787。

```text
device A / device B DSH
      |
      | Bearer token
      v
https://central.example.com/session-memory
      |
      v
Caddy (caddy)  --/session-memory-->  dsh-central:8787
                                                      |
                                                      v
                                      /srv/dsh-session-memory/central.sqlite

容器内:
  /app/service/start-with-central.sh
    |-- node .../lib/central-node.mjs   (0.0.0.0:8787)
    |-- python3 /app/service/run.py     (DSH web :3085)
```

## 2. 版本与构建

- 仓库：`https://example.com/dsh-session-memory.git`
- 本次按要求部署的插件版本：**1bad007**（`feat: add native cross-session memory hook`）
- 本机在该提交上执行并通过：

```bash
bun install --frozen-lockfile
bun run build
```

- 说明：写本记录时 origin/main 已前进到 `de06b49`（客户端 token principal 解析、bundle memory 配置等后续修复），但 NAS 插件按本次请求固定为 1bad007。中央服务入口 `lib/central-node.mjs` 在这些提交间未变化。
- 同步后的插件目录：`/opt/dsh-session-memory`

| 文件                   | SHA-256                                                            |
| ---------------------- | ------------------------------------------------------------------ |
| `lib/index.js`         | `ca9d5a1e1fd41f3fb67e2c47b70a74062c43fd11dc1e2bc16e0c578edf7e95c3` |
| `lib/memory.js`        | `638c92654597972a2eb73421146fcec83ae4985a2d8a7bb37e5767c035c93cf9` |
| `lib/central-node.mjs` | `cdf61e21ea6ffd6ff4c7589dd76012b081f1519b9db5c20e88bc053d0d05e76f` |
| `package.json`         | `44a4f402166874193e2f6525f7d2a6c37305e1e8ba07d2631e40b0b14c9f020a` |
| `cordis.patch.yml`     | `e0b7c3aefac91864c5f9e59ea092fdd21cc37a0491b1b682772188536661fb5a` |
| `icon.svg`             | `2b4edd675e55bf42b178feb01835adb0a7e85620e7f9181105d17f734e28ecbe` |

插件版本：`0.2.0-zzl.1`。

## 3. NAS 归属与持久路径核实

只读检查结果：

- 主机：`nas-host`，Synology DSM。
- `dsh-central` 的 `/data` 挂载源是 **`/srv/docker/dsh-central/data`**，不是 dmh。
- `/volume1/docker/dockge/dsh-other/srv/dsh` 属于另一个 Compose 项目 `dsh-other`，未被 `dsh-central` 挂载；本次只读检查，没有写入。
- Docker：`/usr/local/bin/docker`；Compose：`v2.20.1`。
- `systemctl` 存在，但宿主机账号没有免密 sudo；且 `/srv/dsh` 只在容器内可见。因此没有安装 `deploy/nas/dsh-session-memory-central.service`。
- 持久入口：现有 Dockge Compose 项目：

```text
project: dsh-central
service: dsh
container: dsh-central
compose: /srv/docker/dsh-central/compose.yaml
bind:    /srv/docker/dsh-central/data -> /data
secrets: /srv/docker/dsh-central/secrets -> /run/secrets (ro)
```

由于插件写入的 `/opt/dsh-session-memory` 就在上述 bind mount 内，**这是持久路径**；没有使用 `docker cp`，也不需要额外增加 volume。

## 4. 配置与文件

### 4.1 Compose 环境

`compose.yaml` 关键配置：

```yaml
entrypoint: ['/bin/sh', '/app/service/start-with-central.sh']
environment:
  DSH_MEMORY_CENTRAL_SERVER: '0' # 关闭插件内自启，避免双实例
  SESSIONS_CENTRAL_HOST: 0.0.0.0
  SESSIONS_CENTRAL_PORT: '8787'
  SESSIONS_CENTRAL_DB: /srv/dsh-session-memory/central.sqlite
  SESSIONS_CENTRAL_TOKENS_FILE: /etc/dsh-session-memory/tokens.json
healthcheck:
  test:
    [
      'CMD-SHELL',
      'python3 /app/service/health.py && python3 -c ''import urllib.request; urllib.request.urlopen("http://127.0.0.1:8787/healthz", timeout=3)''',
    ]
```

注意：`central-node.mjs` 读取的是 `SESSIONS_CENTRAL_PORT` / `SESSIONS_CENTRAL_DB`；单独的 `PORT` / `DB` 不会被读取。

修改前备份：

```text
/srv/docker/dsh-central/compose.yaml.bak-standalone-central-20261118-194747
/srv/docker/dsh-central/compose.yaml.bak-standalone-central-20261118-193956
```

### 4.2 容器入口脚本

宿主路径：`/srv/docker/dsh-central/service/start-with-central.sh`
容器路径：`/app/service/start-with-central.sh`

脚本行为：

1. 创建 `/usr/local/bin/dsh` 符号链接，确保 `sh -lc 'dsh ...'` 可用。
2. 后台启动 `node .../lib/central-node.mjs`，日志写入 `/var/log/dsh-session-memory-central.log`。
3. 后台启动 `python3 /app/service/run.py`。
4. 任一进程退出时终止另一个并让容器退出，交给 Compose `restart: unless-stopped` 处理；收到 TERM/INT 时转发给两个子进程。

### 4.3 持久目录与 token

容器内：

```text
/opt/dsh-session-memory/          插件 bundle（bind mount 持久）
/srv/dsh-session-memory/central.sqlite      SQLite（WAL）
/var/log/dsh-session-memory-central.log  central 日志
/etc/dsh-session-memory/tokens.json   0600 root:root
/etc/dsh-session-memory/central.env   0600 root:root
```

对应宿主路径：

```text
/srv/docker/dsh-central/srv/dsh-session-memory/
/srv/docker/dsh-central/etc/dsh-session-memory/
/srv/docker/dsh-central/opt/dsh-session-memory/
```

token 文件为同批部署已生成的 43 字符 token，沿用而未轮换，以免打断已配置的 device-a/device-b 客户端。本文只记录 principal 数量和身份：

```text
count = 3
principals = alice/nas, alice/laptop, alice/desktop
token values = 未输出（不在日志、shell 历史、Git 或本记录中）
```

`/run/secrets/dsh-session-memory.tokens.json` 仍保留，作为客户端 `DSH_MEMORY_CENTRAL_TOKEN_FILE` 的现有路径；服务端使用上面 `SESSIONS_CENTRAL_TOKENS_FILE` 指向的 profile secrets 路径。两份内容一致，mode 均为 0600。

### 4.4 Caddy

`/session-memory` 在 `central.example.com` 上按路径跳过 Authelia，由中央服务的 Bearer token 独立鉴权；其他路径的 Authelia 行为保持不变。修改前备份：

```text
/srv/docker/gateway/caddy/Caddyfile.bak-session-memory-bearer-20261118-192004
```

## 5. 启动 / 重载记录

1. 同步 1bad007 插件到持久 bind mount：

```bash
git archive --format=tar 1bad007 dsh-plugin \
  | ssh nas '/usr/local/bin/docker exec -i dsh-central tar xf - --strip-components=1 --no-same-owner -C /opt/dsh-session-memory'
```

2. 写入 EDIT_LOG 后仅重建该服务：

```bash
cd /srv/docker/dsh-central
/usr/local/bin/docker compose -p dsh-central -f compose.yaml up -d --no-deps dsh
```

3. 验证：

```bash
/usr/local/bin/docker inspect dsh-central \
  --format 'health={{.State.Health.Status}} restarts={{.RestartCount}} started={{.State.StartedAt}}'
/usr/local/bin/docker exec dsh-central sh -lc 'dsh --profile web --dump-config'
/usr/local/bin/docker exec dsh-central node -e \
  "fetch('http://127.0.0.1:8787/healthz').then(r=>r.text()).then(console.log)"
```

结果：

- `health=healthy`，`restarts=0`，`started=2026-11-18T11:50:00Z`（19:50 +08:00）
- `dsh --profile web --dump-config` 退出码 0，输出 49503 字节；仍有 4 个既有的 bundle 解析告警（`dsh-agent-persona`、`@vectorize-io/hindsight-coding-agents`、`@xmanrui/dsh-im`、`dsh-plugin-workbench`），部署前即存在。
- 容器内仅 1 个 `central-node.mjs` 进程；`/proc/net/tcp` 仅 1 个 `00000000:2253` LISTEN。
- 插件内自启未产生第二个实例：`DSH_MEMORY_CENTRAL_SERVER=0`，central 日志只有一次启动记录。

EDIT_LOG 追加记录：

```text
/srv/dsh/profiles/EDIT_LOG.md
2026-11-18T19:49:00+08:00 ... 中央服务改为同容器独立 node ...
```

## 6. 验收证据

在容器内用 token 文件发起请求；输出只保留状态码和命中数。

| 检查                                                    | 结果                                         |
| ------------------------------------------------------- | -------------------------------------------- |
| 容器内 `GET /healthz`                                   | `200 {"ok":true}`                            |
| 公网 `GET /session-memory/healthz`，无 Authorization    | `200 {"ok":true}`                            |
| 公网 `POST /session-memory/v1/ingest`，无 Authorization | `401 {"error":"unauthorized"}`               |
| 公网 `POST /session-memory/v1/search`，无 Authorization | `401 {"error":"unauthorized"}`               |
| 公网 ingest/search，无效 Bearer                         | `401`                                        |
| 公网 search，有效 Bearer（laptop principal）            | `200`，3 hits                                |
| 容器内 search，无 Authorization                         | `401`                                        |
| 容器内 search，有效 Bearer                              | `200`，3 hits                                |
| 容器内 ingest，有效 Bearer                              | `202 {"accepted":0,"skipped":1}`（幂等去重） |
| SQLite 重启保留                                         | 重建前后均 `messages=17`，`journal_mode=wal` |
| 插件哈希                                                | 与 1bad007 的 6 个文件一致                   |

说明：公网无 Bearer 的 401 是 Caddy 按路径跳过 Authelia 后的行为；`/session-memory` 的 API 鉴权完全由 Bearer token 承担。

## 7. 回滚

只回滚本次改动，不删除 SQLite。

```bash
# A. 回滚独立 central-node 架构，保留 1bad007 插件，回到插件内自启
cd /srv/docker/dsh-central
cp compose.yaml.bak-standalone-central-20261118-194747 compose.yaml
/usr/local/bin/docker compose -p dsh-central -f compose.yaml up -d --no-deps dsh

# B. 同时回滚插件到上一版 705f789
/usr/local/bin/docker exec dsh-central sh -c \
  'cd /opt/dsh-session-memory && \
   tar xzf /srv/dsh-session-memory/backups/dsh-plugin-705f789-20261118-193956.tgz --strip-components=1 --no-same-owner'
cd /srv/docker/dsh-central
/usr/local/bin/docker compose -p dsh-central -f compose.yaml up -d --no-deps dsh

# C. 如需连 Caddy 鉴权行为一起回滚
cp /srv/docker/gateway/caddy/Caddyfile.bak-session-memory-bearer-20261118-192004 \
   /srv/docker/gateway/caddy/Caddyfile
/usr/local/bin/docker exec caddy caddy validate --config /etc/caddy/Caddyfile
/usr/local/bin/docker exec caddy caddy reload --config /etc/caddy/Caddyfile
```

回滚后保留：

- `/srv/dsh-session-memory/central.sqlite` 及其 WAL，不删除。
- 1bad007 插件备份：`/srv/dsh-session-memory/backups/dsh-plugin-1bad007.tgz`。
- 705f789 插件备份：`/srv/dsh-session-memory/backups/dsh-plugin-705f789-20261118-193956.tgz`。
- Compose 备份：`compose.yaml.bak-standalone-central-20261118-194747`、`compose.yaml.bak-standalone-central-20261118-193956`。
- Caddy 备份：`Caddyfile.bak-session-memory-bearer-20261118-192004`。

## 8. 未验证 / 注意事项

- 本次只验证 NAS 中央服务的协议、鉴权、持久化与单实例；没有在 device-a/device-b 上执行真实的跨设备 `/recall` 端到端会话。
- `/session-memory` 对公网跳过 Authelia，安全性完全依赖 Bearer token；token 文件必须保持 0600，且不要写入日志或 Git。
- 4 个 bundle 解析告警是部署前既有问题，与本次中央索引无关。
- `/volume1/docker/dockge/dsh-other` 是独立项目，未参与本次部署，也未写入。
