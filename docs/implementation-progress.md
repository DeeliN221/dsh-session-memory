# Implementation progress checkpoint

更新时间：2026-11-18 18:46（Asia/Shanghai）
来源：本会话对 SDK 声明、插件源码、中央服务源码和仓库状态的直接核对。

## 实际位置与版本

- 实际工作树：/data/workspace/state/dsh-session-memory-fork。
- 分支：zzl/dsh-memory-hook；HEAD：c39c8be feat: add NAS central session index MVP；当前工作树有未提交实现和文档 diff，不能再描述为干净。
- 远端：gitea，ssh://git@gitea/zzl/dsh-session-memory.git；尚未提交、推送或部署。
- 当前唯一实现 owner 是本会话；没有在其他路径创建隔离实现。

## 已核实的 DSH SDK 扩展点

- @deepseek-ai/dsh-session 的 types/types.d.ts:261-300 声明 SessionEventMap、turn/start、turn/end 和 user/message；294-298 明确 user/message 同时包含直接人类输入与 agent.inject 合成上下文，必须依据 source 区分。
- 同文件 338-346 声明 assistant/message，包含 turn、step、message 和 interrupted 标记；333-336 说明中途取消的输出会带 interrupted，不能作为最终助手消息采集。
- 同文件 497-520 声明实际事件外壳 type、seq、time、data；插件使用 session/event 接收这个 committed event，而不是假定不存在的 thread/start API。
- 已安装 @deepseek-ai/dsh-session-reference 的 lib/index.js:458-465 是可运行的 agent/pre-step waterfall：先 await next，拒绝结果直接返回，注册时使用 prepend: true。新 Hook 复用这一真实扩展点。
- @deepseek-ai/dsh-llm 的 createUserMessage 用于生成带 source.kind=session-reference、form=recall 的上下文消息；该 source 会被采集过滤器排除，避免递归。

## 已完成产物

- dsh-plugin/lib/index.js:53-181：session/event 缓冲直接 user/message 与最终可见 assistant/message；只在 completed 或 max-tokens 的 turn/end 后异步 ingest；agent/pre-step 在 next 前按需检索，并在可接受 decision 中追加带引用的 recall 消息。会话、turn、文本和请求均有上限。
- dsh-plugin/lib/memory.js：中央 HTTP 客户端、Bearer 认证、超时、状态、三回合持久冷却、有限 outbox.jsonl 重试、本地 CLI 回退、上下文和引用预算。
- src/central-index.ts：SQLite WAL、消息幂等键、messages_fts、CJK side index、参数化 FTS 和 bm25(messages_fts)；没有 LIKE 回退。
- src/central-server.ts：healthz、认证 ingest/search、token principal 用户/设备隔离、请求和结果边界；远程 bind 无 token 会拒绝，FTS/存储异常返回 index_unavailable。
- src/recall.ts 与 src/cache.ts：本地回退现在传入并执行 excludeSessionId，防止当前会话命中自身。
- dsh-plugin/test/native-hook.test.mjs：5 项 Node 原生 Hook 测试；src/central-index.test.ts 与 src/central-server.test.ts：幂等、中文、持久化、scope、FTS 失败和 HTTP auth 隔离测试。
- dsh-plugin/README.md、docs/dsh-recall-hook.md、docs/central-session-index.md、docs/end-to-end-acceptance.md：实现、接口安全和真实 DSH 验收记录模板。

## 当前已验证事实

- 本机：node --test dsh-plugin/test/native-hook.test.mjs 通过 5/5；node_modules/.bin/tsc --noEmit 通过；node --check 两个插件 JS、git diff --check 通过。
- work：设备已核实 online；已创建只读验证会话 session-ee280016-dd28-5845-8f13-a72a5e641bac，Bun 中央测试请求已发送，结果尚未回报。
- Mac：设备已核实 online；home：offline，SSH unavailable。本任务不扩展 home。

## 阻塞与下一步

- 尚未完成：Mac/work bundle/profile 发布回报、真实 Mac 写入到 work 新会话召回、故障降级证据、最终验收文档回填。
- 下一步顺序：核对两端实际产物和新会话事件；验证普通 turn 不触发召回、central outage/outbox 重试与恢复；将完整证据写入本文件和 end-to-end-acceptance，最后确认 Gitea 主分支内容。
- 当前不能把旧 no-signal smoke、HTTP 合成请求或“安装完成”当作自动召回闭环证据。

## 本轮新增（2026-11-18）

- 发现 NAS 和 work 均无 Bun；NAS Node v24.11.1 提供 node:sqlite。新增 service/central-node.mjs，使用 Node 原生 SQLite、WAL、FTS5、CJK side index、token 文件 0600 校验、远端 bind 必须 bearer、principal 覆盖请求体身份和 excludeSessionId。
- 新增 service/central-node.test.mjs：Node 原生验证认证/tenant 隔离、当前会话排除、中文召回、重启持久化和远端无认证拒绝；当前 3/3 通过。
- 当前本机复验：native Hook + Node service 共 9/9，TypeScript、JS syntax、git diff --check 均通过。
- NAS 已按 Dockge Compose 实际拓扑部署：`nas-dsh-zzl` 重建后恢复 dsh-session-memory link；容器内 `GET /healthz` 为 200，匿名业务搜索为 401，NAS Bearer 搜索为 200；SQLite 位于 `/data/dsh/state/dsh-session-memory.sqlite`，`journal_mode=wal`，重启后保留既有行；token 文件模式为 0600。
- Caddyfile 已经 validate 并 reload；`https://hermes-agent.nas.xbugs.site/session-memory/healthz` 的 scoped Bearer 为 200，匿名请求仍进入 Authelia。Caddy 原文件保留了带时间戳的备份；central route 只跳过浏览器 SSO，实际 principal 仍由 central Bearer 校验。
- 源码提交 `1bad0072ac61c0ddaeaa82467f8116bc90f2edc2` 已可从 Gitea `main` 读取；Mac/work 客户端发布和真实跨设备事件仍待两端回报，尚未宣称验收完成。
