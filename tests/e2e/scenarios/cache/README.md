# prompt 缓存

用户做了某个操作之后，产品发给模型服务的下一次请求，仍然以上一次请求为前缀，供应商那边的 prompt 缓存才用得上；缓存没命中，用户就要多付钱、多等。少数操作本来就该断开缓存（例如撤销、改思考强度），那就要求只在声明的位置断开，之后接着延续。

## 怎么判断

- **账本**：testkit 的假模型给每个会话记一本账，默认对所有场景都开着。每个主请求和压缩请求都必须延续上一个主请求；有意的断点在触发它的请求之前用 `model.expectCacheBreak(原因, { at, keepsBefore })` 声明，`at` 说明断在哪一段（例如 `history`、模型设置），`keepsBefore` 写明哪条历史消息之前必须原样保留（撤销场景写被撤回的提示词）。声明只解释它之后到达的请求。主请求必须带缓存键，收尾时还查每个会话只用了一个缓存键。
- **清单**：[`catalog.yaml`](catalog.yaml) 的 `entries` 列出所有会改变请求的用户操作，每项写明承诺保持（`keeps`）还是有意断开（`breaks`，带断点位置和原因），以及哪些测试覆盖它、没覆盖的缺什么。`sources` 是从产品代码这一侧登记的来源：注册到请求管线上的解析器和恢复、重建历史的调用点、wire 记录类型、配置段、各个面的斜杠命令。能改请求的写 `affects: request`，并列出对应的条目或写明缺口；改不了请求的写 `affects: nothing` 和理由。清单是这个目录的权威说明，本 README 不重复它的内容。
- **检查**：`scripts/checks/e2e-cache-catalog.mjs` 保证每项都有测试或写明的缺口，每个场景都登记了；承诺保持的场景不能声明断点，承诺断开的场景要在同一次 `expectCacheBreak` 调用里声明清单的原因和位置。它还从产品代码和两份清单文件（`wire-manifest.d.ts`、`config-manifest.toml`）里找出全部来源，和 `sources` 对照：代码里多出没登记的来源、登记了代码里已经没有的来源，都会报错。产品新加一个能改请求的东西时，lint 会要求先想清楚它属于哪个条目、有没有测试。
- **先证明操作生效**：缓存场景先确认操作真的发生了（用户看得到的效果，或者模型收到的内容），再断言前后请求的延续关系。否则操作没生效时，账本比较的是两次一样的请求，永远是绿的。

## 压缩回归

窗口用例先在用户最常用的 K3.1 Pro 和 K3.2 Flash 上跑，100 万窗口，触发设置都用默认值。改过触发比例和预留空间的情况在 K3-256k 上检查，含预留等于窗口和超过窗口 1 个 token。前一次读取的总量离触发点差一个 token，后一次正好到达。输入含 4096 个缓存读取 token，输出 1 个 token。分别固定回答用量，避免客户端工具清单大小影响下一轮。这里控制的是模型上报的用量，真实工具调用、压缩、重启、分叉和下一次发送都由产品执行。

每次压缩检查上一条主请求、压缩请求、重建后的第一条主请求及后续接续。正常压缩时只允许重建历史，摘要必须恰好一份。A7 的 HTTP 拒绝与 A15 的截断响应分别检查。A10 还逐项比较换键时的请求前缀，A11 的服务端跨键命中仍未知。

[进程崩溃恢复](../../../scenarios/compaction-cache-recovery.test.ts) 单独覆盖 A14。进程在提问落盘后崩溃，模型从 100 万窗口的换成 K3-256k。摘要只能覆盖已完成的部分，压缩请求必须保留提问前的前缀。被中断的问题和修正都要原样交给后续主请求，再重开时仍应逐条延续。

## 如何登记有意断开的请求

- 在 `break.reason` 写明原因，在 `break.at` 标出 `header` 或 `history`。原因用字符串字面量或同一文件中的字符串常量，位置在调用的选项对象里直接写出。
- 缓存专项目录里的显式场景各自声明断点。只有下层测试时，至少列出一个实际声明断点的 `engine` 或 `kap` 用例，`case` 写完整标题，参数化标题写首个插值前的固定部分。可同时登记验证其他结果的辅助用例。
- lint 静态检查声明，不能证明运行时一定经过该调用。测试还要核对操作确实生效、允许改变的部分和仍须保留的内容。比如新增工具时，检查旧工具定义与顺序、对话历史和本轮提问。

## 改动须知

缓存场景的断言几乎全是契约，规则统一写在这里：

- 承诺保持的场景红了，不能靠加一个 `expectCacheBreak` 变绿。加断点等于把清单里这项的 `promise` 从 `keeps` 改成 `breaks`，是产品行为的变化（用户要多付钱），PR 里要写明理由并由负责人确认。
- 承诺断开的场景，断点的位置（`at`、`keepsBefore`）也是契约：断点往前挪，意味着丢掉的缓存更多。
- 场景里用来造操作的内容（文件内容、命令、MCP 工具的名字）是造景，可以改。
- 新增或删除场景时同步改 `catalog.yaml`，否则 lint 不过。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

「条目」是 `catalog.yaml` 里的 id。来源只列加入它的 PR；这个目录大部分场景来自 prompt 缓存专题（#5526、#5545、#5553、#5578）。

| 场景 | 条目 | 保障什么 | 来源 |
|---|---|---|---|
| `restart-keeps-the-prefix` | A1 | 工具调用、审批、重启一路下来，所有请求在一个前缀上 | #5526 |
| `going-back-to-an-earlier-session-keeps-its-prefix` | A2 | 开新会话再回到旧会话，旧会话的前缀不变 | #5578 |
| `manual-compaction-keeps-the-prefix-across-a-restart` | A3 | 手动压缩之后（含重启）前缀延续 | #5578 |
| `automatic-compaction-keeps-the-prefix` | A4 | 回合中途触发自动压缩，前缀延续 | #5526 |
| `automatic-compaction-at-window-boundaries` | A4 | K3.1 Pro 和 K3.2 Flash 的 100 万窗口用默认设置，另有 K3-256k 的四种触发设置，检查触发时点、预留空间和工具占位 | 补 #6493 的触发边界和 #6310 的末次工具占位 |
| `repeated-manual-compaction-keeps-large-reads-out-of-follow-ups` | A3 | 两次读大文件并手动压缩，检查重建与重启后的未复用增量 | 扩展 #5578 的手动压缩和 #5868 的工具恢复 |
| `repeated-compaction-across-a-restart` | A3、A4 | K3.1 Pro 和 K3.2 Flash 各跑一轮三次自动压缩，重启后手动压缩，旧摘要不回流 | 组合 #6161 的原文保留与 #6398 的压缩恢复 |
| `fork-after-compaction-keeps-the-inherited-prefix` | A3、A10 | 分叉继承压缩后历史，分支再次压缩，再切回、重启 | 扩展 #6386 的分叉隔离与 #5868 的工具恢复 |
| `compaction-retry-keeps-the-prefix` | A7 | 拒绝后缩短重试，重建与重启续接 | 扩展 #6456 的缩短重试 |
| `compaction-protects-the-pending-prompt` | A15 | 摘要截断重试不吞掉待处理的修正 | 扩展 #6310 的窗口不足重试 |
| `quit-during-the-first-reply-after-compaction` | A4、A6 | 拒绝写入，压缩后的第一份回复中途退出，再重启两次核对请求 | 组合 #5512 的中途退出与 #5851 的重启检查 |
| `undo-breaks-only-the-history` | A5 | 撤销只在历史这一段断开，之后接着延续 | #5578 |
| `tool-results-keep-the-prefix-across-a-restart-and-a-reload` | A8、A9 | 各种工具返回结果之后重启、重新加载，重建的历史和运行时一字不差 | 修 bug #5640（恢复后工具结果的附注发法不同）；#5659 补了并行工具调用的顺序 |
| `permission-mode-changes-keep-the-prefix-across-a-restart` | B1 | 切到「Never Ask」再切回来，之后重启，前缀不变；权限模式的两条提醒在重启之后也被比较 | 补 #5838 的重建覆盖率摘要列出的缺口 |
| `plan-mode-keeps-the-prefix` | B2 | 开关计划模式，之后重启，前缀不变 | #5578 |
| `switching-to-another-model-and-back-keeps-the-prefix` | B3 | 切到另一个模型再切回来，第一个模型的前缀还在 | #5578 |
| `thinking-effort-change-breaks-only-the-model-settings` | B4 | 改思考强度只在模型设置这一段断开 | #5578 |
| `adding-a-workspace-directory-keeps-the-prefix` | B7 | `/add-dir` 之后（含重启）系统提示词、工具列表、前缀都不变 | #5578 |
| `reload-keeps-the-prefix` | B8 | 配置没变时 `/reload` 不改请求 | #5578 |
| `mcp-tool-change-keeps-the-tool-list` | C1 | 调过 MCP 工具之后，服务中途加工具，工具列表不变（新工具走提醒），重启后也是 | #5526。合入后抓到过 #5433 带来的回归 |
| `mcp-tool-change-with-on-demand-loading-keeps-the-prefix` | C1 | 按需加载工具时，延迟加载的 MCP 服务中途加工具，前缀不变 | #5526 |
| `mcp-reconnect-keeps-the-prefix` | C2 | MCP 服务断开重连，工具列表和前缀不变 | #5545 |
| `skill-keeps-the-prefix` | C4 | 用技能开一个回合，系统提示词、工具列表、前缀不变 | #5578 |
| `turning-the-browser-control-off-and-on-keeps-the-prefix` | C5 | 关掉再打开内置浏览器控制，工具列表和前缀不变 | #5578 |
| `editor-mcp-server-on-session-load-keeps-the-prefix` | C6 | ACP 编辑器重开会话时再传一次同样的 MCP 服务，工具列表和前缀不变 | #5545 |
| `stopped-turns-keep-the-prefix-across-a-restart` | D5 | 模型写到一半停一次、命令跑到一半停一次，之后重启，前缀不变；「上一回合被中断」的提醒和被停掉的命令结果在重启之后也被比较 | 补 #5838 的重建覆盖率摘要列出的缺口 |
| `retry-after-a-finished-turn-keeps-the-prefix` | D6 | 回合结束后模型服务失败一次、产品重试，前缀不变 | #5526 |
| `subagent-requests-extend-each-other` | D7 | 子 agent 的每一步延续它自己的上一次请求，主 agent 前后也延续 | #5553 |
| `next-prompt-prediction-keeps-the-prefix` | D11 | 「预测下一句」按产品默认打开：每个回合只多发一次预测，它和主请求用同一套系统提示词、工具和历史；用户等建议出来或抢先发下一条，主对话都接着原来的前缀，没采纳的建议不进历史 | #7504 默认打开后，其他场景都关着它 |
| `next-prompt-prediction-reuses-the-last-request` | D12 | 「预测下一句」的请求自己读得到缓存：读过图片、重开会话、换模型、压缩之后各预测一次，每次都和刚结束的那次主请求用同一个模型、思考设置、工具和历史，只在末尾多出回答和预测用的指令 | #7563 只比较了连续聊天，没有这几种情况 |
| `side-question-keeps-the-prefix` | D9 | `/btw` 问个旁支问题再回来，主对话前缀不变，旁支请求复用这个前缀 | #5578 |
| `agents-md-written-mid-session-keeps-the-prefix` | E1 | 关闭监听后新增项目 `AGENTS.md`，下一轮请求把全文交给模型；再改它，重启后的首次请求提醒一次，后续不重复，四轮仍延续原前缀 | #6616（补 #5573 的恢复检查） |
| `files-changed-outside-the-product-keep-the-prefix` | E2 | 两个回合之间用户在产品外改、加文件，前缀不变 | #5526 |
| `git-branch-switch-keeps-the-prefix` | E3 | 两个回合之间在终端里切 git 分支，前缀不变 | #5578 |
| `trusting-a-new-folder-keeps-the-prefix` | E4 | 信任新文件夹后，项目指令只交给模型一次，多个回合和重启都在一个前缀上（TUI、Desktop、Web） | #5526 |
| `date-change-keeps-the-prefix` | E5 | 会话中途本地日期变了（含重启），前缀不变 | #5570（加入测试时钟时） |
| `init-keeps-the-prefix` | E6 | `/init` 生成 `AGENTS.md` 之后，系统提示词、工具列表、前缀不变 | #5578 |
| `page-refresh-keeps-the-prefix` | F3 | 刷新 Web 页面之后再发一条，前缀延续，刷新前选的思考强度和权限模式没有被页面改回默认 | 补 #5838 把刷新页面算作重建、但还没有场景用过的缺口 |

其他场景对缓存的覆盖（清单里的 `implicit`）只在操作前后都发了主请求时才算数。

## 不在这里

- 清单里写明「缺口」的操作：没有测试，看 `catalog.yaml` 的 `gap`。
- 清单里标 `kap` 的操作：由 KAP 层的 `tests/scenarios/prompt-cache.test.ts` 覆盖，主要是实验功能和插件。
- 账本保证不了没有 miss：它只比较场景里实际发出的请求。场景都没有设假模型服务的类型（`provider.type`），跑的都是同一种协议，各家供应商在缓存断点规则上的差异测不到。

## 红了先看

- 报错形如 `request #3 (main) does not extend request #2 ...: <哪一段> changed from … to …`，指出哪个请求没延续哪个、第一处不同在哪一段，并摘出前后的文字。先看那一段，常见原因：提醒或时间戳被写进了历史、工具换了顺序、恢复会话时重建的消息和运行时不一样。
