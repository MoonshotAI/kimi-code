# scenarios Agent 指南

本文件补充根目录的 `AGENTS.md`，只管 `tests/scenarios`。

这里是协议层的场景测试：在进程内启动真实的 kap-server 和引擎，只通过 KAP（REST + WebSocket）驱动，模型由 testkit 的假模型扮演。testkit 的用法见 `packages/testkit/README.md`。

- 只能从 `@moonshot-ai/kap-server` 的包入口、`@moonshot-ai/testkit/*`、`vitest`、`node:*` 和指向本目录 `support/` 的相对路径导入，不能碰引擎内部；`boundaries.test.ts` 检查这一点。
- 每个测试文件自己写 `const test = base.extend<ScenarioFixtures>(scenarioFixtures(...))`：仓库的 `vitest/no-standalone-expect` 规则只认同一个文件里由 vitest 的 `test` 派生的 `extend`。
- `support/setup.ts` 给每个测试装了网络守卫，访问回环地址以外的网络会让测试失败。
- `perf/` 的墙钟比值只在夜跑和手动工作流执行，不纳入 PR 测试，避免机器波动决定 PR 结果；从仓库根目录运行 `pnpm exec vitest run --config tests/scenarios/perf/vitest.config.ts`，准备步骤见 [perf 指南](perf/README.md)。
- `scenarioFixtures()` 默认 `yolo` 权限模式；要测审批就在 `prompt` 时传 `permissionMode: 'manual'`。
- 断言写在用户能看到的那一层：REST 和 WebSocket 返回的回合、条目、交互，以及模型收到的请求。
- `scenarioFixtures()` 打开了 testkit 的 `verifyInvariants`：每个场景通过后，都会检查会话回到空闲、没有残留的 `running` 回合和条目、REST 和 WebSocket 一致、待处理交互的帧顺序不自相矛盾，以及每个 REST 响应和 WebSocket 帧都符合服务端发布的 `/openapi.json`、`/asyncapi.json`；最后重启服务，给每个有回合的会话在重启前后各发一条消息，账本要求重启后的主请求完整延续重启前的那次。场景结束前要停掉自己启动的后台命令。会话没法再接消息时写 `kap.skipRestartCheck(理由)`，产品恢复会话时有意改写请求时写 `kap.expectRestartBreak(理由, 选项)`；这两种写法按文件计数，冻结在 `scripts/checks/baselines/cache-check-optouts.json`（`scripts/checks/cache-check-optouts.mjs` 检查），新增一处要在 PR 里写明为什么。检查项见 [KAP 场景指南](../../packages/testkit/docs/kap-scenarios.md#重启清理与失败诊断)。

需要全新进程时，使用 testkit 的 `KapProcess.start({ home })` 启动协议规定的 CLI web JSON 入口，它提供和 `kap` 相同的会话操作。close 等待经认证的正常关闭，并要求服务拉起的进程随它退出，留下的进程会让 close 失败；crash 强制结束测试进程树。[子进程驱动](../../packages/testkit/src/kap/process.ts)[发布版样本](../../packages/testkit/corpus/released-2.6.3/README.md)只复制到临时 home 使用。验证已落盘回合的崩溃恢复时，先观察对应的 wire 结束记录；WebSocket 的 turn.ended 可能先到。[冷恢复验证](cold-recovery.test.ts)

`nightly/` 里的测试只由 nightly 的发布产物检查（`.github/workflows/release-artifacts.yml`）通过 `vitest.nightly.config.ts` 运行，常规场景配置排除这个目录；本地从仓库根目录运行 `pnpm exec vitest run --config tests/scenarios/vitest.nightly.config.ts`。[原地升级测试](nightly/upgrade-in-place.test.ts)用 `RELEASED_WRITER_ENTRY` 和 `RELEASED_WRITER_SPEC` 指定已安装的发布版入口和它的包版本，用 `TESTKIT_CLI_ENTRY` 指定本次构建安装后的入口（不设就跑源码）。新旧版本用同一个 home：SQLite 读模型里存着路径，模板化的语料改写不了这些路径，升级只能原地验证。
