# 启动

用户怎么连上刚启动的产品、建第一个项目，以及启动时要联系的外部依赖（用户配置的 MCP 服务、Kimi 账号服务）一直不响应时，产品照样启动、答完消息、正常退出，不干等它们。场景让依赖一直挂到场景结束，不放行：产品只要在哪一步等了它，那一步就会超时，所以场景只看产品能不能走完，不做计时断言。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `desktop-corrects-the-external-server-token-and-restarts` | 用错误令牌连接独立的本机服务，重新输入正确令牌后对话。重开 Desktop 无需再输，追问带上原回答 | #6424 | 契约。造景：外部服务独立运行，先在 Web 建立项目，Desktop 单独保存连接信息 |
| `web-corrects-a-rejected-server-token` | 从不含令牌的地址打开 Web。输入错误令牌后再次看到认证框，改正后能对话。重开原地址不用再输，模型收到之前的回复 | 扩展 #6201 的手输令牌场景，补 05 | 等错误提交触发页面重载后再核对弹窗。Desktop 的弹窗、桥接和请求由 `apps/desktop/tests/renderer/server-token-recovery.test.ts` 验证。 |
| `answers-while-an-mcp-server-never-starts` | 用户配置的 MCP 服务收到 `initialize` 后一直不答复时，产品照样启动、答完第一条消息，退出时也不等它 | 随 #6148 加入；守 #2586（MCP 首次连接卡住启动），#5433 把回合开始前等 MCP 的时间封顶 2 秒 | 契约：启动、第一条消息有回复、收尾时正常退出，产品确实去连了这个服务（`unansweredInitializes()` 大于 0）。造景：`startup_timeout_ms` 配成 10 分钟，远大于测试的等待时间，产品在启动、发消息或退出时等这个连接，场景就会超时 |
| `answers-after-a-restart-while-kimi-services-never-answer` | 登录之后重启，产品启动时向 Kimi 账号服务发的请求（模型目录、账号资料、工作区、用量、客户端配置、资源配置）一个都不答复，产品照样启动、答完下一条消息，退出时也不等它们 | 随 #6148 加入 | 契约：重启后能发消息、有回复，回复之后至少挂住了一个启动请求，收尾时正常退出；挂住的请求到产品退出后才由假服务关闭时放掉。现状：各面启动时发的请求不同（TUI 发上面除用量以外的全部，ACP 只发一个客户端配置），所以只要求至少挂住一个；TUI 启动前等升级策略最多 2 秒是有意的限时等待，挂住时客户端自己超时放弃 |
| `web-connects-with-a-typed-server-token` | 用户打开不带令牌的 `kimi web` 地址，在 `Server token required` 里填入终端打印的令牌后连上，能对话；重启 `kimi web` 后再打开同一个地址，浏览器记得令牌、不再问，接着聊 | 令牌对话框随 Desktop 并入本仓库（#5079）；补功能 05 的另一半：别的 Web 场景都打开带 `#token=` 的地址，手输令牌没有场景 | 契约：填对令牌就能连上，重启后不再问。只在 Web 跑：只有 Web 在地址上打开。造景：令牌从终端的 `Token:` 一行抄，不是从地址里取 |
| `first-message-before-any-project-goes-out-once-the-project-exists` | Web 第一次打开、还没有项目时，用户直接写第一条消息回车：产品先弹出 `Choose a workspace first`，弹窗期间文字一直在输入框里；用户点 `New project` 把文件夹建成项目后，这条消息自动发出，会话里只有一次 | #5161（首次使用时建项目后，第一条消息既没发出去、也不在输入框里）；写场景时发现输入框里的那次回车会把 `Choose a workspace first` 当场确认掉，用户看不到这句说明，修在同一个 PR（`ConfirmDialog.vue`，单测在 `apps/desktop/packages/app-components/test/dialog.test.ts`） | 契约：弹窗期间文字不丢；项目建好、工作区受信任时这条消息自动发出，只发一次。只在 Web 跑：Desktop 建项目要过系统的文件夹选择框，驱动答不了；TUI、ACP 总在一个文件夹里。造景：选项 `withoutProject` 让驱动不替用户建项目；E2E 默认用环境变量信任工作区，所以建完项目走的是「自动发出」这条路。回注（都在 Web 上红）：建项目后的待发消息用 `!== null` 判断「已切到别的会话」（#5161 的根因），报「created the project, but the product did not send」；输入框提交时就清空，报「saw the message input lose」；确认框不排除输入框里的回车，等不到 `Choose a workspace first` |
| `failure-page-retries-the-local-server-once-the-cause-is-gone` | Desktop 的本地服务起不来时，主窗口显示 `Failed to start the local server` 故障页，写明哪个文件夹建不了，并给出 `Retry connection`；用户把占着位置的文件删掉、点 `Retry connection` 后，本地服务起来，进了主界面，能正常对话 | 故障页随 Desktop 并入本仓库（#5079）；功能地图 119（启动失败时看到故障提示并恢复）是 P0，此前只在单测里测 `connect()` 和按钮接线，没有在真的 Electron 里走过一遍 | 契约：故障页说出原因、有重试入口；故障期间一个模型请求都不发；原因消除后点重试就能用，不用重启应用。只在 Desktop 跑：TUI 和 `kimi acp` 不起本地服务，`kimi web` 起不来就在终端里报错退出。造景：选项 `serverFolderTaken` 在数据目录里放一个名叫 `server` 的普通文件，本地服务登记自己时建不了 `server/instances`（数据目录里的真实状态，不碰产品）；`freeServerFolder()` 是用户删掉这个文件。回注（Desktop 重建后跑，都红）：`connect.ts` 连接失败时不加载故障页，启动时等不到故障页；`lifecycle.ts` 里 `Retry connection` 不再重新连接，`retryConnection` 报「neither started its local server nor showed the failure page again」 |
| `kimi-cli-session-carries-on-after-migration` | 用过 kimi-cli 的用户第一次启动 TUI：迁移界面问要不要迁移，用户选「Migrate now」再选连会话一起迁；之后在 `/sessions` 里看到带 `[imported]` 的旧会话，打开能看到旧回答，接着聊的请求带着 kimi-cli 留下的提问和回答 | #3446（迁过来的会话打开后对话为空或错乱，接着聊时新回合和导入的历史撞在一起）；旅程 J1 的 old-session（`feature-map/journeys.json`），之前只有 `packages/migration-legacy` 的单测；功能 C10 | 契约：启动时提供迁移；迁过来的会话能打开、能接着聊，旧的提问和回答都进请求。只在 TUI 跑：只有 TUI 启动时提供迁移。造景：选项 `kimiCliSession` 在测试 home 的 `~/.kimi` 下写 `kimi.json`（登记测试工作区）和一个只有一问一答的会话（`context.jsonl`、`state.json`），TUI 驱动在启动时回答迁移界面 |

## 不在这里

- 有上限、但偏长的等待（例如等满 8 秒的账号资料请求超时、5 秒的客户端配置超时再继续）：挂住时产品等到超时照样能走完，场景看不出来，测试里也不能断言墙钟时间。交给每晚的性能作业计时。
- 模型目录（models.dev）：测试里由网络桩直接回 404（`tests/e2e/surfaces/offline.ts`），挂不住；Web 和 Desktop 在后台拉它，失败退回缓存或内置目录。
- 更新检查：测试默认关掉（`KIMI_CODE_NO_AUTO_UPDATE=1`），testkit 也没有能挂住的假更新服务。
- MCP 服务启动慢、但在 `startup_wait_ms` 之内：`config/slow-mcp-server-tools-reach-the-first-request`。

## 红了先看

- 超时停在启动、重启那一步或「等回合结束」：产品在等被挂住的依赖。先看最近的改动是不是在显示输入框或开始回合之前 await 了 MCP 连接（`loop.beforeStart('mcp')` 等 `mcp.ready` 本来有 `startup_wait_ms` 的上限），或者 await 了某个没有超时的 Kimi 服务请求（例如登录后拉模型目录）。
- 收尾报产品没能正常退出：先看退出流程是不是在等还在连接的 MCP 服务，或者在等还没答复的 Kimi 服务请求（例如 await 了后台刷新模型目录的 promise）。
- 报 `unansweredInitializes()` 是 0：产品没去连这个 MCP 服务，先看 `mcp.json` 有没有被读到。
- 报一个启动请求都没挂住：产品重启时不再找 Kimi 账号服务要东西了，或者接口路径变了，先看 `kimi.requests()` 里重启之后的请求。
