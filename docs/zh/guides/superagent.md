# SuperAgent 模式（实验性）

SuperAgent 是一种实验性的常驻模式：外部事件进入后，先经过确定性准入，再由模型研判决定是否接单；接单的工作以持久工单的形式在独立 worker 会话中执行。只有在必须由人决定时才会打扰你。

它既不是一次 subagent 调用，也不是定时任务。运行时默认寄宿在打开的 Kimi Code 窗口里（进程内）；第一个窗口会拉起一个最小的后台宿主（Rust），只要还有 Kimi Code 窗口开着它就常驻，全部窗口关闭后自动退出。`kimi web`（或 `kimi server`）是可选宿主，不是前置条件：状态在进程重启后不丢，但运行时只在实验开启、宿主运行期间存在。

::: warning
worker 在自己的 Git worktree 中运行，但仍以你当前的 OS 用户身份执行，且不在任何沙箱中。请把 SuperAgent 当作一个拥有仓库 Shell 权限的同事；面对不可信输入时，请放进容器或虚拟机运行。
:::

## 工单如何产生

1. 事件源把新事件送进来：本地 inbox 目录与 GitHub 走轮询，飞书则通过 webhook 推送。每条事件都有稳定的 external id，同一事件重复消费不会建出第二张工单。
2. Gate 把事件判为 `explicit` 请求（allowlist 中的人 address 了 Agent，或已有参与中的线程继续）或 `inferred` 候选。
3. 只有通过 Gate 的候选才进入模型研判。研判对每条启用的策略规则恰好判断一次，然后接受、忽略，或报告候选不可读。
4. 接受会生成不可变 Mandate、工单、订阅和第一次 Assignment，并从该 Assignment 启动 worker 会话与 worktree。
5. worker 汇报 `progress`、`waiting`、`ready`、`blocked`、`failed` 或 `dropped`。`ready` 默认即完成工单；打开 `review_ready` 时改为停在 review，等待协调者验收。报告里给了 PR 时，工单改为跟随该 PR 直到它被合并或关闭。`blocked` 与 `failed` 会提出一个具体问题并等待回答。

router 对候选给出四种决定：`accept` 接单、`attach` 把明确指向某张已有工单的消息挂到那张工单（工单已结束且 Mandate 仍有效时恢复它）、`ignore` 忽略、`unavailable` 表示候选读不了。已经被执行器拥有的 follow-up 不走研判：消息直接投递给执行器，同时给 router 会话发一条通知，router 只能在人明确要求停止时用 `SuperAgentStop` 停掉那张工单。

默认的 `observe` 模式下，本可接受的 `inferred` 候选只记录为“would accept”，不会建单；`explicit` 请求不受 `observe` 影响。

## 启用 SuperAgent

SuperAgent 默认关闭。启用实验开关后重启 Kimi Code，运行时会在当前窗口内启动：

```toml
# ~/.kimi-code/config.toml
[experimental]
superagent = true
```

单进程的替代方式是设置 `KIMI_CODE_EXPERIMENTAL_SUPERAGENT=1`；`/experiments` 可以交互式切换同一个开关。开关在进程启动时决定运行时是否存在，因此在会话中途打开开关后需要重启 Kimi Code 才生效。

只打开开关并不等于运行时一定启动。启动时还必须解析出一个项目：设置了 `workspace_id` 时用它，否则找包含工作目录的项目，没有记录时就从该目录建出隐式项目。无法解析项目时，打开实验也不会启动任何东西。`/superagent` 会重试启动并报告失败原因；`GET /status` 与事件流只再试一次，启动失败时仍会返回（`started: false`）。

想让运行时脱离窗口常驻、或者需要飞书 webhook 回调时，再可选地启动 `kimi web`：

```sh
KIMI_CODE_EXPERIMENTAL_SUPERAGENT=1 kimi web
```

后台宿主（Rust）由第一个打开的窗口自动拉起，监管一个无 HTTP 的引擎进程并持有存储锁：只要还有 Kimi Code 窗口开着，它就保持运行；最后一个窗口关闭后它会在几秒内自行退出。窗口通过本地管道（Windows 命名管道 / POSIX socket）连接它；后台宿主不可用时（例如二进制缺失），窗口回退到进程内运行时，再回退到 `kimi web` 的 REST 接口。

打开开关不等于开始接单。运行时会把"还缺什么"报告出来：`GET /api/v1/superagent/status` 的 `setup.problems`、TUI 的 `/superagent status` 与面板 Overview、`kimi superagent status`（未就绪时退出码为 `3`）都会逐条列出缺什么、去哪个设置补。最省事的做法是让编码 agent 带着你走一遍 [SuperAgent 安装](./superagent-setup.md)。

## 脱离 TUI 运行

`kimi superagent` 可以在普通终端里运行并查看同一个服务，因此运行时不必依附于 TUI 窗口：

```sh
kimi superagent start --daemon
kimi superagent status
kimi superagent logs --lines 100
kimi superagent stop
```

`start --daemon` 会在当前目录以分离进程启动 `kimi web`，并带上 `KIMI_CODE_EXPERIMENTAL_SUPERAGENT=1`；服务日志写入 `<KIMI_CODE_HOME>/superagent/daemon.log`，pid 记录在 `<KIMI_CODE_HOME>/superagent/daemon.pid`，等 `GET /api/v1/superagent/status` 报告 `started` 后返回。等待超时时它会打印日志末尾并以非零码退出。不带 `--daemon` 的 `start` 在前台运行服务。

`stop` 会暂停 dispatch 与新研判（`POST /api/v1/superagent/pause`），服务继续运行；加上 `--server` 才会同时停止分离的服务，而且仅当它由本命令启动时才生效，因此你自己启动的 `kimi web` 不会被停止。

如果已有存活服务注册，`start` 和 `status` 会报告它的状态，而不会再启动一个服务。这些命令与 TUI 的 `/superagent` 使用同一套实例注册表和 `server.token`，两个入口操作的是同一个运行时。

## 配置事件源与策略

`[superagent]` 段用于设置工作区、准入模式、worker 槽位、轮询间隔、Attention 计时、inbox 目录，以及可选的 GitHub 与飞书事件源。字段说明见 [配置文件](../configuration/config-files.md#superagent)。

```toml
[superagent]
accept_mode = "observe"
max_workers = 3
allowed = ["alice"]
inbox_dir = "/home/me/superagent-inbox"

[superagent.github]
repo = "owner/name"
token_env = "SUPERAGENT_GITHUB_TOKEN"
mention = "@kimi-agent"
```

`router_model` 与 `worker_model` 可以把研判会话和执行会话绑到不同模型别名；未设置时二者都跟随默认模型。设置后只影响之后新建的会话，已存在的 router 或 worker 会保留原绑定。

`allowed` 是必填项：它列出消息可以成为 explicit 工作的人，本地 inbox 与 GitHub 共用这份名单，除非 `[superagent.github] allowed` 单独覆盖。名单为空时没有任何发送者在 allowlist 中，但显式配置的 admission 单元格仍可准入；`accept_mode` 不是 `off` 时，列出的 bot 或已参与线程中非直接定向的 follow-up 也能通过 Gate。

token 本身从指定的环境变量读取，不会进入 prompt、工单或日志。

每个事件源都持有自己的 cursor；重启后从 cursor 继续，而不是重放旧事件。

本地 inbox 读取 `<inbox_dir>/inbox/*.json` 中的请求文件，读取后把文件移到 `processed/`，格式错误则移到 `failed/`。一个文件就是一条请求：

```json
{
  "actor": { "id": "alice" },
  "text": "修复失败的 checkout 测试",
  "threadKey": "inbox:checkout"
}
```

`actor.id` 与 `text` 必填，`name`、`threadKey`、`externalId`、`addressed` 可选。`threadKey` 把后续消息归入同一线程；未提供 `externalId` 时用文件名作为外部 id。

::: warning
inbox 目录是一条信任边界。请求文件自己声明 `actor.id`，`addressed` 默认为 `direct`，且没有任何身份校验，因此任何能往 `<inbox_dir>/inbox/` 写文件的人，都等同于 allowlist 中的成员。`inbox_dir` 默认是状态目录，请只让自己可写；自定义 `inbox_dir` 以及所有会往其中投递文件的程序，都必须视为可信。
:::

对 inbox 请求的回复写入 `<inbox_dir>/outbox/`，每条回复一个 JSON 文件，文件名取投递幂等键的 SHA-256。记录包含 `idempotencyKey`、`threadKey`、`body` 和 `at`；同一幂等键的重试不会覆盖已有记录，因此崩溃后不会重复投递同一条回复。SuperAgent 不会回读 outbox；宿主侧由监听该目录的程序负责消费并投递。

### 规则与先观察后自动的流程

主动规则是把 inferred 候选变成工作的关键。每条规则带有 `id`、`name`、可选的 `enabled`（默认 `true`）和一段供研判使用的 `instruction`。在 `auto` 模式下，只有至少一条启用的规则命中，且研判认定了明确的方向与意图证据，候选才会被接受；同样的研判在 `observe` 模式下只会记录为 would-accept，不会建单。

在 `[superagent]` 中定义规则：

```toml
[[superagent.rules]]
id = "triage"
name = "Triage new issues"
instruction = "Label and route new issue reports without changing code"
```

也可以在 TUI 的策略页签中创建：按 <kbd>N</kbd>，输入 `id | name | instruction`。面板会校验 slug，拒绝空字段和重复 id，然后以追加后的规则列表 PATCH `/policy`，策略随之为 API 所有。两种方式都可以；配置文件路径让策略继续归配置管理。

两种方式的流程相同：先在 `observe` 下让候选积累到策略页签的 would-accept 列表，调整规则说明直到正确的候选命中，再把 `accept_mode` 切换为 `auto`（配置文件），或在面板中按 <kbd>M</kbd>（也可以 `PATCH /policy`），让命中的 inferred 候选建单。规则字段与长度限制见 [`superagent`](../configuration/config-files.md#superagent) 参考。

### GitHub

`[superagent.github]` 轮询一个仓库：Issue 评论、新 Issue 与 Pull Request、Pull Request 状态，以及每个已跟踪 Pull Request 线程（`comments` 开启时）的 review 评论与 review，和 head commit 的 check run。

- review 评论或 review 会成为该 Pull Request 线程上的 Trigger。review 的正文概括 review 状态（`approved`、`changes_requested` 等）并带有摘要；reviewer 与评论者同样处理：只有正文点名 Agent 时 `addressed` 才是 `mention`。机器人 reviewer（`type: Bot`、`[bot]` 登录名，或 `bots` 中列出）属于机器发送者，只有列在 `bots` 中才会成为 inferred 候选。
- Pull Request head commit 的 check run 以 `github-actions` 机器事件上报。首次看到聚合结论为 `failure`、`cancelled` 或 `timed_out` 时发出一条 Trigger 并列出失败的 check；同一 commit 与结论不会重复上报，失败后转为通过的重新运行只上报一次。若希望这类事件进入研判，把 `github-actions` 加入 `bots`。
- 分配给 `me` 的 Issue 或 Pull Request 即使没有点名，也视为 addressed（`direct`）。
- `timeout_ms` 设置单次 HTTP 请求超时，单位毫秒，默认 `30000`。

### 飞书

`[superagent.feishu]` 添加飞书（Lark）事件源。它支持两种入站方式，运行时都不轮询飞书：

- **长连接（WebSocket）**：后台宿主直接连飞书，不需要 `kimi web`、不需要公网回调地址。在飞书开放平台的「事件与回调 → 订阅方式」里选择「使用长连接接收事件/回调」。后台宿主负责连接、心跳、分片合并与回执；映射、allowlist 过滤、去重与 cursor 仍由引擎处理。
- **Webhook 回调**：由 `kimi web` 提供 `POST /api/v1/superagent/sources/feishu/events`，需要公网可达或反向代理。

```toml
[superagent.feishu]
app_id = "cli_xxxxxxxxxxxx"
app_secret_env = "FEISHU_APP_SECRET"
verification_token_env = "FEISHU_VERIFICATION_TOKEN"
mention = "@kimi-agent"
allowed_users = ["ou_xxxxxxxxxxxxxxxx"]
```

在飞书开放平台创建企业自建应用，启用机器人，并订阅 `im.message.receive_v1` 事件。回调地址为：

```text
http://<host>:<port>/api/v1/superagent/sources/feishu/events
```

保存地址时飞书会发送 `url_verification` 请求；当其中的 `token` 与从 `verification_token_env` 指定的变量（或 `FEISHU_VERIFICATION_TOKEN`）读到的校验 token 一致时，路由原样返回 `challenge`。之后每条消息回调都必须携带同一 token，否则会被拒绝。

`allowed_chats` 与 `allowed_users` 是在 Gate 之前生效的硬过滤：来自其他 `chat_id`（`oc_...`）或发送者 `open_id`（`ou_...`）的事件会以 `code: 0` 确认后丢弃。`allowed_users` 同时成为策略里的 `sources.feishu.allowed`；未设置时继承 `superagent.allowed`。私聊（p2p）消息视为 address；群消息只有在 @ 机器人时才算 address，`mention` 可以是机器人显示名或 id，未设置 `mention` 时任何 @ 都算。机器人（bot/app）发送的消息会被忽略。

KAP 服务的所有 REST 路由都要求 bearer token，而飞书无法在回调里附加它。请把 webhook 放在一个会注入 `Authorization: Bearer <server.token>` 的反向代理之后，或仅在可信网络中配合 `--dangerous-bypass-auth` 运行。其余情况下服务应保持绑定回环地址。消息正文会成为 worker 的输入，不应把不可信发送者放进 allowlist。

`encrypt_key_env`（或 `FEISHU_ENCRYPT_KEY`）启用请求签名与正文解密。路由要求 `X-Lark-Signature` 等于 `sha256(timestamp + nonce + encrypt_key + 原始 body)`（按收到的 body 计算），并拒绝 `X-Lark-Request-Timestamp`（秒）与服务器时钟相差超过五分钟的请求；可在该表中设置 `timestamp_tolerance_ms`，或用环境变量 `FEISHU_TIMESTAMP_TOLERANCE_MS` 调整窗口。配置 Encrypt Key 后飞书发送 `{"encrypt": "<base64>"}`：路由以 `sha256(encrypt_key)` 为密钥、前 16 字节为 IV、PKCS#7 填充，按 AES-256-CBC 解密。加密的消息事件与加密的 `url_verification` challenge 都能处理；无法解密（密钥不符、填充损坏、JSON 非法）时以 `40001` 拒绝，且不会回显密钥。解密后的 payload 仍会校验 verification token，请保持配置。

::: warning
未配置 Encrypt Key 时，webhook 只校验静态的 verification token，不校验签名头：任何拿到该 token 的人，或截获过一次投递的人，都可以重放甚至伪造消息事件——只有重复的 message id 会被去重。服务端在第一次接受未经签名校验的事件时会打印一条一次性警告。请配置 Encrypt Key，让每个回调都必须在时间戳窗口内携带 `X-Lark-Signature`。
:::

运行时就绪失败或 intake 失败时，路由以 HTTP `500` 和 `50001` 信封作答，并且不保留该 message id，因此飞书会重试，重试会被正常处理；已被接受的投递仍会被去重，事件源 cursor 也只记录已接受的 message id。

回复以文本消息发回原会话，`uuid` 由投递 id 推导。飞书的消息体没有回复标记，因此崩溃后的重试可能在飞书的去重窗口内重复发送同一条回复；投递语义仍是 at-least-once。

### 策略

`GET /api/v1/superagent/policy` 返回当前策略；`PATCH` 替换请求体中携带的字段（`accept_mode`、`rules`、`sources`），其余保持不变。每个事件源的策略包含：

- `allowed`：其消息可以成为 explicit 工作的人。
- `bots`：其消息可以成为 inferred 候选的机器人账号。
- `admission`：按行的准入单元格（`listed_unaddressed`、`unlisted_addressed`、`unlisted_unaddressed`），取值为 `ignore`、`inferred` 或 `explicit`。

`PATCH` 之后策略归 API 所有：`[superagent]` 配置不再覆盖它，重启也不会。`POST /api/v1/superagent/policy:reset` 会按配置文件重建策略并把所有权交还给配置，之后的配置变更重新生效。响应字段与 `PATCH` 相同：`policy`、`version`、`affected`、`evaluations`。对已经与配置一致的策略执行 reset 是幂等的：版本不变。

策略变更会提升版本并通知受影响的工单。已在执行的 Mandate 不会被立即撤销：恢复前会重新校验，因此移除发送者或禁用规则可能导致恢复被拒绝。

## 使用工单

每张工单自持状态，不跟随 worker 会话。一张工单在其生命周期内可以有多次 Assignment；只有 worker 的最终报告，或评审门打开时协调者的验收，才会结束它。`ready` 报告默认就会完成工单；把 `review_ready` 设为 `true` 时，没有 PR 的 ready 工单会停在 review，等待协调者用 `SuperAgentAccept` 验收后以 `completed` 结束。报告里给出 PR 时，该 PR 绑定到工单，工单改为等 PR 的结果——worker 还在运行时观察到的 merge/close 会先记录在工单上，等工单进入 ready 时立即应用。

- worker 槽位默认 3 个；人的消息可以额外占一个槽位，并优先于新任务。
- 空闲的 worker 会话与其他会话一样会被回收，下一次输入时恢复。
- `stop` 立即撤回 Mandate；`retry` 为 blocked/failed 的工单重开 Assignment；`pause` 停止 dispatch 和新研判，但不会结束任何东西。
- 工单结束后，下一次健康巡检会尝试清理它的 worktree；只有 worktree 干净、且分支没有超出基线的独有 commit 时才会删除。有未提交改动或存在独有 commit 的 worktree 会保留，分支本身从不删除。

## 工作线（Spaces）

Space 是一条命名工作线，用来把相关工单和它们的长期上下文放在一起；它不改变执行隔离——每张工单仍在自己的 git worktree 中运行。

- `SuperAgentSpace` 的 `list` / `get` 读取工作线，`create` 创建（名称必填，可带 `goal`、`projects`、`context`），`update` 按 id 或名称修改。名称唯一，比较时不区分大小写。
- `SuperAgentDispatch` 的 `space` 接受 space id 或名称；工单会记在该 space 下。派单到不存在的 space 会被拒绝，且不会建单。
- space 的 `goal` 与 `context` 会随 assignment 注入该 space 的每个 worker；`SuperAgentRemember` 的 `scope: "space"` 可以记录只作用于该工作线的约束。
- `SuperAgentSpace` 的 `context` 读取当前上下文与 revision；`context-write` 必须带上读到的 revision，过期写入会被拒绝。上下文变更会进入之后的 assignment 与 resume，不会打断正在执行的 turn。
- 协调模式的状态块会显示 space 名称与每个 space 的 open 工单数；`SuperAgentRead` 的概览也会列出 space。
- 删除或归档暂未提供；space 记录与工单归属会随状态持久化。

## 在 TUI 中控制

`/superagent` 优先使用当前窗口内的进程内运行时；没有进程内运行时时才回退到 REST：它从 Kimi 数据目录读取 `server.token`，并查找存活的回环实例；两者都不可用时，它会说明如何启用。

| 命令 | 作用 |
| --- | --- |
| `/superagent` 或 `/superagent status` | 显示工作区、运行状态、准入模式、工单计数与健康状态 |
| `/superagent tickets` | 列出进行中的工单及其阶段与 id |
| `/superagent spaces` | 列出工作线、每个工作线的进行中工单数与 goal |
| `/superagent ticket <ticket-id>` | 显示一张工单的授权、worker 会话、最新汇报、PR 与结束状态 |
| `/superagent sources` | 列出事件源、启用状态、失败次数与最后一次错误 |
| `/superagent poll <source-id>` | 立即轮询一个事件源 |
| `/superagent policy` | 显示策略版本、准入模式、启用规则数与事件源 |
| `/superagent policy reset` | 按配置文件重建策略，并把所有权交还给配置 |
| `/superagent stop <ticket-id>` | 停止一张工单并撤回其 Mandate |
| `/superagent pause` | 停止 dispatch 与新研判 |
| `/superagent resume` | 恢复 dispatch 与研判 |
| `/superagent panel` | 打开全屏面板 |
| `/superagent start` | 报告运行时是否可达，或说明如何启用并启动 |

面板有六个页签：概览、工单、工作线、事件源、策略、健康。用 <kbd>Tab</kbd> 切换页签，<kbd>↑</kbd>/<kbd>↓</kbd> 移动选择；<kbd>S</kbd> 停止选中工单，<kbd>R</kbd> 重试，<kbd>A</kbd> 输入回答，<kbd>O</kbd> 显示其 worker 会话 id，<kbd>P</kbd> 暂停或恢复运行时，<kbd>F</kbd> 立即轮询选中的事件源，<kbd>C</kbd> 按配置重置策略，<kbd>M</kbd> 循环切换 accept mode，<kbd>Space</kbd> 开关规则或循环切换选中的准入单元格，<kbd>E</kbd> 编辑规则指令，<kbd>N</kbd> 新建条目，<kbd>X</kbd> 删除选中的 allowlist 成员、bot 或准入行，<kbd>Ctrl+R</kbd> 刷新，<kbd>Esc</kbd> 关闭面板。工单页签会在选中工单上方显示它的授权、最新汇报、PR 与结束状态；工作线页签显示每条工作线的进行中/已结束工单数，以及选中工作线的 goal、projects 与 context revision。

在策略页签里，选择先走规则，然后依次是每个事件源的 allowlist 成员、bot 与准入单元格。<kbd>N</kbd> 接受 `rule <id> | <name> | <instruction>`（或省略前缀的 `id | name | instruction`）、`allow <source> | <id> [| <name>]`、`bot <source> | <id> [| <name>]` 与 `row <source> | <row>`。任何事件源侧的改动都会以完整的 `sources` 映射 PATCH `/policy`，策略随之归 API 所有。

## REST API

所有路由位于 `/api/v1/superagent` 之下，请求体使用 snake_case，响应使用标准 `{ code, msg, data, request_id }` 信封。下文的事件流是唯一例外：流建立后以 Server-Sent Events 返回。

| 方法与路径 | 作用 |
| --- | --- |
| `GET /status` | 运行时状态与工单计数 |
| `GET /events` | 实时快照的 Server-Sent Events 流（见 [Web 与桌面端事件流](#web-与桌面端事件流)） |
| `GET /tickets?state=` | 列出工单，可按阶段（`person`、`working`、`idle`、`ended`）、`action`、`attention_only`、`space_id` 或 `limit` 过滤 |
| `GET /tickets/{id}` | 读取单张工单 |
| `GET /spaces` | 列出工作线、每个工作线的进行中/已结束工单数与上下文 |
| `POST /spaces` | 创建一条工作线（`name` 必填，可带 `goal`、`projects`、`context`） |
| `PATCH /spaces/{id}` | 更新工作线的名称、goal、projects 或 context |
| `POST /spaces/{id}/context` | 用读到的 `revision` 写入上下文；revision 过期返回 `40903` |
| `POST /tickets/{id}:stop` | 停止工单；请求体 `{ "reason": "..." }` 可选 |
| `POST /tickets/{id}:retry` | 为 blocked/failed 的工单重开 Assignment |
| `POST /tickets/{id}:resume` | 重新校验 Mandate 后恢复工单 |
| `POST /tickets/{id}:answer` | 回答待决问题；请求体 `{ "answer": "..." }` |
| `GET /policy` | 读取策略 |
| `PATCH /policy` | 替换 `accept_mode`、`rules` 或 `sources` |
| `POST /policy:reset` | 按 `[superagent]` 重建策略，并交还给配置管理 |
| `POST /pause` / `POST /resume` | 暂停或恢复 dispatch 与研判 |
| `GET /sources` | 列出事件源与 cursor |
| `POST /sources/{id}:poll` | 立即轮询某个事件源 |
| `GET /health` | 健康条目 |

实验开关关闭时，所有路由返回 `40423` 而不是报错崩溃；未知工单返回 `40424`，未知事件源返回 `40425`。

`POST /sources/feishu/events` 是飞书回调端点而不是客户端 API：它接收飞书的 challenge 或消息事件，校验可选签名与 token、解密加密 payload，然后把映射出的 trigger 交给 `intake`。该路由不出现在 OpenAPI 文档中。

router 与 worker 会话不会出现在普通会话列表中：`GET /api/v1/sessions` 默认隐藏 metadata 带 `superagentRole` 的会话，`include_superagent=true` 时重新列出。

## Web 与桌面端事件流

本仓库定义 Web 与桌面端面板使用的事件流合同；随包发布的 Web bundle 在仓库外，需单独接入该端点。客户端可用它替代轮询 status、tickets、sources 与 health 路由：

```text
GET /api/v1/superagent/events
```

该路由与其他 `/api/*` 路由使用同一个 KAP bearer token。`EventSource` 无法附加 `Authorization` 请求头，因此浏览器客户端用 `fetch` 读取 `response.body`，或使用允许自定义请求头的客户端。

流建立后服务立即发送一帧 `event: superagent.snapshot`，随后在连接保持期间每秒发送一次。每帧的 `data:` 行是一个 JSON 快照：

```text
event: superagent.snapshot
data: {"generated_at":1764384000000,"status":{...},"policy":{...},"tickets":[...],"sources":[...],"health":{...}}

```

载荷是完整快照，不是增量：

```json
{
  "generated_at": 1764384000000,
  "status": {
    "workspace_id": "ws_01",
    "started": true,
    "paused": false,
    "policy_version": "p_7",
    "accept_mode": "observe",
    "tickets": { "open": 2, "ended": 4, "attention": 1, "review": 1, "working": 0, "idle": 0 },
    "evaluations": 3,
    "effects": 2,
    "sources": 2,
    "health": { "ok": false, "errors": 1 },
    "last_event_seq": 128,
    "updated_at": 1764384000000
  },
  "policy": { "version": "p_7", "accept_mode": "observe" },
  "tickets": [
    {
      "id": "ticket_01",
      "title": "Fix the flaky checkout test",
      "stage": "person",
      "action": "answer",
      "worker_session_id": "superagent-worker-ticket_01",
      "attention_id": "attention_01",
      "attention_question": "Which major version?"
    }
  ],
  "sources": [
    { "id": "inbox", "state": "ready", "failures": 0 },
    { "id": "github", "state": "error", "failures": 3 }
  ],
  "health": {
    "ok": false,
    "entries": [
      { "key": "source:github", "state": "error", "detail": "rate limited", "at": 1764384000000 }
    ]
  }
}
```

| 字段 | 含义 |
| --- | --- |
| `generated_at` | 快照时间，Unix 毫秒 |
| `status` | 与 `GET /status` 相同的对象：工作区、运行状态、工单计数、研判、effect 与事件源总数、健康摘要、`last_event_seq` 与 `updated_at` |
| `policy` | 当前 `version` 与 `accept_mode`（`off`、`observe` 或 `auto`） |
| `tickets` | 仅打开的工单，按最近更新排序，最多 100 条。每条包含 `id`、`title`、`stage`、阶段对应的 `action`、最新 Assignment 的 `worker_session_id`，以及 Attention 待决时的 `attention_id` 与 `attention_question` |
| `sources` | 每个事件源的 `id`、`state`（`ready`、`error` 或 `disabled`）与 `failures` |
| `health` | `ok` 与健康 `entries`（`key`、`state`、`detail`、`at`） |

客户端每帧都用完整快照替换本地状态：没有 `Last-Event-ID` 重放，也没有事件历史。`EventSource` 会自动重连；基于 `fetch` 的客户端自行退避重连。无论哪种方式，重连后的第一帧都是完整快照，因此无需重放。运行时尚未就绪时流仍会建立，并在运行时启动前报告 `started: false`。

实验开关关闭时，请求返回标准 JSON 信封（code 为 `40423`）而不是切换到 SSE；客户端应在读取帧之前检查响应内容类型。

命令仍走 REST：`POST /tickets/{id}:stop`、`:retry`、`:resume`、`:answer`，`PATCH /policy`、`POST /policy:reset`，以及 `POST /pause` / `POST /resume`。事件流只报告状态，命令的效果会出现在之后的快照中。

`kimi web` 附带的 Web UI bundle 在本仓库之外构建；本端点就是该 bundle 消费的实时状态契约。

### WebSocket 传输

能建立 WebSocket 的客户端可以用同一份快照，不必解析 SSE 帧：

```text
ws://<host>:<port>/api/v1/superagent/ws
```

握手携带与其他 `/api/*` 路由相同的 KAP bearer token：可以是 `Authorization: Bearer <server.token>` 请求头，也可以是 `Sec-WebSocket-Protocol: kimi-code.bearer.<server.token>` 子协议项。浏览器无法为 `WebSocket` 设置请求头，因此使用子协议形式；服务端会把选中的 `kimi-code.bearer.<token>` 原样回显。token 缺失或无效时握手以 `401` 失败，其他路径在协议切换前即被断开。

该端点在两种监听方式上都可用。以 `kimi web --socket <path>` 启动的服务把同一个 WebSocket 放在 socket 的 JSONL RPC 传输上，而不是 HTTP 升级：发送 `{"type":"ws.open","id":"<id>","path":"/api/v1/superagent/ws"}`，从 `{"type":"ws.msg","id":"<id>","data":"<帧 JSON>"}` 读取每一帧，用 `{"type":"ws.close","id":"<id>"}` 关闭。socket 模式与 REST 一样不校验 bearer token，也没有 HTTP 升级过程，因此上面的 Host、Origin 和 token 检查在此不适用；仅所有者可访问（`0600`）的 socket 文件就是访问边界。

每条消息是一帧 JSON。升级完成后立即发送第一帧，载荷与 SSE 的 `data:` 行相同；之后每秒一帧：

```json
{"type":"superagent.snapshot","data":{"generated_at":1764384000000,"status":{...},"policy":{...},"tickets":[...],"sources":[...],"health":{...}}}
```

| 帧 | 含义 |
| --- | --- |
| `superagent.snapshot` | 完整快照；客户端用 `data` 替换本地状态 |
| `superagent.attention` | 本连接建立之后才变为待决的注意力：`data` 含 `attention_id`、`ticket_id`、`title` 与 `question`。每条注意力只推一次；第一帧快照作为基线，重连不会重放已经处于待答状态的注意力 |
| `superagent.unavailable` | SuperAgent 未开启；`code` 为 `40423`。服务端只发送这一帧，随后以 `1011` 关闭连接 |

服务端每 10 秒 ping 一次，连接静默 20 秒即被终止。浏览器会自动回 pong，客户端无需再发送其他帧；唯一会得到响应的客户端帧是 `{"type":"ping"}`，服务端回 `{"type":"pong"}`，其他帧一律忽略。这条传输不接收任何命令。

重连后客户端用收到的第一帧整体替换本地状态：没有 cursor、没有重放，也不会响应 `Last-Event-ID`。每条连接彼此独立，客户端重连后需要自行关闭旧连接。与 SSE 一样，命令仍走 REST：`POST /tickets/{id}:stop`、`:retry`、`:resume`、`:answer`，`PATCH /policy`、`POST /policy:reset`，以及 `POST /pause` / `POST /resume`。

## 协调模式（主智能体只协调）

除了常驻运行时之外，当前窗口的主智能体还可以进入**协调模式**：`/superagent mode on` 之后，主智能体只能协调——把请求转成工单、组织工作线、跟进工单、回答工单提问、停止工单；它不再自己读代码、改文件或跑命令。`/superagent mode off` 退出，主智能体恢复正常工具。

- 进入条件：实验开关开启、feature 已组装、协调工具未被禁用、SuperAgent 运行时可启动。任一不满足时拒绝进入并给出原因。
- 模式内可用的工具：`SuperAgentDispatch`、`SuperAgentRead`、`SuperAgentRemember`、`SuperAgentSpace`、`SuperAgentAccept`、`SuperAgentAnswer`、`SuperAgentStopTicket`、`SuperAgentModeExit`，以及对人的 `AskUserQuestion` 与 `NotifyUser`。其余工具在披露与执行两侧都被拒绝。
- 派单是**显式**的：不经过 Gate、不经过模型研判，也不受 `superagent.allowed` 与 `accept_mode` 约束——键盘前的人就是授权人。运行时 paused 时拒绝派单。
- 执行仍然发生在 `superagent-worker-*` 会话与各自的 worktree 中；模式只改变主智能体在这个会话里的姿态，不改变工单生命周期与策略归属。
- 模式与 plan / spec / swarm / tower 互斥：进入时驱逐它们，它们进入时也会退出本模式。
- 远端来源（inbox / GitHub / 飞书）的候选仍由 `superagent-router-*` 会话研判，不受影响。

## 数据与恢复

状态位于 `<KIMI_CODE_HOME>/superagent/<workspace-id>/`：

- `state.json` — 事件源、策略、工单、Assignment、Attention、Effect、健康状态。
- `events.jsonl` — 追加式日志；末尾残缺可容忍。活动文件超过 8 MiB 时轮转为 `events.<n>.jsonl`，`state.json` 已覆盖的归档只保留最新 8 个。
- `lock` — 单写者锁；过期锁会被回收。
- `worktrees/` — 每张工单一个 Git worktree。工单结束后，下一次健康巡检会尝试清理：只有 worktree 干净、且分支没有超出基线的独有 commit 时才会删除。有未提交改动、存在独有 commit、或已不在磁盘上的 worktree 会保留，分支本身从不删除。

所有外部副作用先入库再执行。重启后，运行中的 Assignment 转为带恢复说明的 resume，待执行 Effect 按序重放，未处理的 Attention 仍在等待。已见触发器的索引同样持久：已经准入或拒绝的触发器在重启后仍会被去重，飞书 webhook 也会用持久化的 cursor 预填内存中的消息集合。回复携带不可预测的幂等标记；重试时只有 agent 账号或已列出的 bot 写的标记才算已发送，其他用户的评论不能压制回复。飞书没有正文标记，因此飞书回复是 at-least-once。

## 安全默认

- 单仓库、单工作区、单实例；不做多租户托管。
- 默认启用两条低风险主动规则（`copy` 与 `bug-report`），且默认 `accept_mode` 是 `observe`，因此在切到 `auto` 之前只记录 would-accept；想从零开始可写 `rules = []` 或在面板里停用。默认不自动合并。
- worker 分支使用 `agent/` 前缀；PR 才是真正的合并门禁。
- 密钥只来自环境变量或既有 provider 配置。
- router 与 worker 会话使用专用的 `superagent-router` 与 `superagent-worker` profile；worker profile 排除了向人提问、进入 Plan 模式、派发 subagent 的工具。

## 下一步

- [斜杠命令](../reference/slash-commands.md) — `/superagent` 完整语法与其他命令
- [内置工具](../reference/tools.md#superagent) — router 与 worker profile 获得的工具
- [配置文件](../configuration/config-files.md#superagent) — `[superagent]` 的全部字段
- [环境变量](../configuration/env-vars.md) — 实验开关与 `KIMI_SUPERAGENT_*` 覆盖
