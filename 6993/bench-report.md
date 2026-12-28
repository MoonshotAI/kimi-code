# PR #6993 SSH 建连优化基准报告

## 测量环境与口径

- 机器：Linux x86_64 容器，4 vCPU，OpenSSH 客户端与服务端均为 OpenSSH_9.2p1（Debian 12），Node v24.24.0。
- 被测代码：`SshKapBridge`（packages/kap-server）与远端 `ensure-daemon`（apps/kimi-code）连同真实 `StdioHostSession` / `stdioRpc` 用 esbuild 分别打包为 CommonJS 产物。before 取自分支基点提交 `93ea7fb`，after 取自 PR 分支提交 `dd88633`。
- 远端服务：本地真实 `sshd` 监听 `127.0.0.2:22`，真实拉起独立后台 daemon 进程监听 Unix socket（协议版本和 API level 与生产相同，业务路由用固定返回 200 的轻量 handler 替代，避免模型/工作区差异干扰）。
- 网络延迟注入：本机 `127.0.0.1:22` 到 `127.0.0.2:22` 的 TCP FIFO 队列代理，按单向往返一半延迟注入（20 / 50 / 100ms 网络 RTT 分别对应单向 10 / 25 / 50ms）。队列按时间戳顺序发送，不改变字节顺序。
- 计时与校验口径：计时从调用 `connect()`（或保存流程的 `probe()`）开始，到 `connect()` resolve（收到远端 `__KIMI_ENSURE_DAEMON__` ready 标记）为止。每次计时结束后立即通过桥接发一次真实 `GET /api/v1/healthz`，要求 HTTP 200 且响应体含 `{"ok":true}`，不满足则整轮报错退出。本轮全部样本均通过，0 次失败或超时。
- 抗干扰设计：before 与 after 逐对交替运行，奇偶对轮换先后顺序抵消顺序与缓存偏差。热建连每边 7 次，冷建连与保存流程每边 5 次。冷样本在每次运行前确认远端 daemon 进程已退出（pgrep 轮询）并关闭已有 mux master。热样本保持 daemon 常驻，after 允许在 60s `ControlPersist` 内复用 master（对应真实交互使用）。
- 系统负载：测试期间 4 核机器 load average 低于 1，无其他编译任务并发运行。

## 结果汇总（中位数 ms，括号内为最小–最大范围）

| 网络 RTT | 场景 | before 中位（范围） | after 中位（范围） | 中位变化 |
|---|---|---|---|---|
| 20ms | 热 daemon 建连 `connect()` | 656.2（627.1–717.8） | 307.3（248.0–373.8） | -53.1% |
| 50ms | 热 daemon 建连 `connect()` | 789.6（774.9–810.2） | 334.2（291.2–375.2） | -57.7% |
| 100ms | 热 daemon 建连 `connect()` | 1188.0（1123.2–1281.6） | 429.9（375.6–503.6） | -63.8% |
| 20ms | 冷 daemon 首次建连 `connect()` | 901.4（862.4–912.7） | 636.4（632.0–703.8） | -29.4% |
| 50ms | 冷 daemon 首次建连 `connect()` | 1035.6（989.0–1054.8） | 836.1（827.3–866.5） | -19.3% |
| 100ms | 冷 daemon 首次建连 `connect()` | 1377.2（1364.9–1393.9） | 1183.9（1166.7–1225.0） | -14.0% |
| 20ms | 保存流程 `probe() → connect()`（冷 daemon） | 1589.2（1399.6–1643.9） | 967.8（916.7–1067.4） | -39.1% |
| 50ms | 保存流程 `probe() → connect()`（冷 daemon） | 1868.0（1812.3–1945.4） | 1225.6（1144.0–1326.4） | -34.4% |
| 100ms | 保存流程 `probe() → connect()`（冷 daemon） | 2539.4（2532.2–2560.5） | 1625.4（1535.1–1657.6） | -36.0% |

保存流程中，`sshd` 日志统计到的公钥认证次数：

- before：5 次样本全部为 `[2, 2, 2, 2, 2]`（`probe` 与 `connect` 各做一次完整 SSH 认证）。
- after：5 次样本全部为 `[1, 1, 1, 1, 1]`（`connect` 复用了 `probe` 建立的 master 连接，只新开 channel，未重新认证）。

## 限制因素分析

- 改动后热建连的时间主要花在一次 mux channel open/exec 与 marker 回程（约 2 个网络 RTT）以及远端 `ensure-daemon` 进程冷启动（本容器内 node 进程启动加 Unix socket /meta RPC 约 150–200ms）。50ms RTT 下网络部分约 100ms，其余约 230ms 是远端进程与 sshd channel 处理的 CPU 开销。
- 改动后冷建连多出的约 200ms 相比 before 的差值，主要来自不再串行启动一次 `--version` 进程（本环境单次极简 node CLI 启动约 32ms，before 还会多一行 stdout 刷新）和冷启动前 20 次 20ms 轮询消除了 200ms 轮询粒度空等（daemon 在第 1–2 次短轮询内命中）。剩余耗时瓶颈是远端新 daemon 进程自身的模块加载与初始化。
- 冷启动超时预算未缩短：单测断言 30s 超时累计等待时长仍精确等于 30,000ms。

## 回归守卫红绿验证

在保留本 PR 测试改动的前提下，用 git 撤回 `sshKapBridge.ts`、`manager.ts`、`ensure-daemon.ts` 三个源码文件到基点提交后运行目标用例，以下 5 处断言全部失败（恢复源码后全部通过）：

1. `packages/kap-server/test/hosts.test.ts` → `runs ensure-daemon and probe without a separate --version command`（旧实现远端命令带 `--version;` 前缀，与期望不符）
2. `packages/kap-server/test/hosts.test.ts` → `passes multiplexing options to ssh probes on POSIX hosts and omits them on Windows`（旧实现 ssh argv 不含 `ControlMaster=auto`）
3. `packages/kap-server/test/hosts.test.ts` → `quotes the remote binary while keeping home expansion`（`remoteKimiCommand` 返回值期望已更新）
4. `apps/desktop/tests/main/terminal/manager.test.ts` → `spawns ssh in the local home dir when an ssh target is provided`（旧实现终端 argv 不含 mux 参数）
5. `apps/kimi-code/test/cli/web/web.test.ts` → `polls a newly spawned server every 20ms during early startup`（旧实现 waits 为 `[200, 200]`，期望 `[20, 20]`）

## 复现说明

附件 `ab-bench.cjs` 是本次运行的基准脚本，`ab-results.json` 是原始汇总数据。复现步骤：

1. 在本机以 `127.0.0.2:22` 启动一个测试用 OpenSSH `sshd`，准备密钥对 `client_key` 与测试 HOME（before 与 after 分别使用独立的 `home/.kimi-code` 目录，避免共享 daemon socket）。
2. 用 esbuild 分别打包基点与 PR 分支的 `SshKapBridge`（连同同目录的 `stdioHostSession.ts`、`hostSession.ts`、`hostProtocol.ts` 和 `transport/jsonlRpcStream.ts`）为 `client.cjs`。
3. 打包远端 `ensure-daemon.ts` 与 `stdioRpc.ts` 为支持 `--version`、`server ensure-daemon [--probe]` 和 `server --socket <path>` 三个入口的 CLI 脚本，其中 `server --socket` 启动监听 Unix socket 的 `stdioRpc` 服务并应答 `/api/v1/meta`（返回 `server_version`）与健康检查。将 CLI 包装脚本放到各 HOME 下的 `.kimi-code/bin/kimi` 并自行导出 `BENCH_KIMI_HOME`。
4. 以 `/tmp/node24/bin/node ab-bench.cjs <after展开后的ControlPath路径>` 运行脚本（脚本在 `127.0.0.1:22` 起代理转发到 `127.0.0.2:22`，并在 `sshd.log` 同目录下统计 `Accepted publickey` 行数）。
