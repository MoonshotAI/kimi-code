# 插件

用户从插件市场装上、关掉、卸载插件之后，之后新建的会话真的跟着变：插件带的技能出现在或者离开发给模型的技能清单，而不是只改了插件页上的显示。插件带的应用（远程 MCP 服务）要授权时，产品要发起授权、给出连接入口，连上之后模型才拿得到它的工具。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `plugin-skill-follows-install-turn-off-and-uninstall` | 登录后从插件市场装一个带技能的插件，新会话的请求里列出这个技能，用它时模型收到技能正文；关掉插件后新会话不再列出，重新打开后又列出，卸载后不再列出 | #6091 | 契约：四个节点上请求里有没有这个技能、用技能时模型收到正文。现状：插件市场要登录才读得到；改动只对新会话生效；TUI 从非官方地址安装会先问是否信任第三方插件；Desktop 和 Web 上刚装完插件，新会话发第一条消息之前斜杠菜单里没有它的技能（产品问题，已登记），所以场景先发一条消息再用技能。ACP 排除：没有管理插件的命令或请求。造景：插件 ID、显示名、技能名、描述和正文，目录里的分类是 `official` |
| `plugin-app-that-needs-oauth-asks-on-install-and-offers-connect-after-a-restart` | 从插件市场装一个带应用的插件，应用是要 OAuth 的远程 MCP 服务，插件清单里没有任何「要授权」的提示：装完产品自己打开这个应用的授权页；用户没授权就关掉，重启产品后在插件详情里看到这个应用的 `Connect`，点了在浏览器里授权，应用显示 `Connected`；新会话里模型拿到应用真正的工具，调用后收到它的回答 | 守 #5197（装要 OAuth 的 MCP 插件不出授权流程，重启后详情页没有连接按钮） | 契约：装完发起授权（浏览器打开它的授权页）；重启后详情里有 `Connect`；授权后已连接、新会话里有真正的工具、回答到达模型。现状：产品的离线状态查询（`verify=false`）看不出这个应用要授权，要靠按插件定向探测，这正是 #5197 修的地方。只在 Desktop 和 Web：TUI 的 `/plugins` 装完不发起授权、也没有 `Connect`，ACP 没法装插件。造景：testkit 的假 MCP（`oauth: true`、`from: 'plugin'`），地址写进插件清单的 `mcpServers`。回注：`useMcpAuthorization.ts` 的 `authorizePlugin()` 退回只查离线状态，两个面都红（浏览器没打开授权页）；`PluginDetails.vue` 退回不带插件 ID 的 `refreshAuthorization()`，两个面都红（详情里一直没有 `Connect`） |

## 不在这里

- 插件管理接口（列出、安装、启停、卸载、改 MCP 服务开关）的契约：`packages/kap-server/test/plugins.test.ts`。
- 插件页的搜索、安装中和失败的显示、卸载确认：`apps/desktop/packages/app-components/test/pluginsPanel.test.ts`。
- TUI `/plugins` 面板的按键和子命令：`apps/kimi-code/test/tui/components/dialogs/plugins-selector.test.ts`、`apps/kimi-code/test/tui/commands/plugins-capability.test.ts`。
- 假插件市场和真客户端之间的契约（目录、压缩包、摘要、令牌）：`packages/agent-core-v2/test/features/plugin/app/fake-marketplace-contract.test.ts`。
- 定向探测、离线状态和详情页刷新的分支：`apps/desktop/packages/app-client/test/useMcpAuthorization.test.ts`、`apps/desktop/packages/app-components/test/pluginsPanel.test.ts`。
