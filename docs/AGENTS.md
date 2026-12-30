# 文档 Agent 指南

编写、翻译和评审页面时，按 [文档写作指南](../contributing/skills/gen-docs/references/writing-guide.md) 核对格式和页面结构。

- 新增页面时，在 `docs/.vitepress/config.ts` 里为两种语言都加上侧边栏入口，否则读者从导航里找不到它。
- 改 H1、导航标签或页面路径时，同时改两种语言、`config.ts` 的侧边栏和跳转，并搜索仓库里的旧路径。
- 外部 agent 接入 Kimi Code 的中英文用户指南放在 `docs/{en,zh}/customization/other-agents.md`。`skills/use-kimi-code/SKILL.md` 与 `skills/create-kimi-plugin/SKILL.md`（含 `skills/create-kimi-plugin/references/kimi-plugin.d.ts`）是跨版本的公开技能，构建时复制到 `/skills/use-kimi-code.md`、`/skills/create-kimi-plugin.md` 与 `/skills/create-kimi-plugin/references/`。`packages/kap-server/docs/kap.md` 是与运行版本匹配的 KAP 协议指南，由服务通过 `GET /api/v1/kap.md` 提供。公开技能里不要写具体端点的载荷，让 agent 从运行中的服务读取 API 用法（`GET /api/v1/kap.md`）和字段定义（`GET /openapi.json`）。

## 唯一依据

- **变更记录页面**：英文版（`docs/en/release-notes/changelog.md`）是唯一依据，中文版从它翻译。
- **其他所有页面**：`docs/en/` 和 `docs/zh/` 下的页面应表达相同含义。可以从任一语言起稿，在同一个改动里更新另一种语言。

发布前核对两种语言的事实和术语。站内链接和锚点由 `scripts/checks/documentation.test.mjs` 检查。

## 读者

读者包括熟悉终端的开发者，和不写脚本的 AI 用户。先给能直接复制的命令，再用一句话说明它做了什么。术语在专门讲它的页面解释一次，其他页面链接过去。

## 措辞约定

- flag、命令、参数、文件路径、标识符、字段名和字段值、工具名、键盘快捷键，都用反引号标记。
- 英文 H2 及以下的标题只大写第一个词、产品名和界面上的模式名，例如 Plan mode。中文标题里的英文词也一样。
- 中文页的引号统一用“”，界面上的按钮、菜单和选项名也一样。
- 产品全称是 **Kimi Code CLI** 和 **Kimi Code for VS Code**，不要缩写成“Kimi CLI”。

## 术语

表里有的词按表写。表里没有的词和桌面端界面保持一致，这样读者能在界面上找到文档里说的东西，到 `apps/desktop/src/renderer/i18n/locales/zh` 里查。桌面端自己有两种写法时，用出现多的那个。

| 中文 | 英文 |
| --- | --- |
| Agent | agent |
| main agent | main agent |
| subagent | subagent |
| Shell | shell |
| 计划模式 | Plan mode |
| 始终询问 | Always Ask |
| 必要时询问 | Ask When Needed |
| 完全自动 | Never Ask |
| 思考模式 | Thinking mode |
| 思考强度 | thinking effort |
| Agent Skills | Agent Skills |
| Skill | skill |
| 系统提示词 | system prompt |
| 提示词 | prompt |
| 会话 | session |
| 上下文 | context |
| API 密钥 | API key |
| 审批 | approval |
| 斜杠命令 | slash command |
| 工具调用 | tool call |
| Frontmatter | frontmatter |
| 回合 | turn |
| 供应商 | provider |
| 差异 | diff |

## Kimi 平台

Kimi Code 平台和 Kimi Open Platform 是两个平台，各自发放 API 密钥。CLI 两个都支持，所以要写明密钥来自哪个平台，并用那个平台的地址。`.ai` 是国际站。

| | Kimi Code 平台 | Kimi Open Platform |
| --- | --- | --- |
| 计费 | 订阅 | 按 token |
| OpenAI 兼容地址 | `https://api.kimi.com/coding/v1`<br>`https://api.kimi.ai/coding/v1` | `https://api.moonshot.cn/v1`<br>`https://api.moonshot.ai/v1` |
| Anthropic 兼容地址 | `https://api.kimi.com/coding/`<br>`https://api.kimi.ai/coding/` | `https://api.moonshot.cn/anthropic`<br>`https://api.moonshot.ai/anthropic` |
| 密钥入口 | [kimi.com](https://www.kimi.com/code/console)<br>[kimi.ai](https://www.kimi.ai/code/console) | [platform.kimi.com](https://platform.kimi.com)<br>[platform.kimi.ai](https://platform.kimi.ai) |
