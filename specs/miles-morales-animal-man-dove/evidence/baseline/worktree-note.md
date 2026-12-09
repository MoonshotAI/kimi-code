# 工作区基线说明

基线时间：2026-12-08（Asia/Shanghai）。

已记录：

- `git-status.txt`：`git status --porcelain=v1` 的完整输出（92 条，含 `??`）。
- `user-state.sha256`：91 个 pre-existing modified/untracked（非 ignored）文件的 sha256；未复制文件内容。
- `user-state-meta.txt`：上述文件的 size、mtime、status 与路径。
- `tmp-files.txt`：pre-existing `.tmp/` 的文件清单。
- `spec-created-files.txt`：本 spec 新建文件的登记表（随实现更新）。
- `spec-touched-user-files.md`：本 spec 触碰的 pre-existing 用户文件台账（初始为空）。

与本次工作可能重叠的 pre-existing 修改（来自 git status）：

- `apps/kimi-code/src/tui/**`（streaming、session-event、tool-call、btw 等）
- `apps/kimi-code/src/cli/**`、`apps/kimi-code/src/i18n/**`
- `apps/desktop/src/main/terminal/manager.ts`
- `scripts/checks/baselines/oxlint-ratchet.json` 之外的检查基线不在此列；实际以 `user-state.sha256` 为准。

保护规则：

1. 不执行 `git reset`、`git checkout --`、`git restore`、`git stash`、`git clean`、rebase、commit、push。
2. 任何 spec 触碰的 pre-existing 文件必须登记到 `spec-touched-user-files.md`，并说明 spec 的编辑。
3. 删除候选必须是未被用户修改的 tracked 文件（`git hash-object` == `git rev-parse HEAD:<path>`），且不在 `user-state.sha256` 中。
4. `.tmp/` 的 pre-existing 文件保持原样；本 spec 新增的临时文件必须清理。
