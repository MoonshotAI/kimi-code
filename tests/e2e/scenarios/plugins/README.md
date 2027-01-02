# 插件

用户从插件市场装上、关掉、卸载插件之后，之后新建的会话真的跟着变：插件带的技能出现在或者离开发给模型的技能清单，而不是只改了插件页上的显示。插件带的应用（远程 MCP 服务）要授权时，产品要发起授权、给出连接入口，连上之后模型才拿得到它的工具。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `plugin-skill-follows-install-turn-off-and-uninstall` | 登录后从插件市场装一个带技能的插件，新会话的请求里列出这个技能，用它时模型收到技能正文；关掉插件后新会话不再列出，重新打开后又列出，卸载后不再列出 | #6091 | 契约：四个节点上请求里有没有这个技能、用技能时模型收到正文。现状：插件市场要登录才读得到；改动只对新会话生效；TUI 从非官方地址安装会先问是否信任第三方插件；Desktop 和 Web 上刚装完插件，新会话发第一条消息之前斜杠菜单里没有它的技能（产品问题，已登记），所以场景先发一条消息再用技能。ACP 排除：没有管理插件的命令或请求。造景：插件 ID、显示名、技能名、描述和正文，目录里的分类是 `official` |
| `plugin-app-that-needs-oauth-asks-on-install-and-offers-connect-after-a-restart` | 从插件市场装一个带应用的插件，应用是要 OAuth 的远程 MCP 服务，插件清单里没有任何「要授权」的提示：装完产品自己打开这个应用的授权页；用户没授权就关掉，重启产品后在插件详情里看到这个应用的 `Connect`，点了在浏览器里授权，应用显示 `Connected`；新会话里模型拿到应用真正的工具，调用后收到它的回答 | 守 #5197（装要 OAuth 的 MCP 插件不出授权流程，重启后详情页没有连接按钮） | 契约：装完发起授权（浏览器打开它的授权页）；重启后详情里有 `Connect`；授权后已连接、新会话里有真正的工具、回答到达模型。现状：产品的离线状态查询（`verify=false`）看不出这个应用要授权，要靠按插件定向探测，这正是 #5197 修的地方。只在 Desktop 和 Web：TUI 的 `/plugins` 装完不发起授权、也没有 `Connect`，ACP 没法装插件。造景：testkit 的假 MCP（`oauth: true`、`from: 'plugin'`），地址写进插件清单的 `mcpServers`。回注：`useMcpAuthorization.ts` 的 `authorizePlugin()` 退回只查离线状态，两个面都红（浏览器没打开授权页）；`PluginDetails.vue` 退回不带插件 ID 的 `refreshAuthorization()`，两个面都红（详情里一直没有 `Connect`） |
| `canary-turns-ui-extensions-on-by-default` | 用户什么都没设置，用 canary 版本启动：输入框的 `Add` 菜单里有 `Plugin Dev`，Desktop 的调试菜单里 `UI extensions` 已勾选；带着它们能跑命令、收到回复，重启后还开着，接着聊 | 守 #7209（UI 扩展在 canary 默认打开）。此前 CI 上的 E2E 一直用正式版本号启动，只测得到关着的状态 | 契约：canary 默认打开；`Lab` 设置里没有它的开关。只在 Desktop 和 Web：TUI 和 ACP 没有放这些页面的地方。造景：选项 `releaseChannel: 'canary'` 把构建好的程序装到测试目录里，只把 `package.json` 的版本改成 canary 版本号，和发版时一样，产品自己读版本号判断；不设实验开关，也不设环境变量。依赖和静态资源是链接，程序本身是复制的，因为 CLI 从程序所在的文件夹往上找版本号。需要先构建，本机从源码跑别的用例时也一样。回注：`flagService.ts` 里 canary 的默认值改成关、`bootstrap.ts` 不再认 canary 版本号，两个面都红 |
| `plugin-page-is-used-kept-after-a-restart-and-gone-once-turned-off` | canary 版本里，用户从插件市场装一个带页面的插件，核对它要的权限后同意；侧栏多出它的页面，打开后点按钮改一个数，再点按钮给 Kimi 发一条消息，界面回到对话并收到回复；重启后页面还在，数也还在；停用后侧栏里没有了，对话照常 | 守 #7209 之后 canary 用户默认能用到的主流程。此前只有单测，没有在真界面里装过带页面的插件 | 契约：装之前列出它要的权限，同意后才有页面；插件存的数据重启后还在；插件发的消息到达模型；停用后页面消失。暂时只在 Web：TUI 和 ACP 没有放这些页面的地方；Desktop 上，插件从页面发消息，消息送到了，插件却收到失败，Desktop 会报出这个没人接住的错误（产品问题，已登记），修好后把 `desktop` 加回 `onlyOn`。Web 上有同样的问题，但浏览器不把这个错误报给测试，所以 Web 绿不代表没有。造景：`RELEASE_BOARD`（`support/plugins.ts`）是一个真的插件包，脚本在产品的沙盒里跑。回注：`uiPluginHost.ts` 里停用的插件仍然启用、存数据时不写、发消息时不发，三种各让两个面都红（合入 #7217 之前试的，那时这条场景也在 Desktop 上跑） |
| `stable-keeps-ui-extensions-off-without-a-switch` | 用户在旧版本里打开过 UI 扩展，现在用正式版启动：`Add` 菜单里没有 `Plugin Dev`，`Lab` 设置和调试菜单里也没有它的开关，对话照常 | 守 #7209（正式版关闭并隐藏） | 契约：正式版关着、没有开关，旧配置打不开它。造景：`releaseChannel: 'stable'`；配置里留着两种宿主的 `ui_plugins = true`。Desktop 用未打包的 Electron 跑，调试菜单本身总在，真正的正式版连这个菜单都没有，所以这里只看菜单里有没有这一项。回注：`flagService.ts` 去掉正式版强制关闭、`bootstrap.ts` 把所有版本都当成预发布，两个面都红 |

## 不在这里

- Windows 用户从资源管理器打开 canary 桌面端：没有覆盖。E2E 用管道接应用的标准输出，这样打开时应用拿不到标准输出，只在这时出现的崩溃（如 #7159）这里照样是绿的。
- UI 扩展的页面、面板、权限和运行时接口：`packages/kap-server/test/uiPlugins.test.ts`。开关在各渠道、各环境变量下的取值：`packages/agent-core-v2/test/features/plugin/app/flag.test.ts`。
- 插件管理接口（列出、安装、启停、卸载、改 MCP 服务开关）的契约：`packages/kap-server/test/plugins.test.ts`。
- 插件页的搜索、安装中和失败的显示、卸载确认：`apps/desktop/tests/renderer/features/pluginsPage.test.ts`。
- TUI `/plugins` 面板的按键和子命令：`apps/kimi-code/test/tui/components/dialogs/plugins-selector.test.ts`、`apps/kimi-code/test/tui/commands/plugins-capability.test.ts`。
- 假插件市场和真客户端之间的契约（目录、压缩包、摘要、令牌）：`packages/agent-core-v2/test/features/plugin/app/fake-marketplace-contract.test.ts`。
- 定向探测、离线状态和详情页刷新的分支：`apps/desktop/tests/renderer/client/useMcpAuthorization.test.ts`、`apps/desktop/tests/renderer/features/pluginsPage.test.ts`。
