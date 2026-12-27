# 测试入口

先确定谁能观察到故障。在所属模块的公开接口能稳定复现时，扩展已有测试。跨服务端与引擎的行为经 [KAP 场景](scenarios/AGENTS.md) 验证；用户在终端、浏览器、桌面或编辑器看到的行为经 [E2E](e2e/AGENTS.md) 验证。

需要模型、KAP 会话或隔离工作区时使用 [testkit](../packages/testkit/README.md)。断言产品结果。手动创建的模型在收尾时调用 `verify()`。

迁移用例时列出原断言和接替它们的用例。修改或删除守护公开契约的测试或快照前，请维护者确认。

跨包读取未在包依赖中声明的文件时，在 [CI 选测脚本](../scripts/select-vitest-targets.mjs) 登记这个依赖。

PR 默认不跑选测脚本里 `AFTER_MERGE` 登记的慢测试，也不在第二个渲染器上重跑 TUI 测试；改到它们或它们守护的代码时才跑。其余时候由主线和夜跑执行。守护公开契约的测试不登记进去。要在分支上跑全部，手动触发 CI 工作流。

## 测试放哪层

修 bug 和做功能用同一套判断：谁依赖这个行为、在哪看到它、实现它的代码在哪。测试放在跨过实现代码、又站在依赖方观察边界上的最低一层，不往更高的层放。层在动手写实现之前选，PR 里只报结果。

### 第一步：先认出特殊情形

从上往下，命中就按这一行放，不再走第二步。

| # | 命中条件 | 放哪 |
|---|---|---|
| S1 | 测试、夹具或驱动自己假绿或漏报 | 修测试工具，再补一个反例：旧工具上它假绿，新工具上它报错。`tests/e2e/self-test/`、`packages/testkit/test/` |
| S2 | 确定性测试造不出来：要真实模型、真实的第三方服务或人的判断；或者根因在流程上 | 在 PR 中说明原因；需要人工判断的行为放进[评审清单](../contributing/skills/review-pr/surfaces.md)；流程问题改对应流程。 |
| S3 | 权限和安全：某种模式、工具、目标的组合该问没问、该拒没拒，或者鉴权被绕过 | 走真实规则和策略链的测试，表驱动列出对抗变体：`packages/agent-core-v2/test/agent/` 下的 `permissionRules/`、`permissionPolicy/`、`toolApproval/`；服务端鉴权在 `packages/kap-server/test/` |
| S4 | 要已发布版本写的数据、迁移，或者进程被强杀 | 已发布版本写的会话 `tests/scenarios/released-sessions.test.ts`，新语料用 `pnpm qa:capture-released <版本>` 生成；冷恢复 `tests/scenarios/cold-recovery.test.ts`；或者用 `KapProcess` 起真进程的 KAP 场景。同一版本的正常重启不算，走第二步 |
| S5 | 要多个客户端、断线重连，或者比较实时和回放 | `tests/scenarios/replay.test.ts`、`apps/desktop/tests/renderer/core/replay/`、`apps/desktop/tests/renderer/core/reconnect/` |
| S6 | 规模、长时间运行 | 确定性的计数或预算，不用墙钟时间，例如 `pnpm qa:history-perf` |
| S7 | 纯视觉、文案 | 组件测试或截图，不进 E2E：`apps/desktop/tests/renderer/features/` |

### 第二步：按实现在哪选层

| # | 实现在哪 | 放哪 |
|---|---|---|
| L1 | 每个面各自实现的部分：TUI 的事件处理和渲染、`apps/desktop/src/renderer/core` 和 `apps/desktop/src/renderer/client` 的状态、ACP 的事件映射；或者宿主的接线：配置怎么读进来、agent 按什么顺序建起来、恢复时先做什么（TUI 经 SDK，Desktop 和 Web 经 kap-server，ACP 经 acp-server，各有一份） | 满足下面「进新 E2E 的条件」时放新 E2E：`tests/e2e/scenarios/<业务>/<行为>.spec.ts`。进不了的放那个宿主自己的测试：`apps/kimi-code/test/tui/`、`apps/desktop/tests/renderer/core/`、`apps/desktop/tests/renderer/client/`、`packages/node-sdk/test/`、`packages/kap-server/test/`、`packages/acp-server/test/`。不放 L5：引擎会话测试用 testkit 自己的引导，恰好绕过了宿主的接线 |
| L2 | 只有一个面有，或只在一个面上出错（渲染、布局、按键） | 那个面上看得到问题的最低一层：`apps/kimi-code/test/tui/`、`apps/desktop/tests/renderer/client/`、`apps/desktop/tests/renderer/features/`、`apps/desktop/tests/`。必须经过真窗口或真终端才看得到的，写新 E2E 的 `onlyOn` 场景 |
| L3 | 四个面之外的入口：VS Code 扩展、`kimi -p` 的参数和输出格式、SDK | `apps/vscode/test/`、`apps/kimi-code/test/cli/`、`packages/node-sdk/test/` |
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

一个主守卫，加零到几个追加守卫。守卫不一定是测试，也可以是 lint、类型、收尾检查或评审清单条目。测试标题写用户行为，不写 bug 编号；它守的是哪个 bug，靠 PR 的“测试与验证”一节和 git 历史追溯。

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
  | 测试 | 撤回修复改的源码、保留测试，跑这条测试，在 PR 里写明哪条测试失败。新 E2E 撤回后要重新构建，因为 Desktop 和 Web 跑的是构建产物。撤回后仍然是绿的，说明它没复现原来的故障 |
  | lint、类型 | 在修复前的代码上跑检查，在 PR 里写明报了什么错 |
  | 收尾检查 | 在修复前的代码上，至少有一个现有场景因它变红 |
  | 测试工具的反例 | 旧工具上反例通过，即复现了假绿；新工具上它报错 |
  | 评审清单条目 | 没有能运行的证明。写明从原来那个 PR 的 diff 里，能不能读出触发条件 |

### 做功能：交验收测试

- 验收测试一条，放在上面两步选出的层，走用户的正常路径，查用户看得到的结果；在新 E2E 里三样都查：模型收到了什么、界面显示了什么、磁盘变成了什么样。
- 变体（边界值、错误输入、配置组合）放在能复现的最低一层，表驱动。
- 新配置项或环境变量属于宿主的接线：至少一条「写对了生效」，再加一条「写错了看得到报错」。
- 功能改掉了旧行为的，为还在用旧行为的人群钉一条测试。
- 新功能带来新的用户操作、现有动作做不到时，在同一个 PR 里加动作，并在每个面上补正例和反例自测；某个面做不到的，动作的 `on` 不含这个面，写明 `absentBecause`。
- 实验开关后面的功能，`experimental` 阶段的验收测试放在上面选出的层，不强制进新 E2E；某一端升到 `beta` 或转正时，补上 E2E 验收场景。场景用选项 `config: { extra: { experimental: { cli: {…}, desktop: {…} } } }` 打开开关。
