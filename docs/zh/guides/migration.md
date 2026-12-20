# 从 kimi-cli 迁移

::: info
Kimi Code CLI 已完成重大版本升级，底层从 Python/uv 迁移至 Node.js，带来更简单的安装方式、更快的启动速度和全新的终端界面。旧版将逐渐停止维护，建议尽快升级至新版。
:::

如果你正在从旧版迁移，按照以下步骤操作——一条命令就能把配置、MCP server 与会话历史一并迁移至新版。

## 新版优势

- **不再依赖 Python / uv**：基于 Node.js 重写，无需配置 Python 环境，安装更简单
- **原生二进制，开箱即用**：启动更快，运行更轻量
- **终端界面全面重设计**：交互体验更流畅
- **数据可完整迁移**：配置、MCP、会话历史一键带走，无缝延续

## 如何迁移

在 macOS 或 Linux 上使用 npm 的用户，可以在 Bash 或 Zsh 里复制整个命令块来安装或升级。命令会先检查 npm 目录下的 `bin/kimi`，跳过本次安装脚本，安装后再检查终端里的 `kimi`。如果只有一个标准的用户级 Python 启动器挡在新版前面，且备份名可用，就将它保留为 `kimi-legacy` 并切换到新版。遇到冲突时请看[命令检查说明](./getting-started.md#检查-npm-安装的命令)。

```sh
( prefix=$(npm prefix -g) || exit 1;
  bin="$prefix/bin/kimi"; cli="$prefix/lib/node_modules/@moonshot-ai/kimi-code/dist/main.mjs";
  [[ ! -e $bin && ! -L $bin || -L $bin && $bin -ef $cli ]] ||
    { echo "Refusing to replace $bin. Check the existing command first." >&2; exit 1; };
  npm install -g @moonshot-ai/kimi-code --ignore-scripts && hash -r &&
    node "$cli" doctor path --fix "$(command -v kimi)" "$(command -v kimi-legacy)"
) && hash -r && kimi --version
```

切换启动器不会改动配置和会话。迁移数据有两种方式。

装好 kimi-code 之后**第一次运行 `kimi`** 时，它会自动检测 `~/.kimi/` 下是否存在 kimi-cli 的数据。一旦检测到，就会弹出迁移提示，你可以选择立即迁移、稍后再说，或不再提示。

你也可以**随时手动运行**：

```sh
kimi migrate
```

你可以选择是否同时迁移聊天会话。如果暂时不需要历史记录，选 **Config only**；否则选 **Config + N sessions** 一并迁移。结束后会显示结果摘要。

## 迁移会发生什么

**会被迁移的内容**：配置（`config.toml`）、MCP 服务配置、输入历史，以及你选择迁移的聊天会话。

**不会被迁移的内容**：OAuth 登录凭证和 MCP 服务的授权都不会被复制，迁移后需要在 kimi-code 里重新执行 `/login` 和重新授权 MCP 服务。`config.toml` 中的旧版 [`[experimental]`](../configuration/config-files.md#experimental) 实验开关与 kimi-cli 的插件也不会被迁移；迁移后可在 `~/.kimi-code/config.toml` 中或通过 `/lab` 重新配置实验功能。

::: tip 提示
迁移**不会改动或删除** `~/.kimi/` 下的任何旧数据。保留旧启动器不会恢复已停用的 Python 版功能。迁移也可以重复运行，已经迁移过的会话不会被重复导入。
:::

迁移完成后，从 kimi-cli 导入的会话会带上 `[imported]` 标记，方便你与新建的会话区分。
