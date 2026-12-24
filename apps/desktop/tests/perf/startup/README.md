# 启动耗时测量

测量 Desktop 从启动到可以发消息的时间。用一份带真实规模数据的档案反复启动应用，读取应用自己写进主进程日志的启动步骤。沿用 [testkit](../../../../../packages/testkit) 的假模型、服务客户端和等待工具。

## 指标

时间以发起启动的时刻为零点，单位毫秒。每一项对应日志里的一行 `[startup] <步骤> at=+N ms`。

| 步骤 | 含义 |
|---|---|
| `process-start` | 进程启动，由第一条启动日志反推 |
| `app-ready`、`window-created`、`server-ready` | 主进程就绪、窗口创建、内嵌服务就绪 |
| `ui-mounted`、`ui-ready` | 页面挂载、启动数据加载完成 |
| `ui-visible` | 启动遮罩移除后的第一帧，会话内容可见 |
| `ui-usable` | 输入框不再被“正在检查项目信任”挡住后的第一帧 |

以 `ui-usable` 为准，它是用户能开始输入并发送的时刻。`ui-ready` 只表示数据加载完成，比后两项早。没有 `ui-visible` 和 `ui-usable` 的旧构建不能用这里的工具测。

## 档案

首次运行时启动一次应用，通过内嵌服务的接口和假模型生成 12 个项目、约 320 个会话（每个项目至少一个），轮数分布为一半 1 到 4 轮、三成 5 到 12 轮、其余更长；最后生成一个 28 轮的会话，作为启动后打开的会话。回复包含 Markdown、代码块、表格和工具调用。档案不含登录信息，已跳过新手引导。

会话的时间戳都是生成时刻，没有模拟跨多天的使用。

## 运行

从仓库根目录执行，示例适用于 Bash。

```bash
suite=apps/desktop/tests/perf/startup/vitest.config.ts
export PERF_STARTUP_APP="/absolute/path/to/Kimi Code.app"
export PERF_STARTUP_PROFILE="$(mktemp -d)"
export PERF_SAMPLES_DIR="$(mktemp -d)"
pnpm exec vitest run --config "$suite"
```

| 环境变量 | 含义 | 默认 |
|---|---|---|
| `PERF_STARTUP_APP` | 候选构建：macOS 的 `.app`、可执行文件，或 `apps/desktop` 目录 | 当前仓库的本地构建 |
| `PERF_REFERENCE_APP` | 参照构建。设置后两个构建交替启动 | 不比较 |
| `PERF_STARTUP_RUNS` | 每个构建计入结果的启动次数。另有一次预热不计入 | 9 |
| `PERF_STARTUP_PROFILE` | 档案目录。目录里已有档案就直接用，没有就生成并保留 | 临时目录，结束后删除 |
| `PERF_STARTUP_SESSIONS` | 生成档案时的会话数 | 320 |
| `PERF_CLOUD_DELAY_MS` | 用本地桩服务代替云端配置接口，每个请求延迟这么久再返回 404 | 不启用 |
| `PERF_SAMPLES_DIR` | 把每次启动的步骤和汇总写到这个目录的 `startup.json` | 只打印 |

使用本地构建前先运行 `pnpm --filter kimi-code-app run build` 和 `pnpm --filter kimi-code-app run build:renderer`。

生成 320 个会话约 3 分钟。反复测量时设置 `PERF_STARTUP_PROFILE` 复用档案。

服务端等云端配置最多 5 秒，`PERF_CLOUD_DELAY_MS` 超过 5000 等同于断网。

## 怎样读结果

- 每个步骤输出中位数、最小值和最大值。
- 设置参照构建时，每一轮两个构建各启动一次，奇数轮和偶数轮顺序相反，机器状态的漂移不会全算在一个构建上。
- 两个构建必须是同一种构建方式。打包产物和本地构建不能互相比较：本地构建没有 asar，并且带 `KIMI_DESKTOP_E2E=1`，否则会自动打开开发者工具。
- 测试只核对每次启动都到达 `ui-usable`，不对耗时设门槛。耗时随机器波动，结论要看同机对比。

## 会影响结果的环境因素

- 屏幕锁定或显示器关闭时窗口不会绘制，`ui-visible` 和 `ui-usable` 不会出现，测试超时失败。
- macOS 上通过 `open` 启动 `.app`，和用户双击一致，窗口来到前台。其他平台直接执行二进制，并关闭窗口被遮挡时的绘制节流。
- macOS 上应用位于桌面、文稿、下载目录时，首次通过 `open` 启动会弹出文件访问授权，应用停在授权框上。把构建产物放到其他目录再测。
- 重启电脑后的第一次启动明显更慢，和热启动分开记录。
- 只在 macOS 上验证过。
