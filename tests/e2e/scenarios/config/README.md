# 用户配置

用户写在 `config.toml`、`mcp.json` 里的东西，在四个面上都真的生效：权限规则、hook、MCP 服务的等待时间、子 agent 的超时、模型列表。配置写错时不能挡住会话，也不能悄悄被忽略，界面上要说清哪里错了。

这组场景的来源是一次专门的排查：过去几个月里，用户配置相关的严重 bug 反复出现（静默越权、hook 从不触发、配置一错就打不开会话），而当时没有一个场景用到 `config` 或 `mcp` 选项。下表「来源」里「守 #xxxx」是这个场景要防止复发的旧 bug。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `invalid-config-sections-are-shown` | 配置里有写错的段时，启动时、编辑配置并 reload 后、重启后都显示是哪一段错了，会话照常能用 | 修 bug #5657（配置写错时界面看不到）；守 #4951 | 契约（负责人定）：TUI、Desktop、Web 必须看得到。提示原文 `Ignored invalid config section [...]` 是现状，产品改措辞时同步改。ACP 排除是现状：服务端目前只把重试进度发成通知 |
| `invalid-config-sections-do-not-block-sessions` | 配置里有写错的段时，照样能开新会话、能恢复旧会话 | #5582；守 #4951 | 契约（负责人定）：写错的配置不挡会话。造景：具体写错哪一段 |
| `permission-rules-from-the-config-file-apply` | 配置里的 deny、allow、ask 规则都生效，重启后恢复出来的会话也装着规则；`yolo` 下 ask 规则照样问 | 随 #5585 加入；守 #4757（规则没装上，静默越权） | 契约：deny 的命令不跑、ask 的命令必问。拒绝原文 `was denied by permission rule. Reason: ...` 是发给模型的文字 |
| `session-whose-model-was-removed-reopens` | 会话用的模型从配置里删掉后，重启还能打开这个会话、历史还在；用户换一个模型接着聊，请求发给新选的模型，带着重开前的历史 | #5582；守 #4982、#5212 | 契约：重开本身不发请求；换模型后的请求用新模型、带着旧历史。现状：Desktop 和 Web 打开这种会话时弹出 `Session model unavailable`，驱动的 `switchModel()` 点它的 `Change model` 进模型菜单 |
| `slow-mcp-server-tools-reach-the-first-request` | MCP 服务启动慢、但在 `startup_wait_ms` 之内时，第一次请求就带着它的工具，重启后也是 | #5582；守 #4904、#4364（这一族修过十次以上） | 契约：第一次请求就有工具。造景：3 秒延迟、10 秒等待，只要延迟小于等待即可 |
| `stop-hook-continues-each-turn-once` | Stop hook 在项目目录下运行，每个回合结束后都跑；hook 拦下时模型收到理由，只续跑一次 | #5582；守 #4884（2.6.0 起 Stop hook 从不触发）、#4242（hook 的工作目录）、#4956（拦截续跑） | 契约：行为以 #4956 和用户文档 `docs/zh/customization/hooks.md` 为准（负责人定）。hook 属于对外契约文件，改行为要在 PR 里列出使用方。ACP 排除：由下一条覆盖 |
| `stop-hook-continuation-reaches-acp-editor` | ACP 编辑器能看到 Stop hook 拦下后续跑的那个回合 | 修 bug #5586（ACP 丢掉续跑的回合） | 同上 |
| `subagent-runs-with-its-timeout-turned-off` | 配置把子 agent 超时设为 0（关闭）时，子 agent 跑到结束，不会一启动就超时 | #5582；守 #4868、#4943 | 契约：`timeout_ms = 0` 表示不超时。这里只守「配置从文件进到子 agent」的接线 |
| `config-saved-by-windows-notepad-is-read` | 用 Windows 记事本存的 `config.toml`（开头有 UTF-8 字节顺序标记、CRLF 换行）照常读：第一行 `default_model` 也生效 | #3392 测了写回保留格式，这里补读取一侧；旅程 J1（`feature-map/journeys.json`） | 契约：回答的是第一行指定的模型。造景：场景选项 `configFile: { bom: true, lineEndings: 'crlf' }`，`configure()` 写回时同样处理。配置的写回保留 CRLF 由 `packages/agent-core-v2/test/app/config/writeback.test.ts` 测 |

## 不在这里

- 权限规则的匹配和取值边界：引擎的单元测试（`packages/agent-core-v2/test/agent/permissionRules/`）。这里每种配置只守一条代表性路径，证明它从文件一路接到了 agent。
- 用 `kimi -p`（print 模式）时的配置：不在新 E2E 里，在 `apps/kimi-code/test/cli`。
- MCP 工具在会话中途变化：`conversation/compact-after-an-mcp-server-added-a-tool` 和 `cache/` 下的 MCP 场景。

## 红了先看

- 这组场景守的是「接线」：同一份配置，CLI、kap-server、ACP 三种宿主各有一份装载代码。只在某一个面上红，先看那个面的宿主有没有把配置传进去。
- 配置写错时场景挂住、会话打不开：不要改断言，这正是要防的回归。
