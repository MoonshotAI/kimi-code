# 用户配置

用户写在 `config.toml`、`mcp.json` 里的东西，在四个面上都真的生效：权限规则、hook、MCP 服务的等待时间、子 agent 的超时、模型列表。配置写错时不能挡住会话，也不能悄悄被忽略，界面上要说清哪里错了。

这组场景的来源是一次专门的排查：过去几个月里，用户配置相关的严重 bug 反复出现（静默越权、hook 从不触发、配置一错就打不开会话），而当时没有一个场景用到 `config` 或 `mcp` 选项。下表「来源」里「守 #xxxx」是这个场景要防止复发的旧 bug。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `disabled-project-skill-falls-back-to-extra-directory` | 模型按名称加载项目技能，停用该文件并重启后，旧路径不可再用。同名团队版仍可由模型和用户调用 | #6135、#4690 · [技能来源](../../../../docs/zh/customization/skills.md) | 契约：模型发出 Skill 调用，回复从实际加载并展开参数的正文取值。区分当前轮与旧历史，再到新会话核对清单及手动选择。两份文件仍在 |
| `disabled-skill-name-blocks-all-copies` | 按名称禁用后，项目目录和额外目录的同名技能都不再列出，名称相近的技能仍可使用 | #6135 · [按名禁用](../../../../docs/zh/configuration/config-files.md#skills) | 检查启动配置、模型清单、实际收到的技能正文和三个文件。[引擎测试](../../../../packages/agent-core-v2/test/integration/conversation/user-skills.test.ts)验证按名称和指定两个绝对路径调用时的拒绝结果 |
| `skill-added-while-open-runs-after-reload` | 终端开着时新加的项目技能，/reload 后就能用命令调用，模型收到技能正文 | #6892 弄坏产品后没有测试发现 | 契约：不用重启。没载入时命令会当成普通文字发给模型，所以查正文 |
| `skill-arguments-reach-the-model-as-typed` | 用户在技能后面打的参数里带 `$5`、`$&`、`$1` 或占位符名字时，模型收到的技能正文里是用户打的原样；Web 和 Desktop 从菜单选技能再打参数，第一个参数是用户打的第一个词 | #7162、#7205 | 契约：参数只填一遍，不二次展开。按位置、按名字、整串三种占位符都查，从模型收到的请求里取正文 |
| `product-skills-can-be-turned-off` | 重启后无法再加载内置产品指南，新会话仍可加载项目技能 | #6506 · [内置技能配置](../../../../docs/zh/customization/skills.md) | 契约：分别验证开启时的清单与正文、关闭后的拒绝和新会话清单。只读取技能内容，不访问文档网站 |
| `configured-tools-limit-the-first-turn` | 各端按启动配置只提供 Read，首轮读取文件并展示成功结果 | #1735 · [全局工具开关](../../../../docs/zh/configuration/config-files.md#tools) | 逐次检查可见集合和读取的正文。[策略测试](../../../../packages/agent-core-v2/test/features/permission/agent/toolPolicy/configured-tools.test.ts)分别核对禁用和未列入的调用及磁盘结果 |
| `edited-project-instructions-reach-the-open-session` | 会话开着时用户在产品外改了 `AGENTS.md`，不重启，随后的提问提醒模型一次，指向改过的文件，之后不重复 | #7016 | 契约：监视开着时改动能到达打开的会话。造景：界面上看不出产品何时发现改动，所以接着提问直到收到提醒，最多 12 轮，回复分两段到达来拉开时间。监视坏了会一直收不到，场景变红 |
| `external-config-changes-reach-the-session` | 监视开启时外部编辑触发错误提示，同次保存的有效规则在下一轮生效。关闭时原会话仍能写入，重启后才按新规则拒绝 | #4015 · [监视配置](../../../../docs/zh/configuration/config-files.md#watch) | 契约：用分段回复区分用户输入和配置诊断，不主动重载。ACP 不显示配置告警，只测关闭监视。造景：编辑时用 held 暂停回复，关闭监视的对照让回复分段到达，避免快速客户端在配置重读前就完成下一轮 |
| `global-instructions-survive-discard-and-restart` | 窗口设置保存全局指令，取消离开仍可编辑，再放弃草稿。重启后续聊，新会话同时使用全局和项目指令 | #5262 · [全局指令文件](../../../../docs/zh/configuration/data-locations.md) | 契约：确认原文再编辑，保存和放弃后都查用户目录里的文件，项目文件不变。只在 Web、Desktop 有此设置页 |
| `new-sessions-start-in-plan-mode` | 首次提问按配置进入计划模式。手动退出后，新会话仍受计划模式约束，不能写入普通文件 | #6506 核对[新会话默认值](../../../../docs/zh/configuration/config-files.md) | 契约：同时核对模型提醒、切换状态、写入失败原因和磁盘。无命令行参数 |
| `default-permission-mode-controls-the-first-edit` | 首次启动后直接编辑文件。未设置默认模式时先看到审批且文件原样，批准后才改动。设置 `auto` 时直接完成同一次编辑 | 沿用 #6326 的审批前磁盘核对，补 G05 | 两个用例使用独立目录，只改变 `default_permission_mode`。契约见[配置文件](../../../../docs/zh/configuration/config-files.md)。 |
| `invalid-config-sections-are-shown` | 配置里有写错的段时，启动时、编辑配置并 reload 后、重启后都显示是哪一段错了，会话照常能用 | 修 bug #5657（配置写错时界面看不到）；守 #4951 | 契约（负责人定）：TUI、Desktop、Web 必须看得到。提示原文 `Ignored invalid config section [...]` 是现状，产品改措辞时同步改。ACP 排除是现状：服务端目前只把重试进度发成通知 |
| `invalid-config-sections-do-not-block-sessions` | 配置里有写错的段时，照样能开新会话、能恢复旧会话 | #5582；守 #4951 | 契约（负责人定）：写错的配置不挡会话。造景：具体写错哪一段 |
| `permission-rules-from-the-config-file-apply` | 配置里的 deny、allow、ask 规则都生效，重启后恢复出来的会话也装着规则；`yolo` 下 ask 规则照样问 | 随 #5585 加入；守 #4757（规则没装上，静默越权） | 契约：deny 的命令不跑、ask 的命令必问。拒绝原文 `was denied by permission rule. Reason: ...` 是发给模型的文字 |
| `private-folder-stays-out-of-reads-and-searches` | 配置里禁止读取一个文件夹后，模型读里面点开头的文件、经指向它的链接读，都被拒绝；按内容和按名字搜索，结果里都没有里面的文件；其他文件照常读、照常搜到 | #7008 | 契约：私密文件的内容不进请求，拒绝原文 `was denied by permission rule. Reason: ...` 是发给模型的文字。用 `ripgrep: true` 提供真实的 rg，用 `folderLinks` 在启动前建好文件夹链接（Windows 上是 junction，不需要管理员权限）。造景：文件名和正文 |
| `session-whose-model-was-removed-reopens` | 会话用的模型从配置里删掉后，重启还能打开这个会话、历史还在；用户换一个模型接着聊，请求发给新选的模型，带着重开前的历史 | #5582；守 #4982、#5212 | 契约：重开本身不发请求；换模型后的请求用新模型、带着旧历史。现状：Desktop 和 Web 打开这种会话时弹出 `Session model unavailable`，驱动的 `switchModel()` 点它的 `Change model` 进模型菜单 |
| `mcp-server-started-by-a-command-on-the-path-answers` | `mcp.json` 里用一个光秃秃的命令名（像 `npx`）配一个 stdio MCP 服务，这个命令在用户的 PATH 上（Windows 上是 `.cmd` 脚本）：四个面上产品都能把它起起来，模型加载它的工具，调用后拿到它的回答 | 守 #4804（Windows 上 npx 这类 `.cmd` 启动的 stdio MCP 起不来）的宿主那一段：根因在引擎层已由 `packages/agent-core-v2/test/integration/conversation/testkit-model.test.ts` 守住，E2E 补的是各个面把 PATH 和环境交给 MCP 子进程 | 契约：配置里写命令名就能起，工具和回答都到模型。造景：`mcp` 选项写 `transport: 'stdio'`，driver 用 testkit 的 `fakeMcpServer` 垫片在测试 home 的 `user-bin` 放一个随机名字的命令（Windows 上是 `.cmd`），`productEnv` 看到这个目录就把它放到 PATH 最前面，等于用户装过一个工具；MCP 配置的 `env` 里不写 PATH，宿主丢了 PATH 就会被拦住。回注（TUI、Web、ACP 都红）：`client-stdio.ts` 的 `mergeStdioEnv` 和 `hostProcessService.ts` 的 `buildEnv` 都只用 MCP 配置里的环境变量，报「配置里用命令名写的 stdio MCP 服务起来了」。Windows 上把 `.cmd` 改回不经 `cross-spawn` 的回注本机做不了，靠 CI 的 Windows 任务看正向通过 |
| `quitting-ends-an-mcp-server-that-does-not-stop-by-itself` | 用户关掉产品时，输入关闭后仍不退出的 stdio MCP 服务也随之结束；重开后产品重新启动它，模型照常拿到它的回答 | 守 #5834（退出 Desktop 后 MCP 服务还留着）。官方 SDK 写的服务在输入关闭后也不会自己退出，其余场景的假服务会，所以看不出残留 | 契约：产品启动的 MCP 服务不能比产品活得久，由收尾的残留进程检查判定。造景：`outlivesItsInput` 让假服务一直开着定时器 |
| `mcp-server-that-needs-oauth-answers-once-the-user-authorizes-it` | `mcp.json` 里配了一个要 OAuth 的远程 MCP 服务。用户让 agent 用它时，模型只拿到它的授权工具；调用并批准后，产品在对话里请用户去浏览器授权（Desktop、Web 是带链接和 `Open authorization page` 按钮的卡片，TUI 自己打开浏览器并在工具下面写出链接），用户在授权页点 `Approve` 后产品连上它，模型知道授权成功；之后新会话里模型拿到这个服务真正的工具，调用后收到它的回答 | 守 #5246（Desktop 调用没授权的 MCP 只显示空参数和等待，没有授权链接） | 契约：授权前只有授权工具；对话里有能点的授权入口，点了浏览器打开这一页；授权后产品报告连上，新会话里有真正的工具、回答到达模型。现状：同一会话里授权成功后，为了提示词缓存工具列表不变，新工具只在提醒里通告名字，不支持按需加载的模型拿不到它的定义（已记入专题待解决），所以场景在新会话里调用。ACP 排除：`kimi acp` 只把链接写在工具调用标题里，不打开浏览器。造景：testkit 的假 MCP 带完整的授权码流程（元数据、动态注册、授权页、PKCE），授权页由驱动像浏览器那样提交。回注：去掉 `auth.ts` 给授权工具标的 `mcp_oauth` 展示信息，Web 红（等不到授权卡片），TUI 绿；去掉 TUI `mcp-oauth.ts` 里打开浏览器的那一句，TUI 红（浏览器没打开授权页） |
| `slow-mcp-server-tools-reach-the-first-request` | MCP 服务启动慢、但在 `startup_wait_ms` 之内时，第一次请求就告诉模型它有哪些工具可以加载，重启后也是 | #5582；守 #4904、#4364（这一族修过十次以上） | 契约：第一次请求就列出工具。造景：3 秒延迟、10 秒等待，只要延迟小于等待即可 |
| `stop-hook-continues-each-turn-once` | Stop hook 在项目目录下运行，每个回合结束后都跑；hook 拦下时模型收到理由，只续跑一次 | #5582；守 #4884（2.6.0 起 Stop hook 从不触发）、#4242（hook 的工作目录）、#4956（拦截续跑） | 契约：行为以 #4956 和用户文档 `docs/zh/customization/hooks.md` 为准（负责人定）。hook 属于对外契约文件，改行为要在 PR 里列出使用方。ACP 排除：由下一条覆盖 |
| `stop-hook-continuation-reaches-acp-editor` | ACP 编辑器能看到 Stop hook 拦下后续跑的那个回合 | 修 bug #5586（ACP 丢掉续跑的回合） | 同上 |
| `subagent-runs-with-its-timeout-turned-off` | 配置把子 agent 超时设为 0（关闭）时，子 agent 跑到结束，不会一启动就超时 | #5582；守 #4868、#4943 | 契约：`timeout_ms = 0` 表示不超时。这里只守「配置从文件进到子 agent」的接线 |
| `config-saved-by-windows-notepad-is-read` | 用 Windows 记事本存的 `config.toml`（开头有 UTF-8 字节顺序标记、CRLF 换行）照常读：第一行 `default_model` 也生效 | #3392 测了写回保留格式，这里补读取一侧；旅程 J1（`feature-map/journeys.json`） | 契约：回答的是第一行指定的模型。造景：场景选项 `configFile: { bom: true, lineEndings: 'crlf' }`，`configure()` 写回时同样处理。配置的写回保留 CRLF 由 `packages/agent-core-v2/test/app/config/writeback.test.ts` 测 |
| `invalid-permission-reload-keeps-deny-until-restart` | 合法的 Write 拒绝规则在权限段改坏并重载后继续拦截。保留坏配置重启，写文件前弹出默认审批，批准后才落盘。 | #5657 的配置告警与 #4757 的权限规则，旅程 J2 | 核对两次拒绝的工具结果、告警、批准前后真实文件。ACP 编辑器没有重载会话配置的命令。 |

## 不在这里

- 权限规则的匹配和取值边界：引擎的单元测试（`packages/agent-core-v2/test/features/permission/agent/permissionRules/`）。这里每种配置只守一条代表性路径，证明它从文件一路接到了 agent。
- 用 `kimi -p`（print 模式）时的配置：不在新 E2E 里，在 `apps/kimi-code/test/cli`。
- MCP 工具在会话中途变化：`conversation/compact-after-an-mcp-server-added-a-tool` 和 `cache/` 下的 MCP 场景。

## 红了先看

- 这组场景守的是「接线」：同一份配置，CLI、kap-server、ACP 三种宿主各有一份装载代码。只在某一个面上红，先看那个面的宿主有没有把配置传进去。
- 配置写错时场景挂住、会话打不开：不要改断言，这正是要防的回归。
