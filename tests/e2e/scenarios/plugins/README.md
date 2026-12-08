# 插件

用户从插件市场装上、关掉、卸载插件之后，之后新建的会话真的跟着变：插件带的技能出现在或者离开发给模型的技能清单，而不是只改了插件页上的显示。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `plugin-skill-follows-install-turn-off-and-uninstall` | 登录后从插件市场装一个带技能的插件，新会话的请求里列出这个技能，用它时模型收到技能正文；关掉插件后新会话不再列出，重新打开后又列出，卸载后不再列出 | #6091 | 契约：四个节点上请求里有没有这个技能、用技能时模型收到正文。现状：插件市场要登录才读得到；改动只对新会话生效；TUI 从非官方地址安装会先问是否信任第三方插件；Desktop 和 Web 上刚装完插件，新会话发第一条消息之前斜杠菜单里没有它的技能（产品问题，已登记），所以场景先发一条消息再用技能。ACP 排除：没有管理插件的命令或请求。造景：插件 ID、显示名、技能名、描述和正文，目录里的分类是 `official` |

## 不在这里

- 插件管理接口（列出、安装、启停、卸载、改 MCP 服务开关）的契约：`packages/kap-server/test/plugins.test.ts`。
- 插件页的搜索、安装中和失败的显示、卸载确认：`packages/app-components/test/pluginsPanel.test.ts`。
- TUI `/plugins` 面板的按键和子命令：`apps/kimi-code/test/tui/components/dialogs/plugins-selector.test.ts`、`apps/kimi-code/test/tui/commands/plugins-capability.test.ts`。
- 假插件市场和真客户端之间的契约（目录、压缩包、摘要、令牌）：`packages/agent-core-v2/test/app/plugin/fake-marketplace-contract.test.ts`。
