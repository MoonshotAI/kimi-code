# Projects

用户可以在侧栏进入 Projects Hub 新建项目，在右侧 Project 面板直接编辑指令、记忆与文件而不发送对话消息；Coordinator 创建的并行 Thread 会实时出现在 Overview 面板中，用户可直接点开 Thread 面板插话并作答其提问。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `project-context-edits-reach-the-model-without-chat-messages` | 从侧栏新建项目后自动进入 Coordinator 会话并固定 Project、Overview 标签；在右侧面板直接保存指令、编辑 `MEMORY.md`（无删除按钮）、新建记忆主题与添加文本文件均不发对话消息且无刷新按钮；下一次请求通过增量提醒收到更新内容，且 Project 会话不包含 `TodoList` / `AgentSwarm` / `CreateGoal` | #6506 | 契约：右侧面板所有项目编辑直连 REST，不向 Coordinator 发消息；Project 会话禁用旧模式工具。只在 Desktop、Web：TUI 和 ACP 没有 Projects Hub 与右侧面板。造景：项目名称、指令与示例笔记文本随意 |
| `coordinator-spawns-thread-and-user-interjects-and-answers` | Coordinator 调 `ThreadCreate` 启动 Thread，Thread 调用 `TurnProgress` 与 `WrapUp` 后实时出现在 Overview 面板；点开 Thread 面板后在独立 Composer 中直接插话（无权限模式按钮）；Thread 调 `AskUserQuestion` 时 Overview 显示待处理状态，用户在 Thread 面板作答后回答原样交给 Thread 模型并恢复空闲 | #6506 | 契约：Thread 面板复用主 Composer 且隐藏权限切换，共享 `interaction_id` 在 Thread 面板作答后直接结案并续跑。只在 Desktop、Web：TUI 和 ACP 没有 Overview 与 Thread 面板。造景：线程名、问题文案与回复文本随意 |

## 不在这里

- 后端目录守卫、只读 `files/` 写保护、`outputs/` 下载及 Auto 模式由 Coordinator 调用 `ResolveThreadInteraction` 代答：`tests/scenarios/projects-beta.test.ts`。
- 单个组件卡片渲染（`ProjectMessageStrip`、`SendMessageTool`、`TurnProgressTool`、`WrapUpTool` 等）：`packages/app-components/test/projectRenderers.test.ts` 与 `packages/app-components/test/projectPanels.test.ts`。

## 红了先看

- Project/Overview 标签未自动打开：检查 `apps/desktop/src/renderer/App.vue` 的 `seededProjectSessions` 与 `createProjectSession` 返回的 `session.projectId`。
- Overview 未实时刷新：检查 `packages/app-core/src/api/daemon/mappers.ts` 对 `session.threads.updated` 的解析及 `projectsStore` 的 trailing refresh。
