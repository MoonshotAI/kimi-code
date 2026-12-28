# 性能套件

从输入到界面反馈、流式呈现、停止后继续、资源恢复和跨版本等量比较见[交互性能回归](../../../apps/desktop/tests/perf/interaction/README.md)。Desktop 带真实规模数据启动到可以发消息的耗时见[启动耗时测量](../../../apps/desktop/tests/perf/startup/README.md)。这里保留原有六项计时及阈值。

这里量的是产品自己的开销：假模型立刻回复，所以耗时只来自产品从收到输入到发出请求、从启动到可用、打开会话这几段，不含服务商那一段。

套件只在 E2E 工作流的 `Performance (optional)` 作业里跑，也就是每晚定时运行和手动运行，PR 上不跑：墙钟耗时随机器波动，不能决定 PR 能不能合。PR 上照常做类型检查和 lint；长会话的驱动 `runTurns` 由 [`long-session.test.ts`](../long-session.test.ts) 在 PR 上用三轮会话检查，重开比值统计由 [`perf-stats.test.ts`](../perf-stats.test.ts) 在 PR 上单测。

## 量什么，什么时候报警

报警只看同一次运行里的比值，比值越过上限时用例失败，进飞书卡片的【性能】部分。原始毫秒数不报警，作业把所有指标交给每晚记分卡看趋势（artifact `nightly-metrics-perf`），日志里也打成一张表。

| 文件 | 指标 | 怎么量 | 报警 |
|---|---|---|---|
| `startup.perf.ts` | `startup.<路径>.ms`、`startup.<路径>` | 当前构建和 npm 上最新的正式版在同一台机器上各预热一次，再交替启动，各取中位数。四条路径：`--version` 到进程退出；`-p` 到假模型收到第一个请求；`web --json` 到服务就绪；`acp` 从启动到 `session/new` 的答复 | 当前构建是正式版的 `STARTUP_LIMIT` 倍以上 |
| | `cli.bundle_bytes` | `dist/main.mjs` 加 `dist/app.mjs` 的字节数，基线是正式版的 | 不报警 |
| `long-session.perf.ts` | `long_session.request.*` | 在一个服务里把会话跑到 400 轮：每轮读一遍约 1 KB 的笔记再回答，发两次模型请求。从发出消息到假模型收到这一轮第一个请求，第 11 到 30 轮和最后 20 轮各取中位数 | 后段是前段的 `REQUEST_GROWTH_LIMIT` 倍以上 |
| | `long_session.turn.*` | 同样两段，从发出消息到会话空闲 | 不报警 |
| | `long_session.reopen.*` | 另建 1 轮和 200 轮的会话。重启服务 12 次，每次先打开一个预热会话，再像应用那样用 WebSocket 订阅依次打开三个会话（每次换一个先后顺序），等到第一页回合。三个规模先各自取 12 次的中位数，再用 400 轮和 200 轮的中位数分别减去 1 轮的中位数，再除以多出的轮数，得到每轮的成本 | 400 轮的每轮成本是 200 轮的 `REOPEN_GROWTH_LIMIT` 倍以上 |
| | `long_session.rss.growth` | 第 30 轮和最后一轮服务进程 RSS 的比值，Windows 上不量 | 不报警 |
| | `long_session.size.*` | 400 轮会话 `wire.jsonl` 的字节数和行数，最后一个请求的字节数 | 不报警 |

长会话把上下文窗口调到 8,000,000，免得自动压缩改变每轮的工作量；会话存储用产品默认的读模型。轮数是 `long-session.perf.ts` 里的常量 `TURNS`，两个上限都是在 400 轮下定的，改了轮数要重新校准：

- 请求体随历史线性变大，后段本来就比前段慢，所以 `REQUEST_GROWTH_LIMIT` 是 400 轮这个规模下的预算，按下面「上限从哪来」的规则，从 runner 上实测的比值定。它要抓的是平方级增长和每轮成本成倍变大，轮数不同，线性增长的比值也不同。
- 重开的每轮成本之比，线性增长约为 1，平方级约为 2。200 轮会话多出的耗时不到 1 轮会话重开耗时的 `REOPEN_NOISE_FLOOR`（1/4）时，按这个下限算：重开耗时和历史长度无关时，多出的耗时只剩噪声，直接相除会让比值乱跳，甚至除以负数。

## 上限从哪来

三个上限按同一条规则定：取「没有回归时见到的最高比值」和「植入回归后见到的最低比值」的几何中点，两边各留同样的倍数。数据来自 #6152 上的两轮校准，都在 Linux runner 上，用每晚作业的同一条命令跑（启动 15 轮，长会话 400 轮）。每轮 7 个作业：

- 3 次和 npm 上最新的正式版（2.9.1）比，看不同机器的噪声；1 次同一个构建自己和自己比。
- 3 次各植入一种回归：
  - 启动多等 300 ms（`apps/kimi-code/src/main.ts`）；
  - 请求构建随历史条数的平方变慢（在 `packages/agent-core-v2/src/agent/loop/projection.ts` 里忙等，400 轮时约 100 ms）；
  - 重开随会话长度的平方变慢（`packages/agent-core-v2/src/wire/wireService.ts` 读每条记录时按序号多等一点，400 轮会话的重开多约 0.9 秒）。
- 第一轮还没有重开的回注，只有 6 个作业。

| 比值 | 没有回归时的最高值 | 植入回归后的最低值 | 上限 |
|---|---|---|---|
| 启动（四条路径） | 1.049（自己和自己比，`-p`） | 1.203（多等 300 ms，`acp`） | `STARTUP_LIMIT` = 1.12 |
| 长会话请求增长 | 4.52（自己和自己比） | 10.0（请求平方级变慢） | `REQUEST_GROWTH_LIMIT` = 6.7 |
| 重开每轮成本之比 | 0.968 | 1.59（重开平方级变慢） | `REOPEN_GROWTH_LIMIT` = 1.24 |

- 按这三个上限，两轮 13 个作业全部判对：没有回归的都通过；植入的回归只让对应的那一项越过上限，启动的回归四条路径都越过。
- 重开只用第二轮的数据。第一轮每次只重启 6 次，比值在 0.90 到 1.19 之间跳；改成 12 次以后，在 0.934 到 0.968 之间。1.24 也高于第一轮的每一个比值。
- 2026-12-27 复核 41 次 Linux 历史运行后，将重开额外耗时从“先逐次减去同一次 1 轮耗时再取中位数”改为“先各自取 12 次中位数再相减”，消除各次重启间非同步抖动压低 200 轮额外耗时中位数造成的误报（同一批 41 次无回归样本最高比值从 1.241 降至 0.939，中位数 0.848）。保留 `REOPEN_GROWTH_LIMIT = 1.24`；平方级敏感度由 `perf-stats.test.ts` 与本地在 `readStableEntries()` 植入平方级变慢（测得 `long_session.reopen.growth = 1.681 > 1.24`）验证，未另行在 Linux runner 上重跑植入回归。
- 原始毫秒数随机器差很多，例如没有回归时 `--version` 的中位数从 0.67 秒到 1.0 秒。同一次运行里的比值很稳，这是只按比值报警的依据。

改了量法、轮数（`TURNS`）、重开的重启次数（`REOPEN_ROUNDS`）或每晚的启动轮数（`PERF_STARTUP_ROUNDS`），比值的分布会变，要照这个办法重新校准：在 Linux runner 上跑这套测试，看没有回归时的比值，再植入回归，看它报不报。

## 本地运行

先构建 CLI，再把要比的正式版装到单独的目录：

```sh
pnpm sync:web
pnpm --filter @moonshot-ai/kimi-code run build
npm install --prefix /tmp/kimi-perf-release --ignore-scripts --no-audit --no-fund @moonshot-ai/kimi-code@latest
```

然后在仓库根目录运行：

```sh
TESTKIT_CLI_BUILD=dist \
PERF_RELEASE_ENTRY=/tmp/kimi-perf-release/node_modules/@moonshot-ai/kimi-code/dist/main.mjs \
pnpm exec vitest run --config tests/scenarios/perf/vitest.config.ts
```

- `PERF_RELEASE_ENTRY` 是要比的正式版 `dist/main.mjs` 的绝对路径，版本号从它上两层的 `package.json` 读。指向当前构建自己的 `apps/kimi-code/dist/main.mjs`，就是同一个构建自己和自己比，可以看本机的噪声。
- `PERF_STARTUP_ROUNDS` 默认 5，每晚 15。长会话固定跑 `TURNS` 轮，不能用环境变量改。
- 设了 `PERF_METRICS_DIR`，每个文件再写一份 schema 1 的指标文件，`commit` 取 `GITHUB_SHA`，没有就取本地的 `git rev-parse HEAD`。
- 只跑一个文件，就在命令后面加 `startup` 或 `long-session`。
