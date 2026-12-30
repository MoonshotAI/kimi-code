# 从 kimi-cli 迁移

如果你正在从旧版迁移，按照以下步骤操作——一条命令就能把配置、MCP server 与会话历史一并迁移至新版。

::: info 说明
Kimi Code CLI 已完成重大版本升级，底层从 Python/uv 迁移至 Node.js，带来更简单的安装方式、更快的启动速度和全新的终端界面。旧版将逐渐停止维护，建议尽快升级至新版。
:::

## 新版优势

- **不再依赖 Python / uv**：基于 Node.js 重写，无需配置 Python 环境，安装更简单
- **原生二进制，开箱即用**：启动更快，运行更轻量
- **终端界面全面重设计**：交互体验更流畅
- **数据可完整迁移**：配置、MCP、会话历史一键带走，无缝延续

## 如何迁移

通过 npm 安装后，如果 `kimi --version` 仍显示 Python 版，请先[修复 npm 命令](./getting-started.md#检查-npm-安装的命令)。切换启动器不会改动配置和会话。迁移数据有两种方式。

::: warning 注意
**再次导入会话前**，请把[会话目录](../configuration/data-locations.md)（默认为 `~/.kimi-code/sessions/`）复制到其他位置。如果会话状态文件（`state.json`）缺失、损坏或无法读取，2.11.0 和 2.11.1 可能会覆盖首次导入后新增的消息，仍然提示迁移成功。

要跳过聊天会话，请选 **Config only**。
:::

装好 kimi-code 之后**第一次运行 `kimi`** 时，它会自动检测 `~/.kimi/` 下是否存在 kimi-cli 的数据。一旦检测到，就会弹出迁移提示，你可以选择立即迁移、稍后再说，或不再提示。

你也可以手动启动迁移。

```sh
kimi migrate
```

你可以选择是否同时迁移聊天会话。如果暂时不需要历史记录，选 **Config only**；否则选 **Config + N sessions** 一并迁移。结束后会显示结果摘要。

## 迁移会发生什么

**会被迁移的内容**：配置（`config.toml`）、MCP 服务配置、输入历史，以及你选择迁移的聊天会话。

**不会被迁移的内容**：OAuth 登录凭证和 MCP 服务的授权都不会被复制，迁移后需要在 kimi-code 里重新执行 `/login` 和重新授权 MCP 服务。`config.toml` 中的旧版 [`[experimental]`](../configuration/config-files.md#experimental) 实验开关与 kimi-cli 的插件也不会被迁移；迁移后可在 `~/.kimi-code/config.toml` 中或通过 `/lab` 重新配置实验功能。

::: tip 提示
迁移**不会改动或删除** `~/.kimi/` 下的任何旧数据。保留旧启动器不会恢复已停用的 Python 版功能。Kimi Code 会跳过能确认已导入的会话。
:::

如果 CLI 提示目标位置已被占用并跳过某个会话，已有会话会保留下来。首次导入后在 Kimi Code 里新增的消息无法从 Python 版的记录恢复。**请保留已有会话目录。**

打开最近一次 CLI 迁移的报告（默认在 `~/.kimi-code/migration-report.json`）。在 `summary.sessions.sessionsConflicts` 中找到该会话的 `targetPath`，备份这个目录的全部内容，然后检查文件权限。如果 `state.json` 缺失或损坏，且有同一会话的备份，请从中恢复该文件。解决问题后再运行 `kimi migrate`。

**如果迁移提示成功，但新增消息不见了**，请停止重复导入，检查再次导入前的完整会话备份。只恢复 `state.json` 无法找回已被覆盖的消息。

迁移完成后，从 kimi-cli 导入的会话会带上 `[imported]` 标记，方便你与新建的会话区分。
