# Spec 触碰的 pre-existing 用户文件

初始为空。任何被本 spec 修改的 pre-existing modified/untracked 文件必须在此登记：

| path | 原因 | spec 的编辑 | 用户基线改动是否保留 |
|---|---|---|---|
| packages/agent-core-v2/src/app/sessionIndex/sessionIndexService.ts | W4/T1.5 会话列表优化需要修改 legacy 读取路径；该文件在 T0.1 已记录为 pre-existing modified | `collectAuthoritative` 改用 `mapBounded` 16 并发；`sessionIndexSource` import 增加 `mapBounded`；其余保持 | 是；只新增并发读取，未覆盖用户基线改动，`git diff HEAD` 保留完整差异。 |
| scripts/checks/baselines/oxlint-ratchet.json | Phase 0 需要把 ratchet 基线对齐当前树（spec 新增工具已清零；pre-existing WIP findings 需记录） | `bun scripts/checks/ratchet.mjs --update --allow-increase`；net findings 40851 → 40636 | 文件在 T0.1 已记录为 pre-existing modified；当前基线按当前树重写，包含用户 WIP 的 findings。T0.1 按 spec 不复制文件内容，因此无法逐字节恢复旧文本；`git diff HEAD` 保留从 HEAD 到当前的完整差异。 |
