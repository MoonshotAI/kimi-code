# 会话与上下文

Kimi Code CLI 把每次对话持久化为一个「会话」，保留消息历史和元数据，可以随时关闭终端后再回来继续。本页介绍如何恢复和派生会话、在独立 Git worktree 中并行工作、管理上下文，以及导出会话。

## 会话存储

所有会话保存在 `$KIMI_CODE_HOME/sessions/` 下（默认 `~/.kimi-code/sessions/`），按工作目录分组存放：

```text
~/.kimi-code/
├── config.toml
├── session_index.jsonl
└── sessions/
    └── <workDirKey>/
        └── <sessionId>/
            ├── state.json
            └── agents/
                ├── main/
                │   └── wire.jsonl
                └── <subagentId>/
                    └── wire.jsonl
```

- `state.json`：会话标题、创建时间等元数据。
- `agents/*/wire.jsonl`：Agent 事件流，用于会话恢复和回放。恢复会话时会按其中记录的工具基线还原初始工具 schema；同时记录发给模型的请求轨迹（工具 schema、请求参数、MCP 工具清单），便于调试。

::: warning 注意
`sessions/` 目录下的文件请勿手动编辑，否则可能导致会话无法正常恢复。
:::

## 启动与恢复会话

每次直接运行 `kimi` 都会创建新会话。以下方式可以恢复历史会话：

**继续当前目录最近的会话：**

```sh
kimi --continue
```

**恢复指定会话（通过 ID）：**

```sh
kimi --session abc123
```

**交互式浏览历史会话并选择：**

```sh
kimi --session
```

恢复会话时，TUI 会在尝试连接会话记录的环境期间显示进度。

::: warning 注意
`--continue` 与 `--session` 互斥。
:::

## 在 TUI 中切换会话

不离开当前终端也可以管理会话，以下斜杠命令仅在 Agent 空闲时可用：

- **`/new`**（别名 `/clear`）：在当前环境切换到新会话，丢弃当前对话。环境和它的工作目录保留，清掉的只是上下文。
- **`/sessions`**（别名 `/resume`）：浏览并恢复历史会话。
- **`/fork`**：派生当前会话（详见下文）。
- **`/title <text>`**（别名 `/rename`）：设置会话标题方便识别；不带参数时显示当前标题。

## 上下文压缩

对话变长时，Kimi Code CLI 会在上下文接近窗口上限时自动压缩历史消息，释放 token 空间。也可以随时手动触发：

```
/compact
```

压缩时可以附带指引，告诉模型优先保留哪些信息：

```
/compact 保留与数据库迁移相关的讨论
```

Agent 运行期间输入 `/compact` 会加入消息队列，轮到它时自动执行；已有排队中的 `/compact` 时重复输入会被拒绝；等待期间若上下文已被自动压缩，该次排队会被跳过。

## 派生会话

想在不破坏当前对话的前提下尝试新思路，使用 `/fork`：

```
/fork
```

fork 后你仍停留在原会话，对话不受影响、可以直接继续；派生出的副本与原会话彼此独立，可以随时通过 `/sessions` 切换过去。已保存的 `/goal` 不会复制到派生会话。如果你想在派生会话中进行自主 goal 工作，需要在那里开始一个新 goal。

fork 完成后，CLI 会打印一条可直接运行的 `kimi --resume` 命令（并自动复制到剪贴板），方便你在新终端进程中直接进入派生会话。

## 在 Git worktree 中隔离工作目录

Git worktree 是同一个 Git 仓库额外检出的独立工作目录。多个会话需要同时修改同一个仓库时，可以放在各自的工作树中并行推进，互不覆盖未提交的改动，也不必来回切换分支。`/fork` 只复制对话、仍在原目录工作；需要隔离代码目录时使用工作树。

### 在 TUI 中用 `/worktree` 管理

在本地 Git 仓库中运行 `/worktree`，可以查看、创建、切换和删除当前仓库的工作树。如果当前会话已经开始对话，新建工作树时可以直接将当前会话搬过去继续推进，也可以开启全新会话；原工作树中未提交的文件改动仍保留在原处。

### 在 CLI 中用 `kimi -w` 启动

在本地 Git 仓库中运行 `kimi -w` 或 `kimi --worktree`，Kimi Code CLI 会在 `$KIMI_CODE_HOME/worktrees/` 下新建一个独立工作树并直接进入工作。工作树存放在 Kimi 数据目录下，不会在项目仓库里留下未跟踪目录，无需修改 `.gitignore`。

```sh
# 从当前 HEAD 创建，自动生成名称（如 1202-kimi）
kimi -w

# 指定名称
kimi -w fix-auth

# 从指定分支、标签或提交创建
kimi -w fix-auth --worktree-base main
```

新工作树默认从当前提交以分离头指针检出，不占用现有分支，也不带入原目录未提交的改动。

`-w` 同样支持非交互式 [print 模式](../reference/kimi-command.md#print-模式)：

```sh
kimi -p "修复登录重试逻辑并运行测试" -w fix-auth
```

print 模式结束后会保留工作树，并在终端输出其路径，方便后续查看或清理。

### 复制被忽略的文件

Git worktree 默认只包含已跟踪文件。如需将 `.gitignore` 忽略的本地文件复制到新工作树，可在仓库根目录创建 `.worktreeinclude`，并用 `.gitignore` 语法列出要复制的文件。这个文件可以提交到仓库与团队共享。

```text
.env
.env.local
config/local.json
```

仅复制被 Git 忽略的文件，不会覆盖新工作树中已有的文件。

### 退出时的清理

从托管工作树退出 TUI 时，如果该工作树未被其他窗口使用，会弹出确认面板，由你决定保留还是删除，默认保留。

## 导出会话

用 `kimi export` 把会话打包为 ZIP，适合分享、归档或提交问题反馈：

```sh
kimi export <sessionId>
```

不传 `sessionId` 时导出当前目录最近的会话（有交互式确认，加 `-y` 跳过）。用 `-o` 指定输出路径：

```sh
kimi export <sessionId> -o ~/Desktop/my-session.zip
```

导出包含会话目录下的所有文件，包括诊断日志。全局诊断日志（`~/.kimi-code/logs/kimi-code.log`）默认也会打包；如不需要，加 `--no-include-global-log` 排除。

也可以在 TUI 内导出，无需离开交互界面：

- **`/export-debug-zip`**：产生与 `kimi export` 相同的调试 ZIP。
- **`/export-md`**（别名 `/export`）：导出为人类可读的 Markdown 对话记录，适合分享或存档。可选接收路径参数；不带参数时写入工作目录下的 `kimi-export-<short-id>-<timestamp>.md`。

在 web UI 中，`/export` 会把当前会话下载为诊断 ZIP。压缩包包含持久化的会话数据、诊断日志，以及记录浏览器关键事件且大小有上限、只含元数据的 `logs/kimi-web.jsonl`；提示词正文、WebSocket 内容和 console 参数不会写入这份浏览器日志。这里的 web 命令与上面的 TUI `/export` 别名行为不同。

::: tip 提示
导出文件可能包含代码、命令输出和路径等敏感信息，分享前请先确认内容。
:::

## 从 Claude Code 和 Codex 导入会话

想继续在 Claude Code 或 Codex 中开始的工作，可以把这些会话导入为普通的 Kimi Code 会话：

```sh
kimi import-sessions
```

在 TUI 中用 `/import-sessions` 打开的是同一个页面。选择最近 15 天（默认）或最近 30 天；每次最多导入最新的 100 个会话；已导入过的会话，以及项目目录已不存在的会话，会被跳过。

导入的会话会回到原项目目录对应的工作区，并保留标题和最后活动时间：在该目录运行 `kimi`，用 `/sessions` 即可找到，并带有 `[Claude Code]` 或 `[Codex]` 标记。导入后的会话以一条消息开头，里面是导入的对话（工具调用和结果显示为简短的文字记录），并注明对话的来源和完整历史的保存位置。消息中包含尽量多的最近几轮，同时给继续工作留出空间，避免一开始就压缩上下文；完整历史和原始会话文件的副本会随会话保存，agent 需要更早的细节时可以查阅。

转换在本地完成：不会修改原始会话文件，也不会调用模型。

## 下一步

- [数据路径](../configuration/data-locations.md) — 会话文件与托管工作树的目录结构说明
- [kimi 命令](../reference/kimi-command.md) — `--continue`、`--session`、`-w`、`export` 等命令的完整参数参考
