# Spec Preflight Review

- draft sha256: 9048329a233870041c203e4e79439dd9a59968b529b466314b0772062821a783
- verdict: passed
- summary: The revision fixes the prior blocking LOC-coverage defect: R2.1 and design §2.2 now enumerate non-ignored untracked workspace source files in both baseline and after, keep the T0.2 baseline as the fixed denominator, and handle missing tracked paths. The cited S1–S9 files, the W2/W5 bench labels, the runnable bench scripts, `doctor config`, the package exports (including the agent-core-v2 and core `./*` wildcards), and DEVELOP.md's Build & Test Commands section all check out. The remaining findings are verification and consistency refinements that do not invalidate the plan or the user-confirmed calibration.

## Findings

- [suggestion] verification: R2.1 and design §2.2 hard-code a baseline of 4,212 files / 803,479 lines and a nested-vis delta of 82, but a Glob of apps/vis/{server,web}/src/**/*.{ts,tsx,vue} returns 81 files, so the provisional total is at least one file off; the draft already says T0.2's loc.json is the authoritative denominator. (required fix: Drop the hard-coded total or label it provisional/non-authoritative, and make T0.2's loc.json the only denominator before any percentage is reported.)
- [suggestion] verification: T0.2's Pass says baseline `missing` should be empty, but R0.4 says the worktree has substantial uncommitted changes; `git ls-files` lists tracked files deleted from the worktree, so a pre-existing deletion would make `missing` non-empty and fail T0.2 before the baseline is recorded. (required fix: Allow baseline `missing` entries that match T0.1's `git status`/user-state deletions; fail only on unexplained missing paths.)
- [suggestion] verification: T0.2b snapshots the export surface before T0.3's build; apps/kimi-code/package.json:25-27 points `bin` at `dist/main.mjs`, and `apps/kimi-code/dist/main.mjs` does not exist (Glob), so the bin entry cannot record exported symbols as the Pass requires and a stale artifact could confound the before/after comparison. (required fix: Build apps/kimi-code before T0.2b and record the artifact hash, or define `bin` entries as path-only and exclude them from symbol comparison.)
- [suggestion] verification: T0.3 and T5.1 say to read the 'findings total' from scripts/checks/baselines/oxlint-ratchet.json, but the file is a rule-to-file-to-count map with no total field; scripts/checks/ratchet.mjs:116-125 computes the total and lines 259-261 print it. (required fix: Record the total from the check:lint/ratchet output or state the sum computation in both tasks.)
- [suggestion] verification: T1.5 changes production W4/W6 paths but its Verify/Pass omit a typecheck, while design §3.2 requires a package typecheck per optimization batch and T1.3/T1.4 include `bun run typecheck`. (required fix: Add `bun run typecheck` (or the package tsc) to T1.5's Verify and Pass.)
- [suggestion] scope: Design §9 says '8 个面 × 9 维' while R3.1/T3.6 define nine surfaces S1–S9; design §4.1 lists nine analyzer fixtures while T2.1 requires thirteen; design §8 calls bench-manifest.json a 'W1–W6 清单' while design §2.4 says W1a/W1b are not in the runner manifest. (required fix: Align the surface count (9), the analyzer fixture list (13), and the manifest description (W2–W6 with a separate W1 startup entry).)
- [suggestion] scope: R2.2's unused-dependency scan covers src, test, configs, tsconfig, package.json scripts/bin, bunfig, CI and root scripts, but not packages/*/scripts or apps/*/scripts; a dependency imported only by a workspace build script can be misclassified as unused, and T2.1's '仅 scripts/tools 使用的依赖' fixture only covers root-level tools. (required fix: Include the workspace script trees in the scan (or classify any hit there as protected/Tier B) and add a fixture for a workspace-script-only dependency.)
- [suggestion] scope: R2.2 excludes all `specs/**` from reference scanning while also promising that symbols referenced only by untracked user files become Tier B; a user's untracked source file under `specs/` (outside the evidence tree) would not protect the symbol, so a Tier A candidate could be misclassified. (required fix: Narrow the exclusion to this spec's evidence/analyzer output, or scan untracked source files outside that tree for references.)
- [suggestion] scope: Several tasks (T0.2b, T0.4, T0.4b, T1.3, T1.4, T1.5, T2.1, T2.6, T3.5) invoke `bun test` directly, bypassing the suite lock acquired in scripts/run-tests.mjs:18; design §9 says only one suite runs at a time. (required fix: Use scripts/run-tests.mjs / run-package-tests.mjs where possible, or document that these direct runs execute sequentially and never overlap a locked run.)
- [suggestion] verification: R5.1 compares `bun run test` against 'R0.6 记录的基线'; R0.6 is reproducibility, not test pass/fail counts. The recorded test baseline is T0.3's gates.json, and T5.2 already compares against T0.3. (required fix: Point R5.1 at T0.3 for test failures and keep T0.5 for performance.)
- [suggestion] scope: specs/miles-morales-animal-man-dove/spec-review.md carries an older draft hash (30c459...) and a blocked verdict, not the current draft (9048329a...); it is stale and can confuse the approval view. (required fix: Update/remove the stale review or mark it superseded and bind it to the current draft hash before showing the spec for approval.)
- [suggestion] verification: R1.2 requires recording the `dist/main.mjs` build time alongside the hash for W1a/W1b, but T0.5 records only the sha256; T5.2 records both, so the baseline evidence would miss a required field. (required fix: Add the build time to T0.5's Evidence/Pass or drop the requirement from R1.2.)

## Checked

- Read root package.json: workspaces (packages/*, apps/*, apps/vis/server, apps/vis/web, docs), gates, build/test scripts.
- Read apps/kimi-code/package.json: bin dist/main.mjs, build, test:bench; confirmed apps/kimi-code/dist/main.mjs is absent via Glob.
- Read packages/agent-core-v2/package.json: './*' export, test:bench; packages/kap-server/package.json: test:bench and protocol exports; packages/core/package.json: './*' export.
- Read contextProjector.bench.ts: 'tool-exchange heavy history (6000 messages) > current (single-pass)' label and legacy comparators; runnable via test:bench.
- Read tui-frame.bench.ts and render-memo.bench.ts: spinner steady-state label, two distinct 'cached (warm)' labels, and 'uncached' comparators.
- Read searchService.bench.ts: bun:test file printing [baseline] JSON, matching design §2.4's reason for a new standalone W3 script.
- Read both bench harnesses: labels are 'describe > name' and output is '<label> <mean> ms/op', matching the proposed parser.
- Read apps/kimi-code/src/main.ts and the static import block of src/cli/main.ts: SSH askpass/exec-server pre-dispatch, --version fast path, dynamic CLI import, and static SDK/telemetry/pi-tui/commands imports.
- Read scripts/run-tests.mjs: suite lock at line 18 and --package support; read scripts/checks/ratchet.mjs totals/print logic and scripts/checks/baselines/oxlint-ratchet.json shape.
- Read DEVELOP.md's 'Build & Test Commands' section; globbed build/register-raw-text-loader.mjs.
- Globbed the S1–S9 cited paths, sessionIndexService.ts listRecent, and replayBuilder/fold.ts foldWireRecords; read packages/core/src/llm/AGENTS.md, packages/agent-core-v2/AGENTS.md and packages/kap-server/AGENTS.md.
- Globbed packages/agent-core-v2/docs/en/llm.md, apps/kimi-code/DEVELOP.md and .agents/skills/write-tui/SKILL.md.
- Read packages/kap-server/test/apiSurface.snapshot.test.ts: only the v1 route/meta snapshot, matching R2.4's '附加检查' claim.
- Read specs/miles-morales-animal-man-dove/decisions.md (three 2026-12-08 calibrations) and spec-review.md (stale hash 30c459...).
- Globbed apps/vis/{server,web}/src/**/*.{ts,tsx,vue}: 81 files; globbed apps/kimi-code/dist/main.mjs: no match.
- Grepped ts-morph (agent-core-v2 scripts/tests) and @moonshot-ai/vis-server usage in apps/kimi-code/src.
- not checked: the actual git status and whether the dirty worktree contains pre-existing tracked deletions.
- not checked: running the benches, profiles, gates or test suites; the 4,212 files / 803,479 lines total (only the nested-vis 81-file glob was verified).
- not checked: the actual AskUserQuestion exchange beyond decisions.md.
- not checked: full contents of every S1–S9 source file; only path existence and the cited guides were checked.
- not checked: whether 'doctor config' exits 0 in the current environment (the command's existence was confirmed by the prior review, not rerun here).
- not checked: bun --cpu-prof behavior on the bun:test bench.
