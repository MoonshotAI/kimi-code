# 测试

需要模型、KAP 会话或隔离工作区时使用 [testkit](../packages/testkit/README.md)。手动创建的模型在收尾时调用 `verify()`。

跨包读取未在包依赖中声明的文件时，在 [CI 选测脚本](../scripts/select-vitest-targets.mjs) 登记这个依赖。

PR 默认不跑选测脚本里 `AFTER_MERGE` 登记的慢测试，也不在第二个渲染器上重跑 TUI 测试；改到它们或它们守护的代码时才跑。要在分支上跑全部，手动触发 CI 工作流。守护公开契约的测试不登记进去。

## 测试放哪层

测试放在能复现问题的最低一层，而且要经过真正出错的那段代码。放得太高，又慢又重复。放得太低，测试通过了，用户那里还是坏的。

- 引擎的回合和工具：`packages/agent-core-v2/test/integration/conversation/`。断言下一次模型请求和回合结果，不断言内部事件名。
- 权限和安全：`packages/agent-core-v2/test/features/permission/agent/` 下的 `permissionRules/`、`permissionPolicy/`、`toolApproval/`，走真实的规则和策略。
- KAP 的字段、错误码和帧：`packages/kap-server/test/`。跨服务端与引擎的行为用 [KAP 场景](scenarios/AGENTS.md)。
- TUI 的显示、按键和文案：`apps/kimi-code/test/tui/`。
- 桌面端和 Web：`apps/desktop/tests/`。
- `kimi -p`：参数和输出格式在 `apps/kimi-code/test/cli/`，退出码、管道和 `Ctrl+C` 在 `tests/e2e/scenarios/print/`。
- 已发布版本写的会话：`tests/scenarios/released-sessions.test.ts`，新语料用 `pnpm qa:capture-released <版本>` 生成。
- 进程被强杀后恢复：`tests/scenarios/cold-recovery.test.ts`。
- 断线重连、实时和回放不一致：`apps/desktop/tests/renderer/core/reconnect/`、`tests/scenarios/replay.test.ts`。

同一个行为只在选出的那层放一条代表，边界值和配置组合放在能复现的最低一层。

## 什么时候写 E2E

一个 [E2E](e2e/AGENTS.md) 场景要在四个面上各跑一遍，所以只在引擎里的行为不写 E2E。下面几条都满足才写，不满足时放那个宿主自己的测试：

- 实现在各个面自己的代码里，或者在各个宿主启动、读配置的过程里。引擎会话测试用 testkit 自己的启动方式，会绕过这些过程，测不到这类问题。
- 用户自己能触发，也看得到结果。
- 能稳定造出来。时序用 `held` 等待点卡住，不靠运气。
- 现有场景里没有同类行为。

缺少动作时，做功能的 PR 一起加，修 bug 的 PR 不加，另外提。每个动作都要在每个面上补正例和反例。

## 修 bug

写一条能复现这个 bug 的测试。撤回修复、保留测试，它必须失败，在 PR 里写明是哪条。造不出稳定的测试时，例如要真实模型或第三方服务才能复现，在 PR 里写明原因。Desktop 和 Web 的 E2E 跑的是构建产物，撤回后要重新构建。

修的是测试工具自己时，例如该报错却通过了，补一个反例：在旧工具上它通过，在新工具上它报错。驱动的反例放 `tests/e2e/self-test/`，testkit 的放 `packages/testkit/test/`。

重写或移植时丢掉的旧行为，要在公开接口上测：会话 RPC、KAP、ACP 或界面。只测内部代码，下次重写时测试会跟着一起被改掉。

## 做功能

- 写一条走用户正常路径的验收测试。
- 新配置项或环境变量，要测“写对了生效”和“写错了看得到报错”。
- `experimental` 阶段不要求写 E2E。某一端离开这个阶段时，再按上面的条件补。场景用 `config: { extra: { experimental: { cli: {…}, desktop: {…} } } }` 打开开关。
