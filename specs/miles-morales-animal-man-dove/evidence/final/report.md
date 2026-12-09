# 五条诉求终报（T5.4，修订后的 R1.3）

最终树：`apps/kimi-code/dist/main.mjs` sha256 `2b66825c35999fd6f9d7613d3fe809d9c6af2cf402c4acfa47429f4d6f073cf2`。数字均可在 `evidence/final/{bench-final.json,startup-final-w1a.json,startup-final-w1b.json,loc.json,gates.json}` 与 `evidence/perf/noise-retests.md` 中找到。

## 1. 性能（字面目标 100×）

做了什么
- W4 会话列表：`collectAuthoritative` 复用 `mapBounded` 16 路并发读取（`packages/agent-core-v2/src/app/sessionIndex/sessionIndexService.ts`）。
- W1b：doctor 实现拆成独立动态 chunk，启动器按 argv 直接加载（`apps/kimi-code/src/main.ts`、`src/cli/sub/doctor.ts`、`doctor-command.ts`）。
- W2：`isEmptyOutputText` 去重复 trim（`packages/agent-core-v2/src/agent/contextMemory/toolResultRender.ts`），其余按 profile 判断剩余成本不可约。
- W3/W6：按 profile 判断剩余成本不可约，未做产品改动；W6 bench 扩到 80,001 records/13.8MB 以满足 R1.1，并加 `KIMI_BENCH_W6_ITERATIONS` 以便同规模对照。

实测（T0.5 → final）
- W4 `session.list.p50` 376.534 → 35.826ms = **10.510×**；p95 10.679×；即时 before 8.40×。
- W1b 428.373 → 398.896ms = **1.074×**；W1a 45.949 → 46.878ms = 0.980×。
- W2 gate 0.856 → 0.804ms = 1.065×；W3 `search.terms.400` 0.116 → 0.0957ms = 1.212×；W5 frame 0.992 → 0.964ms = 1.029×。
- W6 同规模对照（50,001 records）6.814 → 6.262ms = 1.088×；官方 80k 版本为 10.218ms，仅因 workload 变大，不是回退。
- 生产 label：W2 最差 0%；W3 六次重测 18 样本（terms +1.80%、literal +6.77%、page1 -4.72%、page10 +6.20%，搜索生产代码零改动；final 的 page1 单次 0.1285 是离群值，18 样本对 T0.5 为 1.007×）；W5 生产 label 均 ≤5%；W1a 0.980×。

与 100× 的差距
- 最好成绩 W4 10.510×。固定成本（进程启动、11.1MB 引擎模块加载、真实文件 I/O、搜索 worker 往返）使剩余加速空间有限；见 `evidence/perf/why-not-100x.md`。
- 修订后的 R1.3 满足：W1b profile-backed ceiling、W4 + 已批准的 W4-only deviation、生产 label ≤5% 或噪声重测证明。**100× 未达成**。

## 2. 缩减（字面目标删一半）

- 分析器（`scripts/audit/dead-code.mjs`）扫描后 2,197 个候选：unreferenced exports 56、unused files 38、unused deps 60、internal-only 1,195、test-only 564、user-state 284。
- Tier A 56 个，全部删除：pilot 20 个（T2.4）+ Batch C 剩余 36 个（T2.5 follow-up），共 31 个文件，含删除 `hover-row.ts`；每项删除前 `git hash-object` == HEAD、`git grep` 零引用。
- 最终 LOC 803,886 → **803,431 行（-455 行，0.0566%）**；导出面保持 36 packages / 133 entries / 2,021 targets / 20,419 symbols，零符号增删（`export-surface-after-batchC.json`）。
- 50% 未达成：要删 ~400k 行才能到一半，而仓库没有同样体量的死代码；2,197 个候选中大量是 internal-only/test-only/user-state，按 R2.3 保留。剩余 unused files (38)、unused deps (60) 与 Tier B 为 follow-up。
- 证据：`evidence/dead-code/{ledger.md,preservation.md,pilot-hash-check.txt}`、`evidence/final/loc.json`、`evidence/dead-code/export-surface-after-batchC.json`。

## 3. 边界与逻辑漏洞

- S1 远程 NDJSON：D1–D9 矩阵（`evidence/audit/S1.md`）；新增 4 个对抗测试（半帧 EOF、非法 JSON、非法 UTF-8、重复 response id），`test/remote/protocol.test.ts` 23 pass。
- S4 LLM 流：D1–D9 矩阵（`S4.md`）；新增 5 个测试（split tool-call args、usage-only、delta 后错误、`[DONE]` 无换行、重复 finish），`test/llm/delta/adversarial.test.ts` 5 pass。
- 确认并修复 1 个真实缺陷（F-001，medium）：`scripts/audit/package-graph.mjs` 的嵌套 workspace 归属错误，`apps/vis/server`/`apps/vis/web` 的源码边被归到 `apps/vis`；fail-before 日志 1 fail，修复后 3 pass。
- 2 个 low accepted-risk（S1/S4 D8 资源上限测试缺失）；`findings.json`/`coverage.md`。
- 不是全仓证明：S2/S3/S5–S9 只有 coverage plan。

## 4. 架构评审

- 包图：36 workspaces / 1,911 edges / **0 cycles**；嵌套 vis 归属已修复；deep-imports、agent-core-v2 lint:imports、sherif 全部 0（`evidence/architecture/{graph.json,coupling.md}`）。
- `report.md`：6 个发现（2 implemented：W4 `mapBounded`、package-graph 最长前缀；4 deferred），4 个被否决的大方案（100× 重写、删一半代码、engine config-only 入口、逐命令懒注册）。
- T4.3 低风险重构实施 1 项（W4），无公共 API 变化。

## 5. 打磨

- 最终门禁（`evidence/final/gates.json`）：`check:lint` 0（ratchet 40,634 / 删除后只下降）、sherif 0、residue 0、install 0；根 `build` exit 1 仅既有 node-sdk dts；根 `typecheck` exit 2 仅既有 remote-control TS2367。
- 全量 `bun run test`：Batch C 之前的那次**跑完 35 个包**：28 通过，7 失败（acp-server、agent-core-v2、app-components、app-composer、kap-server、kimi-code、kimi-code-sdk），失败集合是 pre-change 基线（`evidence/baseline/logs/test.log`，123 个唯一失败）的严格子集（final 119，final-only = 0）。Batch C 之后的最终全量运行在 node-sdk 的 1s 预算处中止（已知 flaky）：121 个唯一失败，仍是同一基线的子集，**零新增测试失败**；未跑到的包由 Batch C 包级测试覆盖（desktop 0；vscode 仅既有 30s init-command flake；migration-legacy/minidb/repo-scripts/app-client 0；kap-server/node-sdk 为既有失败组）。
- 用户状态：91 个 pre-existing 文件重算 hash，只有 `sessionIndexService.ts` 与 `oxlint-ratchet.json` 变化，二者已登记；无用户文件丢失。无新增 `.tmp` 文件/临时脚本。
- 文档：`DEVELOP.md` 的 benchmark 命令已更新；其余文档无需改动，`check:lint` 的 instructions 检查通过。

## 结论

修订后的 R1.3 满足（W1b ceiling + W4 10.510× + approved deviation + 噪声重测）。字面 100× 与 50% 均未达成，已在上面给出实测差距与原因。边界审计为 S1/S4 + package-graph，其余面是 coverage plan，不是全仓证明。
