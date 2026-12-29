---
name: write-pr
description: 在 kimi-code 仓库里创建或更新 PR 时使用：怎样写出审阅者一分钟之内能读完的描述，以及怎样上传截图和录屏。
---

# 写 PR 描述

让审阅者一分钟之内读完，就知道为什么改、改了什么、用户会感觉到什么变化。按 ASD-STE100 的思路写。

像同事之间说明一件事那样写，让没看过这段代码的人也能懂。内部的类名、函数名和实现步骤看 diff，评审过程看评论，都不用写进描述。

按 `.github/pull_request_template.md` 的各节来写。标题用英文的 Conventional Commit，描述用用户当前使用的语言。

- **背景与目标**：两三句话。修 bug 时写清根因，以及这是根本修复还是绕过。
- **截图与录屏**：改动涉及 Kimi Code 产品时，必须附上前后对比图，这是审阅者最看重的内容。左边是改动前，右边是改动后，每个场景一行。有动态效果时用 GIF，需要时在图上标注。纯工程改动不需要。
- **主要改动**：几条要点，讲办法和原因。
- **产品行为变更**：用户能感觉到的变化：之前怎样，现在怎样，影响谁，怎样恢复。改动前能用的配置、环境变量、命令行参数、旧会话和客户端请求，改动后结果变了也算，提示词的变化也算。用户没有办法恢复旧行为时，请维护者在 PR 中明确同意。
- **公开 API 变更**：写包对外的接口变化，按包分开，包名写到 `pi-tui` 这样就够了。`pi-tui` 和 `kap-server` 有变化时必须写，其他包只写重要的。用 `diff` 或 `ts` 代码块说明变化。
- **测试与验证**：最多 4 行。写验证了哪些场景，不写通过了多少条测试，因为审阅者没法核对这个数字。修 bug 时写明撤回修复后哪条测试会失败。没验证的要写出来。
- **核心设计**：可选。关键的算法逻辑、流程或结构，画图比文字更清楚时，用 Mermaid 画，图里用中文。如果有审阅者一定会问“为什么不……”的决定，也写在这里。用户没有说过的理由，先问用户。

## 机器人审，还是找人看

创建 PR 之前，按 [find-reviewer](../find-reviewer/SKILL.md) 判断。大多数 PR 交给机器人审就够，少数另外请一位同事看一个问题。

## 推送之前

运行 `pnpm run check:duplication <base-sha>`，`<base-sha>` 是目标分支的提交。CI 也会运行它。如果新代码和已有的实现重复，说明复用的可行性和代价，由用户决定。

## 上传截图和录屏

这个仓库是公开的，上传就是公开发布，而且很难彻底删除。上传前逐个检查，画面中不能有用户名路径、API key、真实的会话内容、内部域名和未发布的模型名。

`gh` 不能上传附件，所以把文件推送到 `pr-assets` 分支。录屏用 GIF，因为这样上传的视频不能在描述中播放。文件先放在 `.tmp/pr-media/`，然后在仓库根目录运行：

```bash
url=$(git remote get-url origin)
dir=$(mktemp -d) && cd "$dir" && git init -q
git fetch -q "$url" pr-assets && git checkout -q FETCH_HEAD
mkdir -p <number> && cp "$OLDPWD"/.tmp/pr-media/<files> <number>/
git add <number> && git commit -qm "chore: add screenshots for #<number>"
git push -q "$url" HEAD:refs/heads/pr-assets || {
  git fetch -q "$url" pr-assets && git rebase -q FETCH_HEAD && git push -q "$url" HEAD:refs/heads/pr-assets
} && git rev-parse HEAD
```

用输出的提交引用文件：`![说明](https://github.com/MoonshotAI/kimi-code/blob/<sha>/<number>/<file>?raw=true)`。所有 PR 的图片都在这个分支上，所以不要强制推送或删除它。
