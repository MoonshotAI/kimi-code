# 仓库卓越化程序（祈愿五条）— Design

本设计把 `requirements.md` 的 R0–R5 落成可执行的阶段、工具与验证协议。所有路径以仓库根为基准；证据目录为 `specs/miles-morales-animal-man-dove/evidence/`。

## 1. 总体结构

```
Phase 0  基线            → 脏工作区清单、LOC 分母、门禁基线、bench 基线、环境记录
Phase 1  性能            → profile、热点优化、scoreboard、100× 上界分析
Phase 2  代码缩减        → 死代码分析器、候选台账、分批删除、功能保留证明
Phase 3  边界与漏洞      → 9 个审计面 × 9 个维度、失败先行的回归测试、findings 台账
Phase 4  架构评审        → 包图/耦合分析、评审报告、≤3 个低风险重构
Phase 5  打磨与终验      → 门禁、ratchet、依赖、文档、五条诉求终报
```

执行顺序固定：Phase 0 必须完成并产出基线，后续阶段不得在基线缺失时宣称改进。Phase 2–4 可交错，但 Phase 5 必须在所有代码改动结束后运行。每个 phase 的证据在进入下一 phase 前写入证据目录；`progress.md` 记录批次与命令。

「无限 token」的授权范围是穷举式分析、更多轮基准采样与更深的审计，而不是无边界的范围扩张：R0.3 的核心包边界仍然生效，新增审计面记入残余未知而不是无限追加任务。

## 2. Phase 0 — 基线与护栏

### 2.1 脏工作区清单

- 写入 `specs/miles-morales-animal-man-dove/evidence/baseline/git-status.txt`：`git status --porcelain=v1` 的完整输出（不截断）。
- 写入 `specs/miles-morales-animal-man-dove/evidence/baseline/git-diff-stat.txt`：`git diff --stat` 与 `git diff --cached --stat`。
- 写入 `specs/miles-morales-animal-man-dove/evidence/baseline/worktree-note.md`：列出与本次工作可能重叠的文件（例如 `apps/kimi-code/src/tui/**`、`apps/desktop/src/main/terminal/manager.ts`），并声明「叠加、不覆盖」。
- 用户状态只记录路径、sha256、size、mtime 与 git status；**不复制文件内容**，避免把可能的 secrets、凭据或大文件写进证据树。
- 禁止任何会改变这些修改的 git 操作；每批改动后用 `git status --porcelain=v1` 对比，新增/删除的文件必须能对应到本 spec 的台账。

### 2.2 LOC 分母

新增 `scripts/audit/loc.mjs`：

- 输入：`git ls-files -z` 的 tracked 文件与 `git ls-files --others --exclude-standard -z` 的未跟踪未忽略文件的并集；根 `package.json` 的 workspace 目录（含嵌套的 `apps/vis/server`、`apps/vis/web`）下的 `src/**`；筛选 `.ts`、`.tsx`、`.vue`。当前 tracked-only 可靠计数为 4,212 files / 803,479 lines；未跟踪未忽略的源文件由同一过滤器加入。baseline 与 after 使用同一规则，Phase 1/4 新增的未跟踪文件计入 after，避免高估删除量。
- 排除：`*.test.*`、`*.spec.*`、`__tests__/**`、`*.bench.*`、`*.d.ts`（声明文件不计入实现行数，单独统计并在报告中注明）、`dist/**`、`generated/**`。
- 逐文件按 `\n` 计数行数（最后一行无换行也计入）；输出按路径排序的 JSON，无时间戳，保证两次运行字节一致：
  ```json
  {"schemaVersion":1,"scope":"workspaces/*/src","workspaces":[{"path":"packages/core","files":0,"lines":0},{"path":"apps/vis/server","files":0,"lines":0}],"declarations":{"files":0,"lines":0},"missing":[],"totalFiles":0,"totalLines":0}
  ```
  删除后重测时，`git ls-files` 仍列出已从工作区删除但未 stage 的路径；脚本必须把这些路径写入 `missing` 并跳过，`totalFiles`/`totalLines` 只统计当前存在的文件。删除百分比的分母固定为 T0.2 的基线总数。
  脚本必须断言 `sum(workspaces[].files) == totalFiles`、`sum(workspaces[].lines) == totalLines`，并把 `apps/vis/server`、`apps/vis/web` 作为独立 workspace 列出；无 `src/` 的 workspace 以零值列出或注明跳过原因；声明文件单独计入 `declarations`，不进入分母。
- 纯函数（筛选/计数）放在 `scripts/audit/lib/loc.mjs`，测试放 `scripts/test/loc-audit.test.ts`（由 `bun run test:scripts` 自动收集），覆盖：扩展名筛选、测试文件排除、无尾换行、CRLF、空文件、嵌套目录。
- 运行入口：`bun scripts/audit/loc.mjs --json specs/miles-morales-animal-man-dove/evidence/baseline/loc.json`。

**为什么不用 `wc -l` 管道**：跨平台一致性与可测试性；`xargs` 会按参数上限分批调用 `wc`，`tail -1` 只拿到最后一批的 total，本次盘点因此先后出现过 16,213、30,108、103,548 三个错误总数。流式计数器在不含嵌套 vis workspace 时得到 4,130 files / 789,772 lines；纳入根 workspace 列表（含 `apps/vis/server`、`apps/vis/web`）后为 4,212 files / 803,479 lines，这是本 spec 的分母。分母必须由确定性脚本固定。

### 2.3 门禁基线

按顺序运行并记录到 `specs/miles-morales-animal-man-dove/evidence/baseline/gates.json`（每条：命令、退出码、耗时、通过/失败计数、stdout/stderr 摘要）：

1. `bun run typecheck`
2. `bun run check:lint`
3. `bun run sherif`
4. `bun run scan:residue`
5. `bun run build`
6. `bun run test`（完整套件；记录 pass/fail/skip 与失败文件清单）
7. `bun install --frozen-lockfile`

`preExistingFailures` 单独列名（文件 + 用例 + 错误摘要），作为 Phase 5 的比较基线。若某条命令本身失败于环境（例如 Windows 平台用例），记录为 pre-existing，不在本 spec 内修复。基线命令均不带 `--update`；`ratchet.mjs` 只在显式 `--update` 时写 baseline。若某条基线命令本身改写了 tracked 文件（构建产物等），把该变化记录为 `baseline mutation` 并在 T0.1 的对比中排除；不得回退用户修改。

### 2.4 基准工具

新增 `scripts/perf/run-benches.mjs`：

- 清单 `scripts/perf/bench-manifest.json`，每项：`id`、`cwd`、`command`、`parser`（`bench-stdout` / `json-line`）、`repetitions`（默认 3）、`gate`（gate 指标的选择器：文本 label 用正则/子串，JSON 用 metric key）、`production`/`comparator` 选择器（把 label/metric 标记为生产路径或 benchmark-only comparator；T1.6/T5.2 只对 production 设回退门禁）。`--only` 接受逗号分隔的 id 列表（如 `W4,W6`）。
- 串行执行（避免 CPU 争用）；每条 command 的 stdout 按 `^(?<label>.+?)\s+(?<value>[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s+ms/op$` 解析（支持 `1.23e-4` 等科学计数法）；文本解析产出 `results[].msPerOp`，聚合后写入 `gates[].medianMs`；`json-line` 解析 `KIMI_BENCH_JSON:{"workload":...,"metrics":{"name":{"medianMs":...}}}` 前缀行。
- 聚合：每个 label/metric 取各 repetition 的中位数，再取跨 repetition 中位数；需要 p50/p95 的 metric 原样保留（W4/W6 在 bench 内输出）。输出：
  ```json
  {"schemaVersion":1,"environment":{"platform":"win32","bun":"1.4.4","cpu":"...","cpus":24},"workloads":[{"id":"W3","gate":"search.terms.400","runs":[{"repetition":1,"metrics":{"search.terms.400":{"medianMs":1.2,"p50Ms":1.2,"p95Ms":1.5}}}],"gates":{"search.terms.400":{"medianMs":1.2,"p50Ms":1.2,"p95Ms":1.5}}}]}
  ```
- 失败即非零退出；不吞错误。纯解析函数放 `scripts/perf/lib/bench-output.mjs`，用 `bun:test` 覆盖：正常行、带空格 label、科学计数法、无匹配、JSON 行、重复 label。

新增 `scripts/perf/startup.mjs`：

- 参数：`--command "<shell command>"`、`--repetitions 3`、`--runs 20`、`--warmup 1`、`--artifact <path>`（可选；给出时记录 sha256）、`--json <path>`。
- 用 `Bun.spawnSync` 或 `child_process.spawnSync` 串行启动；每轮 `runs` 次采样，记录 wall time 与 exitCode/stderr；`validRuns` 只统计 exitCode 0 的采样；先取每轮中位数，再取跨轮中位数（`medianOfMediansMs`），并记录总体 p95/min/max。命令必须在基线环境稳定退出 0；若 `doctor config` 因环境配置返回 1，改用另一个退出 0 的非交互命令并在 baseline 记录。`--json` 写出：
  ```json
  {"schemaVersion":1,"command":"...","repetitions":3,"runsPerRepetition":20,"warmup":1,"repetitionRuns":[{"samplesMs":[],"exitCodes":[],"medianMs":0,"p95Ms":0}],"medianOfMediansMs":0,"p95Ms":0,"minMs":0,"maxMs":0,"validRuns":60,"stderrSamples":[],"environment":{"platform":"win32","bun":"1.4.4","cpu":"...","cpus":24},"artifactPath":"apps/kimi-code/dist/main.mjs","artifactHash":"..."}
  ```
  smoke 运行可以不传 `--artifact`，此时 `artifactPath`/`artifactHash` 为 null；W1a/W1b 的正式采样必须传 `--artifact apps/kimi-code/dist/main.mjs`。
- 命令必须与基线完全一致；基线时写入 `specs/miles-morales-animal-man-dove/evidence/baseline/startup-command.txt` 与 `startup-before-w1a.json`/`startup-before-w1b.json`。
- W1a/W1b 不进入 bench runner 的 manifest；scoreboard 合并 startup JSON 与 bench JSON。

基准工作负载定义（W1–W6）：

| id | 命令/入口 | 说明 |
|---|---|---|
| W1a | 先 `cd apps/kimi-code && bun run build`；`scripts/perf/startup.mjs --command "bun <repo>/apps/kimi-code/dist/main.mjs --version"` | 快速路径，回归守卫；记录 `dist/main.mjs` 的 hash 与构建时间 |
| W1b | 同上构建；`scripts/perf/startup.mjs --command "bun <repo>/apps/kimi-code/dist/main.mjs doctor config"` | 非交互、加载 SDK/配置链；基线时确认命令可用并记录 |
| W2 | `cd packages/agent-core-v2 && bun run test:bench` | context projector；gate = `tool-exchange heavy history ... > current (single-pass)` |
| W3 | `bun packages/kap-server/test/search/search.bench.ts`（仓库根 cwd；新增独立脚本） | global search；gate = `search.terms.400` |
| W4 | `bun packages/agent-core-v2/test/app/sessionIndex/sessionIndexList.bench.ts`（T0.4b 创建） | 2,000 会话上的真实 `listRecent`；gate = p50 |
| W5 | `cd apps/kimi-code && bun run test:bench` | TUI frame + render-memo；production label（稳态帧 `one spinner line change per frame`、render-memo `cached (warm)`）逐 label 守卫，`uncached` 记录不设门禁 |
| W6 | `bun packages/agent-core-v2/test/agent/replayBuilder/replay.bench.ts`（T0.4b 创建，调用 `src/agent/replayBuilder/fold.ts`） | ≥10 MB / ≥50,000 事件 replay；gate = p50 |

W3 的现有 `searchService.bench.ts` 是 `bun:test` 文件，只打印 `[baseline]` JSON，既不能被 `bun --cpu-prof <file>` 直接 profile，也不能被 runner 解析。T0.4b 把 corpus/服务/计时 helper 抽到 `packages/kap-server/test/search/benchSupport.ts`，新增独立脚本 `search.bench.ts`；现有测试保留并继续跑。W4/W6 同样由 T0.4b 在 Phase 0 创建，保证 T0.5 基线与 T1.1 profile 有可执行入口。

W4/W6 的新增 bench 在 setup 阶段构造真实文件（临时目录），计时阶段重复调用真实服务；setup 不计时。bench 文件通过 `KIMI_BENCH_JSON:` 输出结构化结果，runner 按 `json-line` 解析。

### 2.5 Profile

使用 Bun 1.4.4 自带 profiler（已确认 `--cpu-prof`、`--cpu-prof-md` 可用）：

```
bun --cpu-prof --cpu-prof-md --cpu-prof-dir=specs/miles-morales-animal-man-dove/evidence/perf/profiles \
  <bench-file-or-entry> <args>
```

对 W1b、W2、W3、W4、W6 各跑一次。脚本型 bench（W2、W3、W4、W6）直接以脚本方式运行：`bun --cpu-prof --cpu-prof-md --cpu-prof-dir=specs/miles-morales-animal-man-dove/evidence/perf/profiles <bench-file>`（已用 W2 验证会同时产出 `.cpuprofile` 与 `.md`）。W2 必须只 profile 生产 gate 路径：bench 增加 `KIMI_BENCH_ONLY=current` 门控（默认运行仍覆盖 legacy+current），profile 命令带该环境变量，避免 `projectLegacy` 这类 benchmark-only comparator 占据 top self-time。W1b 用源码入口：`bun --import ./build/register-raw-text-loader.mjs --cpu-prof --cpu-prof-md --cpu-prof-dir=specs/miles-morales-animal-man-dove/evidence/perf/profiles apps/kimi-code/src/main.ts doctor config`（`*.md?raw` 导入需要该 loader；记录「profile 的是源码入口，计时的是构建产物」这一差异）。把 markdown profile 中 top self-time 条目摘到 `specs/miles-morales-animal-man-dove/evidence/perf/hotspots.md`，每条附 `file:line` 与占比。没有 profile 证据的优化假设不得进入实施；热点/上界结论不得来自 benchmark-only 代码。

## 3. Phase 1 — 性能

### 3.1 优化候选（profile 决定优先级，不预设结论）

- **W1b CLI 启动**：`apps/kimi-code/src/main.ts` 先按环境/argv 分派 SSH askpass 与 exec-server，再走 `--version` 快速路径，其余通过动态 import 进入 `apps/kimi-code/src/cli/main.ts`；非 version 路径的静态导入（SDK runtime、telemetry、pi-tui program-resume、`./commands`）在 `apps/kimi-code/src/cli/main.ts`。候选：把命令组改为按 argv 懒加载；把 crash handler/telemetry 初始化后移；避免为不相关命令加载 minidb/search worker；测量每个静态导入的加载成本后再动。
- **W2 context projection**：`packages/agent-core-v2/src/agent/contextProjector/projection.ts`、`src/agent/loop/projection.ts`。Gate 标签：同时匹配 `tool-exchange heavy history` 与 `current (single-pass)`（当前为 6000 messages）。profile 用 `KIMI_BENCH_ONLY=current` 只跑生产路径，避免 legacy comparator 主导热点。候选：减少中间数组/Map 分配；合并不必要的多趟扫描；对稳定消息复用投影；避免重复的 blank-text 过滤。
- **W3 global search**：`packages/kap-server/src/search/{searchService,indexCore,match}.ts`。Gate：`search.terms.400`。候选：预归一化索引文本；避免每查询重复构造 matcher；早停与结果上限；减少跨会话重复扫描。
- **W4 session list**：`packages/agent-core-v2/src/app/sessionIndex/sessionIndexService.ts` 的 `listRecent` / `listRecentFromReadModel`。Gate：`session.list.p50`。候选：维护增量排序或缓存排序结果；避免对全量会话重复 map/filter/sort；分页下推。
- **W6 replay**：`packages/agent-core-v2/src/agent/replayBuilder/fold.ts` 的 wire fold 路径。Gate：`session.replay.p50`。候选：减少 fold 中的重复 map/对象分配；避免对同一记录多次扫描；对损坏/截断记录保持现有语义。
- **W5 TUI frame**：已有 O(changed lines) 快路径，只做回归守卫；若 profile 显示新热点，按同一协议优化。

### 3.2 优化纪律

- 每个优化单独成批：先记录 before（runner 输出），改代码，跑该包 typecheck + 相关测试，再记录 after（同一命令、同一环境）。
- 不得改变输入/输出语义；不得为 benchmark 增加分支；不得降低错误处理或跳过校验。
- 优化未达到噪声阈值（<5%）时回退该改动，不留在树里。
- 每批更新 `specs/miles-morales-animal-man-dove/evidence/perf/scoreboard.md`：workload、before、after、ratio、命令、commit/工作区状态。

### 3.3 终局 scoreboard 与上界

`specs/miles-morales-animal-man-dove/evidence/perf/bench-after.json` 与 `bench-before.json` 使用同一 schema；Phase 5 会用 `specs/miles-morales-animal-man-dove/evidence/final/bench-final.json` 重跑并作为终报依据。`scoreboard.md` 给出：

- W1b 比例与目标（≥15% 或 `decisions.md` 批准的 profile-backed ceiling）；W1a 回归检查。
- W2/W3/W4/W6 各自比例，标出达到 ≥1.5× 的项（至少两个；ceiling gate 不计入）；若只有 W4，引用 `decisions.md` 的 deviation。
- 所有负载的回退检查（>5% 即失败；>5% 的 delta 需 3 次重测证明噪声）。
- `specs/miles-morales-animal-man-dove/evidence/perf/why-not-100x.md`：固定成本拆分（进程启动、模块加载、I/O、协议等待）、Amdahl 计算、若要 10×/100× 需要的结构变化（不做）。

## 4. Phase 2 — 死代码与代码缩减

### 4.1 分析器 `scripts/audit/dead-code.mjs`

基于根 devDependency `typescript` 的 compiler API，不新增依赖。

**输入**：根 `package.json` 的 workspace 列表（含嵌套的 `apps/vis/server`、`apps/vis/web`）；每个 workspace 的 `tsconfig.json`（缺失则用根 tsconfig 的 include 语义）；`git ls-files` 的 tracked 文件 **加上** `git ls-files --others --exclude-standard` 的未跟踪未忽略文件，用于字符串引用扫描。引用扫描必须排除 `specs/**`（含证据树与 `analysis.json`/`ledger.md`）、`node_modules/**`、`dist/**`、`.git/**` 与分析器自身输出，避免第一次输出把候选重新标记为已引用；排除规则有 fixture 测试。

**符号级分析**：

1. 为每个 workspace 建立 `ts.Program`（含 `src` 与 `test`，测试引用单独标注）。
2. 用 checker 收集每个模块的导出符号；对每个符号，在全部源文件中查找 `checker.getSymbolAtLocation` 命中的引用。
3. 字符串级复核：在所有 tracked 文件的文本中搜索符号名与模块 basename（排除它自己的声明文件），用于覆盖动态 import、registry、插件按键名加载、配置引用。
4. 文件级分析：一个源文件若不在任何 `package.json` 的 `exports`/`bin`/`main`/`scripts` 中，且没有任何 import/`require`/动态 import/字符串引用指向它，则列为 unused-file 候选。
5. 依赖级分析：对每个 workspace 的 `dependencies`/`devDependencies`，在 `src`、`test`、`*.config.*`、`tsconfig*.json` 的 `types`/`paths`、`package.json` 的 `scripts`/`bin`、`bunfig.toml`、`.github/workflows`、根 `scripts` 中搜索包名（含子路径导入），无命中则列为 unused-dependency 候选。仅被 scripts/tools 使用的依赖（如 `publint`、`@arethetypeswrong/cli`、`sherif`、`changeset`）必须保留。

**分类与保护**：

- `protected`：`package.json` `exports`/`bin` 暴露的入口及其再导出链；`exports` 的 wildcard 模式（例如 `packages/agent-core-v2` 的 `"./*": "./src/*.ts"`）匹配到的所有文件一律视为公共入口；`export *` 的中间模块；`src/index.ts` 的公共面；测试框架/构建配置按路径引用；符号名出现在字符串字面量中；`satisfies`/装饰器等无法可靠追踪的引用；只被用户未提交修改或未跟踪文件引用的符号（转 Tier B，不自动删除）。
- `.vue` 文件：按文件级引用分析（import/动态 import/字符串/`exports`），不做 SFC 内部符号级分析；报告必须注明这一边界，避免把「未做符号级分析」误读为「已证明无死代码」。
- `unreferenced`：无任何引用（含字符串）且不在 protected。
- `test-only`：只被 `test/**` 引用（Tier B，需确认是否应降级为内部实现或保留为测试接缝）。
- 输出 JSON（确定性排序）：`{"schemaVersion":1,"candidates":[{"kind":"export|file|dependency","workspace":"packages/core","path":"...","name":"...","references":[...],"classification":"..."}]}`。

**测试**（`scripts/test/dead-code-audit.test.ts`）：用临时目录构造小型 TS 工程，覆盖：直接 import 引用、`export *` 再导出、动态 `import('./x')`、字符串 registry、仅测试引用、package exports 保护、未使用依赖、命名空间导入、type-only 导入。

### 4.2 候选台账

`specs/miles-morales-animal-man-dove/evidence/dead-code/ledger.md` 每行：id、workspace、kind、symbol/file、分析器结论、`rg` 复核命令与结果、Tier、决定（delete/keep/downgrade）、理由。Tier B 的每个保留项必须有理由；Tier C 不进入删除批次。

### 4.3 删除批次

- **Batch A**：`packages/agent-core-v2` + `packages/core`（先只删 Tier A；Tier B 单独小批）。
- **Batch B**：`packages/kap-server` + `packages/app-core` + `packages/app-client` + `apps/kimi-code`。
- **Batch C**：其余 packages/apps + unused dependencies。

每批步骤：

1. 删除前重跑分析器与 `rg`，确认无新增引用。
2. 删除后运行：该包 `typecheck`、该包测试、受影响包的测试、`bun run build:packages`（或根 `bun run build`）。
3. 任何失败：回退该批中导致失败的删除项（不整批回退），记录原因；保留测试证据。
4. 更新台账与 interim LOC：`bun scripts/audit/loc.mjs --json specs/miles-morales-animal-man-dove/evidence/dead-code/loc-interim.json`；最终 LOC 在 T5.2 用 `specs/miles-morales-animal-man-dove/evidence/final/loc.json` 重算，终报只引用最终值。

### 4.4 功能保留证明

`specs/miles-morales-animal-man-dove/evidence/dead-code/preservation.md`：

- 删除前/后的 `bun run build` 结果。
- 删除前/后的 `bun run test` 结果对比（与基线 pre-existing 列表对齐，不新增失败）。
- CLI smoke：`--version`、`--help`、一个非交互命令。
- 公共 API 快照：若有 `apiSurface.snapshot.test.ts` / `.snap` 变化，逐条解释（预期无变化）。
- 结论：删除行数 / 分母、百分比、未达 50% 的原因、保留的 Tier B 候选。

## 5. Phase 3 — 边界与逻辑漏洞

### 5.1 审计面与风险假设（S1–S9）

| 面 | 关键文件 | 重点探测 |
|---|---|---|
| S1 远程 NDJSON | `remote/protocol/{codec,channel,messages}.ts`、`remote/server/{stdioHost,processManager}.ts`、`remote/client/connection.ts` | EOF 半帧、无换行超长行、非法 JSON、重复 request id、pending 时断开、stdout 混入日志、背压 |
| S2 会话索引 | `app/sessionIndex/*.ts` | 截断末行、损坏记录、并发写、dirty journal 崩溃恢复、mirror 落后、`updatedAt` 同值/时钟回拨、归档会话 |
| S3 配置/策略 | `agent-core-v2/src/app/config/{toml,configService,deprecations}.ts`、`agent-core-v2/src/app/managedPolicy/managedPolicyService.ts` | 非法 TOML、未知键、config.d 覆盖顺序、托管策略 fail-closed、符号链接/不可信根 |
| S4 LLM 流 | `core/src/llm/stream.ts`、`core/src/llm/protocol/**`、`kosong/src/errors.ts` | chunk 切断事件、单 chunk 多事件、`[DONE]` 无换行、delta 后 error、abort、usage-only、tool-call 分片 |
| S5 KAP 路由/WS | `kap-server/src/routes/**`、`kap-server/src/transport/ws/v1/sessionEventBroadcaster.ts`、`app-core/src/api/daemon/{ws,wire,eventReducer,mappers}.ts` | 未知事件类型、envelope/flat 混合、重连乱序、重复帧、等待中取消、body 校验、错误码映射 |
| S6 并发/锁 | `minidb/src/{wal,compaction,lockfile,lifecycle}.ts`、session index mirror | 抢锁失败、持锁崩溃、WAL 撕裂尾、compaction 与写并发、generation 切换 |
| S7 认证/重试 | `oauth/src/**`、`agent-core-v2/src/app/auth/feedback/upload.ts`、`human/llm/errors.ts` | 过期 token 并发刷新、refresh token 复用、401/403 映射、流中断后重试、上传幂等 |
| S8 TUI 流式 | `tui/controllers/{streaming-ui,session-event-handler}.ts`、`tui/components/messages/tool-renderers/registry.ts` | 流中键入、ESC/取消竞态、切会话、未知工具、Unicode 宽度/ANSI 注入 |
| S9 客户端状态 | `app-client/src/client/{sessionSelection,sessionActions,useKimiWebClient,usePromptPipeline}.ts` 及相关 store | 会话切换竞态、过期响应、重连状态覆盖、不可用模型、队列/发送失败 |

修改约束：S4 改动前先读 `packages/core/src/llm/AGENTS.md` 指定的 `packages/agent-core-v2/docs/en/llm.md`；S5 遵循 `packages/kap-server/AGENTS.md` 的协议兼容与内置文档规则；引擎改动遵循 `packages/agent-core-v2/AGENTS.md` 的导入边界；TUI 改动参照 `apps/kimi-code/DEVELOP.md` 与 `.agents/skills/write-tui/SKILL.md`。

### 5.2 检查表

每个面逐项记录 D1–D9（定义见 R3.2）：测试路径、结果、`不适用` 的理由。测试优先使用现有的测试 harness 与 fake provider/clock；不引入真实网络、真实 sleep 或平台依赖。

### 5.3 修复协议

- 每个缺陷先在对应套件写最小失败测试；把失败输出写入 `specs/miles-morales-animal-man-dove/evidence/audit/fail-before/<id>.log`。
- 修复后同一测试通过；相关包测试通过；更新 `specs/miles-morales-animal-man-dove/evidence/audit/findings.json`。
- 严重度判定：critical（数据丢失/安全边界/协议破坏）、high（可触发崩溃/错误结果/资源泄漏）、medium（边界行为不一致）、low（诊断/文案）。critical/high 必须修复或有明确接受理由。

### 5.4 覆盖声明

`specs/miles-morales-animal-man-dove/evidence/audit/coverage.md`：面 × 维度矩阵、每格的测试引用或 N/A；未覆盖项与原因；残余未知清单；明确「不是全仓证明」。

## 6. Phase 4 — 架构评审

### 6.1 输入

- 现有边界检查：`bun run check:deep-imports`、`cd packages/agent-core-v2 && bun run lint:imports`、`bun run sherif`。
- 包图：从根 workspace 与各 `package.json` 的依赖 + 源码 import 生成（脚本放 `scripts/audit/package-graph.mjs`，复用 TS/正则解析，不新增依赖）。
- `tools/review` 的结构检查与 `graphify-out/`（若可用）只作参考，不作为结论证据。

### 6.2 报告结构 `specs/miles-morales-animal-man-dove/evidence/architecture/report.md`

1. 包图与层级：允许边 vs 实际边，循环、越界、跨层。
2. DI × Scope：服务生命周期、状态所有权、事件总线的发布/订阅面。
3. 协议边界：KAP/WS/remote 的契约与重复映射。
4. 持久化/索引一致性：session index、minidb、mirror 的写入路径。
5. 性能关键路径的结构性瓶颈（承接 Phase 1 profile）。
6. 发现列表：id、`file:line`、影响、MVC、风险、决定（implement/defer）。
7. 否决方案与重新考虑条件。

### 6.3 重构闸门

最多 3 个；准入：无公共 API/行为变化、测试证明、单批可完成。每个重构记录 before/after 结构与验证命令。若没有候选通过闸门，报告必须逐项说明原因；不得为了「有产出」而做无关重构。

## 7. Phase 5 — 打磨与终验

### 7.1 门禁顺序

0. `bun run build`（T5.2 先构建；W1a/W1b 与 bench 最终采样必须使用这个构建产物）
1. `bun run typecheck`
2. `bun run check:lint`
3. `bun run sherif`
4. `bun run scan:residue`
5. `bun run test`
6. `bun install --frozen-lockfile`

T5.2 的实际顺序：根 `bun run build` → `bench-final`/`startup-final` 最终采样（使用 `apps/kimi-code/dist/main.mjs`）→ `loc.json` → 上述 typecheck/check:lint/sherif/residue/test/frozen-lockfile。每条记录退出码与计数到 `specs/miles-morales-animal-man-dove/evidence/final/gates.json`；与基线比较，新增失败即失败。完整测试在基线（T0.3）、删除后（T2.6）、终验（T5.2）各跑一次；中途用包级测试。

### 7.2 Ratchet 与残留

- `check:lint` 后读取 ratchet findings 总数；不得高于基线。
- 若修复了可安全修复的 findings，按仓库规则更新 `scripts/checks/baselines/oxlint-ratchet.json`，并记录下降数量。
- `scan:residue` 必须通过；新增测试文件不得引入未登记的残留。

### 7.3 文档与依赖

- 只更新因行为/事实变化而失真的文档；不新增无主文档。
- 被改动包的 `package.json` 依赖必须与实际 import 一致；`bun install --frozen-lockfile` 无变化（若删除未用依赖导致 lockfile 变化，必须解释并保持 sherif 通过）。

### 7.4 终报 `specs/miles-morales-animal-man-dove/evidence/final/report.md`

逐条回答五条诉求：

1. 性能：每个负载 before/after/ratio；达到了哪些下限；100× 差多远、为什么。
2. 代码缩减：分母、删除行数/%、保留了哪些候选、为什么没到 50%。
3. 边界与漏洞：审计面 × 维度矩阵、发现数量按严重度、修复/接受/推迟、残余未知。
4. 架构：发现数量、实施了哪些重构、否决了哪些大方案、重新考虑条件。
5. 打磨：门禁结果、ratchet 变化、依赖变化、文档变化。

## 8. 工具改动清单

| 文件 | 类型 | 作用 |
|---|---|---|
| `scripts/audit/loc.mjs` + `lib/loc.mjs`；`scripts/test/loc-audit.test.ts` | 新增 | 确定性 LOC 分母 |
| `scripts/audit/dead-code.mjs`；`scripts/test/dead-code-audit.test.ts` | 新增 | 保守死代码分析 |
| `scripts/audit/export-surface.mjs`；`scripts/test/export-surface.test.ts` | 新增 | 包导出面符号快照与前后对比 |
| `scripts/audit/package-graph.mjs`；`scripts/test/package-graph.test.ts` | 新增 | 包图/耦合分析（fixture 测试覆盖 workspace 枚举、边解析、环检测） |
| `scripts/perf/run-benches.mjs` + `lib/bench-output.mjs`；`scripts/test/bench-output.test.ts` | 新增 | 基准运行与聚合 |
| `scripts/perf/startup.mjs`；`scripts/test/startup-output.test.ts` | 新增 | 启动时延采样与 `--json` 输出 |
| `scripts/perf/bench-manifest.json` | 新增 | W1–W6 清单 |
| `packages/kap-server/test/search/benchSupport.ts` + `search.bench.ts` | 新增 | W3 独立脚本（结构化 metrics） |
| `packages/agent-core-v2/test/app/sessionIndex/sessionIndexList.bench.ts` | 新增（T0.4b） | W4（p50/p95） |
| `packages/agent-core-v2/test/agent/replayBuilder/replay.bench.ts` | 新增（T0.4b） | W6（真实 replay fold，p50/p95） |
| 生产代码（按 profile 决定） | 修改 | Phase 1 优化 |
| 死代码删除（按台账） | 删除 | Phase 2 |
| 缺陷修复 + 回归测试（按台账） | 修改/新增 | Phase 3 |
| 低风险重构（≤3） | 修改 | Phase 4 |

不新增依赖。新脚本自身必须有测试；脚本属于仓库工具，遵循 `check:no-comments`（除 `packages/agent-core-v2` 等 comment-free 区域外，注释按仓库规则处理）。

## 9. 风险与缓解

- **基准噪声**：多轮中位数、同机同日、串行执行；>5% 的回退必须复测；无法复现的差异记录为噪声而不是结论。
- **bench 形态差异**：W3 现有文件是 `bun:test`，不能用 `bun --cpu-prof <file>` 直接跑；独立脚本同时解决解析与 profile。W2/W5 的文本 label 由 runner 解析，label 变化会导致 gate 失配，因此 gate 用子串/正则并在 smoke 阶段校验命中。
- **死代码误报**：字符串级复核、公共导出保护、Tier B 人工确认、分批回退；任何测试失败都先回退该删除项。回退机制限定为「未出现在 `user-state.sha256`、`git hash-object <path>` 等于 `git rev-parse HEAD:<path>`、且可由 `git show HEAD:<path>` 恢复的 tracked 文件」；T0.1 之后出现的新用户修改会使 hash 不等，自动转 Tier B；用户修改/未跟踪文件不进入删除候选，因此不需要内容备份。
- **脏工作区冲突**：Phase 0 清单 + 每批 `git status` 对比；发现用户修改被覆盖立即用 snapshot/git diff 恢复并停止该批。
- **全量测试时间**：基线、删除后、终验各一次（T0.3/T2.6/T5.2）；中途按包；同一时间只跑一个套件（仓库锁）。
- **Windows 平台差异**：path/rename/symlink/进程树相关用例可能 pre-existing 失败；记录为基线，不作为本次回归。
- **审计范围膨胀**：8 个面 × 9 维是合同边界；新发现的面记入「残余未知」，不在本轮无限扩展。

## 10. 被否决的方案

- **引入 knip 做死代码分析**：否决。新增依赖需要供应链审查；该仓库大量动态 import/registry/插件按键名加载，通用工具的误报会诱导危险删除。自定义分析器基于已有 TypeScript，可针对本仓库的保护规则测试。
- **全量重写核心运行时**：否决。破坏上游同步、公共 API 与现有门禁；收益无法在本次证明。
- **为 100× 做 benchmark 特化或缓存造假**：否决。违反 R1.4 与工程诚信；报告必须给出真实上界。
- **删除测试/公共 API 以达到 50%**：否决。与「保留所有功能」直接冲突；R2.4 用全量测试与 API 快照证明。
- **每次改动后跑全量测试**：否决。代价过高且与仓库单套件锁冲突；采用包级 + 终验全量。
- **改造所有 bench harness 输出格式**：不做全量改造。W2/W5 的文本输出由 runner 解析（gate 用子串/正则匹配）；W3 的现有文件是 `bun:test` 且只打印 `[baseline]` JSON，因此新增独立脚本并输出 `KIMI_BENCH_JSON:`；W4/W6 从一开始就用结构化输出。
