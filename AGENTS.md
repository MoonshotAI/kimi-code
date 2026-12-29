# Kimi Code

Kimi Code 的 CLI、桌面端、Web 和 VS Code 扩展都在这个仓库。

## 命令

- 跑一个测试文件：`pnpm exec vitest run --reporter=agent <文件>`
- 检查一个包或应用的类型：`pnpm -C <目录> run typecheck`
- 检查 lint：`pnpm lint`

本地优先跑与改动相关的测试，全量测试可以交给 CI。

## 约定

- 提交不加共同作者署名。

## 容易弄错的地方

- `kimi web` 的界面代码在 `apps/desktop/src/renderer`，CLI 带的是构建好的副本。改完界面要运行 `pnpm sync:web`，`kimi web` 才会更新。
