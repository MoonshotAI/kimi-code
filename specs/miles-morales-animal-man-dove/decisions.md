# 口径确认记录

日期：2026-12-08（Asia/Shanghai）。

来源：本 spec 授权会话中通过 AskUserQuestion 得到的三项选择。以下为问题与所选答案的原样记录；用户批准本 spec 即批准这三项口径。

1. 问：「性能提升 100 倍」和「删掉一半代码」这两个数字，按哪种口径作为 spec 的验收标准？
   答：意图化 + 实测下限（推荐）。

2. 问：这个 spec 的交付形态是什么？
   答：审计 + 有界修复（推荐）。

3. 问：审计与改动的范围如何取舍？
   答：全仓卫生 + 核心深审（推荐）。

解释：

- **意图化 + 实测下限** 表示 100×、50%、「所有漏洞」不作为字面通过标准；spec 承诺可验证的测量下限（见 R1.3）与逐面审计覆盖（见 R3），最终报告给出实测值与字面目标的差距。
- **审计 + 有界修复** 表示每项工作流同时产出证据与有界代码改动，不做核心架构重写。
- **全仓卫生 + 核心深审** 表示死代码/依赖/门禁/文档覆盖全部 workspace，性能与边界审计聚焦 R0.3 列出的核心包。

若本记录与 `requirements.md` 的编号需求冲突，以编号需求为准；口径本身以本记录为准。


## 2026-12-09 spec 修订（用户授权："改" + "继续"）

用户在 spec 冻结后明确要求"改"，并在 spec 模式退出后回复"继续"；据此批准以下修订，作为 R1.3/T1.2/T1.6/T5.2 的 deviation 依据：

- **W1b**：允许 profile-backed ceiling（doctor 的 v2 校验在 `apps/kimi-code/src/cli/v2/validate-config.ts:22` 导入 engine 根以注册全部 config section；`src-BgI` 11.1MB + `entry-shared` 1.7MB，约 58%），不要求 15%。
- **主 gate**：只要求 W4 ≥1.5×（实测 9.87×/8.40×）；W2/W3/W6 记 profile-backed ceiling；用户批准"仅 W4"的 deviation。
- **噪声**：W2/W3/W5 的 >5% delta 允许用同机同命令 3 次重测（median-of-medians）证明是噪声。
- **Phase 2/3**：改为有界 pilot——Phase 2 先做 top 20 Tier A + 一个包批次，完整 ledger/删除作为 follow-up；Phase 3 先做 S1/S4 + 一个审计面的完整 D1–D9 + ≥3 对抗测试，其余作为 coverage plan。
- **typecheck**：T1.3/T1.4 改为"相对 T0.3 无新增错误；remote-control TS2367 允许并点名"。

## 2026-12-08 最终采样偏差/噪声记录

- W6 workload：官方 bench 从 50,001 records/8.6MB 扩到 80,001 records/13.8MB，以满足 R1.1 的「records ≥50,000 且序列化 ≥10MB」。T0.5 基线是在 50,001-record 版本上测的，因此 80k 的 final（10.39ms）与基线不可直接比较；用 `KIMI_BENCH_W6_ITERATIONS=12500` 复现 50,001 records 做同规模对照：6.2616ms vs 6.8139ms = 1.088×，记录为无回退。T5.5/T5.4 以对照值判定 W6。
- W3 `search.literal.400`：final 单次 0.1626ms vs T0.5 0.1423ms = +14.26%；6 次同机同命令重测（18 样本）中位数 0.1372ms（对 T0.5 1.037×）。搜索生产代码在本次工作区零改动；按修订后的 R1.3「>5% 需 3 次重测证明噪声」记录为噪声，不作为回退。
- W5 `render memo — flat child render > cached (warm)`：final 单次 0.017ms vs 基线 0.016ms；3 次重测中位数 0.016ms（0%），按噪声记录。
- 上述三条是 T5.2 最终采样中的已知偏差/噪声判定，均写入 `evidence/perf/scoreboard.md` 与 `evidence/perf/noise-retests.md`。

## 2026-12-08 Batch C 收尾记录

- 剩余 36 个 Tier A 导出删除（`evidence/dead-code/ledger.md` 的 Batch C 表）；删除前 36 个文件 hash 均等于 HEAD，均不在 user-state。
- 级联删除：`getAvailableOpenInApps` 的内部 helper、`parseBuffer` 的 `readFrameAt`、`isTextBuildSegmentFile` 的 `path` import、`browserAutomationGeneration` 的 `getBrowserGeneration` import 等；typecheck 仅剩 remote-control 两条既有 TS2367。
- oxlint ratchet baseline 因删除而下调：40,636 -> 40,634 findings（只下降，不上升；`scripts/checks/baselines/oxlint-ratchet.json` 已在 `spec-touched-user-files.md` 登记）。
- 删除后重新运行受影响包测试与 `export-surface`、`loc`、全量测试；结果写入 `evidence/dead-code/tests-batchc/`、`evidence/dead-code/export-surface-after-batchC.json`、`evidence/final/`。
