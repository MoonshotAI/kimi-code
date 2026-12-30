# Changesets

本仓库用 [changesets](https://github.com/changesets/changesets) 管理 npm 包的版本和发布。

## 怎么写 changeset

什么改动要写、写给哪个包、版本升级级别和措辞，都见 [changeset 技能](../contributing/skills/gen-changesets/SKILL.md)。哪些工作区包不参与发版，写在 [`config.json`](config.json) 里。

## 前提：npm Trusted Publishing（OIDC）

发布使用 npm 的 **Trusted Publishing**，基于 OIDC，不需要 `NPM_TOKEN`。

只有 `@moonshot-ai/kimi-code` 会发布到 npm。它在 npm 上的 [trusted publisher](https://docs.npmjs.com/trusted-publishers) 配置如下：

- Organization：`MoonshotAI`
- Repository：`kimi-code`
- Workflow：`release.yml`
- Environment：留空

## 从开发到发版

### 1. 完成功能或修复

照常写完代码、测试和文档，然后按 [changeset 技能](../contributing/skills/gen-changesets/SKILL.md)判断要不要写 changeset。

### 2. 生成 changeset

在仓库根目录运行：

```sh
pnpm changeset
```

按提示选择包和版本升级级别，再填写描述。命令会生成一个 `.changeset/*.md` 文件，要和代码一起提交。

### 3. 提交 changeset

```sh
git add .changeset/
git commit -m "chore: add changeset for package release"
git push
```

提交信息遵循 Conventional Commits。

### 4. CI 生成发版 PR

changeset 先在 `main` 上累积。发版时，从选定的提交创建 `release/<cycle>` 分支。每次推送到这个分支，`changesets/action@v1` 都会创建或更新它的发版 PR。

生成发版 PR 时会做这些事：

- 运行 `node scripts/version-release.mjs`。它调用 `changeset version` 升级版本、更新变更记录，并写出发布时要用的 `.changeset/release-plan.json`。
- 删除已经用掉的 `.changeset/*.md` 文件。
- 把 PR 标题设为 `ci: release packages`。

CI 工作流也会在发版分支和发版 PR 上运行，但发布不等它的结果，因为发版工作流会自己跑单元测试。

也可以在发版分支上手动运行 **Release** 工作流，直接执行发版流程。要指定某个提交时，填写可选的 `sha`。

### 5. 合并发版 PR

合并前，把发版 PR 和 CLI、桌面端的变更记录预览放在一起审。

发版 PR 合并到 `release/<cycle>` 后，发版工作流先在这个提交上跑单元测试，通过后才发布。普通推送不会触发发布。发布 npm 包时依次执行：

- `pnpm install --frozen-lockfile`
- 构建要发布的包和它的依赖
- `pnpm changeset publish`

包通过 npm Trusted Publishing 发布，同时创建 GitHub Release。

**中途失败时**，在发版分支上手动运行 **Release**，需要时填写原来的 `sha`。它会继续使用同一个发版提交，不用回退分支。

**VS Code 扩展**使用同一个发版提交，也要先通过发版工作流里的测试。哪个市场还没有这个版本，就发布到哪个市场。推送到 `main` 不会发布扩展。只想重试或补发扩展时，在 `release/*` 分支上手动运行 **Publish VS Code extension**，需要时填写 `sha`，这个提交必须已经在该发版分支上。发布前仍会打包、校验 VSIX，并运行扩展宿主的冒烟测试。

**文档站**在 CLI 产物上传完成后，由 `main` 上的文档工作流部署，结果要单独查看。

发版完成后，把版本号、变更记录、lockfile 和已删除的 changeset 同步回 `main`，保留 `main` 上后来的改动。这一步不会发布任何东西。

## 参考

- [changesets 文档](https://github.com/changesets/changesets)
- [changesets GitHub Action](https://github.com/changesets/action)
- [npm Trusted Publishing 文档](https://docs.npmjs.com/trusted-publishers)
