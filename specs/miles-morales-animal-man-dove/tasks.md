# 仓库卓越化程序（祈愿五条）— Tasks

执行顺序：Phase 0 → Phase 1 → Phase 2 → Phase 3 → Phase 4 → Phase 5。Phase 2–4 可在 Phase 1 后交错，但不得跳过 Phase 0 的基线。每个任务完成后把命令、结果与证据路径写入 `progress.md`；`verification.md` 由独立 verifier 写入，实现者不得编辑。

测试命令必须记录实际运行数（pass/fail/skip）；按文件或目录运行，避免用名称筛选得到 0 个测试却退出 0。任何声称「测试通过」的步骤若运行数为 0，视为失败。

证据根目录：`specs/miles-morales-animal-man-dove/evidence/`。所有 `Verify` 命令在仓库根执行，除非写明 `cd`。

---

## Phase 0 — 基线

### T0.1 工作区基线快照与保护

- Covers: R0.4, R0.6
- Acceptance:
  - Verify: `git status --porcelain=v1 > specs/miles-morales-animal-man-dove/evidence/baseline/git-status.txt`（含 `??`）；对每个已存在的 modified/untracked（非 ignored）文件记录 `sha256sum`、size、mtime 到 `specs/miles-morales-animal-man-dove/evidence/baseline/user-state.sha256` 与 `user-state-meta.txt`（不复制文件内容）；若 `.tmp/` 存在，记录 `find .tmp -type f | sort > specs/miles-morales-animal-man-dove/evidence/baseline/tmp-files.txt`；完成 Phase 0 后重算并对比；把本 spec 新建的文件登记到 `specs/miles-morales-animal-man-dove/evidence/baseline/spec-created-files.txt`。
  - Pass: 未被本 spec 触碰的 pre-existing 文件 hash 与基线一致；被本 spec 触碰的 pre-existing 文件列入 `specs/miles-morales-animal-man-dove/evidence/baseline/spec-touched-user-files.md` 并有原因；Phase 0 后新增路径 ⊆ `spec-created-files.txt`；pre-existing `.tmp/` 文件清单未减少；没有用户文件被覆盖或删除；证据树中没有复制用户文件内容。
  - Evidence: `specs/miles-morales-animal-man-dove/evidence/baseline/git-status.txt`、`user-state.sha256`、`user-state-meta.txt`、`tmp-files.txt`、`spec-created-files.txt`、`spec-touched-user-files.md`、`worktree-note.md`（列出与本次工作重叠的未提交文件）。
  - Report: verifier 对比 hash、内容快照与文件台账，记录是否有用户修改被覆盖或丢失。

### T0.2b 包导出面基线

- Covers: R2.4
- Acceptance:
  - Verify: 创建 `scripts/audit/export-surface.mjs` + `scripts/test/export-surface.test.ts`；运行 `bun test scripts/test/export-surface.test.ts`；运行 `bun scripts/audit/export-surface.mjs --json specs/miles-morales-animal-man-dove/evidence/baseline/export-surface-before.json`。
  - Pass: 测试覆盖 `exports` 普通入口、`bin`、wildcard `./*`、`export *` 再导出、type-only 导入五类 fixture 且通过；快照覆盖所有 workspace 的 `exports`/`bin` 入口，每个入口记录文件路径与导出符号名；wildcard 包记录匹配文件数。
  - Evidence: `specs/miles-morales-animal-man-dove/evidence/baseline/export-surface-before.json`、测试输出。
  - Report: 记录包数、入口数、符号数与 wildcard 匹配置信。

### T0.2 确定性 LOC 分母

- Covers: R2.1
- Acceptance:
  - Verify: `bun test scripts/test/loc-audit.test.ts`；`bun scripts/audit/loc.mjs --json specs/miles-morales-animal-man-dove/evidence/baseline/loc.json` 连续执行两次，比较 `sha256sum`；检查 JSON 的 `workspaces` 数组是否与根 `package.json` 的 workspace 列表一致（含 `apps/vis/server`、`apps/vis/web`）；确认枚举包含 tracked 与 `git ls-files --others --exclude-standard` 的未跟踪未忽略源文件（排除 `specs/**`、`node_modules/**`、`dist/**`、`.git/**`）。
  - Pass: 测试全部通过；两次 JSON 的 sha256 相同；`workspaces` 与根 workspace 列表中所有含 `src/` 的目录一致（含嵌套 vis），无 `src/` 的 workspace 以零值列出或注明跳过原因；`sum(workspaces[].files) == totalFiles` 且 `sum(workspaces[].lines) == totalLines`；`declarations.files/lines` 已记录且不进入分母；`missing` 字段存在（基线应为空）；`totalFiles ≥ 4000` 且 `totalLines ≥ 750000`（tracked-only 实测 4,212 files / 803,479 lines，未跟踪未忽略源文件按同一过滤器加入）；随机抽 20 个被计入的文件用 `awk 'END{print NR}' <file>` 复核逐行一致（与脚本「无尾换行也计一行」的定义一致，不用 `wc -l`）；输出按路径排序且无时间戳。
  - Evidence: `specs/miles-morales-animal-man-dove/evidence/baseline/loc.json`、两次运行的 sha256、测试输出。
  - Report: 记录 totalFiles/totalLines、两个 hash 及测试通过数。

### T0.3 门禁基线

- Covers: R0.5, R0.6, R5.1
- Acceptance:
  - Verify: 依次运行并记录到 `specs/miles-morales-animal-man-dove/evidence/baseline/gates.json`：`bun run typecheck`、`bun run check:lint`、`bun run sherif`、`bun run scan:residue`、`bun run build`、`bun run test`、`bun install --frozen-lockfile`；另记录 `scripts/checks/baselines/oxlint-ratchet.json` 的 findings 总数与文件 sha256 到 `ratchet` 字段。
  - Pass: 7 条命令全部有记录（命令、退出码、耗时、通过/失败/跳过计数、失败文件清单）；任何失败（含完整套件中的 pre-existing failures）写入 `preExistingFailures`；`ratchet.findings` 与 `ratchet.sha256` 已记录；不得因某条失败而省略后续命令。
  - Evidence: `specs/miles-morales-animal-man-dove/evidence/baseline/gates.json`、各命令日志摘要。
  - Report: 记录 7 条命令的退出码、pass/fail/skip 计数与 pre-existing 失败清单。

### T0.4 基准运行器与解析测试

- Covers: R1.1, R1.2, R0.6
- Acceptance:
  - Verify: `bun test scripts/test/bench-output.test.ts scripts/test/startup-output.test.ts`；`bun scripts/perf/run-benches.mjs --manifest scripts/perf/bench-manifest.json --only W2 --out specs/miles-morales-animal-man-dove/evidence/baseline/bench-smoke.json`；`bun scripts/perf/startup.mjs --command "bun --version" --repetitions 1 --runs 3 --json specs/miles-morales-animal-man-dove/evidence/baseline/startup-smoke.json`；在 `DEVELOP.md` 的 Build & Test Commands 增加 W1–W6 的运行命令。
  - Pass: 测试覆盖正常行、带空格 label、科学计数法、无匹配、`KIMI_BENCH_JSON` metrics 对象（含 p50/p95）、重复 label、gate 选择器、production/comparator 分类、逗号分隔 `--only` 九类输入，以及 startup JSON 的 command/repetitionRuns/exitCodes/validRuns/medianOfMedians/p95/artifactPath/artifactHash 字段，且全部通过；runner 与 startup 退出 0；smoke JSON 可解析且 W2 的 gate label 在聚合结果中有正数 `medianMs`（文本解析的 `msPerOp` 聚合为 `medianMs`）；startup-smoke 的 `medianOfMediansMs > 0` 且 `validRuns == 3`，`artifactHash` 为 null 可接受（未传 `--artifact`）；`DEVELOP.md` 的 diff 包含 W1–W6 命令。
  - Evidence: 测试输出、`bench-smoke.json`、`startup-smoke.json`、manifest。
  - Report: 记录解析/startup 测试数量、smoke 的 gate 命中情况与 manifest 中的 workload 数。

### T0.4b 结构化 bench：W3/W4/W6

- Covers: R1.1, R1.2
- Acceptance:
  - Verify: 创建 `packages/kap-server/test/search/benchSupport.ts` + `search.bench.ts`、`packages/agent-core-v2/test/app/sessionIndex/sessionIndexList.bench.ts`、`packages/agent-core-v2/test/agent/replayBuilder/replay.bench.ts`；分别执行 `bun packages/kap-server/test/search/search.bench.ts`、`bun packages/agent-core-v2/test/app/sessionIndex/sessionIndexList.bench.ts`、`bun packages/agent-core-v2/test/agent/replayBuilder/replay.bench.ts`；运行 `cd packages/kap-server && bun run test:bench`（旧 bench 的断言与 event-loop 预算）；运行 `cd packages/kap-server && bun test --isolate test/search` 与 `cd packages/agent-core-v2 && bun test --isolate test/app/sessionIndex test/agent/replayBuilder`。
  - Pass: 三个脚本退出 0 且各输出 `KIMI_BENCH_JSON:` 行，W3 含 `search.terms.400`、`search.literal.400`、`search.page1.400`、`search.page10.400`，W4 含 `session.list.p50`/`p95`，W6 含 `session.replay.p50`/`p95`；`test:bench` 通过且旧 bench 的 `[baseline]` 输出被记录；两个 `bun test --isolate` 均运行 >0 个测试且通过；W3 helper 抽取未改变现有断言；W6 的 records ≥50,000 且序列化 ≥10MB（bench 内输出 count/bytes 并在 Verify 断言）。
  - Evidence: 三个脚本的输出、测试日志、新增文件列表。
  - Report: 记录每个脚本的 metric keys 与现有套件通过数。

### T0.5 W1–W6 基线测量

- Covers: R1.2, R1.3
- Acceptance:
  - Verify: 先运行 `cd apps/kimi-code && bun run build` 并记录 `dist/main.mjs` 的 sha256；再运行 `bun scripts/perf/run-benches.mjs --manifest scripts/perf/bench-manifest.json --out specs/miles-morales-animal-man-dove/evidence/baseline/bench-before.json`；W1a 用 `bun scripts/perf/startup.mjs --command "bun apps/kimi-code/dist/main.mjs --version" --repetitions 3 --runs 20 --artifact apps/kimi-code/dist/main.mjs --json .../startup-before-w1a.json`；W1b 用 `--command "<startup-command.txt 中的命令>" --repetitions 3 --runs 20 --artifact apps/kimi-code/dist/main.mjs --json .../startup-before-w1b.json`；把 W1b 的确切命令写入 `specs/miles-morales-animal-man-dove/evidence/baseline/startup-command.txt`。
  - Pass: 7 个条目（W1a/W1b/W2/W3/W4/W5/W6）全部有记录，每个 ≥3 轮；W1a/W1b 使用本次构建产物并记录 hash；W2 记录 gate label 与全部 label；W3 记录四个 metric；W4/W6 记录 p50/p95；W1a/W1b 的 JSON 含 repetitionRuns（3 轮）、exitCodes、validRuns==60、medianOfMedians、p95、artifactHash；所有采样 exitCode 0；无 workload 因命令失败而缺失；W1b 命令可重复执行且非交互退出。
  - Evidence: `bench-before.json`、`startup-before-w1a.json`、`startup-before-w1b.json`、`startup-command.txt`、构建产物 hash。
  - Report: 记录每个 workload 的 gate 指标基线、样本数与环境。

---

## Phase 1 — 性能

### T1.1 Profile 与热点报告

- Covers: R1.1, R1.3, R1.5
- Acceptance:
  - Verify: 分别运行 `bun --cpu-prof --cpu-prof-md --cpu-prof-dir=specs/miles-morales-animal-man-dove/evidence/perf/profiles` 于：`bun --import ./build/register-raw-text-loader.mjs --cpu-prof --cpu-prof-md --cpu-prof-dir=specs/miles-morales-animal-man-dove/evidence/perf/profiles apps/kimi-code/src/main.ts doctor config`（W1b，源码入口；`--import` loader 必需）、`KIMI_BENCH_ONLY=current bun --cpu-prof --cpu-prof-md --cpu-prof-dir=specs/miles-morales-animal-man-dove/evidence/perf/profiles packages/agent-core-v2/test/agent/contextProjector/contextProjector.bench.ts`（W2，仅 current 生产 gate 路径）、`packages/kap-server/test/search/search.bench.ts`（W3）、`packages/agent-core-v2/test/app/sessionIndex/sessionIndexList.bench.ts`（W4）、`packages/agent-core-v2/test/agent/replayBuilder/replay.bench.ts`（W6）；把 top self-time 条目整理进 `specs/miles-morales-animal-man-dove/evidence/perf/hotspots.md`。
  - Pass: 5 个 workload 各有 `.cpuprofile` 与 `.md` 产物；W2 的 bench 在 `KIMI_BENCH_ONLY=current` 下只运行 `projector.project`（若尚无该门控，在本次任务内加门控，默认运行仍覆盖 legacy+current）；W2 profile 的 top 热点必须来自生产 gate 路径，`projectLegacy`/`mergeTwoUserMessages` 等 benchmark-only comparator 不得进入热点或 100× 上界结论；`hotspots.md` 至少 20 条热点，每条含 workload、函数/文件 `file:line`、self-time 百分比；每条结论都能在 profile 产物中找到对应条目；W1b 的「源码入口 profile vs 构建产物计时」差异已注明。
  - Evidence: `specs/miles-morales-animal-man-dove/evidence/perf/profiles/*`、`hotspots.md`。
  - Report: 记录每个 workload 的 profile 文件路径与 top 3 热点。

### T1.2 W1b 启动优化

- Covers: R1.3, R1.4
- Acceptance:
  - Verify: 修改前先 `cd apps/kimi-code && bun run build`，记录 `dist/main.mjs` hash，再立即运行 `bun scripts/perf/startup.mjs --command "<startup-command.txt 中的命令>" --repetitions 3 --runs 20 --artifact apps/kimi-code/dist/main.mjs --json .../before-T1.2-w1b.json` 与 W1a 的 `--command "bun apps/kimi-code/dist/main.mjs --version" --repetitions 3 --runs 20 --artifact apps/kimi-code/dist/main.mjs --json .../before-T1.2-w1a.json`；修改后重新构建、记录新 hash，再用同一命令重跑并写 `after-T1.2-w1b.json`/`after-T1.2-w1a.json`；运行 `cd apps/kimi-code && bun run test`（或 `bun scripts/run-tests.mjs --package=apps/kimi-code`）。
  - Pass: W1b 的 `medianOfMedians` 相对即时 before 提升 ≥15%，或 `decisions.md` 批准的 profile-backed ceiling（记录 engine root 证据）；before/after 的 `validRuns == 60` 且所有 exitCode 0；after 使用修改后的构建产物（hash 变化）；W1a `--version` 回退 ≤5%；apps/kimi-code 测试无新增失败；ceiling 时改动仅为加载时机/静态导入调整，无行为变化，并记录 ceiling 证据。
  - Evidence: `before-T1.2-w1a.json`/`before-T1.2-w1b.json`/`after-T1.2-w1a.json`/`after-T1.2-w1b.json`、前后构建 hash、对比表、测试输出、`git diff` 摘要。
  - Report: 记录 before/after median、ratio、样本数与测试结果。

### T1.3 W2 context projection 优化

- Covers: R1.3, R1.4
- Acceptance:
  - Verify: 修改前立即运行 `bun scripts/perf/run-benches.mjs --manifest scripts/perf/bench-manifest.json --only W2 --out specs/miles-morales-animal-man-dove/evidence/perf/before-T1.3.json`；修改后用同一命令重跑写入 `after-T1.3.json`；运行 `bun run typecheck` 与 `cd packages/agent-core-v2 && bun test --isolate test/agent/contextProjector`。
  - Pass: 同时匹配 `tool-exchange heavy history` 与 `current (single-pass)` 的 gate 标签中位数 ≥1.5×；或该标签不回退 >5% 且在 `hotspots.md`/`scoreboard.md` 用 profile 证据说明剩余时间由不可约成本占据（此时该 gate 不计入达标数，由 T1.6 判定 R1.3 是否达成）；W2 的 production 标签（current）回退 ≤5%；legacy comparator 记录但不设回退门禁；typecheck 相对 T0.3 无新增错误（pre-existing remote-control TS2367 允许并点名）；相关测试无新增失败；不改变投影输出（现有快照/断言通过）。
  - Evidence: `before-T1.3.json`/`after-T1.3.json`、测试日志、diff。
  - Report: 记录 W2 before/after、ratio 与测试通过数。

### T1.4 W3 global search 优化

- Covers: R1.3, R1.4
- Acceptance:
  - Verify: 修改前立即运行 `bun scripts/perf/run-benches.mjs --manifest scripts/perf/bench-manifest.json --only W3 --out specs/miles-morales-animal-man-dove/evidence/perf/before-T1.4.json`；修改后用同一命令重跑写入 `after-T1.4.json`；运行 `bun run typecheck` 与 `cd packages/kap-server && bun test --isolate test/search`。
  - Pass: gate 指标 `search.terms.400` 中位数 ≥1.5×；或该指标不回退 >5% 且在 `hotspots.md`/`scoreboard.md` 用 profile 证据说明剩余时间由不可约成本占据（此时该 gate 不计入达标数，由 T1.6 判定 R1.3 是否达成）；`search.literal.400`、`search.page1.400`、`search.page10.400` 回退 ≤5%；typecheck 相对 T0.3 无新增错误（pre-existing remote-control TS2367 允许并点名）；搜索相关测试（含 `searchRoute`、`searchService`）无新增失败；查询结果语义不变。
  - Evidence: `before-T1.4.json`/`after-T1.4.json`、测试日志、diff。
  - Report: 记录 W3 before/after、ratio 与测试通过数。

### T1.5 W4/W6 会话列表与 replay 优化

- Covers: R1.1, R1.3, R1.4
- Acceptance:
  - Verify: 使用 T0.4b 已创建的 W4/W6 bench；修改前立即运行 `bun scripts/perf/run-benches.mjs --manifest scripts/perf/bench-manifest.json --only W4,W6 --out specs/miles-morales-animal-man-dove/evidence/perf/before-T1.5.json`；修改后用同一命令重跑写入 `after-T1.5.json`；运行 `cd packages/agent-core-v2 && bun test --isolate test/app/sessionIndex test/agent/replayBuilder`。
  - Pass: `session.list.p50` 与 `session.replay.p50` 至少一个达到 ≥1.5×，或两者均不回退 >5% 且记录 profile 证据；两个 p95 均已记录；两个 bench 使用真实文件/真实服务（setup 不计时）；相关测试无新增失败；是否满足 R1.3 由 T1.6 的四个主 gate 汇总判定。
  - Evidence: `before-T1.5.json`/`after-T1.5.json`、测试日志、bench 源码。
  - Report: 记录两个 workload 的 before/after、ratio 与真实路径证据。

### T1.6 Scoreboard 与回退闸门

- Covers: R1.2, R1.3, R1.4
- Acceptance:
  - Verify: 用 bench runner 重跑 W2–W6 写入 `specs/miles-morales-animal-man-dove/evidence/perf/bench-after.json`；用 `startup.mjs --command "bun apps/kimi-code/dist/main.mjs --version" --repetitions 3 --runs 20 --artifact apps/kimi-code/dist/main.mjs --json .../startup-after-w1a.json` 与 `startup.mjs --command "<startup-command.txt 中的命令>" --repetitions 3 --runs 20 --artifact apps/kimi-code/dist/main.mjs --json .../startup-after-w1b.json` 重跑 W1a/W1b；把每个 workload 的即时 before（`before-T1.2-*` 至 `before-T1.5.json`）与本次 after 汇总到 `specs/miles-morales-animal-man-dove/evidence/perf/scoreboard.md`；逐项检查是否 >5% 回退。Phase 5 会用 `bench-final.json` + `startup-final-*.json` 复核，本任务的 scoreboard 是阶段性结果。
  - Pass: W1b 的 `medianOfMedians` 相对即时 before 提升 ≥15%，或 `decisions.md` 批准的 profile-backed ceiling；四个主 gate 中至少两个 ≥1.5×（使用 ceiling 的 gate 不计入），或 W4 达标 + `decisions.md` 的 deviation；所有 workload 的 production label/metric 回退 ≤5%（>5% 需 3 次同机同命令重测证明噪声；legacy/uncached comparator 记录但不设门禁）；W5 的 production label（tui-frame 稳态帧、render-memo cached）逐 label 回退 ≤5%；若不足两个且无 deviation，T1.6 不通过并明确标记 R1.3 未达成；scoreboard 每行含 workload、gate/label、production/comparator、before、after、ratio、命令。
  - Evidence: `bench-after.json`、`startup-after-w1a.json`、`startup-after-w1b.json`、`scoreboard.md`。
  - Report: 逐项记录 7 个条目（W1a/W1b/W2–W6）的 gate 指标比例与是否达标。

### T1.7 100× 上界分析

- Covers: R1.5
- Acceptance:
  - Verify: 阅读 `specs/miles-morales-animal-man-dove/evidence/perf/why-not-100x.md`，核对其中引用的 profile 条目、固定成本与 Amdahl 计算是否能在证据中找到依据。
  - Pass: 报告含固定成本拆分（进程启动、模块加载、I/O、协议等待）、Amdahl 计算、当前 profile 占比、达到 10×/100× 所需的结构变化（不做）、以及明确结论「100× 未达成」；每个数字有来源。
  - Evidence: `why-not-100x.md`、profile 引用。
  - Report: 记录结论与证据引用是否可解析。

---

## Phase 2 — 死代码与代码缩减

### T2.1 死代码分析器与测试

- Covers: R2.2
- Acceptance:
  - Verify: `bun test scripts/test/dead-code-audit.test.ts`；`bun scripts/audit/dead-code.mjs --json specs/miles-morales-animal-man-dove/evidence/dead-code/analysis.json` 连续两次并比较 sha256；确认分析器把 `git ls-files --others --exclude-standard` 的未跟踪文件纳入引用扫描，读取 `exports` 的 wildcard 模式与 `.vue` 文件级引用，并排除 `specs/**`（含 evidence 与自身输出）、`node_modules/**`、`dist/**`、`.git/**`。
  - Pass: 测试覆盖直接 import、`export *`、动态 import、字符串 registry、仅测试引用、package exports 保护、wildcard exports（`./*`）、未使用依赖、仅 scripts/tools 使用的依赖（如 publint/sherif）、命名空间/type-only 导入、仅未跟踪文件引用、`.vue` 文件级引用、自身输出/specs 排除十三类 fixture 且全部通过；排除自身输出后两次 JSON 字节一致；输出含 `kind/workspace/path/name/references/classification`；仅未跟踪文件引用的符号分类为 protected/Tier B；wildcard 匹配文件全部 protected。
  - Evidence: 测试输出、`analysis.json`、两个 hash。
  - Report: 记录测试用例数、候选总数与 hash。

### T2.2 候选分级与台账

- Covers: R2.2, R2.3
- Acceptance:
  - Verify: 生成 `specs/miles-morales-animal-man-dove/evidence/dead-code/ledger.md`，把 `analysis.json` 中每个候选逐一登记；对每个 Tier A/B 候选执行 `rg` 复核（覆盖 tracked 文件与 `git ls-files --others --exclude-standard` 列出的未跟踪文件，但排除 `specs/**`、`node_modules/**`、`dist/**`、`.git/**`）并把结果写入台账；核对 Tier C 保护清单。
  - Pass: pilot 候选 100% 登记（top 20 Tier A + 一个包批次）；完整 2,197 候选的逐条台账作为 follow-up；每行含 id、workspace、kind、符号/文件、分析结论、`rg` 结果、Tier、决定、理由；只被未提交/未跟踪文件引用的候选转 Tier B 并保留；`user-state.sha256` 中的文件不得作为删除候选，命中即转 Tier B；`git hash-object <path>` 与 `git rev-parse HEAD:<path>` 不一致的候选（含 T0.1 之后的新修改）转 Tier B；Tier C 列表覆盖所有 `package.json` `exports`/`bin` 入口、wildcard exports（如 `packages/agent-core-v2` 的 `./*`）匹配文件与公共 `src/index.ts` 再导出，并记录每个 wildcard 包的受保护文件数；本任务不做删除。
  - Evidence: `ledger.md`、`rg` 命令与输出。
  - Report: 记录各 Tier 数量与未登记候选数（必须为 0）。

### T2.3 删除 Batch A：agent-core-v2 + core

- Covers: R2.3, R2.4
- Acceptance:
  - Verify: 按台账删除 Tier A；删除前对每个候选运行 `git hash-object <path>` 与 `git rev-parse HEAD:<path>`，两者必须相等且文件不在 `user-state.sha256` 中（T0.1 之后的新用户修改会因 hash 不等而转 Tier B、不删除）；只删除可由 `git show HEAD:<path>` 恢复的 tracked 文件；每删除一组后运行 `bun run typecheck`、`bun scripts/run-tests.mjs --package=packages/agent-core-v2`、`bun scripts/run-tests.mjs --package=packages/core`、`bun run build:packages`；读取两个包的 `package.json` `exports`，确认 wildcard 模式（agent-core-v2 的 `"./*": "./src/*.ts"`）匹配的文件没有被删除；运行 `bun scripts/audit/export-surface.mjs --json specs/miles-morales-animal-man-dove/evidence/dead-code/export-surface-after-batchA.json` 并与 `export-surface-before.json` 比较。
  - Pass: Batch A（agent-core-v2 + core）的 Tier A 实际为 0；记录零结果并把 pilot 移到 T2.4（apps/kimi-code/app-client/kap-server 的 top 20 Tier A）；完整 Batch A 与 Tier B 作为 follow-up；所有命令退出 0（或与 T0.3 基线相同的 pre-existing failures）；测试未被删除/弱化；wildcard-export 匹配文件零删除；导出面符号零删除（新增允许）；台账更新为 deleted；任何失败用 `git show HEAD:<path> > <path>` 只回退导致失败的删除项并记录。
  - Evidence: 各命令日志、`git diff --stat`、台账更新。
  - Report: 记录删除项数、行数、测试通过数与回退项（如有）。

### T2.4 删除 Batch B：kap-server + app-core + app-client + apps/kimi-code

- Covers: R2.3, R2.4
- Acceptance:
  - Verify: 按台账删除；删除前对每个候选运行 `git hash-object <path>` 与 `git rev-parse HEAD:<path>`，两者必须相等且文件不在 `user-state.sha256` 中（T0.1 之后的新用户修改会因 hash 不等而转 Tier B、不删除）；只删除可由 `git show HEAD:<path>` 恢复的 tracked 文件；运行 `bun run typecheck`；分别运行 `bun scripts/run-tests.mjs --package=packages/kap-server`、`bun scripts/run-tests.mjs --package=packages/app-core`、`bun scripts/run-tests.mjs --package=packages/app-client`、`bun scripts/run-tests.mjs --package=apps/kimi-code`；运行 `bun run build:packages`、`cd apps/kimi-code && bun run build`；对每个改动包读取 `package.json` `exports`，确认被删路径不在导出面；运行 `bun scripts/audit/export-surface.mjs --json specs/miles-morales-animal-man-dove/evidence/dead-code/export-surface-after-batchB.json` 并与 before 比较。
  - Pass: 本任务承载 pilot：top 20 Tier A（apps/kimi-code / app-client / kap-server）；其余 Tier A 与 unused dependencies 作为 follow-up；所有命令退出 0 或与基线相同的 pre-existing failures；wildcard-export 包没有删除任何匹配文件；导出面符号零删除（新增允许）；`apiSurface.snapshot.test.ts` 无意外差异；测试未被弱化；失败时用 `git show HEAD:<path> > <path>` 只回退导致失败的删除项。
  - Evidence: 命令日志、快照 diff、`git diff --stat`。
  - Report: 记录删除项数、行数、各包测试结果与快照差异。

### T2.5 删除 Batch C：其余 workspace 与未用依赖

- Covers: R2.2, R2.3, R2.4
- Acceptance:
  - Verify: 删除剩余 Tier A 与确认后的 unused dependencies；先检查 `package.json`/`bun.lock` 是否在 `user-state.sha256`，若在，相关依赖删除转 Tier B、不改写这两个文件；运行 `bun install`、`bun run sherif`、`bun install --frozen-lockfile`、`bun run typecheck`、`bun run build:packages`；对受影响包运行包级测试。
  - Pass: 本任务为 follow-up（本 spec 只要求 T2.3 pilot；如实施，按原 acceptance：被改动包的依赖与实际使用面一致；仅被 scripts/tools 使用的依赖未被删除；未覆盖用户修改的 package.json/bun.lock；lockfile 一致；sherif 退出 0；typecheck/build 通过；无新增测试失败）。
  - Evidence: `bun.lock` diff、sherif/typecheck/build 日志、包级测试日志。
  - Report: 记录删除的依赖数、lockfile 变化与验证结果。

### T2.6 缩减报告与功能保留证明

- Covers: R2.1, R2.4, R2.5
- Acceptance:
  - Verify: 运行 `bun scripts/audit/loc.mjs --json specs/miles-morales-animal-man-dove/evidence/dead-code/loc-interim.json`；运行根 `bun run build` 与 CLI smoke（`--version`、`--help`、一个非交互命令）；运行 `cd packages/kap-server && bun test --isolate test/apiSurface.snapshot.test.ts`；运行 `bun scripts/audit/export-surface.mjs --json specs/miles-morales-animal-man-dove/evidence/dead-code/export-surface-after.json` 并与 `export-surface-before.json` 比较；运行 `bun run test` 完整套件一次；读取每个改动包的 `package.json` `exports`，确认 wildcard 包没有删除任何匹配文件；对比 T0.2 分母与 T0.3 失败清单。最终 LOC 与百分比在 T5.2/T5.4 用 `specs/miles-morales-animal-man-dove/evidence/final/loc.json` 重算。
  - Pass: `preservation.md` 覆盖 pilot（T2.3）并含分母、删除行数（interim）、50% 差距解释、保留的 Tier B 清单、前后测试对比、CLI smoke 结果；完整的 T2.4/T2.5 作为 follow-up；`loc-interim.json` 的 `missing` 记录已解释，after 总量包含 Phase 1/4 新增的未跟踪源文件，百分比使用 T0.2 分母；根 `bun run build` 通过；导出面符号零删除（新增允许）；`apiSurface` 作为 KAP 路由附加检查无意外变化；完整套件失败集合 ⊆ 基线失败集合；公共 API/导出面（含 wildcard）无意外变化。
  - Evidence: `specs/miles-morales-animal-man-dove/evidence/dead-code/loc-interim.json`、`preservation.md`、完整测试日志。
  - Report: 记录删除行数/分母、百分比、新增失败数（必须为 0）。

---

## Phase 3 — 边界与逻辑漏洞

### T3.1 S1 远程 NDJSON + S4 LLM 流审计

- Covers: R3.1, R3.2, R3.3, R3.4
- Acceptance:
  - Verify: 产出 `specs/miles-morales-animal-man-dove/evidence/audit/S1.md`、`S4.md`；每面按 D1–D9 填矩阵（测试引用或 N/A+理由）；每面新增 ≥3 个对抗性测试；分别运行 `bun scripts/run-tests.mjs --package=packages/agent-core-v2`、`bun scripts/run-tests.mjs --package=packages/core`、`bun scripts/run-tests.mjs --package=packages/kosong`；对每个确认缺陷保存 fail-before 日志与修复后通过日志。
  - Pass: S1/S4 两个矩阵无空白格；新增测试全部通过；每个 fixed 缺陷可定位到测试路径；未修复项有状态与理由；S2/S3/S5–S9 作为 coverage plan（本 spec 不要求完整矩阵/测试）。
  - Evidence: `S1.md`、`S4.md`、新增测试文件、`specs/miles-morales-animal-man-dove/evidence/audit/fail-before/*.log`。
  - Report: 记录两面各维度的覆盖状态、新增测试数与 fixed 数。

### T3.2 S2 会话索引 + S6 并发/锁审计

- Covers: R3.1, R3.2, R3.3, R3.4
- Acceptance:
  - Verify: 产出 `specs/miles-morales-animal-man-dove/evidence/audit/S2.md`、`S6.md`；每面 D1–D9 矩阵完整；每面新增 ≥3 个对抗性测试；分别运行 `bun scripts/run-tests.mjs --package=packages/agent-core-v2`、`bun scripts/run-tests.mjs --package=packages/minidb`；保存 fail-before/after 日志。
  - Pass: 本任务为 coverage plan / follow-up（本 spec 只要求 S1/S4 + 一个面的 pilot；如实施，按原 acceptance：矩阵无空白格；新增测试通过；并发/锁场景不依赖真实 sleep 或平台时序；fixed 项有回归测试）。
  - Evidence: `S2.md`、`S6.md`、测试文件、日志。
  - Report: 记录覆盖状态、测试数、fixed 数与任何 N/A 理由。

### T3.3 S3 配置/策略 + S7 认证/重试审计

- Covers: R3.1, R3.2, R3.3, R3.4
- Acceptance:
  - Verify: 产出 `specs/miles-morales-animal-man-dove/evidence/audit/S3.md`、`S7.md`；D1–D9 矩阵完整；每面新增 ≥3 个对抗性测试；分别运行 `bun scripts/run-tests.mjs --package=packages/agent-core-v2`、`bun scripts/run-tests.mjs --package=packages/oauth`；保存 fail-before/after 日志。
  - Pass: 本任务为 coverage plan / follow-up（本 spec 只要求 S1/S4 + 一个面的 pilot；如实施，按原 acceptance：矩阵无空白格；新增测试通过；错误映射与 fail-closed 行为有断言；fixed 项有回归测试）。
  - Evidence: `S3.md`、`S7.md`、测试文件、日志。
  - Report: 记录覆盖状态、测试数、fixed 数。

### T3.4 S5 KAP 路由/WebSocket + S9 app-client 状态审计

- Covers: R3.1, R3.2, R3.3, R3.4
- Acceptance:
  - Verify: 产出 `specs/miles-morales-animal-man-dove/evidence/audit/S5.md` 与 `S9.md`；两面 D1–D9 矩阵完整；每面新增 ≥3 个对抗性测试（S5：未知事件、乱序/重复帧、等待中取消、错误映射；S9：会话切换竞态、过期响应、重连覆盖、不可用模型）；分别运行 `bun scripts/run-tests.mjs --package=packages/kap-server`、`bun scripts/run-tests.mjs --package=packages/app-core`、`bun scripts/run-tests.mjs --package=packages/app-client`。
  - Pass: 本任务为 coverage plan / follow-up（本 spec 只要求 S1/S4 + 一个面的 pilot；如实施，按原 acceptance：两个矩阵无空白格；新增测试通过；`apiSurface` 快照无意外变化；fixed 项有回归测试）。
  - Evidence: `S5.md`、`S9.md`、测试文件、日志、快照 diff（如有）。
  - Report: 记录两面覆盖状态、测试数、fixed 数。

### T3.5 S8 TUI 输入/流式审计

- Covers: R3.1, R3.2, R3.3, R3.4
- Acceptance:
  - Verify: 产出 `specs/miles-morales-animal-man-dove/evidence/audit/S8.md`；D1–D9 矩阵完整；新增 ≥3 个对抗性测试（流中键入、取消竞态、切会话、未知工具、宽度/转义）；运行 `cd apps/kimi-code && bun test --isolate test/tui`。
  - Pass: 本任务为 coverage plan / follow-up（本 spec 只要求 S1/S4 + 一个面的 pilot；如实施，按原 acceptance：矩阵无空白格；新增测试通过；无真实终端/时序依赖；fixed 项有回归测试）。
  - Evidence: `S8.md`、测试文件、日志。
  - Report: 记录覆盖状态、测试数、fixed 数。

### T3.6 Findings 汇总与覆盖声明

- Covers: R3.4, R3.5
- Acceptance:
  - Verify: 生成 `specs/miles-morales-animal-man-dove/evidence/audit/findings.json` 与 `specs/miles-morales-animal-man-dove/evidence/audit/coverage.md`；逐条核对每个 fixed 项有测试路径、每个 high/critical 项有修复或接受理由；检查残余未知清单。
  - Pass: findings 覆盖 S1/S4（+ 若完成的 pilot 面）；每条含 id、面、严重度、描述、`file:line`、测试、状态；所有 high/critical 为 fixed 或有明确 accepted-risk 理由；coverage.md 明确「不是全仓证明」并列出 S2/S3/S5–S9 的 coverage plan/未覆盖维度；JSON 可解析且顺序确定。
  - Evidence: `findings.json`、`coverage.md`。
  - Report: 记录按严重度/面/状态的计数与未解决 high 数（必须为 0 或有接受理由）。

---

## Phase 4 — 架构评审

### T4.1 包图与耦合分析

- Covers: R4.1, R4.4
- Acceptance:
  - Verify: `bun test scripts/test/package-graph.test.ts`；`bun scripts/audit/package-graph.mjs --json specs/miles-morales-animal-man-dove/evidence/architecture/graph.json`；运行 `bun run check:deep-imports`、`cd packages/agent-core-v2 && bun run lint:imports`、`bun run sherif`；把循环/越界/跨层依赖写入 `specs/miles-morales-animal-man-dove/evidence/architecture/coupling.md`。
  - Pass: fixture 测试覆盖 workspace 枚举（含嵌套 `apps/vis/server`、`apps/vis/web`）、边解析与环检测并通过；graph 覆盖全部 workspace（含嵌套 vis workspace）；每条边有来源文件；耦合报告列出环、越界边、跨层边及现有检查是否已禁止；三条检查命令退出 0。
  - Evidence: `graph.json`、`coupling.md`、检查日志。
  - Report: 记录 workspace 数、边数、环数、越界边数与检查结果。

### T4.2 架构评审报告

- Covers: R4.1, R4.2, R4.3
- Acceptance:
  - Verify: 产出 `specs/miles-morales-animal-man-dove/evidence/architecture/report.md`；逐条核对 ≥5 个发现是否有 `file:line`、影响、MVC、风险、决定；核对 ≥3 个被否决大方案及重新考虑条件；核对是否覆盖 R4.1 的五个方面。
  - Pass: 结构完整；所有 `file:line` 能在当前树定位；每个发现标 implement/defer；否决方案有理由与触发条件。
  - Evidence: `report.md`。
  - Report: 记录发现数、implement/defer 数、否决方案数与引用可解析数。

### T4.3 低风险重构（0–3 个）

- Covers: R4.2
- Acceptance:
  - Verify: 对每个 implement 项：完成改动，运行受影响包测试与 `bun run typecheck`；确认公共 API 快照无变化；在报告中记录 before/after 结构与验证命令。若为零项，逐项阅读 defer 理由。
  - Pass: 实施数 ≤3；每项无公共 API/行为变化且有测试证明；零实施时每个候选都有具体的闸门失败理由；不得为凑数做无关重构。
  - Evidence: diff、测试日志、`report.md` 的 implement 段。
  - Report: 记录实施数、每项测试结果与 API 快照检查结果。

---

## Phase 5 — 打磨与终验

### T5.1 Lint ratchet 与残留清理

- Covers: R5.2
- Acceptance:
  - Verify: `bun run check:lint`；读取 `scripts/checks/baselines/oxlint-ratchet.json` 的 findings 总数；读取 T0.3 `gates.json` 的 `ratchet.findings` 作为基线；`bun run scan:residue`；若修复了可安全修复项，按仓库规则更新 baseline 后重跑。
  - Pass: `check:lint` 退出 0；ratchet findings ≤ T0.3 `gates.json` 记录的值；baseline sha256 若变化，必须解释且只下降不上升；`scan:residue` 退出 0。
  - Evidence: `specs/miles-morales-animal-man-dove/evidence/final/lint.json`、ratchet 数值对比、residue 日志。
  - Report: 记录 ratchet before/after 与 residue 结果。

### T5.2 最终门禁、基准重跑与完整测试

- Covers: R1.2, R1.3, R2.1, R5.1, R5.3
- Acceptance:
  - Verify: 先运行根 `bun run build` 并记录 `apps/kimi-code/dist/main.mjs` 的 sha256 与构建时间；再运行 `bun scripts/perf/run-benches.mjs --manifest scripts/perf/bench-manifest.json --out specs/miles-morales-animal-man-dove/evidence/final/bench-final.json` 与 W1a 的 `startup.mjs --command "bun apps/kimi-code/dist/main.mjs --version" --repetitions 3 --runs 20 --artifact apps/kimi-code/dist/main.mjs --json .../startup-final-w1a.json`、W1b 的 `startup.mjs --command "<startup-command.txt 中的命令>" --repetitions 3 --runs 20 --artifact apps/kimi-code/dist/main.mjs --json .../startup-final-w1b.json` 最终采样（必须使用本次构建产物）；运行 `bun scripts/audit/loc.mjs --json specs/miles-morales-animal-man-dove/evidence/final/loc.json`；再依次运行 `bun run typecheck`、`bun run check:lint`、`bun run sherif`、`bun run scan:residue`、`bun run test`、`bun install --frozen-lockfile`，记录到 `specs/miles-morales-animal-man-dove/evidence/final/gates.json`；与 T0.3 对比。
  - Pass: 最终 bench 相对 T0.5 基线满足修订后的 R1.3（W1b ≥15% 或 `decisions.md` 的 ceiling；四个主 gate 至少两个 ≥1.5×，或 W4 + `decisions.md` 的 deviation；所有 production label/metric 回退 ≤5% 或 3 次重测噪声；comparator 记录不设门禁；W1a/W1b 的 `validRuns` 等于采样数且 exitCode 全为 0）；若不满足且无 `decisions.md` 的 deviation，T5.2 不通过，T5.4 仍须产出终报并明确标记 R1.3 未达成；若 W1a 这个未改动的快速路径相对 T0.5 漂移 >5%，视为环境漂移，必须记录并在同一条件下重跑后再判定；startup/bench 的产物 hash 与本次根构建一致；最终 LOC 已记录，`loc.json` 的 `missing` 记录已解释、after 总量包含新增未跟踪源文件且百分比使用 T0.2 分母；所有门禁命令退出 0，或失败集合 ⊆ T0.3 的 pre-existing failures；完整测试无新增失败；根 build 成功；frozen-lockfile 无变化（删除依赖导致的 lockfile 变化必须已在 T2.5 解释且当前检查通过）。
  - Evidence: `specs/miles-morales-animal-man-dove/evidence/final/bench-final.json`、`startup-final-w1a.json`、`startup-final-w1b.json`、`specs/miles-morales-animal-man-dove/evidence/final/loc.json`、`specs/miles-morales-animal-man-dove/evidence/final/gates.json`、构建产物 hash、完整测试日志。
  - Report: 逐条记录 bench/startup 结果、LOC、根 build + 6 条门禁命令的退出码、计数与新增失败数（必须为 0）。

### T5.3 文档一致性

- Covers: R5.4
- Acceptance:
  - Verify: 检查因本次行为/事实变化而受影响的 `DEVELOP.md`、`CONVENTIONS.md`、`AGENTS.md`、包级指南；`git diff -- AGENTS.md DEVELOP.md CONVENTIONS.md docs packages/*/AGENTS.md apps/*/DEVELOP.md`；运行 `bun run check:lint`（含 instructions 检查）。
  - Pass: 只更新实际失真的文档；不新增无主文档；命令/路径/清单与代码一致；instructions 检查通过。
  - Evidence: 文档 diff 摘要、check:lint 日志。
  - Report: 记录更新的文档与原因；未更新项说明为何无需更新。

### T5.4 五条诉求终报

- Covers: R0.1, R0.2, R5.5
- Acceptance:
  - Verify: 产出 `specs/miles-morales-animal-man-dove/evidence/final/report.md`；逐条核对五个 section（性能、缩减、边界/漏洞、架构、打磨）是否含「做了什么、实测结果、与字面目标差距、证据路径、未完成项」；核对数值是否与 `bench-final.json`、`startup-final-w1a.json`、`startup-final-w1b.json`、`loc.json`、`findings.json`、`gates.json` 一致。
  - Pass: 五个 section 完整；每个数值可在最终证据文件中找到；明确写出 100× 与 50% 的实测差距；未完成项有原因；无无证据的结论；若 R1.3 未达成，终报仍须产出并明确标记，整体 spec 不通过；R2.5 的 50% 差距是预期结果，只要求诚实报告实测比例与原因，不作为通过门槛。
  - Evidence: `report.md`。
  - Report: 记录五条诉求的达成状态与数值一致性检查。

### T5.5 工作区清理与最终状态审计

- Covers: R0.3, R0.4, R5.1
- Acceptance:
  - Verify: `git status --porcelain=v1 > specs/miles-morales-animal-man-dove/evidence/final/git-status.txt`；对 T0.1 记录的每个 pre-existing modified/untracked 文件重算 `sha256sum` 并与 `user-state.sha256` 对比；对 hash 变化的 pre-existing 文件，在 `spec-touched-user-files.md` 登记 `git diff -- <path>` 与 spec 的编辑说明（不复制用户文件内容，不生成 user-state 内容副本）；检查本 spec 新增的临时文件/目录是否已删除，并用 `find .tmp -type f | sort` 与 `specs/miles-morales-animal-man-dove/evidence/baseline/tmp-files.txt` 对比，确认 pre-existing `.tmp/` 文件未减少、未新增本 spec 的临时文件；确认没有启动的服务器/后台任务残留（`netstat -ano` 检查相关端口，若有）；检查深审改动是否只落在 R0.3 列出的核心包（含 `packages/kosong`、`packages/minidb`、`packages/oauth`），`apps/desktop`、`apps/vscode`、`apps/vis`、`docs` 是否只有卫生级改动或未改动。
  - Pass: 未被本 spec 触碰的 pre-existing 文件 hash 与基线一致；每个 hash 变化的 pre-existing 文件都列入 `spec-touched-user-files.md`，diff 只包含 spec 声明的编辑并保留用户的基线改动；本 spec 新增/修改的文件全部在 `spec-created-files.txt` 或其后续更新中；没有本 spec 新增的 `.tmp/` 或临时脚本，pre-existing `.tmp/` 保持原样；深审改动不越出 R0.3 的核心包范围；无后台进程；证据目录完整且未复制用户文件内容。
  - Evidence: `specs/miles-morales-animal-man-dove/evidence/final/git-status.txt`、清理清单。
  - Report: 记录新增/修改/删除文件是否都能对应到 spec 台账，以及是否有用户修改丢失。
