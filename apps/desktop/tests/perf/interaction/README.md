# 交互性能回归

用户能发出追问，也可能在打字时卡住数秒。这里通过真实进程、浏览器、终端或编辑器协议，测量操作何时产生反馈。每个测试都核对操作结果。沿用 [testkit](../../../../../packages/testkit/README.md) 的隔离工作区、回环模型、命令入口和资源清理。服务商速度、真实显示器上屏时间和用户设备上的卡顿率不在测量范围内。

## 运行哪些操作

[工作流](../../../../../.github/workflows/interaction-performance.yml)由 [E2E](../../../../../.github/workflows/e2e.yml) 的夜跑和手动运行调用，另外可以选一组独立复跑。普通 PR 只测判定逻辑和既有检查。[启动与长会话增长套件](../../../../../tests/scenarios/perf/README.md)继续独立执行。交互性能使用同一套夜跑汇报器和性能分组。

| 组 | 观察什么 | 如何避免误判 |
|---|---|---|
| `daily` | Web 发送、首段回复、流式期间输入、停止后继续，TUI 启动、回显、Esc 和恢复 | 核对待执行编辑没有写入、主请求确实取消、下一条只完成一次。TUI 在虚拟终端的输入区读回键入内容 |
| `web` | 七张本地截图、长历史阅读、切换后草稿恢复、命令输出、两个子任务及反复开关历史 | 检查七图尺寸与数量、实际重叠的输入、任务结果和追问。另用延迟 400 ms 的测试页面验证反馈测量能发现按键已送达但迟迟不显示的情况 |
| `desktop` | 在 Linux 虚拟显示器启动可见的 Electron，跑同一批 Web 用户操作并测流式反馈 | 使用每个构建自己的桌面资源和配套外部 KAP 服务，显式建立会话连接。只能代表这个显示环境 |
| `sessions` | 400 轮后发请求和完成整轮的开销、重开、短任务恢复，以及 ACP 两项并行任务取消 | 核对 800 个步骤、最后一轮、编辑器确认和两个请求的实际终止。ACP 只测协议可见进度 |
| `windows` | 同机五种协议请求成本和流式操作 | 正常路径包含读取文件、子任务和压缩。两版在同一系统比较请求数、消息数、工具数和各段字节数。单段增长超过 512 字节需要排查 |
| `macos` | PTY 操作和多图输入 | 使用与 E2E 相同的 Node 版 PTY，避免与 Electron 原生模块混用 |

[运行计划](../../../../../scripts/interaction-evidence.mjs)每晚选择 `daily` 和一个轮换组。按 UTC 天数模 7 依次选 Web、Desktop、长会话、Windows、Web、macOS、长会话。每个周期中的运行机会未必都成功。缺报、取消、跳过必须保留原始记录。

## 怎样读结果

- 固定参照为工作流中的 `REFERENCE_COMMIT`。首次选用包含 #6621 的 fba05fe118。2.10.1 可复现多图输入卡顿，适合作为已知慢例。参照和候选必须各用自己的 CLI、Web 和适用的 Desktop 构建。每轮在新的隔离环境中运行，只复用只读输入。切换参照时保留旧值、两版交叉对照、负载版本和变更原因。
- 按 `参照/候选、候选/参照、候选/参照、参照/候选` 的顺序，在同一台机器串行运行。每对分别计算毫秒差和倍数。四对中至少三对同时超过或等于该指标的两条线时，提示疑似变慢。中位数用于展示。普通的发键和草稿反馈最初使用 150 ms、1.5 倍，其他值见各个 `*.perf.ts` 的 `paired` 调用。初始线表示希望检出的变化量，需结合自比和慢例验证。不可把某一版自身波动当成回归。
- 举例，5 ms 变 15 ms 虽然达到三倍，只多等了 10 ms。150 ms 变 400 ms 同时超过两条线。两版都在 1 秒以上时，仍能在摘要看到等待时间和相应次数，应单独检查。`*.stalls` 是候选中超过或等于 1 秒的样本数。启动、整段加载等操作也可能本来就超过 1 秒。
- 驱动端用单调时钟记录原计划、实际发键与指令返回。按固定时间表逐键发送，驱动串行阻塞形成的迟发保留在样本中。页面在帧回调中检查输入前缀和回复标记。采样前后各做四次校时，取最短往返，误差估计大于 25 ms 的轮次不用于判定。页面隐藏、丢键或错过负载都要查最后一个完成阶段。`blockedMs` 对每键等待超过 100 ms 的部分求区间并集，同一次阻塞只计一次。
- 流式模型每隔约 40 ms 写出一个逻辑块，记录真实写出时间。比较标记实际到达页面的时间，区分模型等待、呈现积压和按键等待。短时间暂停、文字全量补齐、一次尖峰以及整段未出现反馈分别看待。
- RSS、CPU 时间、堆、节点数和锚点位移用于诊断。连续切换 10 次后，先完成计时再单独触发垃圾回收并记录留存量。不同构建的堆值不能单独证明泄漏。

## 本机复跑

先用仓库指定的 Node 与 pnpm 安装并构建 CLI。比较另一个版本时，在独立目录检出对应提交，使用该目录自己的锁文件安装和构建。以下从当前仓库根目录执行，示例适用于 Bash。桌面测量还需要两边都运行 `pnpm --filter kimi-code-app run build`，配置可用的前台显示环境。优先在 CI 复验。

```bash
pnpm install --frozen-lockfile
pnpm --filter @moonshot-ai/kimi-code run build
export PLAYWRIGHT_BROWSERS_PATH="$(mktemp -d)"
pnpm --filter @moonshot-ai/e2e exec playwright install chromium --only-shell
suite=apps/desktop/tests/perf/interaction/vitest.config.ts
export PERF_SAMPLES_DIR="$(mktemp -d)"
PERF_MODE=smoke pnpm exec vitest run --config "$suite" stream
PERF_MODE=self pnpm exec vitest run --config "$suite" history
```

`smoke` 只跑候选一轮，拒绝用于 CI 的版本对照。`self` 用同一构建估计噪声。正式比较由 `PERF_REFERENCE_ENTRY` 指定绝对路径，候选默认使用当前仓库构建。只有诊断历史慢版才需要指定 `PERF_CANDIDATE_ENTRY`。不要将残留的旧版本环境变量带入下一次运行。

```bash
export PERF_REFERENCE_ENTRY="/absolute/path/to/reference/apps/kimi-code/dist/main.mjs"
export PERF_METRICS_DIR="$(mktemp -d)"
pnpm exec vitest run --config "$suite" stream terminal
```

使用 `PERF_SURFACE=desktop` 运行桌面组。`PERF_PROFILE` 作为报告中区分各次运行的标识，由工作流设置，单独复跑默认为 local。CLI 文件、适用的入口页面和 Electron 主程序一起计算摘要。只比较不含界面的测量时使用 CLI 摘要。

## 失败后如何查

1. 在作业摘要核对运行器、版本、测试名、候选与参照的绝对时长、成对倍数和同时越线次数。查看 `interaction-samples-<组名>` 中对应轮次的原始记录。先查实际工作是否完成、输入是否重叠，排除未加载图片、未真正取消、重复发送、失焦和缺报。
2. 用同一对构建在独立机器复跑。普通 PR 不重复执行整套测量。第一次失败要保留，复跑翻转要单列。若两版都慢，比较同机自比、轻重负载和已知健康构建，避免只看相对倍数。
3. 若可重复，缩小到最近一次通过与首次异常之间的提交，分别回放可疑提交及父提交。用真实输入延迟、模型分段、帧间隙和资源数据定位。能稳定数出的额外工作，优先在组件或引擎层补低成本守卫。
4. 汇总进入 `nightly-metrics-interaction-*`，每个文件的通过和失败进入 `e2e-results-interaction-*`。指标与结果在上传前按用例、平台和提交核对。上传的样本只记录测试夹具的数字和构建标识，不保存会话正文、令牌或用户文件。
