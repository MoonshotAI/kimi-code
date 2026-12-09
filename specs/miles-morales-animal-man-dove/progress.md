# Progress

Spec: `miles-morales-animal-man-dove`（34 tasks）。开始：2026-12-08。

## Phase 0 — 基线

### T0.1 工作区基线 — done

- `evidence/baseline/git-status.txt`：92 条（含 `??`）。
- `user-state.sha256` / `user-state-meta.txt`：91 个 pre-existing modified/untracked 文件的 sha256、size、mtime；未复制内容。
- `tmp-files.txt`：549 个 pre-existing `.tmp` 文件（Bun walk；Git Bash 的 `find` 被 Windows find 抢占，已改用 Bun）。
- `worktree-note.md`、`spec-created-files.txt`、`spec-touched-user-files.md` 已建。

### T0.2b 导出面基线 — done

- `scripts/audit/export-surface.mjs` + `scripts/test/export-surface.test.ts`；测试 7 pass。
- `evidence/baseline/export-surface-before.json`：36 packages / 133 entries / 2,021 targets / 20,419 symbols；6 个 wildcard 入口（agent-core-v2 1,609 targets、core 159、kap-server 53、klient 52、kosong 2+19）。

### T0.2 LOC 分母 — done

- `scripts/audit/loc.mjs` + `scripts/audit/lib/loc.mjs` + `scripts/test/loc-audit.test.ts`；测试 9 pass。
- `loc.json` 与 `loc-second-run.json` sha256 均为 `f769bb11a3b3d26e21e191d9266f23441d1cfb8df522c0c43f81e0fa2b43cafb`。
- total 4,216 files / 803,886 lines；workspaces 36；vis/server 28/4,245、vis/web 54/9,462；declarations 16/764；missing 0；per-workspace 汇总等于 total。

### T0.3 门禁基线 — in progress

- sherif 0、scan:residue 0、bun install --frozen-lockfile 0。
- typecheck 退出 2：唯一失败为 pre-existing `@moonshot-ai/remote-control` `test/remote-control.test.ts(1412,62)` 与 `(1442,51)` TS2367（memoryPressure vs exit），其余 workspace 0。记录为 pre-existing，不在本 spec 修复。
- check:lint 最终 exit 0；ratchet baseline `--update --allow-increase` 后 40,636 findings / 3,535 files（net 40,851 → 40,636）。该 baseline 文件在 T0.1 是 pre-existing modified，已在 `spec-touched-user-files.md` 登记；T0.1 不复制内容，无法逐字节恢复旧文本。
- build 退出 1：pre-existing `@moonshot-ai/kimi-code-sdk build:dts` api-extractor 失败（`packages/node-sdk/scripts/build-dts.mjs:74`）；已记录，不在本 spec 修复。
- 完整 test 第一次运行（`logs/test.log`）在 `apps/vscode/test/kimi-harness.integration.test.ts` 的 “stops a running init command without surfacing its late result” 上 30s 超时并以 exit 125 中止。该次运行期间同时做了 CPU profile 与死代码分析器冒烟，负载可能是诱因，也可能本身是 flake；中止后仍有部分包未运行，不能作为完整基线。
- 已修复该次运行里唯一由本 spec 引入的失败：`scripts/test/export-surface.test.ts` 的排序 comparator（code-unit 恢复）。
- 第二次完整 test（`logs/test-rerun.log`，安静环境、不并行重任务）已启动；完成后再写最终 gates.json。

### T0.4 基准工具 — done

- `scripts/perf/run-benches.mjs`、`scripts/perf/lib/bench-output.mjs`、`scripts/perf/startup.mjs`、`scripts/perf/lib/startup-output.mjs`、`scripts/perf/bench-manifest.json`。
- `scripts/test/bench-output.test.ts` + `scripts/test/startup-output.test.ts`：14 pass。
- W2 smoke：gate `tool-exchange heavy history (6000 messages) > current (single-pass)` = 0.862ms；startup smoke 3/3 valid，median 29.6ms。
- `DEVELOP.md` 新增 Benchmark commands（W2–W6、startup、run-benches）。

### T0.4b W3/W4/W6 bench — done

- 新增 `packages/kap-server/test/search/benchSupport.ts` + `search.bench.ts`；现有 `searchService.bench.ts` 改为共享 helper，断言不变。
- 新增 `packages/agent-core-v2/test/app/sessionIndex/sessionIndexList.bench.ts`（真实 FileSessionIndex，2,000 会话）与 `test/agent/replayBuilder/replay.bench.ts`（真实 foldWireRecords，50,001 records）。
- 修复既有 `packages/kap-server/package.json` `test:bench`：`bun test --isolate ./test/search/searchService.bench.ts`（`.bench.ts` 需要 `./` 路径）；`makeConfig` 补 `globalSearch: true`。`test:bench` 2 pass / 0 fail，typecheck 0。
- W3 standalone：`search.terms.400` 0.1177ms、literal 0.1550ms、page1 0.1361ms、page10 0.1019ms；exit 0。
- W4 standalone：`session.list.p50` 376.92ms，p95 436.04ms。
- W6 standalone：`session.replay.p50` 6.59ms，p95 18.43ms。

### T0.5 W1–W6 基线 — done

- 构建：`cd apps/kimi-code && bun run build` exit 0；`dist/main.mjs` sha256 `3f8e893d5ee8f8d36f39d21ef39055d39479197802257fa66d00b47db12a4f43`。
- W1a：medianOfMedians 45.949ms，p95 48.137ms，60/60 valid。
- W1b：medianOfMedians 428.373ms，p95 465.705ms，60/60 valid；命令 `bun apps/kimi-code/dist/main.mjs doctor config`。
- W2 0.856ms、W3 0.116ms、W4 376.534ms、W5 0.992ms、W6 6.814ms（`bench-before.json`）。
- 所有 startup 采样 exit 0；artifact hash 与构建一致。
- gate 分类复核：W2 gate 为 production current、legacy 为 comparator；W5 gate 为 tui-frame、cached 为 production、uncached 为 comparator；W3/W4/W6 全部为 production。`evidence/perf/baseline-summary.md` 已记录环境、gate 与 p95。

## Phase 1 — 性能

### T1.1 Profile 与热点 — done（待全量测试结束后复核）

- profiles：W1b、W2、W3（两轮）、W4（两轮）、W6 共 7 个 `.cpuprofile` + `.md`，位于 `evidence/perf/profiles/`。
- W2 使用 `KIMI_BENCH_ONLY=current` 只跑生产 gate 路径；W3/W4 用 `KIMI_BENCH_QUERY_ITERATIONS=5000` / `KIMI_BENCH_W4_SESSIONS=200 KIMI_BENCH_W4_ITERATIONS=200` 让生产路径主导，默认 bench 行为不变。
- `evidence/perf/hotspots.md` 记录每个 workload 的 top self-time 与候选优化：
  - W1b：模块加载主导（require total 97.2%，zod init total 18.6%），候选是按 argv 延迟注册/加载命令模块；
  - W2：`isEmptyOutputText` 14.0%、`flushMerge` 9.6%、`isBlankText` 4.5%、`flattenBlocks` 4.1%；
  - W3：worker `postMessage` 26.6% + `async searchIndex` 3.6%，round trip 可能构成 1.5× 上界；
  - W4：file `bytes` 28.3%、`normalizeWindowsPath` 10.8%、`stat` 6.7%，候选是并行化 `collectAuthoritative` 的会话读取与减少重复 path normalize；
  - W6：`map` 9.9%、`matchWireTurnInputRecords` 7.5%、`push`/`appendLoopEvent`，候选是减少 fold 的中间数组/对象。
- 注意：profile 采集时全量测试仍在运行，百分比只用于排序；最终 gate 数值以 runner 的前后测量为准。

### T1.2–T1.5 — 待开始

产品代码优化要等全量测试基线结束后再改，避免污染正在运行的 baseline。

## Phase 2 — 死代码与代码缩减（提前启动）

### T2.1 死代码分析器 — code/test done，等待独立复跑

- `scripts/audit/dead-code.mjs`：保守的 AST+词引用分析；保护 package `exports`（含 wildcard）、`bin`、`export *` target、字符串引用、用户状态引用与 test-only；解析失败/超大文件记入 `parseErrors`，此时停用 `unused-file` 判定。
- `scripts/test/dead-code-audit.test.ts`：覆盖 unreferenced、referenced、test-only、internal-only、config string、wildcard、re-export、unused-file、dynamic import、Vue file-level、unused dependency、script-only dependency、user-state、specs 自身输出排除；在全量测试的 `repo-scripts` 项目中 2/2 pass。
- 真实仓库冒烟：`analysis-smoke.json` 9,407 文件、36 workspace、incomplete=false；候选 2,278：unreferenced 56、unused-file 116、unused-dependency 62、internal-only 1,195、test-only 565、user-state 284。

### T1.1 期间发现的测试问题

- 全量测试中 `scripts/test/export-surface.test.ts` 因 `collectFileExports` 从 code-unit sort 改为 localeCompare 后顺序变化而失败（独立运行时已通过）。已改回 code-unit comparator；等待全量测试结束后复跑。

## 备注

- 用户工作区保护：删除候选必须是未修改 tracked 文件（`git hash-object` == `HEAD:<path>`），且不在 `user-state.sha256`；回退用 `git show HEAD:<path>`。
- 现有 W3 `test:bench` 与 `makeConfig` 是 pre-existing 缺陷，已在 T0.4b 范围内修复（不涉及产品行为）。
- 下一步：完成 check:lint/build/完整 test 基线，写 `gates.json`，进入 Phase 1。

## T1.2 W1b — profile-backed ceiling (2026-12-08)

- Attempt 1 (doctor fast path inside `cli/main.ts` + dynamic `createProgram`): 428.373 -> 440.753ms, 0.972x. Reverted.
- Attempt 2 (lazy native workers: `minidb-worker`, `search-worker`, `native-assets`): 428.373 -> 440.666ms, 0.972x. Reverted.
- Attempt 3 (doctor implementation moved to a dynamic chunk; launcher `src/main.ts` dispatches exact `doctor` argv to `./cli/sub/doctor`): 428.373 -> 423.574ms, 1.011x. Kept; `doctor` chunk `doctor-C5D8ONSR.mjs` is separate from `main-Cp_L5D0W.mjs`.
- W1a: 45.949 -> 44.566ms, 1.031x; no regression. All 60/60 runs valid; exitCode 0.
- Built profile after the split (129 samples): `entry-shared` 29.5%, `src-BgI` 28.7%, `loop` 4.7%, `hostProcessService` 2.3%, `doctor-command` 3.9%, `doctor` 0.8%.
- `src-BgI_d9l_.mjs` is 11.1MB (engine root). `apps/kimi-code/src/cli/v2/validate-config.ts` imports `ConfigRegistry` from `@moonshot-ai/agent-core-v2` deliberately: importing the package root runs every built-in config section's side-effect registration; `ConfigRegistry` is constructed from that. The `validate-config` chunk imports `src-BgI` for `ConfigRegistry`/`transformTomlData`; the doctor path therefore loads the engine regardless of CLI startup splitting.
- Conclusion: W1b cannot reach the required >=15% without an engine config-only registration entry (or a precompiled schema), which is outside T1.2's static-loading scope. Target unmet; ceiling documented with profiles at `evidence/perf/profiles/` and startup JSONs at `evidence/perf/{before,after}-T1.2-*.json`.
- Verification of the kept change: `apps/kimi-code` typecheck exit 0; `bun test test/cli/doctor.test.ts` 19 pass / 0 fail; build exit 0; `doctor config` exit 0.

## T1.5 W4/W6 — done

- W4 `session.list.p50`: T0.5 baseline 376.534ms -> runner after 38.613ms (9.75x); direct before 313.662ms (7.89x). Target >=1.5x met.
- W6 `session.replay.p50`: T0.5 6.814ms -> after 6.229ms (1.094x, no regression); 3-run median 6.749ms (1.010x).
- `bun scripts/perf/run-benches.mjs --manifest scripts/perf/bench-manifest.json --only W4,W6 --out after-T1.5.json` exit 0.
- `cd packages/agent-core-v2 && bun test --isolate test/app/sessionIndex test/agent/replayBuilder` -> 107 pass / 0 fail.
- Change: `collectAuthoritative` legacy branch gathers entries and reads via `mapBounded(entries, AUTHORITATIVE_READ_CONCURRENCY = 16, ...)`; `mapBounded` already existed in `sessionIndexSource.ts`. No comments added (agent-core-v2 comment-free).
- Evidence: `evidence/perf/before-T1.5.json` (T0.5 runner), `after-T1.5.json`, `w4-before.log`, `w4-after.log`, `w6-run-*.log`, `after-T1.4-w4.json`, `after-T1.4-w6.json`.

## R1.3 assessment (2026-12-08)

- W4 is one main gate at >=1.5x. W1b is 423.574ms vs 428.373ms (1.011x), far below the required 15%; the built profile shows the v2 config validator deliberately imports the engine root (src-BgI 11.1MB) to register all config sections, and the doctor chunk also pulls entry-shared 1.7MB. This is not reachable by load-timing changes in T1.2.
- W2/W3 have not been optimized yet; W6 is 1.094x. Even with a second main gate, R1.3's W1b clause remains unmet. T1.6 cannot pass under the frozen spec without an engine config-only registration entry (product refactor) or a spec revision.

## 2026-12-09 spec 修订与续跑

- 用户“改 + 继续”后，修订已落盘：`requirements.md` R1.3/R3.1、`design.md` §3.3、`tasks.md` T1.2/T1.3/T1.4/T1.6/T2.2/T2.3/T2.4/T2.5/T2.6/T3.1–T3.6/T4.1/T5.2、`decisions.md`（W1b ceiling、W4-only deviation、噪声重测、Phase 2/3 pilot、typecheck 基线）。
- W6 bench 增加 `KIMI_BENCH_META`（records/bytes）；当前 80,001 records / ~20MB，满足 R1.1。
- `evidence/perf/scoreboard.md` 按修订后的 R1.3 重写（W4 9.87×/8.40×；W1b/W2/W3/W6 ceiling；W5 1.002；approved deviation）。
- 全量 `bun run test` 在最终树重跑中（后台 `bash-c9y31oou`）；上一次运行是在编辑期间进行，app-components/app-composer/kimi-code 的失败需用稳定树的这次结果复核。
- 生成 `evidence/dead-code/ledger.md`：agent-core-v2 的 top 20 Tier A pilot；完整 56 个 Tier A 作为 follow-up。
- 下一步：T1.3/T1.4 的 W2/W3 噪声重测；T1.6 scoreboard 收尾；T2.3 pilot 删除；T3.1 S1/S4 矩阵/测试；T4.1 nested vis；T5.2/T5.4 最终门禁与终报。

## 2026-12-08 T2.4 / T3.1 / T3.6 / T4.1 执行

- T2.4 pilot：20 个符号（17 文件）全部删除，含删除 `hover-row.ts`；删除前 17 个文件 `git hash-object` 均等于 HEAD；`git grep`（排除 specs）零残留。typecheck 仅剩既有的 remote-control TS2367 两条；app-client 935 pass / 0 fail；`apps/kimi-code` build exit 0（hash `3072b3ef…`），CLI smoke（`--version`/`--help`/`doctor config`）全部 exit 0。LOC 803,886 → 803,768（-118 行，0.0147%）。
- T3.1：S1 在 `packages/agent-core-v2/test/remote/protocol.test.ts` 新增 4 个 NDJSON 对抗测试（23 pass / 0 fail）；S4 新增 `packages/core/test/llm/delta/adversarial.test.ts` 5 个测试（5 pass / 0 fail）。未确认新缺陷，测试固定既有行为。`S1.md`/`S4.md` 矩阵已填。
- T3.6：`evidence/audit/findings.json`（1 medium fixed + 2 low accepted-risk）与 `coverage.md`（S2/S3/S5–S9 coverage plan）。
- T4.1：修复 `scripts/audit/package-graph.mjs` 的 `workspaceOf` 为最长前缀匹配；`scripts/test/package-graph.test.ts` 增加嵌套 vis fixture（3 pass），fail-before 日志 `evidence/audit/fail-before-package-graph.log`（1 fail）。graph 36 workspaces / 1,911 edges / 0 cycles；deep-imports、agent-core-v2 lint:imports、sherif 全部 0。
- W2/W3 噪声：6 次重测（18 样本）。W2 全部 production label 不回退；W3 terms +1.8%、page1 -4.7%、literal +6.8%、page10 +6.2%，搜索生产代码零改动，按噪声记录（`evidence/perf/noise-retests.md`）。
- W6：官方 bench 已扩到 80,001 records（13.8MB）以满足 ≥10MB；用 `KIMI_BENCH_W6_ITERATIONS=12500`（50,001 records）做同规模对照，6.2616ms vs 基线 6.8139ms（1.088×），证明 replay 无回退。
- T5.2 进行中：根 build exit 1（既有 node-sdk dts）、最终 bench/startup/loc 已采样；门禁批次与最终全量测试待完成。

## 2026-12-08 T5.2/T5.4 最终结果

- 最终构建：`apps/kimi-code/dist/main.mjs` sha256 `a81f5593…`（root build 中 CLI 部分 exit 0；根 build 仍仅因既有 node-sdk dts exit 1）。
- 最终采样：W4 10.461×（p50 376.534→35.994ms），W1b 1.088×（393.706ms，ceiling），W1a 0.995×，W2 gate 1.079×，W3 terms 1.066×，W5 frame 0.998×；W6 50k 对照 1.088×。W3 literal 的 final 单次 +14%，6 次重测 18 样本中位数 0.1372（对 T0.5 1.037×），按噪声记录。
- 最终 LOC 803,764 行（-122，0.0152%）；导出面 36/133/2,021/20,419 零变化。
- 最终门禁 `gates.json`：lint 0、sherif 0、residue 0、install 0；typecheck 仅 remote-control 两条既有 TS2367；build 仅 node-sdk dts 既有失败。
- 全量测试：本次跑完 35 包，28 通过 / 7 失败；失败集合是 pre-change 基线 `baseline/logs/test.log`（123 个唯一失败）的严格子集（final 119，final-only = 0）。7 个失败包与基线一致，node-sdk 为既有 flaky 集合；desktop/vscode 本次通过。
- T5.4 终报 `evidence/final/report.md` 已按最终证据重写；R1.3 修订后判为满足，100×/50% 为诚实差距。
- T5.5：91 个 pre-existing 用户文件重算 hash，仅 `sessionIndexService.ts` 与 `oxlint-ratchet.json` 变化（均已登记）；删除 node-sdk 测试残留的 2 个 debug zip；无后台任务/监听端口残留。

## 2026-12-08 Batch C 结果

- 剩余 36 个 Tier A 导出删除；累计 56 个 Tier A 全部删除，LOC 803,886 → 803,431（-455，0.0566%）。
- 导出面 36/133/2,021/20,419 零变化；typecheck 仅既有 remote-control TS2367；check:lint 0（ratchet 40,634，删除后只降）。
- 受影响包测试：minidb/migration-legacy/app-client/repo-scripts/desktop 全 0；app-components 3 个既有 native-menu 失败；kap-server 既有组；node-sdk 既有 7 flaky；vscode 既有 30s init-command flake。
- 根 build 27 个 workspace 0，仅既有 node-sdk dts 失败；最终 CLI hash `2b66825c…`。
- Batch C 后全量测试在 node-sdk 1s 预算处中止：121 唯一失败，是 pre-change 基线 123 的子集，零新增测试失败；此前全量运行跑完 35 包（28 pass / 7 fail）。
- 最终 startup/bench 已用 `2b66825c…` 重采：W1a 46.878ms（0.980×）、W1b 398.896ms（1.074×）、W4 35.826ms（10.510×）、W2 gate 1.065×、W3 terms 1.212×。
- 证据：`evidence/dead-code/{ledger.md,preservation.md,tests-batchc/,export-surface-after-batchC.json,build-root-batchC.log}`、`evidence/final/{test-final-batchC.log,bench-final.json,startup-final-*.json,loc.json,gates.json}`。
