# PLAYBOOK — 上游改动翻译成 Bun

上游 `MoonshotAI/kimi-code` 用 pnpm + Node 构建，本 fork 用 Bun。**这不是排除上游功能的理由，是翻译的理由。** 每搬一条上游提交，先在这里找到对应形态，再动手。

规则：发现表中没有的形态，先补一行再改代码。改完的门槛见 `specs/upstream-sync-ledger/design.md` 的 Gate 一节。

## 工具链

| 上游形态 | 本地形态 | 怎么验 |
| --- | --- | --- |
| `pnpm-workspace.yaml` 增删成员 | 根 `package.json` → `workspaces.packages` | `bun install` |
| 同上，且影响 Nix 构建 | 同步 `flake.nix` 的 workspace 列表 | `bun run check:nix-workspace` |
| `pnpm-lock.yaml` 依赖变更 | 根 `package.json` → 改依赖后用 `bun install` 重生成 `bun.lock` | `bun install --frozen-lockfile` |
| `pnpm-lock.yaml` 里的 `catalog:` 引用 | 根 `package.json` → `workspaces.catalog` | `bun run check:catalog-versions` |
| `pnpm -r <script>` | `bun run --filter './packages/*' <script>` | 根 `package.json` scripts |
| `pnpm --filter <pkg> <script>` | `bun run --filter '<glob>' <script>` | 同上 |
| `pnpm <bin>` 一次性执行 | `bunx <bin>` | — |
| `.npmrc` 的 registry / hoist / node-linker | `bunfig.toml` 的 `[install]` 段 | `bun install` 成功 |
| `.nvmrc` / `engines.node` | 根 `package.json` → `packageManager: "bun@<ver>"` | `bun --version` |
| Node SEA 打包（`--experimental-sea-config`） | `bun build --compile`（`apps/kimi-code/scripts/native/build-bun.mjs`） | `bun run build` |
| GitHub Actions `actions/setup-node` | `oven-sh/setup-bun` | CI 不装 Node |

## 测试

| 上游形态 | 本地形态 | 怎么验 |
| --- | --- | --- |
| `vitest.config.ts` / `vitest.projects.ts` | 各包 `bunfig.toml` preload + `scripts/run-tests.mjs` | 包内测试跑通 |
| `import { describe, it, expect, vi } from 'vitest'` | `import { describe, it, expect, mock } from 'bun:test'` | `bun test --isolate <path>` |
| `vi.fn()` / `vi.spyOn()` | `mock()` / `spyOn()` | 同上 |
| `vi.useFakeTimers()` | `setSystemTime()` + `advanceTimersByTime` | 同上 |
| `test.each([...])` | `for (const c of cases) it(...)` | 同上 |
| `beforeAll/afterAll/beforeEach/afterEach` | 同名，`bun:test` 直接支持 | 同上 |
| `expect(x).toMatchSnapshot()` | 支持，但本 fork 优先写显式断言（见 `CONVENTIONS.md`） | 同上 |
| `globalSetup.ts`（vitest project 级） | 包级 `bunfig.toml` preload 或测试内 `beforeAll` | 同上 |
| `--reporter=verbose` | `bun test` 默认输出已逐条 | — |

## 运行时

| 上游形态 | 本地形态 | 怎么验 |
| --- | --- | --- |
| `node:fs` / `node:path` / `node:crypto` 等内置 | **保留**，Bun 全兼容 | `bun run check:boundaries` |
| 已有 Bun 等价 API，且该调用在实测热路径上（或门槛要求） | 改 `Bun.file()` / `Bun.spawn()` 等；否则保留上游的 `node:` 写法——`node:*` 是 Bun 自己的实现 | `tools/review/bun-native-baseline.txt` 只能收窄不能扩大 |
| `child_process.spawn` | `Bun.spawn()` / `Bun.spawnSync()` | 同上 |
| 按名字启动 `node` | 按名字启动 `bun`，或走 `process.execPath` | `tools/review/node-launch-baseline.txt` |
| 缺 `node:` 端点，需要降级实现 | 用 `Bun.*` 等价物；确实没有的登记进 `tools/review/bun-gap-baseline.txt` | `tools/review` 的 `bun-gap` 检查 |
| `process.env.NODE_ENV` 分支 | 保留，Bun 兼容 | — |
| `import.meta.dirname` | 支持 | — |

> `Bun.CryptoHasher` 只在 ≥100 KB 的实测热路径上替换 `createHash`（1.4x–3.1x）；`createHash` 默认保留，不算未完成的翻译。

## 构建与产物

| 上游形态 | 本地形态 | 怎么验 |
| --- | --- | --- |
| `tsc -b` / `tsup` | 各包 `bun run build`（`bun build`） | `bun run build:packages` |
| `api-extractor` 产出 `.d.ts` | 保留，是发布产物的一部分 | 见包内 `build` 脚本 |
| `dist-web` web 产物（每次同步哈希名都变） | 对齐上游预构建产物，整目录替换，不叠加 | `apps/kimi-code/scripts/check-web-assets.mjs` |
| `flake.nix` 的 Node 构建路径 | 保留，Nix 路径仍需要 Node | `bun run check:nix-workspace` |

## 明确不搬的文件本体

这些文件在上游存在，本地刻意没有，`tools/review/upstream-drift-allow.txt` 已登记：

- `pnpm-workspace.yaml`、`pnpm-lock.yaml`、`.npmrc`、`.nvmrc`
- 所有 `vitest.config.ts` / `vitest.projects.ts`
- `vitest.config.ts` 的 `globalSetup.ts`（`packages/kap-server/test/globalSetup.ts`）
- Node SEA 脚本（`02-sea-blob.mjs`、`03-inject.mjs`、`build.mjs`）
- `.husky/`（改用 `simple-git-hooks`）

**注意**：`upstream-drift` 只检查"上游有、本地整个文件都没有"。它**不检查同一文件内的内容缺口**。后者由 `.upstream/ledger.tsv` 覆盖，两者互补，缺一不可。

## 门槛基线说明

- `tools/review/silent-catch-baseline.txt` 里 `packages/kap-server/src/transport/ws/v1/sessionEventBroadcaster.ts` 的配额是 8（原 5）。`4306e8396b` 提高了配额但提交说明未写明：多出的 3 处 `catch {}` 来自 `e1f0d5c5c8` 的会话 feed 推送路径（`turns.failed`、`turns` 分页快照、单条 conversation 事件），语义是单个 WebSocket 目标发送失败只放弃该次推送、不中断广播器，可接受。这不是历史欠账；后续重构该文件时应重新评估并收窄配额。
- `tools/review/silent-catch-baseline.txt` 里 `apps/kimi-code/src/utils/clipboard/clipboard-text.ts` 的配额是 2（原 1）。`Bun.spawn` 改写带入的第二处 `catch {}` 是 `spawnClipboardProcess` 的 `kill` 适配层：`Bun` 的 `Subprocess.kill` 在写入进程已经退出时会抛错，而超时路径要的正是"进程不再占用剪贴板选择区"，该错误既无补救动作也不影响随后 `claim()` 返回 `false`，与 `clipboard-common.ts` 已登记的同类适配层语义相同；另一处是原生剪贴板 `setText` 失败后继续走平台命令回退，错误本身就是控制流。两处都必须忽略，不是历史欠账；若以后给适配层接入诊断日志，应同步收窄配额。

## 已知差异（每次都要记住）

| 差异 | 影响 | 处置 |
| --- | --- | --- |
| 本地独自 2276 条提交，远超上游 61 条未合入 | 上游改动落在本地改过的文件上时，不能照搬 | 先读本地实现，判断等价与否，再决定改哪里 |
| 本地多 `apps/kimi-inspect` | 上游 #4514 删除了它 | 已决定跟着删除（B12） |
| 本地多 `.github/workflows/codeql.yml`、`release-native.yml`；少 `canary-release.yml` | 上游 CI 改动不能整文件搬 | 只提取"检查什么"，落到本地 workflow 结构里 |
| 本 fork 有完整 i18n（中英双语），上游没有 | 任何新增用户可见字符串都要走 `t()` | 触发 i18n 三项检查 |
| `packages/agent-core-v2`、`kap-server`、`transcript` 是零注释区 | 照搬上游代码会带进注释，直接卡 gate | 搬完删注释，`bun run check:no-comments` |
| #4538 的 loop/requester/media 分层重构仍保留本仓结构；本批已落地 revision 持久化 | 不能把本批宣称为 #4538 全量分层迁移；schema 继续由本仓 pending reminder 落地 | `toolSelectOps` 承载 initial/current/changes，公告携带 disclosure，unsupported history 转为 runtime reminder；剩余分层差异记入 `d37f9ccc` 台账行 |
| 本 fork 有原生 Operation Log（jj 风格 op log + 隔离 Git plumbing），上游没有 | 不能把上游 stash、checkpoint 或文件快照恢复当成等价能力；恢复覆盖文件树与 `HEAD`/refs，不覆盖会话 wire | 由 `features/operationLog` 与 SDK/Klient operation 协议承载；`/undo` 保持 turn 语义，flag 默认关闭；这是本地新增能力，不在 `ledger.tsv` 伪造上游记录 |
| 2.5.3 发布线 #4792 的 transcript 修复未进入 `upstream/main`；#4811 的主线后像已被 #4663 删除旧服务 | 不能用 #4811 后像覆盖本仓 `transcriptService`；本仓继续保留 live overlay、undo 与 Operation Log 投影 | 以标签提交 `1b5359d0e0` 的原始 diff 移植 `turnShapeDiverges`、`healTurn` 与 reset；`packages/kap-server/test/services/transcript.test.ts` 133 用例通过 |
| 2.6.0–2.6.2 发布线的 7 个提交只存在于 release 分支，不在 `upstream/main`，`ledger.tsv` 无行 | 不能用台账 `--refresh`/`--set` 追踪它们；只能从 tag `@moonshot-ai/kimi-code@2.6.2` 的原始 diff 移植 | #4905 媒体上传校验（f6a5ebe62c）与 #4922 Swarm 任务事件（c13c86f900）已落地；#4885 判定 equivalent（本仓重放路径无 per-event structuredClone，见 `replayImmer`/`replayMutableStates` 分支）；#4888 的原 equivalent 判定已随 Web 对齐重新核对（仍不引入 `journal.ts`；loop 状态保留 `replayMutableStates`，恢复的 `kap.conversation` participant 使用 #4893 的独立可变暂存、恢复成功后一次冻结发布。失败不发布部分历史，带可变 participant 的初次恢复也排队实时事件；见 `specs/cyclops-jessica-cruz-signal`）；#4907 的压缩锚定半已落地（0406c614a0：historyRequestTokens/usageAnchored + HistoryTokenProfile 进入 fullCompactionService 与 compactionGeneration，tokenCountWithPending 取 max），其 tokenCounting 测量半判定 equivalent（本仓 `measured` 以 `context.get()` 的原始消息对象做身份匹配，projection 不进入 `measured`，上游因投影后的工具结果失配的路径在本仓不存在）；#4875 已落地（registry `search_url`/`feedback_url`、engine `FeedbackService` 与 engine 内附件打包/上传、SDK/TUI 接线；fork 保留 `codebaseTruncated`、流式双哈希与上传前大小护栏）；#4876 判定 partial/blocked：引擎侧已落地（去掉 `/feedback` 纯文本选项、availability 返回 `FeedbackSessionPreview`、`sessionExport.preview`、global-log 空会话回退、git 扫描忽略目录过滤），但用户可见能力未完成——TUI 尚未消费 `availability.session`，会话文件披露 UI 为 blocked：依赖上游 #4751（b64a016b16）把 `ChoicePickerComponent` 拆成 head/body/foot 并提供 `PreviewChoicePickerComponent`，本仓仍是单体 `render`，不得用自造 UI 顶替；`request_id` 元数据同为 blocked：依赖 requestObservation/requestAttribution/turnProjection 分层（本仓 loop 仍是 machine 架构，无 `ISessionRequestAttributionService` 与 TurnEnded.requestId），因此无来源的 `ExportSessionPreview.requestId` 已删除，待该分层落地后再随 #4876 补回 |
| fork 的 `isSensitivePath` 对路径段与文件名做大小写折叠后再匹配敏感名单 | 上游同名函数大小写敏感；本仓对 `.SSH/`、`ID_RSA`、`SECRET.PEM` 等变体同样排除 | 有意偏离（比上游更保守的敏感文件排除），保留；除此之外扫描规则与上游一致，改动该函数时不得去掉折叠 |
| 上游 2.7 的 `loop` 在 steer 时结束当前 turn（`finishSteeredStep` → `turn.finish`）；本仓要求 steer 消息在同一 turn 内送达模型并继续下一步 | prompt 队列、TUI 的 in-turn steer、turn/step 事件编号和 undo 锚点都依赖同一 turn；换成跨 turn 会多出 `turn.started` 并使 steered prompt 变成新 turn | 保留 fork 语义：`LoopActor` 把 steered 消息放进 `turn.pending`，step 以 `continue` 结束，`afterStepFinished` 先 `turn.append` 再 `step.start`；`turnProjection` 对已被 steer 的旧 step gate 做 stale 丢弃，避免迟到的 gate 失败污染后续 turn；`core/hooks.test.ts` 的 `sendNow` 用例按 in-turn 交付改写。探针 `test/agent/prompt/promptService.test.ts` 31 通过 |
| 上游 2.7 的 `add-dir` `persist:true` 只写 workspace registry，`local.toml` 变成只读遗留输入；本仓文档契约（en/zh `server-api-service.md`）写明追加到 `local.toml` | 只写 registry 会让文档与磁盘不一致，外部工具也看不到新增目录；只写 `local.toml` 则丢失上游的 registry 复用 | 双写：`appendAdditionalDir` 镜像 `local.toml`，同时保留 registry 更新与 reload；managed 工作区本来不读该文件，写入无副作用。探针 `workspaceDirsService.test.ts` 21 通过 |
| 上游 2.7 的 ACP terminal overlay 只转发输出，不告知客户端 4 MiB 缓冲截断；fork 在截断/无标记回退时向模型写一次不可恢复提示 | 客户端缓冲滚掉头部后，模型会把缺失前缀当成完整输出 | 保留 fork 的 `TRUNCATION_NOTICE` 与一次性 `truncatedNotified`，并把可注入 `AcpTerminalTimers` 带回 overlay，探针 `acp-terminal.test.ts` 6 通过 |
| 上游 2.7 的 `step.started` 在 step.starting 钩子（含自动压缩阻塞）之前记录；fork 的 UI 事件把压缩完成放在 step.started 之前 | `turn.step.started` 会先于 `compaction.blocked` 到达，但 LLM 请求仍会等待压缩完成；UI 需要靠 `compaction.blocked` 状态而不是 step 事件判断阻塞 | 请求仍按 fork 语义阻塞；事件顺序断言改锚到 `turn.step.completed`（压缩完成必须早于本步完成），不改变阻塞行为 |
| 上游 2.7 的 turn 请求使用 core loop 的 durable messages；fork 的 context memory 是 loop journal 的投影（含 reminder 注入与压缩后的形状） | 只在 running turn 内写 context 的 reminder 进不了 loop 请求；compaction 的 summary 请求又只读 context，pending reminder 会被漏掉；重建的 in-flight turn 还会把压缩前已注入的 reminder 再带一次，与 rearm 重注入重复 | 请求历史以 loop messages 为准，journal 折叠把同一条消息写回 context；compaction 读取历史前先 `flushReminders()`，并让 provider 用 `rearmOnCompaction` 标记压缩后会重注入的 injection，重建 shape 时排除它们；`fullCompaction`（含 goal reminder 三例）与 `context`/`forkParity` 覆盖 |
| 上游 2.7 的 turn 请求直接使用 loop profile 的 tools 快照；fork 在 turn 开始时快照 activeToolNames/disallowedTools 作为本 turn 的 tool policy | mid-turn 更新若立即生效会改变当前 turn 的后续步骤 | toolPolicy 与 tool-call guard 在 `TurnStarted` 快照、`TurnEnded` 清空，mid-turn 更新只影响下一 turn；`baselineTools` 在 loop 初始化时按 activeToolNames 过滤（`undefined` 不过滤） |
| 上游 2.7 的 `notify` 一律排队到下一个 turn；fork 的 `turnScoped` 通知默认在当 turn 内消费 | repeat breaker 的 handoff 需要在同一 turn 追加第 13 步；stop hook 的 continuation 需要新 turn | 只有 `bypassMaxSteps: true` 的通知 adopt 进当前 turn 并由 `finalizeStep` 转成 continue（并只 bypass 该步）；其余通知保持 mailbox 语义。task/tower 显式 `turnScoped:false` |
| 上游 2.7 的 `afterExecute` 钩子只对 `prepared.kind === 'execute'` 调用；fork 的所有 outcome（preflight-rejected/synthetic/vetoed）都进入 dedupe | preflight 拒绝完全绕过 repeat breaker，计数、提醒与 stopTurn 全部失效 | `forkHook.afterExecute` 对所有 outcome 调用 `onDidExecuteTool`；`tool.ended` 事件携带 `stopTurn/stopTurnReason`，projection 在无 prepared 结果时回退到事件结果 |
| 上游 2.7 的 projection 会在 turn 结束时重建 context message 对象 | `historySafeToCompact` 的对象身份比较会把后台压缩误判为“前缀已变”而取消 | 改为按 role/content/toolCalls/tools/origin 的结构比较；后台 auto compaction 可跨 turn 完成并归属起始 turn |
| 上游 2.7 的 token 测量把 resolved request 的 messages 当作 measured 长度；其中可能含被 shapeHistory 隐藏的注入 | `token_counting.measured.length` 多算隐藏消息，snapshot/telemetry 偏移 | 用 provider-visible 的 `input.messages`（shape 后）测量；未命中时保持原 anchor 语义 |
| 2.7.0 loop 运行时已切换到上游 `loop/core`，machine loop 退役 | fork 的 in-turn steer、turnScoped notify、bypassMaxSteps、afterExecute、context memory 请求历史等契约必须继续由适配层提供 | 以 backup tag `wip-2.7-loop-runtime-adoption-6e7adb5932` 为准合入；`coreLoopService.test.ts` 与全量 agent-core-v2 套件全绿后才算完成；`test/lint/unreachable-modules.txt` 的 upstream-dead 条目随迁移清理 |
| 上游 2.7 的 core loop 按模型顺序一次只启动一个 tool call；fork 旧 machine loop 并行启动 sibling | 依赖 sibling 并行/abort 的用例必须按顺序语义改写；`abortTool` 只影响当前运行中的 call | 接受上游顺序执行（2026-11-24）；`toolAdapter.test.ts` 的 sibling 用例与 `core/record.test.ts` 的 detached 用例改为顺序启动；并行需求另行设计 |

| 上游 #4965 删除 KAP 的预测提示、会话子代理、goal 编辑与 session abort 等“废弃”接口，并把 prompts abort 收窄为 abort-only；fork 的 klient/SDK 与桌面/TUI 仍在调用这些接口 | 照搬删除会让 `predictNextPrompt`、goal 编辑、子代理列表与会话 abort 立即失效；fork 的 `cancel` 动作已用自有 `cancelSessionRequestSchema` 提供等价能力 | 有意偏离：保留这些 KAP 接口与 schema，abort→cancel 以 fork 的 `cancel` 动作为准；本行随台账 #4965 记为 not-applicable，删除需先移除对应客户端能力 |

| 上游 #5337 用 `loopLifecycleEvents` 能力标志把 `turn.ended.loopEnd`（drained/idle）接到 TUI：phase 置 waiting、`finalizeLoopEnd` 出队并写通知；fork 从未载入该能力标志，也没有 `finalizeLoopEnd`/`resumeLoopEnd` | 照搬会让 TUI 在 loop 排水时提前把 phase 变成 waiting，与 fork 的 queuedMessageDispatchPending/turnScoped notify 语义冲突 | 有意偏离：引擎侧保留 loopEnd 计算与 wire 字段（core loop-actor 的 postTurnLoopEnd/settleLoopEnd + closeUnfinished(followedByWork) 已落地，record 测试覆盖 idle），TUI 继续按既有 turn 语义收尾、忽略 loopEnd；要接 UI 需先设计 fork 自己的能力标志与 queued 出队时序 |
| 上游 2.8 的 Workspace → Project 重命名（#5206） | 2026-11-26 起跟随上游：文件和符号统一用 Project，避免后续同步时同一概念两套名字；fork 独有功能保留 | 执行 #5206 的机械改名（106 文件移动、443 处 import、104 个顶层声明），按上游的“保留项”清单保留 DI/state/event/配置/持久化字符串与 workspaceId 等成员名；fork 功能在改名后重新接回 |

| 上游 #5489 回退了 #5351（内置工具设置与模式可用性） | fork 保留该功能；照搬回退会删掉桌面/Web 设置页、`GET /tools/catalog`、四个模式守卫和 22 个工具文件的配置入口 | 有意偏离（用户决定两边都保留）：只采纳回退的引擎侧收敛，把 22 个工具文件里的 `userConfigurable` 收进 `packages/kap-server/src/routes/toolCatalog.ts` 的中心清单；KAP catalog/config/agent-state、模式守卫、桌面/Web UI 全部保留。`#5351` 行随之成为 fork-only；catalog 由 `packages/kap-server/test/tools.test.ts` 的 39 项全量断言钉住（26 核心 + 13 Tower）。上游以后动工具定义文件不再冲突 |
| 上游 `FlagDefinitionInput` 用 `stages`（每 surface 一个 `experimental`/`beta`/`ga`）+ `effectTiming`，本 fork 原本是 `default: boolean` + `surface: 'core'/'tui'/'both'` | 上游有 7 个 flag，本 fork 有 15 个；多出的 8 个（`micro_compaction`、`associative_memory`、`git_memory`、`lsp`、`operation_log`、`prompt_optimizer`、`superagent`、`subagent_backends`）上游没有（`worktree` 已随 #5645 在上游和本 fork 同时毕业，不再是 fork-only） | 全部转成 `stages`。上游已有的 7 个（`wait_for`、`notify_user`、`tower`、`prompt_prediction`、`context_inspector`、`session_mentions`、`sidebar_multi_tab`）照搬上游的 stage 与 `effectTiming`（`wait_for` 除外，见下）；fork 独有的 8 个统一给 `{tui, desktop, web}: 'experimental'`、不带 `effectTiming`。原 `surface` 字段经全仓检索无任何读取方（只出现在 `/experiments` 的 wire 上，而那条路由已删），所以这个转换不丢行为 |
| `wait_for` 在本 fork 是 `default: true`（默认开），上游是 `experimental`（默认关） | 照搬会把已发布的 WaitFor 工具对所有存量用户静默关掉 | 有意偏离：给 `wait_for` `ga`（唯一能表达“默认开”的 stage）。代价是上游 `ga` 在读 `configValue` 之前就返回，`[experimental.<profile>] wait_for = false` 会被忽略；因此 fork 额外让 `ga` 尊重显式 config 值（见下一行），保住今天“默认开、env 与 config 都能关”的行为。改回上游语义只需删掉那两行 |
| 上游 `evaluate()` 对 `ga` 直接 `return { enabled: true }`，忽略 `configValue` | fork 的 `ga` 若照搬，设置页与 TUI 的开关会写进 config 后被 `/meta` 覆盖回开，变成一个按了没反应的开关 | 有意偏离：`ga` 先看 `configValue`，有显式值就按它走（`source: 'config'`），没有才默认开。fork 的 `ga` 因此是“默认开，可显式关”，上游的是“永远开”。目前上游没有任何 flag 用 `ga`，所以不影响别的 flag |
| 上游把 `KIMI_CODE_EXPERIMENTAL_FLAG` 收窄成只开 `beta`（`betaState()` 只在 `stage === 'beta'` 时被读） | 本 fork 的 `CONVENTIONS.md` 写明它“enables all”，`flag.test.ts` 有四条用例钉住；照搬会让所有用这一个变量开实验的用户失去除 beta 外的全部 flag | 有意偏离：`evaluate()` 在 config 之后保留一条 `master-env` 分支，非 beta stage 也能被它打开。删掉这一条即回到上游语义 |
| 上游 `experimentalFromToml` 把 legacy 扁平 key 迁进桶时，`LEGACY_CLI_ONLY_EXPERIMENTAL_KEYS = { notify_user }` 只写 `cli` 桶 | 上游的 web 与 CLI 共用 `cli` profile；本 fork 的扁平 `notify_user` 是桌面/Web store（`setNotifyUserEnabled`）写的，只迁到 `cli` 会让桌面用户静默丢掉这个设置 | 有意偏离：所有 legacy 扁平 key 都迁进 `cli` 与 `desktop` 两个桶（显式桶值优先）。该常量在 fork 里不再存在 |
| 上游 `flagService.ts` 里约 250 行的 legacy tower 配置迁移（需要 `IFileSystemStorageService`、`FileStorageService`、`resolveConfigPath` 与一次性历史布局标记） | 与“服务端驱动的实验功能系统”无关，是一次历史迁移 | 未搬：`IFlagService.ready` 保留为 `Promise.resolve()`，接口形状与上游一致，后续补迁移时不需要改接口。`experimentalFromToml` 的扁平 key 迁移是搬了的（见上），它才决定存量配置能不能继续用 |
| 上游 TUI 按 `effectTiming` 决定是否重载会话（`immediate` 才重载），本 fork 是“除 `notify_user` 外一律重载” | 上游规则会让 `tower`（`restart`）改动不再重载会话，这是 fork 今天有的行为；`experiments-selector.ts` 也不在本批次范围内，无法像上游那样展示 Beta 总开关 | 有意偏离：保留 fork 的重载规则。后续若要对齐，需要连同 selector 的 Beta 展示一起做 |
| 上游 `useSessionMentions`/`useSidebarTabs` 的 setter 只改 ref，localStorage 镜像由 store 持有；WIP 版本在 setter 里自己写 localStorage | 自写 setter 会让上游的 `planLegacyLocalExperimentalMigration` 读到自己刚写的值，把用户没要求过的 flag 写进服务端 config（开启 Beta 总开关即被写死） | 已按上游改成不落盘的 setter，镜像统一由 `configStore` 的 `syncLegacyLocalExperimentalKey` 持有；`STORAGE_KEYS.sidebarMultiTab` 补齐 |

| 上游 #5644 从桌面设置里删除默认模型、默认权限模式与默认计划模式，并把 `config.ts`/`permissions.ts` 里"守护进程默认值写入"的对账机制一并删除 | 本 fork 的桌面设置保留这三项，且默认模型区块带有上游没有的思考强度控件（`defaultModelInfo` / `defaultThinkingAvailability` / `defaultThinkingSegments`）；照搬删除会去掉已发布的用户能力，并连带删掉 fork config store 仍在使用的 `noteDaemonDefaultWriteInitiated` / `consumeDaemonDefaultWriteStamp` / `reconcileDaemonDefaultWriteStamps` | 有意偏离：保留设置与对账机制，台账 #5644 记为 not-applicable；若以后要对齐，需要先为默认模型的思考强度控件另找出处，并给已发布的默认设置一条迁移路径 |

| 上游 #5863 刷新 worktree 会话信息的文案、图标（`git-fork` → `worktree-branch`）、颜色与字体 | 本 fork 的 worktree 会话信息面板是自有实现：没有 `SessionHoverCard.vue` 与 `worktreeSession` locale 文件，图标注册表（`packages/app-client/src/icons/icons.ts`）里也没有 `worktree-branch` | 有意偏离：发布线 #5863 记为 not-applicable；若以后要对齐，需要先补 `worktree-branch` 图标与对应的文案文件，再按 fork 的面板结构调整 |
| 上游 `exposedIds()` 过滤掉 `stage === 'ga'` 的 flag，`session_started.experimental_flags` 由它拼出；本 fork 的 `wait_for` 是 `ga`（为了保住“默认开”，见上） | 照搬上游的过滤会让 `wait_for` 从每个会话的 `session_started.experimental_flags` 里静默消失，这是 SDK 的对外契约，fork 的 `create-session-transport.test.ts` 有 8 处钉住 `DEFAULT_EXPERIMENTAL_FLAGS = 'wait_for'` | 有意偏离（临时）：`exposedIds()` 保留 `ga` flag，只按 surface 过滤。改回上游语义只需把 `exposedIds()` 的过滤改回 `stage !== undefined && stage !== 'ga'`，然后更新那 9 处断言并补一条 changeset——是否让 `ga` flag 出现在该字段里是用户可见的 SDK 契约问题，已上报待用户决定 |
| WIP 的并行 `/experiments` 路由 + `ExperimentsPanel.vue` | `/meta.experimental_features` + `experimental_beta` 已覆盖“列出全部 flag 并逐个切换”，且带 stage / source / effect timing / Beta 锁 | 已删：路由、协议 schema、daemon `listExperiments`、`hostRouting` 条目、store 的 `refreshExperiments`/`setExperimentFlag`、`ExperimentsPanel.vue` 及其导出。WIP 里上游没有的**提示词优化器**配置（effort + timeout）保留，移进设置页 Lab 标签作为独立段落。WIP 面板里的手动 Refresh 按钮与每个 flag 的 source 徽标**没有保留**：`/meta.experimental_features` 在每次切换后由 store 自动刷新，source 仍随每条 feature 返回，只是 Lab 不再单独展示——这是有意的收敛（便利性损失，不是功能回退） |

| 上游的 `context_inspector` 开关走 `experimentalFeatures` / `experimentalBeta` / `findExperimentalFeature` 两级体系（Beta 与实验性分组、beta master 开关、env 锁定提示），配置写成嵌套 profile `experimental: { desktop: { context_inspector: true } }`；fork 原本完全没有这套体系（`SettingsDialog` 直接读 `configStore().experimentalFlags['…']`，config 写平铺 `experimental: { notify_user: on }`） | 照搬会让设置页与 config store 依赖不存在的 API，上下文检查器无法开启；上游的 `lab-settings.test.ts` 与两个 app-client 上下文用例同样驱动这套体系，移植即假移植 | 已按上游落地：M24 的 `syncContextInspectorEnabled` / `setContextInspectorEnabled` store 方法与它那行普通 `Switch` 已删除，`context_inspector` 现在只有一个写入方——`configStore().setExperimentalFlag('context_inspector', on)` 写 profile 桶，`syncClientExperimentalSignals()` 用 `experimentalFeatures`（回退 `experimentalBeta` / `experimentalFlags` / 本地镜像）驱动 `setContextInspectorEnabled`。`STORAGE_KEYS.contextInspector` 保留：它是把服务端化之前的本地选择一次性迁进服务端 config 的迁移源，迁完即清。设置页按上游的 Beta 分组实现：beta 行**只在 Beta master 由环境变量强制时**锁定（`betaMasterLockedByEnv`），master 开启时各行仍可单独切换；关闭某个 beta flag 走上游的 detach 分支（写入 `beta = false` 并把其余已开启的 beta flag 显式写 `true`，master 由 env 强制时拒绝写入），开启 master 前弹出上游的确认框（`settings.lab.enableAllBetaConfirmTitle/Message/Action`）。fork 保留的唯一 Beta 回退是：服务器不返回 `experimental_features` 时行状态回退到 `experimentalBeta` / `experimentalFlags` / 本地镜像——有 feature 列表时与上游一致，因此不在行上加提示。M24 的三例 store 测试改为驱动 `setExperimentalFlag` 并断言桶写入 |

| 上游 `setExperimentalFlag` 的队列 settle 回调写作 `() => undefined` | fork 的 ratchet 把 `packages/app-client/src/stores/config.ts` 的 `unicorn/no-useless-undefined` 冻结为 2（`configWriteQueue` 的两处），新增两处会直接失败，且基线只能下调 | 有意偏离（语义无关）：`experimentalFlagQueue` 的 settle 回调返回 `true` 而不是 `undefined`；队列只按 settle 顺序串行化，返回值从不读取。detach 分支、拒绝条件与乐观更新与上游逐行一致 |
| 上游 `SessionInfoPanel` / `App.vue` 从 `@moonshot-ai/app-core/composables` 子路径导入 `useContextInspector`，并用 `preserveDraft` 把面板的 `/compact` 与输入框草稿解耦；fork 的 app-core 没有 `./composables` 子路径（composables 由包根导出），也没有 `preserveDraft` | 照搬子路径会 TS2307；照搬 `@compact` 而不带 `preserveDraft`，在压缩已在进行时会把字面量 `/compact` 灌回输入框 | 改用 fork 的包根导入 `@moonshot-ai/app-core`（与 `useSidebarTabs` / `useSessionMentions` 一致）；把 `preserveDraft?: boolean` 沿 `ConversationPane` 的 `command` 事件、`App.vue` 的 `handleCommand` 与三个 gate（`passAuthGate` / `passWorkspaceGateForCommand` / `passCommandGates`）补齐，`/compact` 分支在 `preserveDraft` 为真时不再 `loadComposerForEdit`。`ContextSummaryBody.vue` 从 fork 已有的 `composer/compactPhase.ts` 导入 `CompactPhase`，不再像上游那样在组件内重复声明类型与 `resolveCompactPhase` |

| 上游 #5774 让 composer 的 @ 菜单能引用会话（`MentionItem` 增加 `session` 项、`sessionReferences.ts` 改为读 `sessionsStore` 与 `getClientApi`、`useSideChat` 加 `refusedWhileWorktreeHeld` 守卫、`contracts.ts` 引入 `AppEvent`） | 本 fork 这三样都不存在：`MentionItem` 联合类型只有 skill/file/folder/attachment/browser，没有 `session`；`packages/app-client/src/client/` 没有 `api.ts`（fork 用 `client/deps.ts` 的 `getKimiWebApi`）；`refusedWhileWorktreeHeld` 由 #5091（桌面 worktree 会话，101 个文件未搬）引入，`AppEvent` 也不在 fork 的 `contracts.ts` 里 | 记为 blocked：#5774 的前提是 #5091 那一整套桌面 worktree 会话能力，以及 fork 的 mention 菜单支持 session 项。要落地需先搬 #5091 并给 mention 菜单补 session 项与 `sessionsStore` 读路径；单独搬 #5774 会得到一个 `MentionItem` 里没有 `session` 分支、守卫函数不存在的半成品（实测 tsc 报 TS2367/TS2304/TS2339）。适配点已探明：`getClientApi()` → `getKimiWebApi()` 可直接替换 |
| 上游 #5762 加固 managed policy 的执行与跨端状态（`IManagedPolicyService` 的 reload/状态同步、CLI/桌面/KAP 三端的 policy 展示与告警） | 本 fork 完全没有 managed policy：`packages/agent-core-v2/src`、`packages/kap-server/src`、`apps/kimi-code/src` 里都没有 `managedPolicy`/`IManagedPolicyService` 符号，#5748（organization-managed policy and runtime enforcement，136 文件 / 6383 行）整体未搬 | 记为 blocked：#5762 是对 #5748 引入的那套 policy 服务的加固，单独搬只会得到加固一个不存在的服务。要落地需先搬 #5748 |
| 上游 #5891 增加 worktree 生命周期与用量遥测（`worktreeTelemetry` 测试、`worktree-creation`/`worktree-exit`/`worktree-panel`/`worktree-removal` 四个 TUI controller、桌面 `SessionInfoFolder` 的 worktree 事件） | 本 fork 没有桌面 worktree 会话能力：`packages/app-components/src` 与桌面 renderer 里都没有 worktree 代码，#5091（run sessions in their own git worktrees，230 文件 / 23777 行，228 个触及文件里 101 个在本 fork 不存在）整体未搬 | 记为 blocked：#5891 是对 #5091 那套 worktree 能力的遥测，事件、TUI controller 与桌面面板都不存在。要落地需先搬 #5091 |

| 上游 #5387 把 Bash 运行时与许可证打进 Windows 桌面安装包 | fork 已有自己的按需供给层：`packages/agent-core-v2/src/_base/execEnv/shellPayload.ts` + `shellProvision.ts`，CLI 的 `kimi shells status/provision/download`，`environmentProbe.ts` 的报错文案就指向 `kimi shells provision --bash` | 有意偏离：打包脚本、运行时模块、许可证包与新 CI workflow 都不搬；用户侧缺口是桌面端不会自动 provision，也没有离线安装包内置 bash。台账 #5387 记 partial |
| 上游 #5557 把统一图标注册表从 app-client 下移到 app-ui（277 个文件） | fork 的注册表留在 `packages/app-client`（111 个 kimi SVG，含 #5557 新增的 check-check.svg 与 feedback.svg） | 有意偏离：只搬图标，不搬注册表位置；要对齐需先决定 app-ui 的 boundary baseline 与它的测试配置 |
| 上游 #5350 把桌面内置浏览器改造成原生 agent 工具（新增 browser-agent-service / browser-feature / browser-host-contract 等 9 个模块） | fork 保留自己的 browser-mcp 架构（browser-agent-control 等 17 个文件已搬） | 有意偏离：9 个 browser-* 模块不搬，台账 #5350 记 partial |
| 上游 #5721 打开模型菜单时按 host 刷新 provider 目录并做 host 前缀失败去重 | 依赖 #5732 的 client api singleton 拆分，该 PR 在本 fork 记为 not-applicable | 只搬非 host 半边（Composer 打开时刷新、openModelPicker 交给已注册的 quick menu handler）；host 半边不搬 |
| 上游 #5541 收敛 loop llm requester 并统一 provider（258 个文件） | fork 缺 autoReview/sessionReviewService、session/tokenCounting/tokens、wire/message 与一批 provider-catalog 测试，共 20 个文件 | 部分落地：台账 #5541 记 partial，缺的 20 个文件在 evidence 里逐条列出 |
| 上游 #5236 让 loop turn 跑在独立状态机上并新增 `packages/core/src/loop/turn/{contract,create-turn,hook,index}.ts`；#5672 的 envelope stamp 与 #5673 的未应答工具调用裁剪都落在这些 turn 模块上 | fork 的 loop 状态机在 `packages/core/src/loop`（create-loop、loop-actor、state、request、record、guards、hook），没有 `turn/` 子目录；agent loop service 走自己的适配层 | 有意偏离：`loop/turn/*` 与 `live.ts` 不搬，#5672/#5673 因此没有落点；三行都记 partial |
| 上游 #5674 新增 `agent/loop/coreLoopEvent.ts`，在 agent bus 上立即发布 enriched core loop 事件 | fork 没有这个模块，enriched 事件不在 agent bus 上发布 | 部分落地：journal、loopService、turnProjection 等 11 个文件已搬，coreLoopEvent 及其测试不搬 |
| 上游 #5663 让 sidebar 的组织与 onboarding 在多窗口间共享 | fork 未搬（台账 pending） | 它是 #5767（ui_preferences 事件投递）的上游层；#5767 记 blocked，要落地需先搬 #5663 |
| 上游 VS Code 扩展宿主里的用户可见文案与日志都是硬编码英文 | fork 给扩展宿主加了 `apps/vscode/src/i18n`（en/zh + `t()`）：C1 文案走 `t()`，C4 日志改成结构化诊断码（如 `auth.region.refresh.afterLogin`） | 端口带进来的硬编码串会顶破 `scripts/no-hardcoded-prose-baseline.txt`（shrink-only）；搬扩展宿主代码时按这个形状改，webview 侧仍用 `@/i18n` |
| 上游（vitest）用例常用 `vi.useFakeTimers()` + `runAllTimers()` 驱动重试与流链路 | Bun 的 `jest.useFakeTimers()` 驱动不了「真实 fs I/O → `node:timers/promises` 退避 → 文件流 `finished()`」这条链，整文件会挂死 | 翻译规则：这类用例不装 fake timers，直接吃真实退避（`sessionExport.test.ts` 31 pass / 11.5s）；只驱动纯微任务链时用 `#test/helpers/waitFor` 的 `advanceTimersByTimeAsync` |
| 上游包内直接深引 engine 的窄模块 | fork 的 `check:deep-imports` 只放行三类形状（type-only、DI 标识符、根入口已再导出），其余必须在 `packages/agent-core-v2/scripts/deep-import-baseline.txt` 登记并写明理由 | 端口带进来的深引（`_base/utils/proxy`、`app/auth/oauthProtocol`、`app/config/toml` 等）按先例登记；根入口已再导出的（sameDir、IConfigService、ToolResultEvent 等）必须改根导入 |
| 上游测试常把上报的 cwd 与 `process.cwd()` 直接比较 | fork 的 #5662 让本地目录在 Windows 上以正斜杠上报 | 翻译规则：断言上报路径时用 `process.cwd().replaceAll('\\', '/')`，否则 Windows 下红（klient conformance 曾因此红） |
| 上游 #5663 的 `ui_preferences` 全局事件用 `enqueueGlobal('ui_preferences', …)` 广播，上游帧是扁平的 `{type, revision, changed, client_id}` | fork 的 broadcaster 用 `dispatchGlobal` + `isGlobalEvent` 白名单，且全局帧是 envelope `{type, session_id, timestamp, payload}` | 新增全局事件类型必须同时加进 `isGlobalEvent`，否则帧会走会话分支投给空的全局订阅表、客户端一条都收不到；app-core 的 `toAppEvent` 必须用 `envelopePayload(wire)` 读字段，不能照搬上游的扁平读法。探针 `test:tests/scenarios/ui-preferences.test.ts#a change from one client reaches another connected client with its revision`，mapper 由 `packages/app-core/test/mappers.test.ts` 的 envelope 用例钉住 |
| 上游 #5663 的 `UI_PREFERENCE_TYPE_MISMATCH: 40942`、vitest `base.extend` 场景 fixture 与 4 个 tests/e2e 规格 | fork 的 40942 已被 `PROMPT_OPTIMIZER_EMPTY_DRAFT` 占用；`tests/scenarios` 用 `scenarioTest()`（bun:test），`kap` fixture 的 `rest` / `connect` / `home.dataDir` 形状与上游一致；fork 没有 tests/e2e harness | 错误码改为 40952；场景用例翻成 `scenarioTest()` 并按 envelope 读帧（6 用例全绿）；不搬的 7 个 tests/e2e 路径登记在 `tools/review/upstream-drift-allow.txt` |
| 上游 #5767 的路由守卫直接读 asyncapi 每个 message 的 `properties.type`；上游文档把会话帧与 `context` 声明成独立 message，且不声明 `usage` | fork 的 asyncapi 把所有事件包在 `session_event` 的 envelope（`properties.payload.oneOf`）里，并且服务端实际发的是 `usage` agent-feed 帧（`sessionAgentFeed` 按 `USAGE_FRAME_INTERVAL_MS` 去抖发送），上游的 `context` 帧在 fork 里没有任何发送方 | 守卫的 `frameTypes` 额外下钻 `properties.payload`；`usage` 帧按与 `context` 相同的形状转发到 `onAgentUsage`（`WireUsageFrame`、`ws.ts` 分支、`client.ts` 的 `case 'usage'`），所以守卫对所有已发布类型都是严格断言，不再有排除项 |
| 上游 #5832 等 release 提交用 `release-plan.json` 驱动发版 | fork 不发上游版本；2.9.0 元数据由 `cb3aa00` 手工同步，`.github/workflows/release.yml` 没有 release-plan | #5832 记 not-applicable，探针用 `absent:release-plan.json@.github/workflows/release.yml`，不要再用“1.6.0 章节不存在”这类会随元数据同步失效的探针 |
| 上游 #5369 的 Windows 远程终端直接 spawn `ssh` | fork 的 `resolveSshExecutable` 依次查 PATH、`System32\OpenSSH`、Git，SSH 终端用它 | `apps/desktop/tests/main/terminal/manager.test.ts` 26 pass；新增 Windows 终端路径时沿用这个函数，不要回退到裸 `ssh` |
| 上游 #4980 的 `collectAuthoritative` 只在 preparing 时读投影 | fork 在 read model 启用时一律复用 `sharedScanForRead`，且 `sharedScanForRead` 在 reuse window 内复用已 settled 的 scan | 改 `sessionIndexService.ts` / `sessionIndexProjector.ts` 后 `sessionIndex.test.ts` 70 pass；不要再写“fallback 必读权威文件”的断言 |
| 上游 #5870 的 app-components 测试用 `test/helpers/dom.ts` + vitest/jsdom | fork 的 `kimi.vitestSuites` 控制 vitest leg；组件从 `@moonshot-ai/app-components` 包根导入 `formatDuration` 会把 markstream/katex 拉进测试 | 新组件测试加入 `kimi.vitestSuites`；`ThinkingBlock.vue` 从 `@moonshot-ai/app-core/lib` 导入，避免自包 barrel |
| 上游 #4876 的反馈预览显示 session 文件列表并把 request_id 写进 feedback info | fork 的 `FeedbackSessionPreview` 没有 requestId；TUI 用 `PreviewChoicePickerComponent` + en/zh 文案 | 预览 UI 已接；request_id 仍 blocked，文案里不得声称包含 request ID |
| 上游 #4995 文档说 Stop 在回合结束前触发 | fork 的 Stop 在回合完成后触发，并带 `response_text`、`transcript_path`、`stop_hook_active` | `docs/en|zh/customization/hooks.md` 的 Stop 行按 fork 语义写 |

## 每条的落地顺序

1. `git show <sha>` 读上游改动
2. **在动笔前，把这条提交触及的每个源文件的上游完整 post-image 读一遍**（`git show <sha>:<path>`），并与本地同路径文件逐行对比；新增的测试文件同样整份读。只看 diff hunk 不够：hunk 之外的本地文件可能早已与上游 pre-image 分叉，diff 不会显示这部分差异，照 hunk 改会漏搬或搬错。写完后必须能逐条说明"本地与上游 post-image 的差异只剩哪些 fork 自有块"
3. 在本表找到对应形态
4. 读本地同类实现，判断是"原样搬""需翻译"还是"已经等价"
5. 改代码，同时补测试（测试用 `bun:test`）
6. 跑 `design.md` 的 Gate
7. `bun scripts/upstream-ledger.mjs --probe <sha> <probe>` 记探针，再 `--verify` 推进判定
8. 提交并推送；本表若有新形态，先补行
