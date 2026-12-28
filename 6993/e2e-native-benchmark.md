# PR #6993 真实原生二进制端到端 SSH 连接性能实测报告

- **状态**：`done`
- **测试起止（UTC）**：2026-12-24T05:59:51.160Z ～ 2026-12-24T06:08:43.556Z
- **被测 PR**：[MoonshotAI/kimi-code #6993](https://github.com/MoonshotAI/kimi-code/pull/6993) `perf(kap-server): speed up SSH host and terminal connections`

## 1. 核心结论速览

本次在持久机 `c1`（`mira-workstation`）上分别编译了 PR #6993 前后两组**生产形态 Node SEA 原生 `kimi` 二进制**，在**内核网络命名空间 + veth + 真实 OpenSSH sshd + 内核 `tc netem`** 环境下，通过真实 `kimi server` KAP REST API 做端到端对比（无任何应用层 `setTimeout` 假延迟、不消耗模型配额）。

| 场景（前后交替，中位数，括号内为最小–最大） | 无 netem before → after | RTT≈50ms（tc netem 双向各 25ms）before → after |
| --- | --- | --- |
| 热 daemon 建连 readyMs | 1815.5 → 1142.9 ms（**-37.0%**，省 672.6 ms）<br>范围 b 1728.1–1957.3 / a 1044.9–1241.1 | 2441.2 → 1718.6 ms（**-29.6%**，省 722.5 ms）<br>范围 b 2296.2–2523.9 / a 1664.2–1865.0 |
| 冷 daemon 首次建连 readyMs | 3444.6 → 2799.7 ms（**-18.7%**，省 644.9 ms）<br>范围 b 3317.0–3642.9 / a 2751.8–2832.3 | 3730.5 → 3030.6 ms（**-18.8%**，省 699.9 ms）<br>范围 b 3291.8–3983.8 / a 2727.8–3778.6 |
| 保存新主机全流程 totalMs | 5439.5 → 3802.5 ms（**-30.1%**，省 1637.0 ms）<br>范围 b 5199.7–5731.9 / a 3412.1–3922.0 | 6231.8 → 4194.4 ms（**-32.7%**，省 2037.3 ms）<br>范围 b 5843.5–6368.8 / a 3731.2–4475.4 |

- **无 netem保存流程公钥认证次数**：before `[2, 2, 2, 2, 2]` → after `[1, 1, 1, 1, 1]`（`POST /hosts:test` 探测与后续连接复用同一条 SSH ControlMaster，认证次数 **2→1**）。
- **RTT≈50ms保存流程公钥认证次数**：before `[2, 2, 2, 2, 2]` → after `[1, 1, 1, 1, 1]`（`POST /hosts:test` 探测与后续连接复用同一条 SSH ControlMaster，认证次数 **2→1**）。
- **原生二进制启动开销（各 8 次实测中位数）**：after `kimi --version` = **663.53 ms**（637.49–724.42 ms），`kimi server ensure-daemon --probe` = **684.31 ms**（647.16–707.44 ms），before `kimi --version` = **683.2 ms**。这就是 PR 去掉远端前置 `--version` 在真实二进制上每次建连/探测固定省下的约 **0.6–0.7 s** 来源。
- **热建连与冷建连口径为保守下限**：为保证每次样本严格新建桥接，建连场景在样本间清理了 `ControlPersist` 后台 master；真实桌面端在 60s `ControlPersist` 窗口内连续操作（如先打开终端再发请求、或 60s 内重连）还会额外享受到底层 SSH master 复用带来的跨样本加速（见保存流程内 `test→connect` 已直接体现）。
- **稳态代理请求 RTT 基本不变**：改动只作用于建连与远端引导阶段，不改桥接数据通路。

## 2. 环境、Commit 基点与构建方式

### 2.1 Commit 与基线一致性

- `BEFORE_SHA` = `6474b2089d9d25941a5f483de1a2c4a0ec543274`（`origin/main`：PR 分支 merge 提交的第二父提交，`c6023fc0b^2`）
- `AFTER_SHA` = `c6023fc0b6a04f58b411dc2020ceb0f7624d0dd5`（远端分支 `perf/ssh-host-bootstrap` HEAD，merge 信息：`merge main to pick up upstream mobile test fix (#7003)`）
- **#7003 已包含在两侧共同基线中**：#7003 合入主线提交 `946b74f9e0458b9cb3415d5e659752ee21697687`（2026-12-24 04:49:13 UTC 合入）是 `6474b208` 与 `c6023fc0b` 的共同祖先；`6474b208` 在 #7003 之后仅多 3 条主线提交（#6970、#7006、#6968）。BEFORE 与 AFTER 唯一差异就是 PR #6993 自身的 11 个文件改动（`git diff --stat` 11 files changed, 192 insertions, 22 deletions），上游基线完全对齐。
- 二进制 `--version` 输出：before `2.11.0`，after `2.11.0`。
- 两侧 diff 文件清单：`packages/kap-server/src/services/hosts/{sshKapBridge.ts,sshOptions.ts}`、`packages/kap-server/{package.json,test/hosts.test.ts}`、`apps/kimi-code/src/cli/sub/web/ensure-daemon.ts` 及测试、`apps/desktop/src/main/terminal/manager.ts` 及测试、3 个 changeset。

### 2.2 机器与工具链

- 机器：c1（`mira-workstation`），内核 `6.18.44`，CPU `AMD EPYC`（4 逻辑核），内存 7.8GiB（构建与测试期间可用内存约 5.9GiB，无 swap）。
- 客户端 SSH：OpenSSH_9.2p1 Debian-2+deb12u10, OpenSSL 3.0.22 25 Aug 2026；服务端：`OpenSSH_9.2, OpenSSL 3.0.22 25 Aug 2026`。
- Node：`v24.16.0`（`/workspace/toolchain/node-v24.16.0-linux-x64/bin/node`）；pnpm：`10.33.0`（固定 `/root/.cache/node/corepack/v1/pnpm/10.33.0/dist/pnpm.cjs` wrapper，避免 corepack 串版本）。

### 2.3 真实原生 SEA 构建方式（严格串行）

- 两个独立 git worktree：`/workspace/repro-6993-e2e/before`（detached `6474b208`）与 `/workspace/repro-6993-e2e/after`（detached `c6023fc0b`）。
- 每个目录依次执行（before 全部完成后才开始 after，构建期 `NODE_OPTIONS=--max-old-space-size=3072`，`pnpm install --ignore-scripts --prefer-offline`）：
  1. `pnpm install --ignore-scripts --prefer-offline`
  2. `pnpm run build:packages`
  3. `cd apps/kimi-code && pnpm run build && pnpm run build:native:sea`（`--profile=local`，内嵌 `web-dist`）
- 构建日志时间线：before 05:43:09 install → 05:44:02 app+SEA → 05:45:17 完成；after 05:45:17 install → 05:45:47 app+SEA → 05:46:50 完成。两侧 `--version` 均验证可执行。
- before 二进制：`/workspace/repro-6993-e2e/before/apps/kimi-code/dist-native/bin/linux-x64/kimi`（sha256 `f83f5b860ebde7bde7c8defb6782cf2a1cb1446333659729a047c56bacca07e8`）
- after 二进制：`/workspace/repro-6993-e2e/after/apps/kimi-code/dist-native/bin/linux-x64/kimi`（sha256 `d89894da4b9fc5a4f94cd69ddfaa97ea6f72ce6d9695ccac6f848cb3c2d944e4`）

## 3. 网络拓扑、实测 RTT 与测试隔离方法

### 3.1 真实 OpenSSH 与内核延迟注入

- 拓扑：kernel netns (ns6993) + veth pair (10.200.0.1 <-> 10.200.0.2) + real OpenSSH sshd on port 22 + tc netem for 50ms tier; zero userspace delay injection。
- 宿主机网络命名空间侧 `veth-h` 配置 `10.200.0.1/24`，新建命名空间 `ns6993` 内 `veth-s` 配置 `10.200.0.2/24`（`lo` 均 up）。
- 在 `ns6993` 内运行独立配置的前台 `sshd -D -e`（监听 `10.200.0.2:22`，使用任务目录内新生成的 Ed25519 host key / 客户端密钥，`PasswordAuthentication no`，`UsePAM no`，`PermitRootLogin prohibit-password`，`LogLevel INFO`）。不修改 `/etc/ssh/sshd_config`、不动 `/root/.ssh/authorized_keys`、不抢占宿主机 22 端口；客户端 `/root/.ssh/known_hosts` 测试后恢复原状（实测记录 `rootKnownHostsRestored`）。
- `tc netem` 只在内核 qdisc 生效：档位一不设置 netem；档位二在 `veth-h` 与 `veth-s` 双向各设 `delay 25ms`（标称 RTT = 50ms）。

| 档位 | 网络配置 | 实测 TCP 握手 RTT 中位数（范围） | 10 次原始 TCP RTT (ms) | qdisc 实测 |
| --- | --- | --- | --- | --- |
| `rttUnshaped` | 无 netem（本机网络命名空间 veth 直连，实测 TCP 握手 RTT） | **0.45 ms**（0.39–0.65 ms） | [0.58, 0.46, 0.40, 0.42, 0.49, 0.41, 0.39, 0.65, 0.45, 0.61] | host: `qdisc noqueue 0: root refcnt 2`；ns: `qdisc noqueue 0: root refcnt 2` |
| `rtt50` | tc netem 双向各 25ms（标称 RTT=50ms） | **50.59 ms**（50.50–52.21 ms） | [52.21, 50.54, 50.56, 50.57, 50.50, 50.67, 50.56, 50.74, 50.64, 50.60] | host: `qdisc netem 8001: root refcnt 5 limit 1000 delay 25ms`；ns: `qdisc netem 8002: root refcnt 5 limit 1000 delay 25ms` |

- 实测 TCP RTT 方法：Node net.createConnection TCP SYN to SYN-ACK completion time, sequential, 40ms spacing。

### 3.2 客户端、计时口径与防串样本措施

- 两端各起一个真实原生二进制本地服务：`kimi server --json --port <空闲端口> --log-level silent`（独立 `KIMI_CODE_HOME`：`client-home-before` / `client-home-after`），从 stdout 首行 JSON 读取 `origin` 和 `token`，后续所有请求为带 `Authorization: Bearer` 的真实 KAP REST 请求（`fetch` 带 `AbortSignal.timeout(90000)`），先确认 `/api/v1/healthz` 200。
- **远端 wrapper**：`bin-remote-before` / `bin-remote-after` 各自 `export KIMI_CODE_HOME=<BASE>/remote-home-<side>` 后 `exec` 对应原生二进制，保证两端远端 daemon 目录、socket 完全隔离。
- **mux 隔离**：PR #6993 sshMultiplexArgs uses os.tmpdir()/kimi-ssh-mux-0; we set private short TMPDIR per client (/tmp/k6993b and /tmp/k6993a, keeping sun_path well below 108 bytes including OpenSSH temp suffix) so ControlPersist masters are isolated and verifiably cleaned to 0 between samples.
- **每次样本严格新建桥接（零复用旧桥接）**：每个样本用全新唯一 host id；样本前对两端执行 `DELETE /api/v1/hosts/{id}` 清理所有已配置 host 并**回读 `GET /api/v1/hosts` 确认列表为空**（DELETE 请求不带 `Content-Type: application/json` 空 body，避免 Fastify 返回 `50001` 空 JSON body 错误）；杀掉属于该客户端的本地 `ssh` 后代进程与专属 mux 目录下残留的 `ControlPersist` master 进程并删除残留 socket 文件，等待 `/proc/net/tcp` 中到 `10.200.0.2:22` 的 `ESTABLISHED` 连接稳定为 0（每次实测 `tcpBefore=0`）。样本计时结束后在计时窗口外做上述清理。
- **远端 daemon 冷清理**：原生二进制启动后 `process.title` 会把 `/proc/<pid>/cmdline` 改写为 `kimi-code`，单靠 `cmdline` 匹配不到远端 daemon；因此测试通过 `/proc/<pid>/environ` 中精确的 `KIMI_CODE_HOME=<remote-home>` 项匹配远端 daemon 及其 `ensure-daemon` 进程，SIGTERM（必要时 SIGKILL）等待全部退出并确认进程数为 0，再删除 `daemon.sock` 与失效 `.lock` 文件后才开始计时；热 daemon 场景则预热常驻并在每次样本确认远端 daemon 进程存在。
- **热/冷建连计时口径**：客户端纯 HTTP 测试下 `hostBridges.activate()` 未因 PUT 提前触发（仅 WS upgrade 或 `hostSources` 扇出会激活 `startPending`），因此 `PUT` 后 host 处于 `pending`，由 `POST /hosts:connect` 发起连接。`readyMs` = `POST /hosts:connect` 开始到返回且快照 `status` 为 ready；`putToReadyMs` = `PUT` 前到 `ready`（两者相差一次几毫秒级的 PUT HTTP 往返，报告中同时列出）。冷建连的 `readyPlusMetaMs` = `POST connect` 前到首次 `/proxy/api/v1/meta` 返回 200 且含 `server_version`。
- **证据指标**：`auths` = 计时窗口内 `sshd -D -e` 日志中 `Accepted publickey` 行数差；`tcpDelta` = `ready` 时刻本机 `/proc/net/tcp` 到 `10.200.0.2:22` 的 `ESTABLISHED` 连接数减去样本前基线（0）；`localSshChildren` = `ready` 时刻客户端进程树下 `ssh` 子进程数。
- **交替与预热**：warmupDiscarded=`true`（每对 i 偶数 before 先、i 奇数 after 先；每个建连类场景正式样本前先跑 1 对预热并丢弃；稳态代理 RTT 每侧每接口先跑 2 次预热丢弃后，再交错各测 20 次）。所有计入样本均 `status === 'ready'`（非 ready 直接报错终止，未计入）。分位数方法：linear interpolation (type 7): idx = (n-1)*p。

## 4. 真实原生二进制启动开销实测

在正式网络测试前、机器空闲时用隔离 `KIMI_CODE_HOME=/workspace/repro-6993-e2e/probe-home` 串行实测（各丢弃 1 次预热，正式计 8 次）：

| 命令 | 中位数 (ms) | 最小–最大 (ms) | 退出码 | 8 次原始耗时 (ms) |
| --- | --- | --- | --- | --- |
| after `kimi --version` | 663.5 | 637.5–724.4 | [0, 0, 0, 0, 0, 0, 0, 0] | [653.7, 652.0, 640.5, 637.5, 724.4, 673.4, 694.4, 696.7] |
| after `kimi server ensure-daemon --probe` | 684.3 | 647.2–707.4 | [0, 0, 0, 0, 0, 0, 0, 0] | [707.4, 702.9, 662.5, 689.4, 647.2, 694.2, 679.2, 665.8] |
| before `kimi --version`（对照） | 683.2 | 662.2–748.9 | [0, 0, 0, 0, 0, 0, 0, 0] | [683.4, 717.4, 665.8, 683.0, 664.6, 709.8, 748.9, 662.2] |

结论：真实 SEA 二进制单次启动约 **0.6–0.7 s**（需解包/编译执行约 22MB 内嵌 bundle，与玩具 shell 脚本的 ~30ms 相差近 20 倍）。`before` 远端引导每次执行 `<bin> --version; <bin> server ensure-daemon` 要多付出一整次原生二进制启动；`after` 直接执行 `ensure-daemon` 并读取就绪标记 JSON 中的版本号，直接省掉这次启动。

## 5. 分场景端到端实测结果

### 5.1 无 netem（内核 veth 直连）（实测 TCP RTT 中位 0.45 ms）

#### 场景 1：热 daemon 建连（远端 daemon 预热常驻，每侧 7 次）

| 指标 | before 中位数（范围）ms | after 中位数（范围）ms | 中位数节省（变化） |
| --- | --- | --- | --- |
| readyMs（POST connect 至 ready） | 1815.5（1728.1–1957.3） | 1142.9（1044.9–1241.1） | 672.6 ms（-37.0%） |
| putToReadyMs（PUT 前至 ready） | 1824.4（1738.5–1971.8） | 1156.5（1054.8–1249.6） | 667.8 ms（-36.6%） |

- 原始 `readyMs`：before [1732.2, 1728.1, 1790.0, 1847.7, 1815.5, 1848.7, 1957.3]；after [1142.9, 1178.2, 1140.8, 1179.7, 1061.6, 1044.9, 1241.1]。
- `auths` 序列：before [1, 1, 1, 1, 1, 1, 1]；after [1, 1, 1, 1, 1, 1, 1]（样本间清理 master 后两边每次均为 1 次公钥认证）。
- `tcpDelta` 序列：before [1, 1, 1, 1, 1, 1, 1]；after [1, 1, 1, 1, 1, 1, 1]。
- `localSshChildren` 序列：before [1, 1, 1, 1, 1, 1, 1]；after [1, 1, 1, 1, 1, 1, 1]（每次 ready 均有 ≥1 本地 ssh 子进程）。每次返回后 `/proxy/api/v1/meta` 均 200 且含 `server_version`（验证请求本身耗时中位 before 6.2 ms / after 6.0 ms）。

#### 场景 2：冷 daemon 首次建连（每次远端 daemon 死透清零，每侧 5 次）

| 指标 | before 中位数（范围）ms | after 中位数（范围）ms | 中位数节省（变化） |
| --- | --- | --- | --- |
| readyPlusMetaMs（connect 至首次 meta 200） | 3455.9（3324.2–3650.8） | 2806.8（2757.5–2841.2） | 649.1 ms（-18.8%） |
| readyMs（POST connect 至 ready） | 3444.6（3317.0–3642.9） | 2799.7（2751.8–2832.3） | 644.9 ms（-18.7%） |
| putToReadyMs（PUT 前至 ready） | 3453.5（3323.9–3656.3） | 2819.2（2761.9–2842.7） | 634.3 ms（-18.4%） |

- 原始 `readyMs`：before [3317.0, 3486.9, 3345.1, 3642.9, 3444.6]；after [2799.7, 2821.8, 2751.8, 2789.7, 2832.3]。
- 原始 `readyPlusMetaMs`：before [3324.2, 3493.5, 3353.0, 3650.8, 3455.9]；after [2806.8, 2829.1, 2757.5, 2800.5, 2841.2]。
- `auths` 序列：before [1, 1, 1, 1, 1]；after [1, 1, 1, 1, 1]。`tcpDelta`：before [1, 1, 1, 1, 1]；after [1, 1, 1, 1, 1]。

#### 场景 3：保存新主机全流程（冷 daemon，`POST hosts:test` → `PUT` → `POST connect`，每侧 5 次）

| 指标 | before 中位数（范围）ms | after 中位数（范围）ms | 中位数节省（变化） |
| --- | --- | --- | --- |
| totalMs（test 前至 connect ready） | 5439.5（5199.7–5731.9） | 3802.5（3412.1–3922.0） | 1637.0 ms（-30.1%） |
| testMs（POST hosts:test） | 1916.3（1807.1–2082.6） | 1171.0（1122.0–1208.4） | 745.3 ms（-38.9%） |
| connectMs（test 后 PUT+connect 至 ready） | 3471.8（3382.2–3651.5） | 2596.9（2283.3–2749.0） | 874.9 ms（-25.2%） |

- 原始 `totalMs`：before [5439.5, 5199.7, 5731.9, 5397.6, 5517.1]；after [3824.9, 3802.5, 3922.0, 3796.5, 3412.1]。
- **公钥认证次数 `auths`**：before **[2, 2, 2, 2, 2]** → after **[1, 1, 1, 1, 1]**（`after` 的 `hosts:test` 探测建立的 ControlMaster 在 `ControlPersist=60` 内被随后的 `connect` 直接复用，省去第二次 TCP 握手、密钥交换与公钥认证）。
- `tcpDelta`（ready 时并发 ESTABLISHED 连接数）：before [1, 1, 1, 1, 1]；after [1, 1, 1, 1, 1]。`localSshChildren`：before [1, 1, 1, 1, 1]；after [1, 1, 1, 1, 1]。

#### 场景 4：稳态真实代理请求 RTT（连接保持 ready，每侧每接口交错各 20 次）

| 接口 | before p50 (ms) | before p95 (ms) | after p50 (ms) | after p95 (ms) | p50 变化 |
| --- | --- | --- | --- | --- | --- |
| `/api/v1/healthz` | 3.1 | 5.8 | 3.4 | 5.2 | +8.3% |
| `/api/v1/meta` | 3.9 | 6.1 | 3.6 | 5.9 | -8.1% |
| `/api/v1/workspaces` | 4.0 | 4.5 | 3.8 | 5.1 | -4.5% |

- 样本后测试 host 已清理。原始 20 次数组完整保存在 `result.json` 对应 `proxyRtt.endpoints.<name>` 下。

### 5.2 tc netem 双向各 25ms（标称 RTT=50ms）（实测 TCP RTT 中位 50.59 ms）

#### 场景 1：热 daemon 建连（远端 daemon 预热常驻，每侧 7 次）

| 指标 | before 中位数（范围）ms | after 中位数（范围）ms | 中位数节省（变化） |
| --- | --- | --- | --- |
| readyMs（POST connect 至 ready） | 2441.2（2296.2–2523.9） | 1718.6（1664.2–1865.0） | 722.5 ms（-29.6%） |
| putToReadyMs（PUT 前至 ready） | 2454.4（2304.0–2534.4） | 1726.5（1670.3–1871.9） | 727.9 ms（-29.7%） |

- 原始 `readyMs`：before [2322.5, 2456.1, 2441.2, 2374.2, 2296.2, 2441.3, 2523.9]；after [1696.5, 1718.6, 1724.7, 1664.2, 1686.8, 1742.9, 1865.0]。
- `auths` 序列：before [1, 1, 1, 1, 1, 1, 1]；after [1, 1, 1, 1, 1, 1, 1]（样本间清理 master 后两边每次均为 1 次公钥认证）。
- `tcpDelta` 序列：before [1, 1, 1, 1, 1, 1, 1]；after [1, 1, 1, 1, 1, 1, 1]。
- `localSshChildren` 序列：before [1, 1, 1, 1, 1, 1, 1]；after [1, 1, 1, 1, 1, 1, 1]（每次 ready 均有 ≥1 本地 ssh 子进程）。每次返回后 `/proxy/api/v1/meta` 均 200 且含 `server_version`（验证请求本身耗时中位 before 56.6 ms / after 56.6 ms）。

#### 场景 2：冷 daemon 首次建连（每次远端 daemon 死透清零，每侧 5 次）

| 指标 | before 中位数（范围）ms | after 中位数（范围）ms | 中位数节省（变化） |
| --- | --- | --- | --- |
| readyPlusMetaMs（connect 至首次 meta 200） | 3788.1（3347.9–4040.3） | 3087.6（2784.2–3835.4） | 700.5 ms（-18.5%） |
| readyMs（POST connect 至 ready） | 3730.5（3291.8–3983.8） | 3030.6（2727.8–3778.6） | 699.9 ms（-18.8%） |
| putToReadyMs（PUT 前至 ready） | 3739.2（3298.7–3994.3） | 3041.8（2735.1–3807.0） | 697.4 ms（-18.6%） |

- 原始 `readyMs`：before [3983.8, 3730.5, 3812.2, 3291.8, 3310.4]；after [3778.6, 3141.2, 3030.6, 3029.4, 2727.8]。
- 原始 `readyPlusMetaMs`：before [4040.3, 3788.1, 3868.9, 3347.9, 3366.0]；after [3835.4, 3203.7, 3087.6, 3085.0, 2784.2]。
- `auths` 序列：before [1, 1, 1, 1, 1]；after [1, 1, 1, 1, 1]。`tcpDelta`：before [1, 1, 1, 1, 1]；after [1, 1, 1, 1, 1]。

#### 场景 3：保存新主机全流程（冷 daemon，`POST hosts:test` → `PUT` → `POST connect`，每侧 5 次）

| 指标 | before 中位数（范围）ms | after 中位数（范围）ms | 中位数节省（变化） |
| --- | --- | --- | --- |
| totalMs（test 前至 connect ready） | 6231.8（5843.5–6368.8） | 4194.4（3731.2–4475.4） | 2037.3 ms（-32.7%） |
| testMs（POST hosts:test） | 2313.1（2184.4–2581.6） | 1722.5（1599.1–1856.8） | 590.6 ms（-25.5%） |
| connectMs（test 后 PUT+connect 至 ready） | 3717.2（3589.7–4047.6） | 2422.0（2125.6–2610.6） | 1295.2 ms（-34.8%） |

- 原始 `totalMs`：before [5843.5, 6283.1, 6231.8, 6120.9, 6368.8]；after [4194.4, 3731.2, 4475.4, 4226.1, 4066.6]。
- **公钥认证次数 `auths`**：before **[2, 2, 2, 2, 2]** → after **[1, 1, 1, 1, 1]**（`after` 的 `hosts:test` 探测建立的 ControlMaster 在 `ControlPersist=60` 内被随后的 `connect` 直接复用，省去第二次 TCP 握手、密钥交换与公钥认证）。
- `tcpDelta`（ready 时并发 ESTABLISHED 连接数）：before [1, 1, 1, 1, 1]；after [1, 1, 1, 1, 1]。`localSshChildren`：before [1, 1, 1, 1, 1]；after [1, 1, 1, 1, 1]。

#### 场景 4：稳态真实代理请求 RTT（连接保持 ready，每侧每接口交错各 20 次）

| 接口 | before p50 (ms) | before p95 (ms) | after p50 (ms) | after p95 (ms) | p50 变化 |
| --- | --- | --- | --- | --- | --- |
| `/api/v1/healthz` | 55.1 | 56.3 | 55.2 | 58.1 | +0.1% |
| `/api/v1/meta` | 55.4 | 58.2 | 56.0 | 58.6 | +1.1% |
| `/api/v1/workspaces` | 55.9 | 59.1 | 55.9 | 67.6 | -0.1% |

- 样本后测试 host 已清理。原始 20 次数组完整保存在 `result.json` 对应 `proxyRtt.endpoints.<name>` 下。

## 6. 结果归因与对实际使用场景的含义

1. **去掉远端前置 `kimi --version` 是最大的固定单项收益（约 0.6–0.7 s/次）**：实测真实 SEA 二进制启动一次约 0.66s，`before` 每次建连前都在远端先跑一次 `--version` 再跑 `ensure-daemon`；`after` 省掉这一次完整进程启动。这解释了热建连在无网络延迟下仍能稳定下降约 600–700ms。
2. **冷 daemon 建连叠加 20ms 早期快轮询收益**：`after` 前 20 次 socket 轮询从固定 200ms 改为 20ms 间隔（30s 总预算不变），新 daemon 就绪后平均提前约 100–180ms 被发现；与省掉 `--version` 叠加后冷建连收益与热建连相近。
3. **SSH 连接复用（ControlMaster）在「先测再连」和多会话场景中消除整轮握手**：保存新主机流程 `hosts:test` → `connect` 中，公钥认证次数实测从 2 次降为 1 次；除了少一次握手固定开销，在 RTT≈50ms 下第二次握手原本要吃多个网络 RTT（TCP、密钥交换、认证），mux 复用直接把这些往返降为本地 unix socket 通信。同理，打开 SSH 终端、60s `ControlPersist` 窗口内的重连也会复用同一条底层 SSH 连接。
4. **稳态请求 RTT 不受影响**：桥接一旦建立，`StdioHostSession` 的数据帧通路未改动，代理 healthz/meta/workspaces 的 p50/p95 两侧一致（差异在毫秒级测试抖动内）。

## 7. 限制因素与产物路径

### 7.1 限制因素说明

- **网络模型为内核模拟固定 RTT**：`ns6993` + veth + `tc netem` 在单机内模拟固定往返，未包含公网抖动、丢包重传或跨地域拥塞；真实高延迟/抖动链路下，少一次握手与少一次前置命令的收益绝对值会更大。
- **远端 daemon 与本机客户端同机**：远端 sshd 会话和远端 daemon 都运行在同一台 c1 上（不同网络命名空间与独立 `KIMI_CODE_HOME`）。「省一次 22MB SEA 进程启动」的绝对耗时取决于 CPU 速度，在更弱的远端服务器上会更大，在更快的服务器上会略小。
- **远端 `KIMI_CODE_HOME` 为干净全新目录**：没有历史会话、大型配置或大量插件；真实远端环境较重时冷 daemon 首次启动绝对耗时会更长，但「少启动一次 `--version` + 更快 socket 轮询 + mux 复用」的机制收益方向不变。
- **热/冷建连为保守口径（样本间清理 mux master）**：实际桌面端连续操作会跨样本复用 60s `ControlPersist` master（例如开终端后再开第二个终端、60s 内重连），这部分加速在场景 1/2 中被刻意剥离以公平对比单次建桥成本，但场景 3 的 `test→connect` 已体现同流程内的复用收益。
- **样本量与未覆盖平台**：热建连每侧每档 n=7、冷建连 n=5、保存流程 n=5、代理 RTT 每接口 n=20，均丢弃预热样本，故同时给出 min–max 与全部原始数组。未在 Windows 本机或真实公网远端机器实测（Windows 本机 PR 不传 mux 参数，仍可享受去掉前置 `--version` 与 20ms 快轮询收益）。
- **测试后环境清理**：runner 结束时 `cleanup` 记录 `{"ns6993StillListed": false, "rootKnownHostsRestored": true, "remainingTestSshOrDaemons": 0}`；外层 `cleanup-6993.sh` 再次按专属命名空间 inode、专属 `KIMI_CODE_HOME` 与专属 mux 目录兜底清理，不触碰 c1 上其它任务进程。

### 7.2 原始数据与脚本产物

- 全部原始样本与汇总 JSON：[`6993/e2e-native-result.json`](https://github.com/MoonshotAI/kimi-code/blob/pr-assets/6993/e2e-native-result.json)
- 原生启动开销原始数据：[`6993/e2e-native-startup-probe.json`](https://github.com/MoonshotAI/kimi-code/blob/pr-assets/6993/e2e-native-startup-probe.json)
- 测试机本地构建与运行目录：`/workspace/repro-6993-e2e/`（含 before/after 两个独立 worktree、原生 SEA 二进制、`runner.mjs` / `probe-startup.mjs` / `run-bench.sh` 测试脚本与完整构建、sshd 日志）。
