---
name: write-pr
description: 在 kimi-code 仓库里创建或更新 PR 时使用：如何写出让 reviewer 只读描述就能从逻辑和架构上理解改动的 PR 描述，包括核心思路与结构图、行数分布、"行为变化与影响到谁"表、KAP 协议 diff、性能影响、效果证明、开发记录，以及 UI/UX 变化的截图和录屏。
---

# 写 PR 描述

为当前分支创建或更新 PR。目标是 reviewer 只读描述，就能从逻辑和架构上理解这个改动：为什么存在、核心思路是什么、改完后系统长什么样、代码量花在哪里、现有用户会失去什么、开销会不会变大、凭什么相信它有效，以及该从哪里开始看代码。

## 工作流

1. 读 PR 模板：

   `Read(.github/pull_request_template.md)`

2. 推送代码前检查待提的改动：
   - 仅编辑 PR 描述时可直接进入第 3 步。已有开放 PR 时，用 `gh pr view --json url,number,title,state,baseRefName,baseRefOid` 取实际目标分支和提交，以 `baseRefOid` 为 `<base-sha>`；本地缺少该提交时，从目标仓库取回。新建 PR 时，先 `git fetch <目标仓库远端> refs/heads/<目标分支>`，取这次 `git rev-parse FETCH_HEAD` 的结果作为 `<base-sha>`。
   - 首次检查时，读 `git diff <base-sha>...HEAD`，再结合 `git status --short` 检查本次准备提交的暂存、未暂存和新文件。更新已有 PR 时，若此前已做过复用检查，只检查此后改变的代码。
   - 若代码新增或改写了可能已有实现的能力，或引入第三方工具依赖，先使用 [review-duplication](../review-duplication/SKILL.md) 做作者自查。发现重复时，按该技能向用户汇报并给出建议，暂停提 PR 流程，等用户明确决定。若决定保留独立实现，在 Code Changes 说明理由。
   - 按仓库的 git 规范提交本次改动。每次推送前运行 `pnpm run check:duplication <base-sha>`，包括只改文档的提交。jscpd 按 `.jscpd.json` 配置的源码范围比较新增重复，文档正文和其中的代码块均不参与比较。若扫描范围内还有本次提交之外的改动，在待推送 HEAD 的干净 worktree 中运行。若 jscpd 报出新增重复，从 `.tmp/jscpd/jscpd-report.json` 读取 `isNew` 条目的两端位置，按同一流程向用户汇报并等待决定。若用户选择修改，完成后重新运行检查。
   - 检查通过后推送分支。新 PR 需要编号来上传视觉证据时，此时可用 `gh pr create` 创建，其余情况在第 5 步发布描述时创建。

3. 收集解释改动所需的上下文：
   - 读关联的 issue 和相关任务产物。
   - 读相对目标分支的完整 diff（`git diff <base>...HEAD`）和足够的周边代码，理解行为与归属。
   - PR 已存在时，用 `gh pr view` 拿元数据和改动文件列表。
   - 改动让用户看到的界面或输出变了的，准备视觉证据，见"UI/UX 变化的视觉证据"。
   - 这个改动是在当前会话里做的，回顾一遍会话，挑出"开发记录"要写的内容。

4. 按模板各节写描述。描述用用户当前使用的语言，行为变化表也一样；只有三样固定：PR 标题保持英文 Conventional Commit，changeset 保持英文（见 `gen-changesets` skill），节标题沿用模板原文。
   - **Screenshots / Recordings**：模板里没有这一节。界面或用户看到的输出有变化时，作为第一节放在描述最前面（Requirement or Bug 之前），让 reviewer 打开 PR 先看到效果；没有就不加，见"UI/UX 变化的视觉证据"。
   - **Requirement or Bug**：两三句话讲清谁遇到了什么问题、这个 PR 之后能做到什么；有 issue 的写 `Resolve #<number>`，再补一句背景。解决办法留给 Code Changes。
   - **Root Cause**：只有 bug 类 PR 需要；feature 写 `N/A`。先写复现步骤（已在 issue 里的写 `See linked issue`），再说明根因，以及这是根本修复还是绕过。机制要靠时序或状态才说得清的，用图，见"代码变更的可视化大纲"。
   - **Tests**：bug 和 feature PR 都要填，按 `tests/AGENTS.md`「测试放哪层」选层，一行一条：角色（主守卫、追加、验收、变体）、命中的行、文件和测试标题、证据。bug 的证据是修复前是红的，feature 的证据是跑过的命令和结果。只改文档或配置、没有测试的写 `N/A` 和原因。
   - **Code Changes**：先判断要不要先建立整体理解，再讲具体变化，见"讲清楚改动"；最后放行数分布，见"代码量"。
   - **Behavior Changes and Affected Users**：先填行为变化表，再列受影响模块与测试覆盖，见"行为变化与影响到谁"；改了 KAP 协议的，接着放协议 diff，见"KAP 协议变化"。
   - **Performance**：见"性能"。
   - **How This Was Verified**：先证明这个 PR 达到了它说的效果，每项效果配一条证据，见"效果证明"；再写实际跑过的命令和结果，没跑的写 `Not verified` 和原因。测试文件清单、全量运行输出和修复过程放进折叠块。
   - **Development Notes**：开发过程中值得留下的信息，见"开发记录"。没有就整节删掉。
   - **Checklist**：勾上所有适用的项。

5. 发布描述：
   - 描述里有图片的，先按"UI/UX 变化的视觉证据"上传，换成真实链接。
   - 先存到临时文件，再 `gh pr edit <number> --body-file <path>` 或 `gh pr create --body-file <path>`。
   - 确认更新成功。

## 行为变化与影响到谁

这一节回答一个问题：合入之后，现有用户会失去什么。这个仓库过去的回归大多来自没人回答这个问题，而不是逻辑错误。

判据：**改动前能工作的任何输入（配置项、环境变量、命令行参数、模型服务返回的数据、旧版本保存的会话、客户端请求、hook 收到的数据），改动后必须行为不变，除非这里明确写出了这项变化。**

写法：

1. 列出 diff 改变的每一个外部看得到的行为，一行一个。用户看到的输出也算：新增或改了措辞的警告、提示、弹窗、toast、stderr 输出、多出来的确认步骤，哪怕只是多打一行 warn。包括你认为"不变"但分支条件挪动了的：新增的条件会不会比旧条件先命中现有输入；删掉或缩小范围的分支，改动前是谁在走。内部包会打进 CLI 发布包，"内部"不等于用户感觉不到。表格用 PR 描述的语言，下面的示例用英文，只是示意表格的样子：

   | Behavior | Before | After | Who relies on the old behavior | Escape hatch |
   |---|---|---|---|---|
   | reasoning parsing when `reasoning_details` is an array | string `reasoning` also read | string ignored | OpenAI-compatible gateways that send both, such as OpenRouter | none |

2. 受影响的用户要写具体，不要写"部分用户"。从 `.agents/skills/review-pr/users.md` 里找：客户端（TUI、print 模式、desktop 与 web、VS Code、ACP、SDK）、不同的模型服务、平台、配置、旧数据、外部脚本。

3. 改了 prompt 文本（system prompt、工具描述、提醒）的，每一句单独成行，写清这句改动前约束了什么行为、谁依赖、现在由什么来约束。"没有测试引用这句"不是无影响的证据。

4. 替换或绕过旧路径的（移植、runtime binding、协议替换），额外列出旧路径的功能清单：它认哪些环境变量、出错时怎么回退、接受哪些输入，以及每一项在新路径里的位置。

5. 确实没有外部看得到的变化的，写 `None`，并说明证据：哪些分支、默认值、契约文件没动。

6. 表后面列受影响模块与每一行对应的测试覆盖。翻转默认值或删除功能的，必须有一条测试把还在用旧行为的情况固定住，changeset 要写明用户失去了什么，见 `gen-changesets` skill；没有恢复旧行为的办法时，在 PR 里请维护者明确同意。

## KAP 协议变化

`packages/kap-server/schema/contract.txt` 一行对应协议里的一个字段，改了它就是改了 KAP 协议。改到它时，在 Behavior Changes 一节加一个小标题 `KAP protocol`，放两样东西：

1. 分类结果。在执行 `pnpm qa:refresh schema` 刷新之前，先跑 `pnpm exec vitest run packages/kap-server/test/apiSurface.test.ts`，失败信息第一行是 `N contract change(s): x breaking, y unclassified, z non-breaking`，下面逐条列出。把这几行原样贴上；有 breaking 或 unclassified 的，逐条写一句使用方怎么继续工作。
2. 字段 diff。刷新后用 `git diff <base-sha>...HEAD -- packages/kap-server/schema/contract.txt` 生成，放进 `diff` 代码块。超过 40 行时，正文只放有 breaking 和 unclassified 的那几行，完整 diff 放进折叠块。

```diff
 GET /api/v1/sessions param query:archived: enum "all"|"false"|"true" optional
+GET /api/v1/sessions param query:pinned: boolean optional
-GET /api/v1/sessions param query:activity<#0>: enum "background"|"idle"|"turn"
+GET /api/v1/sessions param query:activity<#0>: enum "background"|"idle"|"turn"|"waiting"
```

只改了 `openapi.json` 或 `asyncapi.json` 的描述、示例，`contract.txt` 没变的，写一句"只改了描述，字段没变"。

## 性能

这一节回答：合入之后，CPU、内存、硬盘的开销会不会变大，模型上下文的缓存会不会接不上。

先看改动有没有碰到热点路径：

- 每个 token、每个流式分块、每一帧渲染、每个 turn 都会执行的代码；
- 启动流程；
- 文件监听、目录扫描、读取完整会话历史；
- 没有上限的缓存、数组、Map，或随会话长度增长的数据；
- 每个 turn 或每个事件都写盘、新增的持久化文件。

都没碰到的，写 `None` 加一句理由，例如"只改了设置页的文案"。碰到的，写清是哪条路径、开销大概怎么变，以及上限在哪里（缓存多大、文件多大、什么时候清理）。有现成 benchmark 覆盖这条路径的，附上改动前后的数字和运行命令：

| 路径 | benchmark |
|---|---|
| 桌面端历史窗口 | `pnpm qa:history-perf` |
| TUI 渲染 | `apps/kimi-code/test/tui/` 下的 `*.bench.ts`，`packages/pi-tui/test/` 下的 `*-bench.ts` |
| 发给模型的上下文投影 | `packages/agent-core-v2/test/agent/contextProjector/contextProjector.bench.ts` |

`*.bench.ts` 用 `pnpm exec vitest bench <文件>` 跑。

没有现成 benchmark 的，不要求为这个 PR 新写一个；写清判断依据即可。

改动会影响发给模型服务的请求（system、工具列表、历史消息、模型参数、缓存键）时，再写一句：同一个会话里，后一个请求还能不能接上前一个请求的缓存前缀。有意断开的，写明在什么操作下断开、为什么，以及测试里对应的 `expectCacheBreak`；新增了会改变请求的用户操作的，写明登记在 `tests/e2e/scenarios/cache/catalog.yaml` 的哪一项。

## 代码量

每个 PR 都要在 Code Changes 最后写出自己的行数分布，让 reviewer 知道行数花在哪里、该把时间花在哪几个文件上。数字用 `git diff -M --shortstat <base-sha>...HEAD` 和 `git diff -M --numstat <base-sha>...HEAD` 取，不要估。

第一张表按类别分：

| 类别 | 行数 | 说明 |
|---|---|---|
| 核心逻辑 | +120 −30 | 实现需求本身的代码 |
| 边缘情况处理 | +45 −5 | 只在少数输入下才走的代码：兼容分支、出错处理、回退、平台差异 |
| 测试 | +210 −12 | |
| 生成文件、快照、文档 | +60 −8 | schema、golden、锁文件、`docs/` |
| 合计 | +435 −55 | |

- 核心和边缘情况要作者自己分：按函数或分支估算即可，在说明里写出边缘情况具体是哪几种。
- 边缘情况的行数比核心逻辑还多时，用一两句话说明每种情况是谁会遇到的；说不出来的，考虑删掉。
- 考虑过更简单的写法（复用已有能力、少一层抽象、少处理一种情况）却没有采用的，写进关键决策表或表后一句话，说明为什么没用。
- 只改说明文件的 PR 没有核心和边缘之分，第一张表可以省掉，但第二张表照写。

第二张表按文件列，行数从多到少排；文件超过 10 个时，列前 10 个，其余按目录合并成一行。下表是示意：

| 文件 | 行数 | 这些行在做什么 |
|---|---|---|
| `src/session/store.ts` | +90 −12 | 新增按工作区归组的索引 |
| `test/session/store.test.ts` | +160 −0 | 归组、重命名、旧数据读取 |
| `docs/en/...` 等 3 个文件 | +30 −4 | 文档同步 |

- 「这些行在做什么」写这个文件的改动性质：新增、重写、删除、搬家、改名、生成。
- 改名又大改内容的文件，git 可能认不出是改名，会显示成一个文件整删、另一个文件新建，行数虚高。这种情况合并成一行，写明「改名并重写，实际净变化 −27 行」这样的真实情况。
- 删除多于新增的，写明删掉的是什么，例如「删掉和规则重复的内容」。

## 效果证明

How This Was Verified 一节要证明这个 PR 真的达到了 Requirement or Bug 里说的效果，而不只是「测试通过了」。先列出这个 PR 声称的每一项效果，再给每一项拿出证据。下表是示意，文件名和数字都是编的：

| 要证明的效果 | 证据 | 怎么复现 |
|---|---|---|
| 恢复会话后不再丢掉最后一条工具结果 | 回归测试 `restores the last tool result`：在 base 上失败（`expected 3 messages, got 2`），在本分支通过 | `pnpm exec vitest run --reporter=agent packages/agent-core-v2/test/session/restore.test.ts` |
| 设置页新增的开关能关掉自动压缩 | 截图图 2；`tests/e2e/...` 场景通过 | `pnpm --filter @moonshot-ai/e2e exec playwright test ...` |
| 渲染 1000 条消息不再卡顿 | `render-churn-bench`：改动前 410 ms，改动后 95 ms | 同一台机器各跑 3 次取中位数 |

证据按说服力从高到低选，能用前面的就不用后面的：

1. **修复前失败、修复后通过的测试**：修 bug 时必须有。怎么证明修复前是红的见 `tests/AGENTS.md`「修 bug：交回归守卫」，失败的几行已经贴在 Tests 一节的，这里写测试标题并指向那一行，不再重贴。只贴「本分支通过」不能证明这个测试真的抓得住这个 bug。
2. **复现前后对比**：同一组复现步骤，改动前的输出或画面、改动后的输出或画面，各贴关键几行或截图。
3. **数字**：性能、内存、体积、命中率这类效果，写清测量条件、改动前后的数字和次数。
4. **实验**：规则、提示词、说明文件这类改动没法写单元测试，用对照实验证明，写清实验怎么设计、做了几次、结果如何，附上实验 PR 或运行记录的链接。
5. **人工核对**：只能靠人看的，写清核对了什么、在哪个平台、怎么操作的。

写法：
- 证据必须来自这个 PR 分支的真实运行，贴原始输出的关键几行，不要转述成「已验证」。完整输出放进折叠块；贴之前按「开发记录」的脱敏清单删掉本机路径和私有信息。
- 每一项效果都要有证据；拿不出证据的，写「未验证」、原因和可能的风险，不要省略这一行。
- 实际运行过的命令、覆盖的场景、在哪些平台核对过，接在表后面写。

## 开发记录

写 PR 时如果还在开发它的会话里，会话里往往有一些 diff 看不出来、别处也没记下来的信息：试过又放弃的做法、查代码时确认的事实、实验结果、用户定下的约束。这一节把它们留在 PR 里，reviewer 不用再问一遍，以后有人顺着 `git blame` 找过来也能看到。

写什么，每类最多几条，只写对 reviewer 或以后的维护者有用的：

- **放弃的做法**：试过什么、为什么不行。已经写进关键决策表的不重复。
- **确认过的事实**：调查时从代码、日志或外部服务确认的行为，例如"某个网关会同时发两个字段"，附上 `file:line` 或可公开的链接。
- **实验和数字**：复现、对比实验、性能测量的条件和结果。How This Was Verified 里已有的不重复。
- **定下的约束和取舍**：讨论中确定的需求边界，例如"这次不做自动化"。转述成需求，不引用对话原话，不写是谁说的。
- **没解决的问题**：已知的局限、留给后续的工作。

不写：调试过程的流水账、命令报错和重试、和最终改动无关的探索、其他节已经写过的内容。

**脱敏是硬要求。** 仓库是公开的，这一节最容易带出会话里的私有信息。发布前逐条检查，下面这些一律删掉或换成中性写法：

- 本机路径、用户名、邮箱、主机名，例如 `/Users/<name>/...`，换成仓库相对路径；
- 内部文档、工单、聊天记录的链接和标题，内部域名、内部服务名、未发布的模型名，换成"团队内部复盘"这类说法；
- API key、token、cookie、请求头里的凭据，哪怕已经失效；
- 真实的会话内容、用户数据、客户名；
- 同事的名字，以及对话里谁说了什么；
- agent 的身份，以及"这次会话""我问 agent"这类说法：按根 `AGENTS.md`，PR 描述不透露 agent 的身份，这一节以作者的口吻写开发过程。

开 PR 前请只读 agent 审查内部标识时，把这一节一起交给它看。

## 讲清楚改动

Code Changes 要让 reviewer 不看 diff 也能从逻辑和架构上理解这个 PR。先判断要不要先建立整体理解：

- 需要：改动跨多个模块，引入新概念、新数据流或新的部署方式，替换旧路径，或者 diff 大到 reviewer 不知道从哪看起。
- 不需要：在已有结构里改一个点，比如修一个判断条件。直接用"代码变更的可视化大纲"讲变化。
- 拿不准时问自己：reviewer 不先知道改完后系统长什么样，能看懂具体变化吗？

需要时按下面的顺序写，没有内容的部分省略：

1. **核心思路**：开头一段话，说清用什么办法解决问题、系统的关键变化是什么、对现有用户意味着什么。标准是只读这一段就能复述这个 PR。
2. **概念**：引入或改变了概念时先定义，一行一个：`概念 | 回答什么问题 | 本 PR 之后`。
3. **结构图**：用 Mermaid 画改完后系统长什么样：模块、职责、数据流或部署拓扑。节点是模块和职责，不是函数名。图后用一两句话讲清为什么这样组织。
4. **关键决策**：`决策 | 选择 | 没选 | 理由`。只列 reviewer 可能会问"为什么不……"的决策。理由要来自作者的真实考虑；对话和 issue 里没提过、只是你从代码推断出来的理由，先和用户确认再写。
5. **走一遍**：挑一个典型场景，用 `sequenceDiagram` 沿新路径讲一遍。结构图已经讲清流程时省略。
6. **阅读指南**：按阅读顺序列出核心文件，每个附一句"看它能明白什么"；再用一句话列出可以略读的部分，比如参数透传、接线、重命名、整体删除、测试和文档。

之后再用可视化大纲讲具体变化。有了阅读指南，文件树 diff 通常可以省掉。

不论 PR 大小都遵守：
- 图表摆事实，句子讲因果。每张图或表后面跟一两句完整的话，说清"因为、所以、而不是"；不要把名词短语和函数名堆成一行。
- 新术语第一次出现就解释。
- 正文只留理解所需的内容。次要的子流程、长清单、验证过程放进 `<details><summary>标题</summary>…</details>` 折叠块；`</summary>` 后空一行，里面的 Markdown 才会渲染。

## 代码变更的可视化大纲

讲具体变化时用结构化视图，并配一两句话说明因果。用能说清实现的最小组合，没变的类别不要列。

逻辑或算法变化用伪代码 diff：

```diff
 on(save)
-  write content
+  if content is unchanged
+    return cached result
+  write new content
+  invalidate cache
```

运行时控制流用调用树 diff：

```diff
 submitForm
   createSession
     persistPrompt
+    expandSkillMention
     launchAgent
-  navigateToSession
+  navigateToSession
+    subscribeToEvents
```

文件职责变化用浅层文件树 diff：

```diff
 src/
 ├── commands/
+│   └── show-me.ts       # expands the slash command
 ├── sessions/
-└── transport.ts
+└── transport/
+    ├── client.ts
+    └── stream.ts
```

组件或 UI 结构变化用树 diff：

```diff
 <SessionPage>
   useSessionEvents()
   <SessionToolbar>
+    <RunSkillButton />
   <SessionTimeline>
+    <SkillResultCard />
```

组件之间的交互和时序用 Mermaid `sequenceDiagram`，解释 bug 机制时尤其有用：

```mermaid
sequenceDiagram
    participant User
    participant UI
    participant Daemon
    User->>UI: choose command
    UI->>Daemon: send expanded prompt
    Daemon-->>UI: stream result
```

分支判断用 `flowchart`，状态迁移用 `stateDiagram-v2`：

```mermaid
flowchart TD
    A[tool output arrives] --> B{hides 2+ lines?}
    B -- yes --> C[collapse with hint line]
    B -- no --> D[show all lines]
```

关键数据结构或类型变化用对应语言的代码块：

```ts
interface SessionEvents {
  onTurnStart(cb: (turn: Turn) => void): void;
  onTurnEnd(cb: (turn: Turn) => void): void;
}
```

可视化大纲的规则：
- 重点是"变了什么"且周边形状已存在时，用 `diff` 块。
- 大部分是新内容，或 diff 记法会掩盖归属和顺序时，用对应语言或 `text` 块给出完整目标形状。
- 按最容易理解的顺序讲：先文件还是先数据结构，哪个合适用哪个。
- 图是为了省 reviewer 的时间：一两句话能说清的不画；一张图只讲一件事，节点多到要来回找时拆成几张。
- 像一个人对另一个人讲话：简单、连贯、简洁。
- 用 Mermaid 画图时注意语法格式（节点与边标签含特殊字符时加双引号，避开保留字 ID 和英文分号），并在发布或更新描述后打开 PR 页面确认图表渲染正常，有报错先修好再交付。

## UI/UX 变化的视觉证据

用户看到的东西变了，就让 reviewer 直接看到改动前后的样子，不要只用文字描述。涉及范围：TUI（`apps/kimi-code/src/tui`、`packages/pi-tui`）、桌面端和 Web 端（`apps/desktop/src/renderer`、`packages/app-*`）、`apps/vis/web`、`apps/vscode/webview-ui`、`web-dist` 同步，以及用户可见的文本输出（print 模式输出、报错文案、命令行帮助）。

选能说清变化的最低成本形式：

| 形式 | 适用 | 怎么得到 |
|---|---|---|
| 终端文本快照（`text` 代码块） | TUI 的布局、文案、对齐、折叠截断 | 用 `packages/pi-tui/test/virtual-terminal.ts` 渲染，或真实运行后复制屏幕内容 |
| 截图 | 颜色、主题、web 和 webview 界面 | 真实运行后截屏 |
| GIF | 只用于交互和时序：按键、展开折叠、流式输出、动画 | 本机有录屏工具就录；没有就退回关键帧截图或文本快照，不为此装工具 |

### UI 改动清单

先从 diff 列清单，再去截图，不要凭印象挑几张。逐个看 diff 里落在上面范围内的文件，以及 `packages/app-i18n` 的文案和 CLI 里用户看得到的字符串，列出它们改到的每一处界面：页面、弹窗、菜单、侧栏、TUI 面板、提示条、交互文案。同一个组件出现在多个页面、多个客户端（例如桌面端和 Web 端）时，每处各算一项。

清单放在 `## Screenshots / Recordings` 一节开头，每一项必须落到下面三种结果之一：

| # | 界面 | 改了什么 | 证据 |
|---|---|---|---|
| 1 | 新建会话弹窗 | 新增 Worktree 选项 | 图 1 |
| 2 | 会话标题栏 | 显示分支名 | 图 1（右上角） |
| 3 | 设置 › Worktree | 新页面 | 图 2 |
| 4 | 侧栏会话分组 | 只改了排序的数据来源，画面不变 | 无画面变化 |

- 有自己的截图或录屏的，写图号；
- 已经在别的图里能看到的，写那张图的编号和位置；
- 只改了逻辑、画面不变的，写「无画面变化」并说明理由。

每一项都有结果，才算覆盖完。

### 写法

- 作为第一节放在描述最前面（Requirement or Bug 之前），节标题 `## Screenshots / Recordings`。
- 改动前后用两列表格并排；全新的界面只放改动后。每组图前用一句话说明该看哪里，并写上对应清单里的哪几项。
- 证据来自 PR 分支的真实运行或测试渲染，不要手画示意图冒充。文本快照保持原样，不手工调整对齐。
- GIF 只录能说明问题的几秒，体积控制在几 MB 内。
- 素材先放在 `.tmp/pr-media/`，不提交进 PR 分支。

### 跨多个界面的功能

清单有 4 项以上、用户要连着走过几个界面才能用上的功能（例如新建会话选 Worktree → 看分支标识 → 侧栏归组 → 打开终端核对目录 → 去设置里管理），不要贴一串零散的截图，改成两样东西：

1. **一段走查录屏**：20 到 30 秒，按用户真实的操作路径一口气走完，所有改到的界面都出现一次。连着走也能顺带看出页面跳转和样式有没有回归。Desktop 和 Web 可以用 Playwright 的 `recordVideo` 或系统录屏；TUI 用终端录屏工具。GIF 能直接在 PR 里播放，压低帧率和尺寸，控制在 10 MB 内；放不下时传 mp4，在描述里放链接。本机没有录屏工具时，退回按走查顺序排列的关键帧截图，不为此装工具。
2. **一张总览图**：把关键界面裁好，按走查顺序排成 2×2 或 2×3，每格标上序号和对应的清单项（例如「关联 1、3、4」），reviewer 扫一眼就能看全所有改动点。本机有图片工具（例如 ImageMagick 的 `montage`）就拼成一张图；没有就用 Markdown 表格，每格放一张缩略图，图下写序号和关联的清单项。

改了已有界面样子的，在总览图下面的折叠块里补上改动前后的对比。

### 上传

`gh` 不能把图片传成 GitHub 附件，所以把素材统一推到 origin 上专门放图的孤立分支 `pr-assets`，按 `<number>/<file>` 分目录存放。在仓库根目录执行：

```bash
url=$(git remote get-url origin)
dir=$(mktemp -d) && cd "$dir" && git init -q
git fetch -q "$url" pr-assets && git checkout -q FETCH_HEAD  # 基于统一分支最新提交，保留全部已有素材
mkdir -p <number> && cp "$OLDPWD"/.tmp/pr-media/<files> <number>/
git add <number> && git commit -qm "chore: add screenshots for #<number>"
git push -q "$url" HEAD:refs/heads/pr-assets || {
  git fetch -q "$url" pr-assets && git rebase -q FETCH_HEAD && git push -q "$url" HEAD:refs/heads/pr-assets
} && git rev-parse HEAD  # 仅在推送成功后输出链接里的 <sha>
```

引用写成 `![说明](https://github.com/MoonshotAI/kimi-code/blob/<sha>/<number>/<file>?raw=true)`。

- 链接用 `<sha>`，不要用分支名：后续更新同名 `<number>/<file>` 时，按分支名引用会让旧图变化。
- 多人同时上传时推送可能被拒；上述命令会自动 fetch 并 rebase 后重试一次，只有推送成功才会输出 `<sha>`。若 rebase 出现冲突，先 `git rebase --abort`，不要 force push。
- 只推统一的 `pr-assets` 分支，不再按 PR 新建 `pr-assets/<number>` 分支，也不建 release。CI 只在 `main` 和 `release/*` 的 push 上触发，`pr-assets` 不会跑 CI。
- 不要 force push，合入后也不要删这个分支，否则引用的提交不可达，图会失效。
- 本仓库公开，上传等于公开发布。上传前逐张看一遍：用中性的工作区和示例数据截图，画面里不能出现本机用户名路径、API key、真实会话内容，以及内部域名、未发布的模型名这类内部标识。
- 会话里有人类协作时，推送前列出要上传的文件，等对方确认。
