# Tower 多 Agent 协作（实验）

Tower 是一种实验性多 Agent 协作模式。它把较大的开发任务拆成多个 mission（子任务），让 worker 在 Git 仓库中异步并行执行，减少逐个等待的时间。

启用后，main agent 会成为 Tower，负责协调这些 worker。worker 在后台运行时，用户可以随时查看进展、让 Tower 传话、调整方向或优先级，也可以停止某个 Agent。

对于 build mission，Tower 还会安排独立 review 检查 worker 完成情况。每个 mission 都有独立的 branch 和 git worktree。worker 在各自的 worktree 中开发并提交，reviewer 以只读方式审查对应 branch。Tower 负责传递消息和完成报告，只有通过检查的 branch 才会合并。

因此 Tower 既不是普通的 subagent 调用，也不是 AgentSwarm 任务。它需要你显式开启，会在协作过程中保存仓库状态，并提供合并检查和清理命令。Tower 的优势在**及时响应**和**并行开发**。

::: warning 注意
普通 Tower 下仅 Tower 主控支持 Ask When Needed；worker 和 reviewer 会在 Never Ask 权限下自动运行，不会逐项请求审批。进入交接状态后，主控也会切到 Never Ask（见下文交接状态）。
:::

## 适用场景

是否使用 Tower，主要看任务能否并行，以及你是否接受更多的 token 消耗和磁盘占用。

一些合适的场景：

- 任务可以拆成多个相对独立、验证方式明确的 mission，并行推进能省去等待时间
- 需求仍在变化，需要频繁传达新要求、调整方向或优先级
- 希望每次修复都被仔细审核，有独立的 branch 和对应 review

## 开启 Tower

Tower 默认关闭，可以通过以下方式启用实验功能。

如需长期启用，在 `config.toml`（默认位于 `~/.kimi-code/config.toml`——`kimi` / `kimi web` 使用 `[experimental.cli]`，桌面端使用 `[experimental.desktop]`，详见 [配置文件](../configuration/config-files.md#experimental)）中加入：

```toml
[experimental.cli]
tower = true
```

也可以在 `/lab` 中启用 **Tower mode** 并应用修改，效果相同。若只想在当前进程中启用，可在启动前设置环境变量：

```sh
KIMI_CODE_EXPERIMENTAL_TOWER=1 kimi
```

环境变量必须在启动前设置。运行过程中修改 `/lab` 或 `config.toml` 后，需要重启 Kimi Code，因为 Tower 的工具和 worker profile 只在进程启动时加载。启用实验功能后，`/tower` 才会出现在命令列表中。

开始之前，先切换到最终接收改动的本地 branch，并检查工作区状态：

```sh
cd /path/to/project
git status
```

Tower 的合并目标必须是本地 branch，不能是 remote-tracking ref 或 tag。如果 `/tower <base-branch>` 指定的 branch 不存在，Tower 会基于当前 checkout 创建它。使用已有 branch 并保持工作区干净，是最稳妥的做法。

::: warning 注意
Tower 可能把未提交和未跟踪的文件快照到 worker branch 中；创建新的基准分支时，也可能把这些改动提交到该分支。对于还不是 Git 仓库的目录，Tower 初始化时会执行 `git init`，并把现有文件纳入初始 commit。开始前请确认其中没有机密文件或超大文件。
:::

## 从启动到合并

1. **开启 Tower。** 通常直接输入 `/tower on` 即可。第一次初始化时，Tower 会把当前本地 branch 作为 base；以后开启时会沿用已记录的 base。这个命令只开启 Tower，不会发送任务目标。

   如果当前是 detached HEAD（未检出任何 branch），或者需要切换 base，再输入 `/tower <base-branch>`，例如 `/tower feature/my-objective`。

   Tower 可以随时开关，包括会话进行中。对于支持动态加载工具的模型，`/tower on` 后 Tower 工具会通过 `<tools_added>` 通告下发，并可经 `select_tools` 加载；对于不支持动态加载的模型，会话中注册的工具不会进入模型请求，请改在新会话中使用 Tower。

2. **发送开发目标。** 像平常对话一样输入任务，例如 "把结算文档更新拆成相互独立的 mission，分别测试，只合并通过独立 review 的 branch。" 最好同时说明如何验证、什么情况下算完成。Tower 会初始化 `.tower/`、规划 mission，并在后台启动依赖已经满足的 worker。worker 完成任务或 Tower 收到 inbox 消息时，Tower 就会自动继续处理，不用你反复查询。

3. **让任务在后台推进。** worker 会在各自的 branch 上提交改动。对于 build mission，Tower 会安排独立 reviewer；对于 artifact mission，Tower 会展示交付物供你验收。必要时 Tower 会 rebase，并按依赖顺序合并通过审核的 mission。如果出现审批提示，或 Tower 询问任务范围和优先级，请及时处理。

4. **验收合并结果。** 检查 `git status`、base branch 的提交历史和最终 diff，并运行你关心的测试或验收命令。这些检查只能作为基础保障，不能替代人工验收。

5. **清理并退出。** 所有 mission 都已合并或放弃后，先输入 `/tower teardown` 清理可以移除的 mission worktree，再输入 `/tower off` 退出 Tower。不同操作的区别见 [停止、清理与重启](#停止清理与重启)。

## 选择 mission 类型

Tower 支持三种 mission 类型。可以根据 worker 能否写入产物以及关闭 mission 前需要哪些检查来选择。

- **Build（`kind: "build"`）**：为代码改动预留 scope，要求有已提交的 Diff 和独立 clean review，最后执行实际合并。
- **Artifact（`kind: "artifact"`）**：常用于模型训练、行业分析等的临时产物交付。交付物先提交，人类确认后即可合入，无需独立 reviewer。
- **Survey（`kind: "survey"`）**：scope 仅用于说明调查范围，全程只读，最终以 zero-diff 关闭，不需要 review，也不执行 Git merge。

当工作需要读取业务输入并写出交付物时，使用 `artifact`。例如："创建一个 artifact mission 生成季度分析，提交 `reports/q3/summary.html` 和 `reports/q3/data.csv`，然后把这些文件交给我验收。"

worker 会在预留的 scope 内提交所有交付物，并将 `reports/q3/summary.html` 和 `reports/q3/data.csv` 标记为关键产物；未提交的文件不会参与验收或合并。Tower 展示关键产物和其他已提交文件的数量，需要查看细节时也可以打开完整清单。验收覆盖当前整个 tip，包括未列入关键产物清单的改动。你提出修改时会进入返工，任何新 commit 或 rebase 后都需要重新验收。能否验收合并取决于用户的 merge 意图；权限模式只影响意图不明时 Tower 如何收尾。

## 查看状态并干预

你不需要了解 worker 间的通讯协议，也能查看和干预 Tower。

- **查看状态面板：** `/tower` 或 `/tower status` 会直接读取当前状态，不会触发新的模型请求。可以看到 base、mission、roster、合并检查、inbox 数量、并发情况和近期活动。
- **调整任务方向：** Tower 开启期间，直接发送普通消息即可补充约束、调整优先级或要求总结。Tower 把消息转给 worker 后，worker 会在下一步看到，不会打断当前工具调用。
- **检查或停止 Agent：** 打开 `/tasks` 查看后台 Agent 的进展和输出，必要时可以停止其中一个。对于你主动停止的 worker 或 reviewer，Tower 默认不会恢复、改派或替换；除非你另有指示。
- **切换 base：** 再次输入 `/tower <base-branch>`。Tower 会按新 base 重新检查现有 mission，只有落后的 branch 需要 rebase。合并前，主 checkout 必须位于记录的 base 上。
- **服务过载与额度耗尽的不同应对：** Tower 主控处理信箱唤醒失败时，会区分供应商侧临时故障和用户侧额度耗尽，两者都不计入连续无进展唤醒上限。**服务过载或临时故障**（如 529 过载、非配额 429 限流、5xx 或连接超时）会短暂暂停并自动重试：优先按供应商返回的等待时间，否则从 1 分钟起逐步延长重试间隔（最长 15 分钟）。**模型额度耗尽**按较长间隔自动重试：优先按供应商返回的等待时间，否则从 15 分钟起逐步延长（最长 2 小时）。

同一工作区只能有一个 Tower 主控。如果另一个会话已经在使用本项目的 Tower，当前会话就无法开启；请先关闭原会话中的 Tower。

## 交接状态（实验）

交接状态（Handover）是普通 Tower 在运行中进入的一层限时放权状态：在约定时间内，Tower 主控充当产品决策者，按第一性原理自主诊断仓库、定下验收标准并用 TDD 推进实现，而不是每遇到选择就停下来问你。你可以给方向，也可以完全不给方向走默认值。

交接状态没有单独的实验开关：只要已启用 `tower` 实验开关并开启普通 Tower 即可使用。

1. **发起交接并一次收齐契约（面向已有现场交班，支持零输入全默认）。** 在终端输入 `/tower handover`（可附一句初始想法或方向）。普通 Tower 未开时仍走正常开启逻辑先开启 Tower（`.tower` 里已有的任务和分支记录会保留），并提示交接后任何交互都会立即退出交接、在跑 worker 不会被杀。界面上作为用户消息出现的只有这一行短命令本身；收集契约的详细引导由 Tower 通过隐藏的系统注入（`injection`）发给模型，不会刷在输入框或消息时间线里。主控先只读盘点当前现场（`tower.status()`、`tower.missions()`、未读 inbox、板上分支与 mission scope、本会话里你已经在推进的目标、`lastHandover` 以及 `package.json` scripts 等标准验证脚本），再基于真实现场用一次 `AskUserQuestion` 问下表 4 个问题（备注里已说清的项不问；**备注已把四项全部说清时不弹窗，直接启动**；按 Esc 取消收集则什么都不启动、权限不变）。
2. **直接启动、接管在跑现场并迭代闭环（无第二次「确认交接」弹窗）。** 4 问答完主控直接调用 `tower.handover.start`（不再展示契约确认卡、不再弹第二次确认问题），代码持久化冻结契约（含 `verifyCommands`、`inheritedMissionIds`（接班时未完结任务）与接班前全部任务记录），把主控切到 Never Ask（工具自动执行、`AskUserQuestion` 禁用），并创建含冻结 charter、`Inherited Live Board` 快照与 `Final Handoff Summary` 小节的 `.tower/HANDOVER.md`。主控先用几行短消息向你说明已启动、截止时间、权限已切 Never Ask、远端副作用默认挂起规则和接管计划，随即接管在跑现场（不取消也不重启正在跑的 worker，优先回复卡点/升级、派审与合入就绪分支），再按下方的第一性原理循环推进。想延后/错峰开始不用加第 5 问：直接在 `/tower handover` 备注里写（如 `/tower handover 23:30 开始`），或在时长题的 `Other` 里写（如 `23:00 开始，跑 8 小时`），就会按定时预约启动。
3. **代码硬兜底与双层报告。** 交接期间由代码强制执行下方的「硬兜底规则」；每次退出时由代码直接生成报告（零模型调用、不靠 LLM 写总结）：**TUI 时间线只展示精简摘要卡**（退出与权限恢复、时段与 base 提交数、任务状态计数、一句业务结论、未完结项、仍在运行的 agent 数与名字、待批远端命令与反复撞墙计数、验证边界提醒，以及加粗的完整报告路径）；**完整报告全文**写入 `.tower/HANDOVER-REPORT.md`（最新副本）并按次归档到 `.tower/handover-reports/<时间戳>-<退出原因>.md`（互不覆盖）。在 TUI 中，`tower.handover.start` 真正启动成功后还会在消息时间线里追加一张持久保留的「交接状态已开启（Handover active）」提示卡（取消收集不会生成），退出时的摘要卡也持久保留；运行期间底部状态栏（footer）在 `tower` 旁持续显示 `handover` 徽标（启动、各类退出和恢复会话时随运行状态同步，恢复/重连会话也会从 `getStatus()` 校准），可用 `/status` 的 `Handover` 一行查看当前是 `off`、运行中（含剩余分钟和截止时间）还是 `closing`；启动提示卡本身重启后不跨进程重放，但 `handover` 徽标会随恢复的交接状态重新出现。
4. **恢复现场。** 所有退出路径都会恢复你原来的主控权限模式并保留普通 Tower，在跑的 worker 不会被杀，后续普通 Tower 信箱唤醒仍可协调剩余在途任务。

契约四问与候选（每题第一个候选为默认值，均可用 `Other` 自定义；4 题在同一次 `AskUserQuestion` 弹窗内一次问完，不是弹 4 次窗）：

| 问题 | 默认第一项 | 其他候选与规则 |
| --- | --- | --- |
| 愿景 | 板上还有未完结任务或你刚说过目标时：「接着当前目标和在跑任务推进」 | 默认愿景由主控把现有线索（点名真实 mission 标题/既定目标）与领域第一性原理标尺、例子推导出的补充目标一起考虑成一段连贯目标，补充目标融合在愿景末尾（不是字符串硬拼接）。只有板上没有未完结任务且你没给目标时，默认第一项才回退为「由 Tower 按第一性原理推导」。其余候选围绕收口在跑分支、清阻塞与未读升级、当前方向延伸生成；也可在 `Other` 写方向（非强制参考，主控可改造或否掉但须写明理由）。 |
| 红线 | 上次交接留有红线时默认「沿用上次红线」；首次交接默认「均衡」（可砍旧出新，但绝不改数据库 schema、不 push 不部署） | 另有「均衡」「稳妥」「放开」或自定义红线；禁止改的路径整理成 `forbiddenScopes`（对交接前已存在的分支合并同样生效）。候选说明与启动后简报会点名提示与板上未完结任务 scope 或分支改动的冲突。 |
| 交付级 | 上次有 `deliveryLevel` 则默认沿用上次的交付级，否则默认「Demo 演示级」（`demo`） | 三档对应 `deliveryLevel` 枚举：`poc`（PoC 原型级）、`demo`（Demo 演示级）、`commercial`（商业产品级）。用户对产物细致程度与成本的预期：商业产品级覆盖异常/边界/并发/一致性与回归、宁少而完整扎实（最高成本）；Demo 演示级优先主链路可连贯演示/试玩闭环与体验自洽，非主路径边角记已知限制（均衡成本）；PoC 原型级用最小实验证实/证伪核心假设、允许明确标注的原型简化点，重证据不重打磨（最低成本）。任何级别都不放宽红线与测试诚实；收尾总结必须按级别如实标注成熟度，PoC 严禁说成商业可用。 |
| 时长 | 上次时长非 8 小时则默认沿用上次的时长，否则 8 小时（默认） | 另有 4 / 12 / 24 小时或自定义时长。 |

若本工作区之前跑过交接并已退出，其冻结契约会在退出时原子写入 `.tower/comms/state.json` 的 `lastHandover` 字段，下次收集契约时由 `tower.status().lastHandover` 直接返回给主控（仅主控可见，无需额外工具调用）。默认值优先级为：**你本次 `/tower handover` 消息里明确写出的要求 > 上次交接契约 > 内置预设**。具体表现：Q2 红线首选项变为「沿用上次红线（默认）」（列出上次 `boundaries` 与 `forbiddenScopes` 摘要，并针对**当前**板上在跑任务重新检查冲突；启动时代码入参里原样传入上次的 `boundaries` 与 `forbiddenScopes`）；`verifyCommands` 默认沿用上次列表（先核对对应脚本仍存在，剔除已不存在的命令，启动后简报说明沿用上次的）；上次有 `deliveryLevel` 时 Q3 交付级默认沿用上次的级别（本次消息明确指定优先）；上次时长不是 8 小时时 Q4 首选项沿用上次的时长；Q1 愿景仍以当前在跑现场为主，同时参考上次的 `vision`/`directions` 延续未完成方向，但不会重复推上次已经合入的目标。

`deliveryLevel` 作为冻结契约的一部分写入 `state.json` 与 `.tower/HANDOVER.md` 的 Frozen Charter（并显示在启动提示和退出报告「交付级预期」行里），由代码注入到运行期完整提醒和轻量（sparse）提醒中。它约束四个层面：验收契约深度（商业产品级要求异常/边界/并发/一致性/回归全覆盖，PoC 只做最小必要验证）、reviewer 审查重心（商业产品级严审边界与回归，PoC 审假设验证真伪与假阳性、不为美观反复打回）、预算取舍（商业产品级预算不足时宁少合入也不塞未熟半成品，PoC 不在原型上过度工程化）、交付诚实度（各档都在 `Final Handoff Summary` 标明实际成熟度，PoC 写明原型简化点、Demo 写明已知边界缺陷）。收集确认时枚举映射固定为：商业产品级 → `commercial`、Demo 演示级 → `demo`、PoC 原型级 → `poc`。

**延后开始（`startAt`）与定时预约规则**：不额外增加第 5 个问题。预约未开始时持久化为 `state.json` 里的 `scheduledHandover`（与激活中的 `handover` 分开），界面上给出「已预约定时交接」提示卡。等待期间：

- **权限与主控状态不变**：主控权限保持原样（不提前切 Never Ask），handover 提醒与 `handover` footer 徽标都不激活，主控也不提前跑交接 loop；普通 Tower 原有在跑工作照常。
- **到点自动开始**：由精确 `setTimeout` 和 reconcile tick 双重触发，原子把 `scheduledHandover` 转成激活 `handover`，再切 `auto` 权限、写当时最新板上快照与 `HANDOVER.md`、发启动通知并唤醒主控接管。**运行时长 `hours` 从真实启动时刻计满**（不是按原定预约时间扣减）。若到点时进程未运行、恢复后已迟到超过 `min(30 分钟, 时长一半)`，为避免在白天等错误时段突然启动，会自动取消并提示。
- **取消规则**：到点开始前你发来的**任何一条消息**（或 `/tower off`、主控 `handover.stop`）都会立即取消预约并给出提示，不会在 23:00 或半夜又突然自动启动。预约本身持久化在磁盘上，等待期间重启会话也会恢复定时并在到点时触发。

主控在 `.tower/HANDOVER.md` 里滚动维护诊断、验收契约、决策记录与交接摘要（另有冻结 charter 和接班快照作参照），循环推进：

- **定 Meta 目标和领域标尺**：文化工作要有文化（叙事/动机/体验自洽，而非贴标签喊口号）、科研要讲科学（可证伪、变量受控、可复现、不泄漏数据）、coding 要懂 coding（真实状态流、不变量与根因，不糊异常和兼容补丁）。人给了方向时方向优先成为诊断焦点；接班时同时锚定交接前已在推进的目标与愿景末尾的补充目标，不随便丢掉做了一半的功能或补充目标另起炉灶。
- **诊断当前差距**：对照标尺找出当前 repo 3–5 个最具体的问题，必须附文件或实际行为举例和原因，不写空泛形容词；结合剩余在跑任务的收敛情况重新排优先级。
- **先定验收标准 + TDD（针对交接中新开的 bet）**：选定差距后，在写实现前把验收写成可执行测试或固定场景断言；先在未实现基线上跑出红色失败并记录；`tower.plan` 时把验收项标记为 `{ text, acceptance: true }`。**接班时已有的 mission** 在契约之前创建，不补写事前红测历史——保留其上下文（必要时用 `tower.mission` 调整），合并前必须有独立 review 并运行 charter `verifyCommands`；若其分支已改动 `forbiddenScopes` 命中的文件，需让 worker 在分支上移除这些改动或放弃该任务，不能放宽禁改红线。
- **实现与独立验证**：worker 实现到测试转绿；reviewer 审意图与是否改测试骗绿（改测试、删断言、空断言都按 P1 拦截）；主控自行决定还需要怎样实机试玩或验证，也可在交接期引入外部参照（只作参考不作规范）。契约若定错须显式作废重立新版本，不能原地放宽断言。
- **合入后在新基线上重新诊断**：合入后更新 `Decisions`、`Handoff Draft`，并同步刷新面向人类的 `Final Handoff Summary`（各合入分支实际交付的业务能力、合并 SHA 与评审结论、亲验结果、方向变更/暂缓理由、遗留风险），保证人类中途发消息提前退出时它也已是最新；随后回到诊断步骤重新审视当前 repo 和剩余在跑工作，而不是机械勾完一份过时清单。

代码强制执行的「硬兜底规则」：

- **禁止自审自批与自改契约**：build 分支在交接期拒绝 `tower` 自审，必须独立 reviewer；主控一旦调用 `tower.handover.stop`（或到期自动退出），代码上锁，**主控自己不能再次 `start` 来重写契约或延长时间，只有人发来新消息才解锁**。
- **交接期间代码禁用 `AskUserQuestion`**：只要交接状态仍处于激活态，Tower 自身的工具钩子就会直接拒绝 `AskUserQuestion`（即使主控权限被切离 `auto` 也会拦下），避免无人值守时弹出选择框卡住。注意这只在交接未退出时生效——**一旦你发来任何消息，交接立即退出、普通 Tower 仍保持开启并会继续响应信箱唤醒**，权限恢复为进入前的模式；如果恢复成 `yolo`（Ask When Needed）或 `manual`（Always Ask），后续普通 Tower 回合执行风险命令或提问仍会向你弹确认框（弹出的选项确认框是权限审批，不是交接内的 `AskUserQuestion`）。退出报告与退出提示会写明真实恢复后的权限模式及含义。
- **禁改红线不可绕过**：合并门禁强制检查 charter `forbiddenScopes`，即使扩大 mission `scope` 或拿到 clean review 也不能合并命中禁改路径的分支。
- **远端副作用默认代码拦截、待人回来批**：交接期间 `git push`（非 `--dry-run`）、`gh` 写子命令 / 非 GET 或带请求体的 `gh api`、`npm|pnpm|yarn publish` 会被代码直接拦下（主控和 worker 都拦，含 `bash -c`/`eval` 等包装写法），并自动去重记入 `.tower/HANDOVER-DEFERRED.md`；本地 commit 与本地合入 base 不受影响。只有你在交接备注或 `Other` 里亲口明确授权远端操作时，契约才会带 `allowExternalSideEffects: true` 关闭这层拦截。被拦命令会在退出报告的「待人批准的远端操作」一节列出。
- **一线 worker 回写经验（主控只读）**：worker / reviewer 可通过 `tower.handover.note({ kind, text })` 把「试过不通的死路、被否决的方向、已验证的非显然事实」（`dead-end` / `declined` / `evidence`）写入共享的 `.tower/HANDOVER-NOTES.md`（完全重复自动去重，上限 128KB）；主控和 worker 都能用 `tower.handover.notes()` 读取，但**主控沙箱没有 `tower.handover.note` 方法，也不能改这个文件**——笔记作为一线证据参考（advice），不是命令。同一分支 tip 同一原因反复撞 merge gate 达 3 次也会被代码计数并在报错和退出报告里点名。
- **验收任务不能靠 drop 糊弄**：交接期 `acceptance: true` 任务不能用 `task_drop` 删除（`openTasks` 门禁仍要求完成）。主控若判断方向不值得做，仍可把整个 mission 标为 `abandoned` 放弃而不合入。
- **收敛与防作弊**：build review 为 `p2` 且 `merge: "merge"` 时不再强制返工、可通过门禁（P1 仍阻塞，且 `p2` merge 结论同样要求 reviewer 后台验证任务已跑完，不能在测试未跑完时放行）；每分支本次交接累计评审上限 5 轮（换 reviewer 名不重置，交接前评审不占额度）；空闲唤醒以 mission 状态、已完成任务数和分支 commit 变化计进展（改写日志文字不算），连续 3 次无进展冷却 15 分钟；模型过载/额度耗尽仍走原有退避。
- **到点收官与退出**：到截止时间进入 10 分钟收官宽限，代码禁止新的 `tower.plan` 和新 worker spawn（reviewer 仍允许）；宽限耗尽后代码在定时对账 tick 上自动退出并恢复权限（**主控仍在执行回合时也会退出**，不强行中断正在执行中的回合，也不额外发模型汇报回合，而是直接打印代码报告）。
- **仍需你知情的边界**：代码**不强制指定验收命令或测试套件**——怎么测、怎么试玩由主控按验收契约自己选，测试与证据写进 `.tower/HANDOVER.md` 供你复核；因此 `HANDOVER.md` 的记录和实际测试产物值得你醒来重点抽查。仅 Tower 所属会话且 Tower 仍开启时，你的消息才会退出当前工作区的交接。

每次退出（人类消息、主控 `handover.stop`、超时自动退出，或 `/tower off`）都由代码在零模型调用下生成报告，TUI 与模型工具结果只拿**精简摘要**，全文同时写入 `.tower/HANDOVER-REPORT.md` 并归档到 `.tower/handover-reports/<时间戳>-<退出原因>.md`。全文报告固定含 10 节：§1 交接成果速览与 §2 业务缺口/方向取舍（原样摘录 `Final Handoff Summary` 及 `Diagnosis`、`Decisions` 顶层业务条目，未填完整总结时降级摘录 Diagnosis/Decisions）；§3/§4 交接新建与接班遗留 mission（每个只列契约级中文业务名、业务目标说明与任务数/分支/merge commit/最新 review 核验行，不贴字段名、Schema 或测试断言）；§5 base 分支实测非 merge 提交列表与计数；§6 **未完成 / 搁置项（Not done，代码实测所有未完结任务及阻塞）**；§7 **验证证据边界与未验证声明**（明确退出时未代跑测试、声明的 `verifyCommands` 不等于已执行、独立 review 结论覆盖率，并以「代码未复核」标注引用手记的 `实际运行的验证` 自述）；§8 **待人批准的远端操作与反复撞墙信号**；§9 **仍在运行的现场与接管方式**（具体运行中的 agent、分支、worktree 绝对路径、接管方法、worker 现场笔记摘录与原始目录索引）；§10 Charter 红线、声明的 `verifyCommands` 与愿景原文。三种常见退出方式：

- **你发来任何消息**：代码立即退出交接、停掉交接唤醒、恢复原权限（零确认）并立刻打印上述代码报告，不打断后台 worker；主控随后只简短确认一句交接已退出（最多补充一两句主观取舍），然后回应你。想看进度直接问主控即可（这本身就是一条用户消息，会先触发退出交接并给你报告）。
- **主控自行收工**：调用 `tower.handover.stop` 并给出交接简报（此后自重启锁定，直到你发话）。
- **时间耗尽**：截止时间加 10 分钟宽限后代码自动退出、恢复权限并打印代码报告（见上方到点收官规则）。

交接状态下默认通过代码拦截不 push、不执行 `gh` 写操作与包 publish（记入待批清单等你回来处理，除非你明确授权 `allowExternalSideEffects`），不开 PR、不部署、不碰预发布/生产、不停止未交给它管理的服务或容器，默认验证不调用付费外部模型或绘图接口（除非你在红线里明确预算）。也可以通过 `TowerExec` 调用 `tower.handover.start({ vision, deliveryLevel?, startAt?, allowExternalSideEffects?, boundaries?, directions?, forbiddenScopes?, verifyCommands?, hours? })` 和 `tower.handover.stop({ reason? })`（仅主控可用）。

## 合并与 rebase 规则

合并 mission 前，Tower 会确认 mission 已完成，并且 branch 已跟上 base。build mission 需要有效的 clean review 和 merge 批准，通常来自独立 reviewer。artifact mission 则需要 Tower 在当前 branch tip 上记录验收，独立 review 不能替代。survey 始终保持 zero-diff，不需要 review。改动必须属于 mission 范围，主 checkout 必须位于记录的 base，且不能有与合并内容冲突的未提交改动。

对于 build 或 artifact mission，base 更新后，如果 worker 空闲且 worktree 干净，Tower 可以在对应 worktree 中把 mission branch rebase 到新 base。无冲突时，build mission 原有 clean review 的绑定会保留；artifact mission 在 tip 变化后总是需要重新验收。发生冲突时，rebase 会中止，并交回 worker 处理。

合并和 rebase 都交给 Tower 完成，不要另外手动执行 Git 整合命令。不要直接编辑 `.tower/comms/` 下的文件，状态、通知和合并检查都依赖这些记录。你可以只读查看 branch 和 worktree。

## 停止、清理与重启

这些操作的清理范围不同：

| 操作 | 作用 | 保留内容 |
| --- | --- | --- |
| `/tower off` | 退出当前会话的 Tower 模式，不停止已在后台运行的 Agent，也不清理文件 | `.tower/`、mission branch 和 worktree |
| `/tower teardown` | 让 Agent 移除符合条件的 mission worktree 并报告结果；有未提交改动或仍有 Agent 运行的 worktree 不会被删除 | mission branch 和 `.tower/comms/` 审计记录；Tower 模式保持开启 |
| 退出 Kimi Code 或关闭会话 | 停止 Tower worker 和 reviewer，之后需要重新派发 | 磁盘上的 `.tower/` 状态、branch 和 worktree |

kimi-code 重启后，如果改由另一个会话接管当前项目，原会话的 roster 条目会失效，但 mission 和 worktree 会保留；新的主控需要重新派发 worker。一个项目不能同时存在多个 Tower 主控。

## 模式互斥与 secondary model

Tower 与 Goal、Plan 和 swarm 模式互斥。进入 Tower 会退出 Plan 或 swarm，并暂停正在运行的 goal；启用 goal、Plan 或 swarm 也会退出 Tower。Tower 的状态会保留在磁盘上，之后可以用 `/tower on` 返回。

`TodoList` 在 Tower 开启期间不可用。进入 Tower 时会清空已有 todo 列表，避免它继续留在界面的待办面板或上下文压缩生成的摘要中；在 Tower 开启期间撤销之前的轮次也不会把它恢复。退出 Tower 后会恢复 `TodoList` 工具，但不会带回已清空的列表。

未配置 `[secondary_model]` 时，worker 继承 Tower 当前模型；只配置 1 个候选模型时，新派生的 worker 自动使用该模型；配置 2 个及以上候选模型时，Tower 派生 worker 必须按选择规则从可选模型中指定一个，开启 `follow_main` 时也可以传入 `inherit` 使用 Tower 当前模型。reviewer 则默认继承 Tower 当前模型，让合并门禁的评审与 Tower 保持同一模型；只有显式指定可选别名时，reviewer 才改用其他模型。配置方式见 [subagent 模型池](../configuration/config-files.md#subagent-模型池)。

你也可以通过普通消息为某次新派生明确指定模型。例如，假设 `smart/slow` 已在池内配置：

- "让 worker agent-docs 使用 smart/slow。"
- "让审查 feat/build-gemm 的 reviewer 使用 smart/slow。"

配置模型池时，可选值限 `[secondary_model.models]` 中的别名、`providers` 展开的供应商模型，以及开启 `follow_main` 时的 `inherit`（即 Tower 当前模型）。未配置模型池时，显式传入任何 `model` 都会被拒绝，包括只存在于 `[models]` 中的别名。`model` 参数始终可用，单条目池也不例外，reviewer 可用它显式选用池中模型。

如果希望控制 token 开支，可以在 `[secondary_model.models]` 中只配置一个成本较低的模型让 worker 自动使用，或配置多个候选并通过 `rule` 引导按任务选用低成本模型；worker 和 reviewer 都可以在单次派生时显式指定池中别名。

## 安全边界与资源开销

worktree 只能隔离写入，不能当作安全沙箱。worker 可以读取仓库内容，并以你的权限运行工具；在 Never Ask 模式下，worker 和 reviewer 不会逐项向你请求审批，但会继承父 profile 的 [`tools` 和 `disallowedTools`](../customization/agents.md#agent-文件格式) 限制，并在执行前拒绝这些工具。如果父 profile 配置了 `tools` 白名单，worker 仍会保留 `TowerExec` 以及 `TowerComplete`、`TowerSend`、`TowerFinding`、`TowerReview`、`TowerMission` 这些 Tower 协议工具名，以便与 Tower 协作汇报；`disallowedTools` 对它们依然生效。Tower worker 没有 `Agent` 工具，不能再派发 subagent。不过，mission 范围和合并检查只是流程约束，不是安全边界。

worker 和 reviewer 都有独立的模型上下文，也会分别消耗 token。Tower 的规划、消息路由、故障恢复和合并轮次还会产生额外消耗。Agent 越多，配额、CPU 和磁盘压力越大。Tower 同时运行的 worker 和 reviewer 合计最多 256 个。`/tower status` 会显示当前数值预算和运行数量，而且不会启动模型轮次。建议先拆少量相互独立的 mission，完成后及时清理 worktree，释放磁盘空间。

## 下一步

- [斜杠命令](../reference/slash-commands.md#模式与运行控制) — `/tower` 的各种用法
- [环境变量](../configuration/env-vars.md#运行时开关) — `KIMI_CODE_EXPERIMENTAL_TOWER` 及相关运行时开关
- [Agent 与 subagent](../customization/agents.md) — 适合聚焦子任务的简单委派方式
