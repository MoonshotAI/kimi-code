# 开始使用

## Kimi Code CLI 是什么

Kimi Code CLI 是一个运行在终端中的 AI Agent，帮助你完成软件开发任务和日常的终端操作——阅读和修改代码、执行 Shell 命令、搜索文件、抓取网页，并在执行过程中根据反馈自主规划和调整下一步行动。

它适用于以下场景：

- **编写和修改代码**：实现新功能、修复 bug、完成重构
- **理解项目**：探索陌生的代码库，解答架构和实现层面的问题
- **自动化任务**：批量处理文件、运行构建与测试、串联多个脚本

整套 CLI 以 TypeScript 编写，通过 npm 分发，运行在 Node.js 之上。

## 安装

提供两种安装方式：官方安装脚本（推荐，无需预装 Node.js）和 npm 全局安装。

::: tip 安装之前
Kimi Code CLI 为全交互式 TUI 应用，推荐在支持真彩色与连字的现代终端中运行以获得最佳体验，例如 [Kitty](https://sw.kovidgoyal.net/kitty/) 或 [Ghostty](https://ghostty.org/)。
:::

### 脚本安装（推荐）

macOS 和 Linux 安装脚本支持 x64 和 arm64（两种常见的 64 位处理器架构）。如果系统较旧，运行脚本前请先确认以下要求。

- **macOS 13.5 或更高版本**。运行 `sw_vers -productVersion` 查看系统版本。
- **Linux** 需要 glibc（系统的基础运行库）2.28 或更高版本。运行 `getconf GNU_LIBC_VERSION` 查看版本。脚本不支持 Alpine Linux 等使用 musl（另一种基础运行库）的系统。

如果系统不满足要求，请先不要运行脚本。即使新版 CLI 无法启动，脚本也可能替换现有的 `kimi` 或将旧版 Python 启动器改名，然后提示安装成功。

重装可能覆盖安装脚本生成的 `.bak` 备份。如果需要回退，请在重装前另存旧备份，在**首次运行 `kimi` 前**另存新备份。在 2.11.0、2.11.1 等版本中，即使只运行 `kimi --version` 也可能删除它。

::: code-group

```sh [macOS / Linux]
curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash
```

```powershell [Windows (PowerShell)]
irm https://code.kimi.com/kimi-code/install.ps1 | iex
```

:::

脚本会自动下载最新版本、校验 checksum，并把 `kimi` 可执行文件放到你的 `PATH` 中。

### npm 安装

npm 包要求 Node.js 24.15.0 或更高版本。在 Windows 上，建议使用 Node.js 24.x 最新的长期支持版（至少 24.16.0），以避开 24.15.0 的崩溃问题。安装前可以先查看当前版本。

```sh
node --version
```

::: code-group

```sh [npm]
npm install -g @moonshot-ai/kimi-code
```

```sh [pnpm]
pnpm add -g @moonshot-ai/kimi-code
```

:::

在 macOS 或 Linux 上，如果 npm 安装成功，但 `kimi --version` 仍显示旧版、提示已停止维护，或出现 `command not found`、`No such file or directory`，请先[检查 npm 安装的命令](#检查-npm-安装的命令)，无需重新安装。

## 第一次启动

进入项目目录后直接运行 `kimi` 启动交互界面：

```sh
cd your-project
kimi
```

只想执行一条指令而不进入交互界面时，使用 `-p`：

```sh
kimi -p "帮我看一下这个项目的目录结构"
```

继续上一次会话加 `-c`：

```sh
kimi -c
```

首次启动时需要配置 API 来源。在交互界面中输入 `/login` 进入登录流程：

```text
/login
```

`/login` 会弹出平台选择器，支持两种方式：

- **Kimi Code（OAuth）** — 验证码流程，在任意设备打开链接、登录并输入验证码即可授权
- **Kimi Platform API 密钥** — 输入来自 `platform.kimi.com` 或 `platform.kimi.ai` 的 API 密钥

需要退出登录时，输入 `/logout` 清除当前凭证。

::: tip 使用其他 AI 供应商
如果你想接入 Anthropic、OpenAI、Google 等其他供应商，需要直接编辑 `~/.kimi-code/config.toml` 配置 API 密钥，详见[平台与模型](../configuration/providers.md)。配置项完整说明见[配置文件](../configuration/config-files.md)、[环境变量](../configuration/env-vars.md)和[配置覆盖](../configuration/overrides.md)。
:::

## 第一个对话

登录完成后，用自然语言描述任务即可。先让它熟悉当前项目：

```
帮我看一下这个项目的目录结构，简单介绍一下每个目录是做什么的
```

Kimi Code CLI 会自动调用文件读取、搜索等工具浏览相关内容后给出回答。只读操作和在 Git 仓库里修改文件默认自动执行；执行其他 Shell 命令、修改其他位置的文件前，默认会征求确认。在 Windows 上，修改任何文件前都会征求确认。见[三种权限模式](./interaction.md#三种权限模式)。

也可以直接描述更具体的任务：

```
在 src/utils 里新增一个函数，用来把任意字符串转成 kebab-case，并补一个单元测试
```

Kimi Code CLI 会规划步骤、修改代码、运行测试，并在每一步告诉你它做了什么。

::: tip 不知道能做什么？输入 `/help`
随时在输入框输入 `/help`，可以打开内置的命令和快捷键面板，按 `↑`/`↓` 翻看，`Esc` 关闭。退出时输入 `/exit`，或按 `Ctrl+C` 两次，或在输入框为空时按 `Ctrl+D`。
:::

## 常用命令与快捷键速查

第一次使用时，记住下面这些就够了：

**会话相关命令**

| 命令 | 说明 |
| --- | --- |
| `/new` | 开启新会话，清空当前上下文 |
| `/sessions` | 浏览历史会话，选择恢复 |
| `/model` | 切换当前使用的模型 |
| `/compact` | 手动压缩上下文，释放 token |
| `/fork` | 派生当前会话为保留完整历史的独立副本（仍停留在当前会话） |

**最常用快捷键**

| 快捷键 | 说明 |
| --- | --- |
| `Esc` | 中断流式输出 / 关闭弹窗 |
| `Ctrl+C` | 中断输出；空闲时连按两次退出 |
| `Shift+Tab` | 切换计划模式 |
| `Ctrl+S` | 输出中途插入消息，无需等待结束 |
| `Ctrl+O` | 折叠 / 展开工具输出和压缩摘要 |

想看完整列表，输入 `/help` 或访问[斜杠命令参考](../reference/slash-commands.md)和[键盘快捷键](../reference/keyboard.md)。

## 数据存放在哪里

Kimi Code CLI 的本地数据默认保存在 `~/.kimi-code/` 下，包含配置文件、会话记录、日志和更新缓存。如需迁移到别处，通过 `KIMI_CODE_HOME` 环境变量指定新路径。完整说明见[数据路径](../configuration/data-locations.md)和[环境变量](../configuration/env-vars.md)。

## 升级与卸载

检查版本、重新安装或切回旧版本前，请[另存需要保留的安装备份](#脚本安装-推荐)。

检查已安装的版本。

```sh
kimi --version
```

**升级**：运行 `kimi upgrade`，CLI 会检查最新版本并展示更新选项。选择 `Install update now` 后根据当前安装来源执行升级。你也可以直接用 npm 升级。

如果你曾将 npm 安装的 `bin/kimi` 换成自己的文件或链接，请先备份。直接用 npm 升级可能替换它。

```sh
npm install -g @moonshot-ai/kimi-code@latest
```

**卸载**：脚本安装的用户删除 `kimi` 可执行文件即可；npm 安装的用户：

```sh
npm uninstall -g @moonshot-ai/kimi-code
```

### 检查 npm 安装的命令

npm 可能跳过了 Python 启动器的迁移脚本。即使迁移成功，Bash 也可能还记着旧路径。

在 macOS 或 Linux 的 Bash、Zsh 中，复制下面两行一起运行。命令从 npm 包直接启动[路径检查](../reference/kimi-command.md#kimi-doctor)。只有一个标准的用户级 Python 启动器挡在新版前面且备份名空闲时，才会将它保留为 `kimi-legacy`。成功后会显示新版版本号。

```sh
hash -r && node "$(npm root -g)/@moonshot-ai/kimi-code/dist/main.mjs" doctor path --fix \
  "$(command -v kimi)" "$(command -v kimi-legacy)" && hash -r && kimi --version
```

遇到冲突时，用 `type -a kimi kimi-legacy` 查看别名、函数和文件路径。如果当前在 Python 虚拟环境中，先退出再试。

如果终端先找到原生版（例如 `~/.kimi-code/bin/kimi`），检查命令会保留它。要立即启动 npm 版，可直接运行 `node "$(npm root -g)/@moonshot-ai/kimi-code/dist/main.mjs"`。没有 `doctor path` 的旧版也适用。

## 下一步

- [交互与输入](./interaction.md) — 输入框操作、审批流程、计划模式和“Ask When Needed”模式详解
- [会话与上下文](./sessions.md) — 恢复会话、上下文压缩、导出会话
- [常见使用案例](./use-cases.md) — 典型任务的 prompt 示例
