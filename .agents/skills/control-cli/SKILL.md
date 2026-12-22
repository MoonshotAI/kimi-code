---
name: control-cli
description: 搭建或改造本地测试工具，在不依赖外部服务的情况下操作、检查和分析交互式 CLI 或 TUI。用于检查 CLI 的使用体验、启动变慢、内存泄漏、卡死、提示流程，或者录制终端演示。
---

# 操作 CLI

用可以重复运行的本地工具来操作交互式 CLI，不要手工随意尝试。如果仓库已有自己的测试或演示工具，先用它。没有时，再用常见的本地工具搭一个临时的。

## 用途

- 用固定的输入复现 CLI/TUI 的 bug。
- 验证键盘操作、提示、中断、调整窗口大小和终端布局。
- 为 bug 修复收集前后对比的终端记录。
- 分析启动时间、慢操作、卡死或内存增长。
- 输出用演示比用文字更容易说明时，录制一段简短的终端演示。

## 操作步骤

1. 确定要测试的命令，以及能复现问题的最小工作区。
2. 查找现有的本地工具：包管理脚本、端到端测试、演示录制工具、expect 脚本或 PTY 辅助工具。
3. 如果没有现成的工具，就在独立的终端会话中启动 CLI，并使用固定的环境变量。
4. 操作之前，先记录当前的画面。
5. 每次只发送一个操作：文字、Enter、方向键、Escape、Ctrl-C、调整窗口大小。
6. 等到出现具体的画面内容或提示符，再做下一个操作。
7. 保存终端记录和性能分析的产物。
8. 正常关闭会话。

## 可选的工具

- 仓库自带的工具：优先使用已提交的脚本，因为它们了解应用的启动方式、环境变量和提示。
- `tmux`：管理会话，使用 `capture-pane`、`send-keys`、连接和断开。
- PTY 脚本：没有 tmux 时，用简短的 Python、Node 或 Expect 脚本。
- 运行时调试器：用 Node 或 Bun 的 inspector 获取 CPU 分析、堆快照，并在运行中执行代码。
- 终端录制工具：用户要求演示时，使用仓库自带的演示工具，或兼容 asciinema 的工具。

## 最小的 tmux 工具

```bash
SESSION="cli-harness-$(date +%s)"
tmux new-session -d -s "$SESSION" -- <command-under-test>
tmux capture-pane -pt "$SESSION"
tmux send-keys -t "$SESSION" "help" Enter
tmux capture-pane -pt "$SESSION"
tmux kill-session -t "$SESSION"
```

Node CLI：

```bash
NODE_OPTIONS="--inspect=127.0.0.1:0" tmux new-session -d -s "$SESSION" -- <node-cli-command>
```

从终端输出中找到 inspector 的 URL。需要性能分析时，使用兼容 Chrome DevTools 的工具。

## 最小的 PTY 工具

如果仓库没有 tmux 或演示工具，而你需要可靠地等待，就用 PTY 脚本。除非用户要求加入可重复使用的测试，否则它只是临时脚本。

```python
import os
import pty
import select
import subprocess
import time

master_fd, slave_fd = pty.openpty()
proc = subprocess.Popen(
    ["<command>", "<arg>"],
    stdin=slave_fd,
    stdout=slave_fd,
    stderr=slave_fd,
    close_fds=True,
)
os.close(slave_fd)

deadline = time.time() + 30
buffer = b""
while time.time() < deadline:
    ready, _, _ = select.select([master_fd], [], [], 0.25)
    if not ready:
        continue
    chunk = os.read(master_fd, 4096)
    buffer += chunk
    if b"<ready text>" in buffer:
        os.write(master_fd, b"help\n")
        break

print(buffer.decode(errors="replace"))
proc.terminate()
os.close(master_fd)
```

如果 CLI 需要更复杂的终端控制，就用 `pty.fork()` 或现有的 PTY 库。

## 性能分析方法

- 启动变慢：在同一台机器上，用相同的环境变量和命令，分别测量修改前后的启动时间。
- 慢操作：开始 CPU 分析，执行操作，停止分析，再比较自身耗时最多的函数。
- 内存泄漏：如果可以，先强制 GC，保存一份堆快照，重复执行操作，再强制 GC，然后保存另一份快照。
- 卡死：在中断之前，记录画面、活动的句柄和资源，以及一次调用栈或 CPU 采样。

## 限制

- 优先等待具体的条件，不要用固定时间的等待。如果必须等待固定的时间，说明原因。
- 不要向受控的会话发送凭证或有破坏性的命令。
- 除非仓库已有测试或演示工具，否则把工具放在 `/tmp`。
- 不要照搬其他仓库的路径。根据当前仓库的脚本和运行环境调整命令。
- 清理 tmux 会话、临时目录、inspector 进程和演示产物，除非用户要求保留。
