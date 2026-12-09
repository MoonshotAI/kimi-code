# 仓库卓越化程序（祈愿五条）— Requirements

## 0. 背景与已确认口径

用户以「祈愿式编程」提出五条诉求：

1. 把这个仓库的性能提升 100 倍。
2. 删掉一半代码，同时保留所有功能。
3. 找出所有潜在的边界条件和逻辑漏洞。
4. 假设有无限 token，重新审视整个技术方案。
5. 以顶级工程师的标准，把这个项目重新打磨一遍。

这些字面目标不可直接作为验收合同：没有基线就无法定义「100 倍」，删除一半代码与「保留所有功能」在通用仓库中互斥，「所有漏洞」不可穷举。用户已确认以下口径：

- **目标口径：意图化 + 实测下限。** 100×、50%、「所有」不作为字面通过标准；所有结论必须由可复现的测量或逐面清单支撑，最终报告同时给出实测值与差距。
- **交付形态：审计 + 有界修复。** 每项工作流同时产出证据与代码改动；不做核心架构重写。
- **范围：全仓卫生 + 核心深审。** 死代码、依赖、门禁、文档一致性覆盖全部 workspace；性能与边界审计聚焦承载运行时行为的核心包。

本 spec 把五条诉求转成五个有证据的工作流（R1–R5）和一套共同基线/纪律（R0）。

**确认来源。** 2026-12-08，spec 作者在会话中通过 AskUserQuestion 得到三项明确选择：（1）「意图化 + 实测下限」；（2）「审计 + 有界修复」；（3）「全仓卫生 + 核心深审」。问题与答案的原样记录见 `specs/miles-morales-animal-man-dove/decisions.md`。本文档按这三项口径成文；用户批准本 spec 即批准这三项口径。

## 1. 目标与受众

**Goal.** 在不改变产品语义和公共契约的前提下，交付一套可复现的工程证据链：性能基线、经测量的优化、可证明安全的代码缩减、指定风险面的边界审计与修复、架构评审、以及全仓门禁打磨；最终报告对五条诉求逐条给出「做到了什么、没做到什么、为什么」。

**Audience.** 仓库维护者（批准与验收本 spec 的人）、spec-goal 运行中的独立 verifier（逐条复核命令与证据）、以及后续接手仓库的工程师。

## 2. 需求

## R0 执行框架

### R0.1 意图化口径

任何「100×」「删一半」「所有漏洞」类表述都必须转写为可测量的口径；最终报告必须同时给出实测值、测量方法和与字面目标的差距。不得用未经验证的措辞暗示字面目标已经达成。

### R0.2 证据优先

每一项性能、缩减、修复、重构结论都必须有对应的证据文件（命令输出、JSON、profile、测试引用、`file:line`）。没有证据的结论视为未完成。

### R0.3 范围

死代码、未用依赖、lint/类型/测试门禁、文档一致性与构建健康覆盖全部 workspace；性能与边界深审聚焦 `packages/agent-core-v2`、`packages/core`、`packages/kosong`、`packages/minidb`、`packages/oauth`、`packages/kap-server`、`packages/app-core`、`packages/app-client`、`apps/kimi-code`。`apps/desktop`、`apps/vscode`、`apps/vis`、`docs` 只做全仓卫生层面的检查，不做同等深度审计。

### R0.4 工作区保护

当前工作区存在大量未提交修改，这些是用户状态。本 spec 禁止 `git reset`、`git checkout --`、`git restore`、`git stash`、`git clean`、rebase 等会丢失或覆盖这些修改的操作；禁止 `git commit` / `git push`（用户未要求）。所有改动叠加在现有工作区之上。

### R0.5 变更纪律

所有改动遵守根目录 `AGENTS.md`、`CONVENTIONS.md`、`DEVELOP.md` 及所属目录的 `AGENTS.md`。bug 修复必须带回归测试；性能优化与重构不得改变可观察行为；不得删除或弱化测试来换取指标。

### R0.6 可复现性

每个测量必须记录命令、工作负载、机器、Bun 版本、重复次数与统计量（中位数/p95）；证据写入 `specs/miles-morales-animal-man-dove/evidence/`（该目录在实现阶段可写；`requirements.md`、`design.md`、`tasks.md` 冻结）。

## R1 性能

### R1.1 基准套件

必须覆盖以下命名工作负载，且每个负载可独立运行、输出机器可读结果：

- **W1a** CLI 冷启动 `--version`（快速路径，回归守卫）。
- **W1b** CLI 冷启动非交互命令（基线时记录实际可用的命令，例如 `doctor config`；必须加载 SDK/配置链），作为启动优化目标。
- **W2** context projector（`packages/agent-core-v2/test/agent/contextProjector/contextProjector.bench.ts`，脚本可直接运行）。Gate 指标：标签同时匹配 `tool-exchange heavy history` 与 `current (single-pass)` 的 ms/op（当前标签为 6000 messages）；其余 current 标签作回退守卫；legacy comparator 只记录、不设门禁。
- **W3** global search：新增独立脚本 `packages/kap-server/test/search/search.bench.ts`（与现有 `searchService.bench.ts` 共享 corpus/服务 helper）。Gate 指标：`search.terms.400`（400 会话上的默认词搜索中位数）；同时记录 `search.literal.400`、`search.page1.400`、`search.page10.400` 与 event-loop delay。
- **W4** session list：新增独立脚本 `packages/agent-core-v2/test/app/sessionIndex/sessionIndexList.bench.ts`，用真实 `ISessionIndex.listRecent` 在 2,000 个合成会话上测 p50/p95。Gate 指标：`session.list.p50`。
- **W5** TUI 稳态帧（`apps/kimi-code/test/tui/tui-frame.bench.ts`）与 render-memo（`render-memo.bench.ts`）。Gate 指标：tui-frame 的稳态帧 label（匹配 `one spinner line change per frame`）与 render-memo 的 `cached (warm)` labels 逐 label 回退守卫；render-memo 的 `uncached`（cache disabled）只记录、不设门禁。
- **W6** session replay/load：新增独立脚本 `packages/agent-core-v2/test/agent/replayBuilder/replay.bench.ts`，用真实 replay fold（`packages/agent-core-v2/src/agent/replayBuilder/fold.ts`）加载 ≥10 MB、≥50,000 事件的合成 wire 记录流。Gate 指标：`session.replay.p50`。

### R1.2 测量协议

每个负载至少 3 轮、每轮使用现有 bench 的迭代次数或 ≥20 次进程采样；取各轮中位数的中位数（需要 p50/p95 的负载在 bench 内输出）。W1a/W1b 计时前必须用当前源码构建：`cd apps/kimi-code && bun run build`，并记录 `dist/main.mjs` 的路径、构建时间与 hash；after 必须使用修改后的构建产物。W1a/W1b 的 `startup.mjs` 必须支持 `--repetitions 3 --runs 20 --artifact <path> --json <path>`，输出每轮 samples/median/p95、跨轮 `medianOfMediansMs`、总体 p95/min/max、environment 与 artifactPath/hash；基线、每次优化、最终验收各写一份 JSON，并由 scoreboard 与 bench JSON 合并。每次优化前必须立即重跑该负载作为 before（写入 `specs/miles-morales-animal-man-dove/evidence/perf/before-<task>.json`）；同一次优化的 before/after 必须在同一天、同机、同命令完成。最终验收相对 T0.5 基线，必须在 Phase 5 用 `specs/miles-morales-animal-man-dove/evidence/final/bench-final.json` 重跑；用未改动的 W1a 作为环境漂移对照，漂移 >5% 时必须记录并在同条件下重跑后再判定。环境差异必须记录。基准代码不得进入常规定时测试路径，但其运行命令必须写入 `DEVELOP.md` 的 Build & Test Commands（comment-free 包不得加脚本注释，如 `packages/agent-core-v2`、`packages/kap-server`）。

### R1.3 性能下限

- W1b 中位数相对即时 before 提升 **≥15%**，**或** 由用户在 `decisions.md` 明确批准的 profile-backed ceiling（当前证据：doctor 的 v2 校验在 `apps/kimi-code/src/cli/v2/validate-config.ts:22` 导入 engine 根以注册全部 config section，`src-BgI` 11.1MB + `entry-shared` 1.7MB，约 58%）；W1a 不得回退 **>5%**。
- 四个主 gate 指标——W2 的 `tool-exchange heavy ... current`、W3 的 `search.terms.400`、W4 的 `session.list.p50`、W6 的 `session.replay.p50`——中至少 **两个** 达到 **≥1.5×** 中位数提升；按 T1.3/T1.4 使用 profile-backed ceiling 的 gate **不计入**这两个。若不足两个，本 spec 仅可在用户在 `decisions.md` 明确批准 deviation 时继续（当前：W4 9.87×，W2/W3/W6 记 ceiling），否则 T1.6/T5.2 不通过并标记 R1.3 未达成。
- 所有命名负载的**生产路径** label/metric 回退 **≤5%**；任何 >5% 的 delta 必须用同一机器/命令的 3 次重测（median-of-medians）证明是噪声，否则视为回归。
- W5 的生产 label（tui-frame 稳态帧、render-memo cached）逐 label 不得回退 **>5%**；W3 的次要指标同样适用。
- 若四个主 gate 均被 profile 证明处于不可约下界、且不足两个达到 1.5×、且没有用户在 `decisions.md` 的明确 deviation，spec 不得通过：T1.6/T5.2 记录未达成，T5.4 仍须写出终报并明确标记 R1.3 未达成。

### R1.4 真实路径

优化必须作用于生产调用路径；禁止在 benchmark 中走与生产不同的特化分支，禁止以改变语义、跳过校验、降低错误处理为代价。优化后现有测试不得新增失败；pre-existing failures 按 R5.1 处理。

### R1.5 上界说明

必须给出「为什么 100× 不可达」的工程分析：固定成本（进程启动、模块加载、I/O、模型/网络延迟）、Amdahl 上界、当前 profile 的占比。profile 必须区分生产路径与 benchmark-only comparator；上界结论不得由 legacy/comparator 代码主导。报告必须说明剩余结构性空间在哪里，以及若要把某个维度再提升一个数量级需要什么样的架构变更（但不实施）。

## R2 代码缩减

### R2.1 代码分母

使用确定性脚本统计 `.ts/.tsx/.vue`：枚举 tracked 文件（`git ls-files`）与未跟踪但未被 ignore 的文件（`git ls-files --others --exclude-standard`）的并集；根 `package.json` workspace 列表中的每个目录下的 `src/**`，显式包含嵌套 workspace `apps/vis/server/src/**` 与 `apps/vis/web/src/**`；排除测试文件、`*.bench.*`、`*.d.ts`（声明文件单独统计并在报告注明）与生成物。baseline 与 after 使用同一枚举规则；Phase 1/4 新增的未跟踪源文件计入 after，避免把「新增文件」误算成删除。脚本必须可重复（同样输入两次输出相同 JSON/sha256）。测试文件不计入分母，但属于功能保留证明的一部分。基线时记录总数（当前可靠计数：4,212 files / 803,479 lines）。删除后重测时，`git ls-files` 仍会列出已从工作区删除但未 stage 的路径：脚本必须把这些路径记录到 `missing` 并跳过，after 总量按当前工作区实际存在的文件计算；删除百分比的分母固定为 T0.2 的基线总数，不得用缩小后的树做分母。

### R2.2 死代码分析器

提供一个保守的、基于现有 TypeScript 依赖（不新增运行时或构建依赖）的分析器，识别：未被引用的文件、未被引用的导出符号、仅在测试中引用的导出、以及 package.json 中声明但以下任何位置都未使用的依赖：`src`、`test`、`*.config.*`、`tsconfig*.json` 的 `types`/`paths`、`package.json` 的 `scripts`/`bin`、`bunfig.toml`、`.github/workflows`、根 `scripts`。分析器必须扫描 tracked 文件与未跟踪但未被 ignore 的文件（`git ls-files --others --exclude-standard`），但必须排除 `specs/**`（含证据树）、`node_modules/**`、`dist/**`、`.git/**` 以及分析器自身的输出文件，避免生成物把候选重新标记为已引用；排除规则必须有 fixture 测试。分析器必须保护：`package.json` `exports` 暴露的公共 API（含 wildcard 模式，如 `"./*": "./src/*.ts"`，所有匹配文件一律视为公共入口）、被字符串/动态 import/registry 引用的符号、`export *` 再导出链、以及只被用户未提交/未跟踪文件引用的符号（后者归 Tier B，不自动删除）。`.vue` 文件做文件级引用分析（import/动态 import/字符串/package exports），不做 SFC 内部符号级分析，并在报告中注明这一边界。分析器自身必须有单元测试。

### R2.3 删除协议

候选分三级：

- **Tier A**：分析器证明无源码/测试/配置/动态字符串引用，不在公共导出面，且工作区内容与 HEAD 相同（`git hash-object <path>` == `git rev-parse HEAD:<path>`）；T0.1 之后出现的新用户修改也会因 hash 不等而转 Tier B。
- **Tier B**：仅测试引用、动态注册表可能引用、条件分支/feature flag 关闭路径——需人工确认后才可删。
- **Tier C**：公共包导出、文档承诺的 API、被插件/配置按名字引用的符号——禁止删除。

每个删除项必须在台账中记录证据（分析器条目、`rg` 结果、导出门检查）。删除按包分批执行，每批完成后运行该包 typecheck、该包测试、以及受影响包的构建/测试。

### R2.4 功能保留证明

删除完成后必须证明功能未变：`bun run build` 通过；`bun run test` 与基线相比无新增失败；CLI smoke（`--version`、`--help`、一个非交互命令）通过；包导出面由 `scripts/audit/export-surface.mjs` 在删除前后枚举每个 `exports`/`bin` 入口的导出符号并比较，禁止删除符号（`apiSurface.snapshot.test.ts` 只覆盖 KAP 路由表，作为附加检查而非包导出证明）。

### R2.5 诚实结果

发布实测删除行数与占分母的百分比；若未达到 50%，必须在报告中说明原因（承载逻辑密度、测试/类型/协议契约不可删、风险收益比）。列出被保留的 Tier B 候选与保留理由。不得把测试文件计入删除量。

## R3 边界条件与逻辑漏洞

### R3.1 审计面

本 spec 优先完整审计 S1 与 S4，并额外完成一个面；其余面列为 coverage plan/backlog（`coverage.md` 记录计划与未覆盖维度），不要求在本 spec 内完成完整 D1–D9 矩阵。九个面的定义如下，每个面绑定真实文件：

- **S1** 远程执行 NDJSON 分帧/编解码：`packages/agent-core-v2/src/remote/protocol/{codec,channel,messages}.ts`、`src/remote/server/{stdioHost,processManager}.ts`、`src/remote/client/connection.ts`。
- **S2** 会话索引与持久化：`src/app/sessionIndex/{sessionIndexService,sessionIndexProjector,sessionIndexMirrorService,sessionIndexDirtyJournal}.ts`。
- **S3** 配置/TOML 与组织托管策略：`packages/agent-core-v2/src/app/config/{toml,configService,deprecations}.ts`、`packages/agent-core-v2/src/app/managedPolicy/managedPolicyService.ts`。
- **S4** LLM 流解析与错误分类：`packages/core/src/llm/stream.ts`、`packages/core/src/llm/protocol/**`、`packages/kosong/src/errors.ts`。
- **S5** KAP REST/WebSocket 路由：`packages/kap-server/src/routes/**`、`packages/kap-server/src/transport/ws/v1/sessionEventBroadcaster.ts`、`packages/app-core/src/api/daemon/{ws,wire,eventReducer,mappers}.ts`。
- **S6** 并发与锁：`packages/minidb/src/{wal,compaction,lockfile,lifecycle}.ts`、session index mirror 的并发路径。
- **S7** 认证/令牌刷新/重试：`packages/oauth/src/**`、`packages/agent-core-v2/src/app/auth/feedback/upload.ts`、`packages/agent-core-v2/src/human/llm/errors.ts`。
- **S8** TUI 输入与流式状态：`apps/kimi-code/src/tui/controllers/{streaming-ui,session-event-handler}.ts`、`apps/kimi-code/src/tui/components/messages/tool-renderers/registry.ts`。
- **S9** 客户端会话状态：`packages/app-client/src/client/{sessionSelection,sessionActions,useKimiWebClient,usePromptPipeline}.ts` 及相关 store；重点探测会话切换竞态、过期响应、重连后的状态覆盖、不可用模型、队列/发送失败。

### R3.2 检查表

每个面按统一维度审计：D1 空/未定义、D2 边界值/超大输入、D3 重复/乱序/半帧/截断、D4 取消/中断、D5 重试/幂等、D6 并发/锁/竞态、D7 错误映射与错误信息、D8 资源上限（内存/句柄/队列）、D9 权限/信任边界。每个维度必须有测试引用或明确的「不适用 + 理由」。

### R3.3 回归纪律

每个确认的缺陷：先写最小失败测试（在修复前记录失败输出），再修复，再证明通过。禁止只修代码不补测试；禁止把失败测试改成跳过或放宽断言。

### R3.4 发现台账

统一格式：id、面（S1–S9）、严重度（critical/high/medium/low）、描述、证据（`file:line`）、回归测试路径、状态（fixed/mitigated/accepted-risk/false-positive/deferred）、残余未知。每条 fixed 必须能定位到测试。

### R3.5 覆盖声明

不宣称「所有漏洞已找到」。报告必须写明：审计了哪些面、每个面覆盖了哪些维度、哪些维度未覆盖或只做了静态检查、残余未知与建议的后续探测。所有 high/critical 发现必须已修复或有明确的接受理由。

## R4 架构评审

### R4.1 评审报告

产出一份证据化报告，至少包含 5 条结构性问题，每条给出：`file:line` 证据、影响、最小可行改动（MVC）、风险、是否在本次实施。覆盖：包依赖图与循环/越界依赖、DI × Scope 分层与状态所有权、事件总线与跨进程协议边界、持久化/索引一致性、性能关键路径的结构性瓶颈。

### R4.2 重构闸门

最多实施 3 个低风险结构性改进。准入条件：不改变公共 API 与可观察行为；有测试或门禁证明；改动范围可在一个批次内完成。高风险重写（换框架、换存储引擎、拆包重组）一律 deferred。

### R4.3 否决方案

报告必须记录至少三种被否决的大方案（如全量重写、替换运行时、替换数据层），说明否决理由与在什么条件下值得重新考虑。

### R4.4 耦合分析工具

包图/依赖分析优先复用现有脚本（`check:deep-imports`、`check:boundaries`、sherif、tsconfig references）；如需新分析，必须基于现有依赖实现并附测试（例如 `scripts/test/package-graph.test.ts` 用 fixture 包图覆盖 workspace 枚举、边解析与环检测）。

## R5 打磨与最终验收

### R5.1 门禁全绿（基线校正）

最终树必须通过：`bun run typecheck`、`bun run check:lint`、`bun run sherif`、`bun run build`、`bun run scan:residue`、`bun install --frozen-lockfile`。`bun run test` 与 R0.6 记录的基线相比不得有新增失败；已知的 pre-existing failures 必须在最终报告中列名。

### R5.2 Lint ratchet

`scripts/checks/baselines/oxlint-ratchet.json` 的 findings 不得上升；能安全修复的 findings 可以下降，但必须按仓库规则更新基线并保持 `check:lint` 通过。

### R5.3 依赖健康

被改动包不得留下未使用依赖；`bun.lock` 与 `package.json` 一致；不新增 runtime/dev 依赖（自定义工具使用现有 TypeScript/oxc）。

### R5.4 文档一致性

只在行为或事实变化时更新 `DEVELOP.md`、`CONVENTIONS.md`、`AGENTS.md` 或包级指南；不得新增无主文档；文档与代码不一致时以代码为准并修正文档。

### R5.5 五条诉求终报

最终报告逐条回答：做了什么、实测结果、与字面目标的差距、证据路径、未完成项与原因。报告必须能让一个没有参与执行的工程师只读报告与证据就复核结论。

## 3. 明确不做（Out of scope）

- 核心架构重写、框架替换、存储引擎替换、包结构重组。
- 为了达到「删一半」而删除测试、公共 API、文档承诺的行为或平台兼容层。
- 宣称「所有漏洞」或对未审计代码给出安全性结论。
- 用不同机器、不同工作负载或仅为 benchmark 存在的分支来支撑性能结论。
- `git commit` / `git push` / 分支操作。
- 修复与本次工作无关的 pre-existing failures（记录即可；除非它阻塞门禁或属于审计面）。
- 对 `apps/desktop`、`apps/vscode`、`apps/vis`、`docs` 做与核心包同等深度的边界审计。
- 新增运行时依赖；新增 devDependency 亦不允许（分析工具基于现有 TypeScript）。

## 4. 约束与已知风险

- **脏工作区**：大量未提交修改可能与本 spec 的改动重叠；实现必须以 `git status`/`git diff` 基线为准，逐文件确认，不得覆盖用户修改。
- **基准噪声**：Windows 主机、后台进程、Bun JIT 与 GC 会带来波动；用多轮中位数与同机对比缓解，但不能完全消除。回归判定要区分噪声与真实回退。
- **死代码误报**：动态 import、字符串注册表、插件按键名加载、公共导出都可能被误判为死代码；保守分析 + 人工确认 + 分层删除是强制要求。
- **漏洞不可穷举**：R3 的覆盖以命名面与检查表为边界，不是全仓证明；报告必须保留残余未知。
- **完整测试昂贵**：全量 `bun run test` 耗时很长且同一时间只允许一个测试套件；基线、删除后、最终验证各跑一次，中途按包运行。
- **pre-existing failures**：基线可能已有失败（尤其 Windows 平台用例）；最终以「不新增」为合同，不承诺全绿。

## 5. 验收总则

- 每个任务在 `tasks.md` 中带 `Covers:` 与 `Acceptance:`（`Verify:` / `Pass:` / `Evidence:` / `Report:`）。
- verifier 不信任实现者的声明，按任务逐条重跑命令或检查证据文件与代码。
- 任何「报告类」交付物必须包含可核对的结构（条目、`file:line`、测试路径、命令），不接受只有结论没有证据的文档。
