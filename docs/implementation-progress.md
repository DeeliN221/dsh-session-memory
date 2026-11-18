# Implementation progress checkpoint

更新时间：2026-11-18 16:33（Asia/Shanghai）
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

- 尚未完成：work Bun 测试结果、NAS 持久服务单元与配置、Mac/work bundle/profile 安装、实际 Mac 写入到 work 新会话召回、故障降级证据、提交和 Gitea push。
- 下一步顺序：先核对 work Bun 回报并修复真实失败；再只读核实 NAS profile、PINS 和服务入口，按 EDIT_PROTOCOL 加锁局部修改并 dump-config；随后安装两端 bundle，做真实 DSH 事件验收，记录模型上下文中的 session-reference 引用，最后提交、推送并回填本文件与 end-to-end-acceptance。
- 当前不能把旧 no-signal smoke、HTTP 合成请求或“安装完成”当作自动召回闭环证据。

## 本轮新增（2026-11-18）

- 发现 NAS 和 work 均无 Bun；NAS Node v24.11.1 提供 node:sqlite。新增 service/central-node.mjs，使用 Node 原生 SQLite、WAL、FTS5、CJK side index、token 文件 0600 校验、远端 bind 必须 bearer、principal 覆盖请求体身份和 excludeSessionId。
- 新增 service/central-node.test.mjs：Node 原生验证认证/tenant 隔离、当前会话排除、中文召回、重启持久化和远端无认证拒绝；当前 3/3 通过。
- 当前本机复验：native Hook 5/5、TypeScript、JS syntax、git diff --check 均通过。
- 该 Node 入口尚未写入 NAS 或重启服务；Mac NAS 会话已收到只读检查托管方式的要求，等待自动回报。
