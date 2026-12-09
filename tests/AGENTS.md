# 测试指南

新的 [E2E 工作流](../.github/workflows/e2e.yml)运行 TUI、Web、Desktop 和 ACP 场景：每次合并到 main 都跑，PR 上按需跑（规则见 `tests/e2e/AGENTS.md`）。旧的 Desktop E2E 和 Layered QA 工作流仅手动触发。主 CI 的构建任务用 CLI 构建产物运行[服务端重启重连用例](../packages/app-core/test/reconnect/server-restart.test.ts)。测试分片排除 `packages/app-core/test/reconnect/`。`packages/kap-server/test/` 和 `tests/scenarios/` 仍在主 CI 自动运行。PR 上的测试分片只跑改动沿工作区依赖波及的包，以及 `scripts/select-vitest-targets.mjs` 里登记的跨包读取；推送到 main、release 和手动触发 CI 时跑全量。测试跨包读取另一个包的文件、又没在 `package.json` 里依赖它时，要登记到该脚本的 `UNDECLARED_READS`。各分片按 `scripts/vitest-timings.json` 里的耗时估计分配文件，并先跑耗时长的文件（`scripts/vitest-shards.mjs`）；表里没有的文件按默认耗时估计，所以新加或改名的慢测试文件在 main 上跑过几次之后，或者分片耗时明显失衡时，要运行 `node scripts/vitest-timings.mjs`，从最近的 main CI 日志重新生成这张表。

Windows 桌面 Bash 的[专项检查](../.github/workflows/desktop-windows-bash.yml) 从干净 checkout 构建 Desktop，验证运行时及缺工具的失败路径，并在真实桌面会话中验证首轮回答和 Bash 对工作区、用户主目录的文件访问。

先写出用户或调用方依赖的行为，再选能复现故障、能直接观察结果的入口。「桌面用户看到了回答」要读真实窗口。「引擎重试后完成了原回合」可以从引擎会话验收。修 bug 和做功能都按下面的「测试放哪层」选层，选定位置后，再读该目录最近的 AGENTS.md。

## 测试今天写在哪

回归用例优先补到已有的同层测试文件。用户通过窗口、终端或 ACP 编辑器操作的端到端场景写在 [`tests/e2e`](e2e/AGENTS.md)，也在这里补旧旅程缺失的断言。`apps/desktop/e2e/` 是待迁移的旧 Desktop 旅程，只为迁移或移除已有用例而改；旧 TUI 旅程的用例已经全部迁走或删除。迁移时先列出原用例覆盖的行为，用新 E2E 的驱动写，确认移除旧用例后这些行为仍有覆盖。`pnpm lint` 里的 `scripts/checks/legacy-e2e.mjs` 按文件冻结旧 E2E 目录的用例数，新增会失败。

| 要观察的行为 | 现有入口 |
|---|---|
| 一个模块的公开接口、边界输入 | 随模块放在所属包的测试目录，如 [core 的 LLM 测试](../packages/core/test/llm/)。桌面主进程和渲染端分别有 [main](../apps/desktop/tests/main/) 和 [renderer](../apps/desktop/tests/renderer/) 测试。 |
| 行情数据契约、CSV 解析和边界输入 | [行情卡模块测试](../packages/agent-core-v2/test/app/marketCards/)。定向运行 `pnpm exec vitest run --reporter=agent packages/agent-core-v2/test/app/marketCards/marketCardData.test.ts`，CI 随 `packages/agent-core-v2` 的受影响包分片运行。 |
| 真实引擎如何调度工具、压缩历史、结束回合 | 从会话 RPC 发起操作，检查回合结果或下一次模型请求。新用例用 `testkitAgentFixtures()` 取得由 testkit 模型驱动的 `agent`，用 `model.script(...)` 编排回复。[testkit 驱动的引擎用例](../packages/agent-core-v2/test/integration/conversation/testkit-model.test.ts) · [agent-core-v2 测试](../packages/agent-core-v2/test/) |
| KAP 客户端能调用哪些接口，运行时能读到什么 | 接口形状看 [KAP 契约测试](../packages/kap-server/test/apiSurface.test.ts)。跨服务端和引擎的行为在 [KAP 场景](scenarios/AGENTS.md)里经 REST、WebSocket 驱动。 |
| 用户在 TUI、Web、Desktop 或 ACP 编辑器里看到了什么、还能做什么 | [E2E 场景](e2e/AGENTS.md)驱动真实产品入口。终端行为可用 [TUI 专属场景](e2e/scenarios/terminal/restores-terminal-modes-on-exit.spec.ts)验证。 |
| 无界面 CLI 的输出和退出码 | [CLI 测试](../apps/kimi-code/test/cli/)验证命令行入口。 |
| 客户端如何从协议事件还原会话 | 找到负责消费事件的包，在 [app-core](../packages/app-core/test/) 或 [app-client](../packages/app-client/test/) 的相应测试旁补断言。 |

新开一个测试目录时，在同一改动中更新上表的入口、运行命令和 CI 选测范围。

文档预览的真实格式验收用 [手动浏览器脚本](../apps/desktop/scripts/verify-document-preview.mjs)：运行 `pnpm --filter kimi-code-app verify:document-preview --web` 验证带路径前缀的 Web 产物，`--electron` 验证桌面生产协议，`--all` 验证两者。Web 需要先运行 `pnpm --filter kimi-code-app exec playwright install chromium`，Electron 需要已安装桌面依赖和可用的图形环境。脚本构建真实预览组件，检查五种格式、CSV 翻页、中英文、明暗主题、本地 PDF worker、禁止外部请求及源文件哈希，截图和请求记录写入 `.tmp/`。此预览验收脚本不加入常规纯 Node.js Vitest 分片。

## 测试放哪层

修 bug 和做功能用同一套判断：谁依赖这个行为、在哪看到它、实现它的代码在哪。测试放在跨过实现代码、又站在依赖方观察边界上的最低一层，不往更高的层放。层在动手写实现之前选，PR 里只报结果。

### 第一步：先认出特殊情形

从上往下，命中就按这一行放，不再走第二步。

| # | 命中条件 | 放哪 |
|---|---|---|
| S1 | 测试、夹具或驱动自己假绿或漏报 | 修测试工具，再补一个反例：旧工具上它假绿，新工具上它报错。`tests/e2e/self-test/`、`packages/testkit/test/` |
| S2 | 确定性测试造不出来：要真实模型、真实的第三方服务或人的判断；或者根因在流程上 | 不写测试。写成评审清单条目，放进根 `AGENTS.md`「改行为之前」的情形清单或 `.agents/skills/review-pr/surfaces.md`；流程问题就改流程。PR 里写明为什么造不出来 |
| S3 | 权限和安全：某种模式、工具、目标的组合该问没问、该拒没拒，或者鉴权被绕过 | 走真实规则和策略链的测试，表驱动列出对抗变体：`packages/agent-core-v2/test/agent/` 下的 `permissionRules/`、`permissionPolicy/`、`toolApproval/`；服务端鉴权在 `packages/kap-server/test/` |
| S4 | 要已发布版本写的数据、迁移，或者进程被强杀 | 已发布版本写的会话 `tests/scenarios/released-sessions.test.ts`，新语料用 `pnpm qa:capture-released <版本>` 生成；冷恢复 `tests/scenarios/cold-recovery.test.ts`；或者用 `KapProcess` 起真进程的 KAP 场景。同一版本的正常重启不算，走第二步 |
| S5 | 要多个客户端、断线重连，或者比较实时和回放 | `tests/scenarios/replay.test.ts`、`packages/app-core/test/replay/`、`packages/app-core/test/reconnect/` |
| S6 | 规模、长时间运行 | 确定性的计数或预算，不用墙钟时间，例如 `pnpm qa:history-perf` |
| S7 | 纯视觉、文案 | 组件测试或截图，不进 E2E：`packages/app-components/test/` |

### 第二步：按实现在哪选层

| # | 实现在哪 | 放哪 |
|---|---|---|
| L1 | 每个面各自实现的部分：TUI 的事件处理和渲染、`packages/app-core` 和 `packages/app-client` 的状态、ACP 的事件映射；或者宿主的接线：配置怎么读进来、agent 按什么顺序建起来、恢复时先做什么（TUI 经 SDK，Desktop 和 Web 经 kap-server，ACP 经 acp-server，各有一份） | 满足下面「进新 E2E 的条件」时放新 E2E：`tests/e2e/scenarios/<业务>/<行为>.spec.ts`。进不了的放那个宿主自己的测试：`apps/kimi-code/test/tui/`、`packages/app-core/test/`、`packages/app-client/test/`、`packages/node-sdk/test/`、`packages/kap-server/test/`、`packages/acp-server/test/`。不放 L5：引擎会话测试用 testkit 自己的引导，恰好绕过了宿主的接线 |
| L2 | 只有一个面有，或只在一个面上出错（渲染、布局、按键） | 那个面上看得到问题的最低一层：`apps/kimi-code/test/tui/`、`packages/app-client/test/`、`packages/app-components/test/`、`apps/desktop/tests/`。必须经过真窗口或真终端才看得到的，写新 E2E 的 `onlyOn` 场景 |
| L3 | 四个面之外的入口：VS Code 扩展、`kimi -p`、SDK | `apps/vscode/test/`、`apps/kimi-code/test/cli/`、`packages/node-sdk/test/` |
| L4 | 协议服务端：KAP 的字段、错误码、帧，ACP 的消息 | `packages/kap-server/test/apiSurface.test.ts`、`tests/scenarios/`、`packages/acp-server/test/` |
| L5 | 引擎的回合编排或工具，结果是模型收到的请求或回合的结局 | 引擎会话测试 `packages/agent-core-v2/test/integration/conversation/`：经会话 RPC 驱动（`testkitAgentFixtures()`），断言下一次模型请求和回合结果，不断言内部事件名；要精确交错时用 `held` 等待点先卡住。对引擎来说「模块公开接口」就是会话 RPC，内部服务的单测只用来列变体 |
| L6 | 时序交错只有在某个模块的边界上才能稳定制造 | 这个模块公开接口的单测，状态空间大的再加属性测试，例如 `apps/desktop/tests/main/browser/browser-overlay.test.ts` |
| L7 | 引擎之外的独立模块：解析、映射、边界值 | 模块公开接口的单测，表驱动列出变体，例如 `packages/pi-tui/test/` |

**一个代表，变体在下层。** 选出的层放一条代表性用例；同一个行为的其他触发方式、边界值、配置组合，放在能复现它的最低一层，用表驱动列出。进了新 E2E 的行为尤其如此：一个场景要在四个面、几种跑法和几个平台上各跑一遍，变体放进去成本成倍增长。

**进新 E2E 的条件**，四条同时满足：

1. 实现在各个面各自的那一层，或者在宿主的接线里（L1、L2）。只在引擎里的不进，放进来等于把引擎测四遍。
2. 用户自己就能触发，现有动作就看得到：触发靠提示词、场景选项（`config`、`mcp`、`git`、`clock`）、testkit 剧本里的故障步骤（`httpError`、`disconnect`、`held` 等）和 `restart()`；观察靠 `tests/e2e/support/verbs.ts` 里的动作。缺动作时按下面两个入口各自的规定处理。
3. 能确定地造出来：时序靠 `held` 等待点、门控文件或 hook 卡住，不靠运气。
4. 现有场景里还没有同类行为。已经有了，就在那个场景旁边加变体，或者下沉到低层。

### 修 bug：交回归守卫

一个主守卫，加零到几个追加守卫。守卫不一定是测试，也可以是 lint、类型、收尾检查或评审清单条目。测试标题写用户行为，不写 bug 编号；它守的是哪个 bug，靠 PR 的 Tests 一节和 git 历史追溯。

- 主守卫按上面两步选。缺动作的不在修复 PR 里顺手加：每加一个动作，每个面都要补正例和反例，单独提。
- 追加守卫，逐条看：

  | # | 条件 | 追加什么 |
  |---|---|---|
  | A1 | 根因是一种写法，换个地方还会再犯 | lint、类型或代码生成，报错里写清怎么修。只有这个写法就是全部根因、用户看到的后果也没有别的来路时，它才能代替主守卫 |
  | A2 | 这类问题任何旅程都可能踩到 | 收尾检查：新 E2E 加在 `tests/e2e/support/scenario.ts` 的收尾里，KAP 场景加在 `packages/testkit/src/vitest/index.ts` 的 `kapFixtures` 收尾里 |
  | A3 | 用户的核心回路坏了，主守卫不在新 E2E，新 E2E 里也还没有这类行为 | 满足进新 E2E 的条件时，补一个体验场景，只放代表，变体留在主守卫那一层 |
  | A4 | 坏的是改写时丢掉的旧行为 | 主守卫必须在公开边界上（会话 RPC、KAP、ACP、界面），不能在引擎内部；原来只有内部测试守着的，搬上来 |
  | A5 | 只在 macOS 或 Windows 上出现 | 层照上面选，再确认这一层在这个平台上真的跑；不跑的写进 PR，交给负责人定 |

- 每个守卫都要证明修复前是红的；测试类守卫没有这个证明就不算数：

  | 守卫 | 怎么证明 |
  |---|---|
  | 测试 | 撤回修复改的源码、保留测试，跑这条测试，把失败的几行贴进 PR。新 E2E 撤回后要重新构建，因为 Desktop 和 Web 跑的是构建产物。撤回后仍然是绿的，说明它没复现原来的故障 |
  | lint、类型 | 在修复前的代码上跑检查，贴出报错 |
  | 收尾检查 | 在修复前的代码上，至少有一个现有场景因它变红 |
  | 测试工具的反例 | 旧工具上反例通过，即复现了假绿；新工具上它报错 |
  | 评审清单条目 | 没有能运行的证明。写明从原来那个 PR 的 diff 里，能不能读出触发条件 |

### 做功能：交验收测试

- 验收测试一条，放在上面两步选出的层，走用户的正常路径，查用户看得到的结果；在新 E2E 里三样都查：模型收到了什么、界面显示了什么、磁盘变成了什么样。
- 变体（边界值、错误输入、配置组合）放在能复现的最低一层，表驱动。
- 新配置项或环境变量属于宿主的接线：至少一条「写对了生效」，再加一条「写错了看得到报错」。
- 功能改掉了旧行为的，为还在用旧行为的人群钉一条测试，见根 `AGENTS.md`「翻转默认值或删除行为」。
- 新功能带来新的用户操作、现有动作做不到时，在同一个 PR 里加动作，并在每个面上补正例和反例自测；某个面做不到的，动作的 `on` 不含这个面，写明 `absentBecause`。
- 实验开关后面的功能，`experimental` 阶段的验收测试放在上面选出的层，不强制进新 E2E；某一端升到 `beta` 或转正时，补上 E2E 验收场景。场景用选项 `config: { extra: { experimental: { cli: {…}, desktop: {…} } } }` 打开开关。

### PR 里写什么

模板的 Tests 一节，一行一条测试或守卫：角色（主守卫、追加、验收、变体）、命中的是上面哪一行（例如 S3、L1、A1）、文件和测试标题（或规则名、清单条目）、证据。修 bug 的证据是修复前是红的；做功能的证据是跑过的命令和结果。实际跑过的全部检查写在 How This Was Verified。

## 什么时候用 testkit

需要可编排的模型、真实 KAP 会话或隔离工作区时，复用私有包 `@moonshot-ai/testkit`。新使用方在自己的 `devDependencies` 加入 `"@moonshot-ai/testkit": "workspace:^"`。[接入说明](../packages/testkit/README.md)

需要假模型时只用 testkit，手写的模型流只留给存量用例。引擎用例用 harness 的 `testkitAgentFixtures()`，在 `beforeEach` 里建 agent 的文件用 `useTestkitModel()`；只测 loop core、只需要一个 requester 的单元测试用 harness 的 `testkitRequester(model)`，模型用 `useTestkitModels()` 建，一段对话一个模型。testkit 模型在每个用例结束时都会对账：发出了没写剧本的请求、写了剧本却没被请求、消息序列不合法（例如连续两条相同的用户消息），用例都会失败。testkit 模型还默认检查 prompt 缓存前缀：主 agent 或压缩请求没有延续上一个主请求、又没有声明，用例同样失败。撤销、清空上下文这类有意改写历史的用例，用 `model.expectCacheBreak(原因, { at: 'history' })` 写明原因。规则见 [testkit README](../packages/testkit/README.md#prompt-cache)。关闭 harness 建的 agent 时，harness 还会让它和一个从它的 wire 记录恢复出来的 agent 各发一条同样的消息，比较两边实际发出的请求：恢复一侧断在实时一侧还沿用的内容上，用例就失败；只有尾部不同的不失败。收尾时 agent 已经发不出请求、或者测试把只属于这个会话的桩交给了两边，这类比不了的用例写 `agent.skipResumeCheck(原因)`；复现过、记下来的产品 bug 写 `agent.expectResumeBreak(原因)`，bug 修好后这条声明会让用例失败，提醒删掉。`pnpm lint` 里的 `scripts/checks/cache-check-optouts.mjs` 按文件冻结这两种声明。testkit 模型默认还检查「调用的工具是否在请求里提供过」。引擎在 loop 启动时就固定了请求里的工具列表，之后注册的工具和经 `select_tools` 加载的工具只通过对话传给模型；用例有意调用这类工具时，在那一步的 `call(...)` 上标 `{ invalid: true }`。故意构造重复消息的用例用 `useTestkitModel({ checkMessages: false })` 关掉消息检查。测试也不 import 别的包的测试代码，例如 `packages/agent-core-v2/test/harness`；确实要直接驱动 harness agent 的用例列在 `scripts/checks/test-doubles.mjs` 的 `ENGINE_HARNESS_IMPORTERS` 里，并写明原因。会话标题、反馈和远端配置（`client_configs`、`resource_configs`）这类 Kimi 托管服务用 testkit 的假 Kimi 服务（`@moonshot-ai/testkit/services`），不要手写 fetch 桩或 HTTP 网关；只有 `scripts/checks/test-doubles.mjs` 的 `KIMI_CLIENT_PROTOCOL_TESTS` 列出的客户端自己的协议测试例外。Remote Control 中继用同一入口的 `startRemoteControlRelay()`，不要自己搭 WebSocket 中继；只有 `packages/remote-control/test` 里隧道客户端自己的协议测试例外。MCP 服务用 testkit 的 `fakeMcpServer()`（stdio）和 `startFakeMcpHttpServer()`（可流式 HTTP 或 SSE），不要用 SDK 自己搭服务，也不要按路径引用别的包测试目录里的服务脚本，用法见 [testkit 夹具文档](../packages/testkit/docs/fixtures.md#挂一个假的-mcp-服务)。`pnpm lint` 里的 `scripts/checks/test-doubles.mjs` 按文件冻结其中能识别的写法：手写的 OpenAI 流、手写的 Kimi 服务线协议、手写的 Remote Control 中继、自己搭的 MCP 服务和跨包 import 测试代码，新增会失败；其余的靠评审。

- **在引擎进程内测试**用 agent-core-v2 harness 的 `testkitAgentFixtures()`。它把 testkit 模型的 `model.fetch` 接到引擎真实的 provider 请求链上，不开端口；收尾时先 `verify()` 再释放引擎，释放时做上面说的恢复比较。和其他层一样，每个请求都会检查消息序列和工具参数。[引擎用例](../packages/agent-core-v2/test/integration/conversation/testkit-model.test.ts)
- **控制模型回复**用 `@moonshot-ai/testkit/model`。例如 `model.script(say('hello'))` 安排主通道的下一次回答。测试中途取消时，用命名挂起点等到请求到达。如果要验证已显示的文字，还要等窗口或屏幕实际出现该文字，再触发取消。[假模型指南](../packages/testkit/docs/model.md) · [桌面端接入示例](../packages/testkit/docs/model.md#在桌面端接入假模型)
- **从 KAP 发起一轮对话**用 `@moonshot-ai/testkit/kap`。现有场景通过 [scenarioFixtures](scenarios/support/scenario.ts) 和 `@moonshot-ai/testkit/vitest` 取得 `kap`、`model`。用 `const { id } = await kap.createSession()` 创建会话，依次执行 `await kap.prompt(id, 'hi')` 和 `await kap.waitIdle(id)`，再从 `await kap.turns(id)` 检查最终回答。要验实时帧，就在发送前订阅 WebSocket，并等到相应帧。[完整可运行用例](scenarios/conversation.test.ts) · [KAP 场景指南](../packages/testkit/docs/kap-scenarios.md)
- **隔离数据和工作区**用 `@moonshot-ai/testkit/fixtures`。文件类场景在临时工作区执行，直接读回磁盘内容验收。[夹具、隔离与快照](../packages/testkit/docs/fixtures.md)
- **测试不连外网。** agent-core-v2、kap-server、node-sdk 和 `tests/scenarios` 的 setup 打开了 testkit 的网络守卫，用例连接回环以外的地址就会失败，即使它自己捕获了连接错误。需要一个连不上的服务地址时，用回环地址上没有监听的端口，例如 `https://127.0.0.1:9`；不要用 `example.test` 这类域名，它们仍会发出 DNS 查询，也会被守卫拦下。[网络守卫](../packages/testkit/docs/fixtures.md)

Vitest 夹具收尾时会调用 `model.verify()`，检查未消费的脚本、仍挂起的请求等问题。用例本身还要断言产品结果。手动创建假模型时，在断言后调用 `model.verify()`，并在 `finally` 里 `await model.close()`。

## KAP 录制与客户端回放

[首轮录制](scenarios/replay.test.ts)用真实服务分别捕获初始 REST 页、订阅基线、模型挂起时及回合结束时的 WS 帧和最终 REST 页，另有一个在回合中途订阅的客户端单独成一路流。[客户端回放](../packages/app-core/test/replay/first-turn.test.ts)离线调用生产 reducer，检查中途订阅的客户端得到同一份最终视图，重复帧和不认识的帧类型不改变视图；业务期望由消费者独立维护。录制、读取和回放都用 testkit 的 `KapRecorder`、`readKapRecording` 和 `replayKapRecording`，见 [KAP 场景指南](../packages/testkit/docs/kap-scenarios.md#录制协议帧给客户端回放)。运行 `pnpm exec vitest run tests/scenarios/replay.test.ts packages/app-core/test/replay` 验证两端。只有显式运行 `pnpm qa:refresh replay` 才会刷新录制，随后评审数据差异。CI 始终只读。[重启后自动重连](../packages/app-core/test/reconnect/server-restart.test.ts)让生产客户端连着 CLI 子进程，强杀服务端并在同一端口重启后，检查客户端自行重连、读回同一份历史并跟上下一轮。

## 冷恢复、协议和规模门禁

从根目录运行 `pnpm qa:layers` 验证已有协议快照、回放、历史数据、KAP/ACP 共有行为及客户端分页预算。[分层检查工作流](../.github/workflows/layered-qa.yml)仅手动触发，在 Linux、macOS 和 Windows 上运行。`tests/scenarios/fixtures/released-*` 下每份语料都是一个已发布 CLI 写出的原始格式，新增的语料目录自动纳入。只有一轮问候的语料（例如 [2.6.3](scenarios/fixtures/released-2.6.3/README.md)）由冷恢复用例逐份跑。新版本用 `pnpm qa:capture-released <版本>` 生成内容更全的语料（例如 [2.9.0](scenarios/fixtures/released-2.9.0/README.md)）：它从 npm 下载已发布的包，核对 integrity，在离线环境里依次跑读文件、压缩、写改文件、失败的回合、子 agent 和 goal，并记下旧版本最后一次发给模型的上下文和它自己的 KAP 回合；[发布版会话检查](scenarios/released-sessions.test.ts)逐份确认当前版本显示同样的回合，并带着同样的上下文接着跑。已入库的语料不再改写，完整性检查会核对清单里的每个文件和摘要。宿主报告回合结束时，持久化写入可能还在进行，所以冷恢复先等续写回合的 `turn.ended` 写进 wire，再强杀进程。

- [协议字段检查](../packages/kap-server/test/apiSurface.test.ts)重新读取真实服务的 OpenAPI 和 AsyncAPI，与[入库文档](../packages/kap-server/schema/)比较。评审时看 [contract.txt](../packages/kap-server/schema/contract.txt)：一行一个字段，带类型、约束和默认值，多处共用的结构只列一次。有差异时，检查会列出每个变化，并按方向分成破坏、非破坏和未分类三类，例如请求新增必填字段属于破坏，响应新增字段属于非破坏；默认值变了归为未分类，由人判断不传该字段的客户端会不会受影响。测试宿主版本固定以隔离包版本变更，KAP 协议版本取实际值。显式更新用 `pnpm qa:refresh schema`，它同时重写两份文档和摘要。同一文件还用契约哈希钉住 `HOST_API_LEVEL`：字段、操作或消息变化后哈希改变，测试失败，由人判断新客户端连接旧版远程宿主是否会出错，需要时升级级别，再更新文件里的哈希；只改描述不影响哈希。内部调试路由不属于契约，单独列出。[契约工具](../packages/testkit/src/contract/)
- [能力表](scenarios/capabilities/conversation.json)登记 KAP 与 ACP 实际公布的能力，以及两边共有的行为场景：首轮回答、回合中取消、拒绝写文件。[对照入口](../packages/acp-server/test/kap-parity.test.ts)把每个场景用两种协议各跑一遍，结果先换成同一套词，例如 KAP 的 `interrupted` 和 ACP 的 `cancelled` 都记为取消，再分别与场景的期望比较。已知分歧写进 `divergences` 并附原因，这条场景改为断言分歧仍在；两边都符合期望后它会失败，提醒删掉条目。公布的每项能力都要出现在某个场景里，或在 `exempt` 里写明原因；能力增减而表没跟上时，守卫用例失败。
- 客户端分页用 240 个会话回合，验证并发加载每个旧页只读一次。另用 `pnpm qa:history-perf` 在 Electron 测 240 条界面消息（120 轮问答），以 1280×900 窗口比较全量渲染和窗口化渲染。全量基线应挂载 240 条，窗口化初始和滚动挂载均以 32 条为上限。同一工作流在 macos-15 上对交替顺序的三对样本比较打开耗时和 JS 堆增长中位数，并保留环境与原始数据。同一提交的相对预算可以检出窗口化失效；跨版本共同变慢需要对照留存的历史产物，定时运行的产物保留 90 天。

## 改动行的变异测试

`pnpm qa:mutation` 检验「这次改动的代码出错时，有没有测试会发现」。它只看与 `origin/main` 分叉点之后、已经提交的改动（`--base` 可换比较对象），并且只看各包 `src` 下、所在包有 Vitest 配置的 TS/JS 源文件，测试文件除外。脚本在系统临时目录另建一个 git worktree，离线安装依赖后逐个包运行 Stryker，只跑引用了被改文件的测试，当前工作区不会被改动。存活的变异体、没有相关测试覆盖的行，以及没能运行的包和原因，写进 `.tmp/mutation/summary.md`，同目录还有每个包的 HTML 报告。模块级常量这类静态变异体要重跑整包测试，默认跳过，加 `--include-static` 才会测。加 `--budget-minutes` 可以给整次运行设一个时间上限，超时没跑完的包会在摘要里注明。

启停系统进程的文件不做变异，也就是调用了 `child_process`、`process.kill`、`killProcessTree` 或 `TestProcess.start` 的文件，摘要里会写明原因。

- **为什么跳过**：变异体去掉进程号守卫后，验证这个守卫的测试会把 SIGKILL 发给自己所在的进程组，甚至当前用户的所有进程，在 CI 上就表现为 runner 失联。改坏清理逻辑的变异体则会让子进程一直泄漏。
- **兜底**：脚本还让 Stryker 单独占一个进程组；运行期间清理已经脱离进程树的残留进程，结束后再清一遍。

结果是评审信息，不是门禁。[变异测试工作流](../.github/workflows/mutation.yml)只在改动包源码、并且打了 `mutation` 标签的 PR 上运行，每次最多跑 30 分钟。摘要写进任务摘要，它也不是必过检查。Stryker 在单个 worker 线程里跑 Vitest，改 `HOME`、工作目录这类进程级状态的测试在那里会失败；这样的包在变异前就停下，摘要里列出失败的用例。
