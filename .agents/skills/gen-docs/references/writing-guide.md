# 文档写作与评审

## 排版

- **中英文混排的空格**：中文字符与英文单词、数字、行内代码或链接之间加一个空格。例外：全角标点前不加空格。
  - ✓ 在 TypeScript 中使用 `class` 关键字
  - ✗ 在TypeScript中使用`class`关键字
  - ✓ 详见 [配置文件](../../../../docs/zh/configuration/config-files.md)。
  - ✗ 详见[配置文件](../../../../docs/zh/configuration/config-files.md)。
- **全角标点**：中文文本里用全角标点：`，。；：？！（）`，不用 `, . ; : ? ! ( )`。
- **键盘快捷键**：修饰键和按键之间用连字符（`Ctrl-C`、`Ctrl-D`、`Shift-Tab`、`Alt-V`），不用加号。例外：照录的应用输出（例如产品自己输出的 `Press Ctrl+C again to exit` 提示）保持原样。
- **代码块语言**：围栏代码块一律标注语言（例如 ` ```sh `、` ```toml `、` ```json `、` ```ts `）。例外：自然语言示例（用户提示词）可以不标语言。
- **callout 容器标题**：callout 容器（`::: tip`、`::: warning`、`::: info`、`::: danger`）用简短的类别标题。详细说明写在块的内容里，不要写在标题里。
  - 中文：tip 用 `提示`，warning 用 `注意`，info 用 `说明`，danger 用 `警告`。
  - 英文：不加标题，或者用简短的词，例如 warning 用 `Note`。
  - ✓ `::: tip 提示` + 以要点开头的内容
  - ✓ `::: warning 注意` + 内容 `部分 \`.agents\` 资源不受 \`KIMI_CODE_HOME\` 影响。...`
  - ✗ `::: warning 不影响 .agents`（标题太长，应该写进内容）
  - ✗ `::: tip .agents 路径独立于 KIMI_CODE_HOME`（标题太长）
- **版本信息块**：说明版本变化的 callout 容器用 `::: info`，并带类别标题（英文：Added/Changed/Removed；中文：新增/变更/移除）。内容要写成完整的句子。
  - ✓ `::: info 新增` + 内容 `新增于 0.2.0。`
  - ✗ `::: info 新增于 0.2.0`（标题太长）
  - ✓ `::: info Changed` + 内容 `Renamed in 0.2.0. ...`
  - ✗ `::: info Renamed in 0.2.0`（标题太长）
- **callout 容器语法**：独立的 callout 容器用 `:::`。`::::` 只能用作嵌套容器的外层围栏，而且必须正确闭合；未闭合或不匹配的 `::::` 会破坏页面渲染。不需要嵌套时，改用 callout 容器里的 `>` 引用块来写次要说明。

## 写作风格

- **自然叙述**：像写文章一样组织内容，引导读者顺畅地读下去。
- **避免碎片化**：不要把每个要点都变成小标题，改用段落之间的过渡。这条适用于叙述性内容，也就是以连贯文字展开的解释、动机和逐步推理。
- **全局视角**：「Getting Started」只介绍核心概念；详细用法放到后面的页面。
- **逐步深入**：Guides → Customization → Configuration → Reference，信息逐步加深。
- **不加导航用的 callout 容器**：VitePress 会自动提供上一页/下一页导航；不要在页面末尾加 `::: tip 接下来` 块。有紧密相关的后续页面时，可以加一个 `## Next steps` 小节，见 [页面结构](#页面结构)。
- **一段一个要点**：每段只讲一个要点。以 3–4 句为目标；一段超过 5 句就拆开。
- **结论先行（金字塔原理）**：每个页面和每个小节先给出核心结论——读者能完成什么、适用规则是什么——再按同一维度分组展开支撑要点，最后放细节和示例。读者只看首句就能判断这节是否回答自己的问题。
- **小节有明确承接顺序**：小节之间按读者的任务流程或同一概念的分类排列，下一节回答上一节自然引出的问题，不要把松散相关的功能堆在同一节。
- **先地图，后细节**：每个页面和每个主要章节，开头先用一句有信息量的总述说明这一部分讲什么、和前文有什么关系，再展开细节。

  > ❌ 直接跳进细节：「Credential resolution has three steps: first read `api_key`…」
  >
  > ✓ 先地图，后细节：「Provider credentials follow a separate resolution path from ordinary runtime parameters — the CLI reads only from `config.toml` and never falls back to shell environment variables. The priority order is:…」

- **并列内容需要格式化**：这条和「避免碎片化」相对应，区别在于你手上是哪一类内容。同一类的多个条目（文件说明、配置字段解释、注意事项）写成一段段没有视觉区分的段落，会迫使读者去辨认形式，而不是理解意思。修正方法：
  - 每个条目都是「名称 + 一句话」时，用无序列表：`- **Name**: description`
  - 有多个维度（名称 + 类型 + 说明）时，用表格
  - 每个条目都超过两句话时，用 `###` 小标题
- **括号只放必要事实**：删掉括号里的枚举举例、循环解释和不影响操作的实现细节；保留默认值、权限数字、路径规则、版本范围等事实。括号在一页里频繁出现时，优先改写成完整短句、列表或表格，而不是继续往括号里塞内容。

  > ❌ 枚举塞进括号：「文件名按字典序（`A`–`Z`、`a`–`z`、数字）排序」「`WaitFor`（实验性功能，默认关闭；可在……启用）把当前轮次挂起……」
  >
  > ✓ 直接陈述或拆句：「文件名按字母和数字的字典序排序」「`WaitFor` 把当前轮次挂起，直到后台任务结束。该工具默认关闭，可在 `/lab` 中开启。」

### 示例：好写法与坏写法

大纲提示词：

```
* Install and upgrade
  * System requirements: Node.js 24.15.0+, recommend pnpm
  * Install, upgrade, uninstall steps
```

**坏写法**（机械地转换成标题）：

```markdown
## Install and upgrade

### System requirements

- Node.js 24.15.0+
- Recommend pnpm

### Install

...

### Upgrade

...
```

**好写法**（自然叙述）：

```markdown
## Install and upgrade

Kimi Code CLI requires Node.js 24.15.0 or later. We recommend using pnpm for installation and management.

If you haven't installed pnpm yet, please refer to the pnpm installation docs first. Install Kimi Code CLI:

(code block)

Verify the installation:

(code block)

Upgrade to the latest version:

(code block)
```

## 格式选择

按内容本身的结构选格式，不要选看起来最周全的那种。

**有序列表**：必须按顺序进行的步骤（安装、配置、迁移）。不要在步骤里嵌套子列表。

**无序列表**：没有先后依赖的并列条目。格式：`- **Name**: one-sentence description`。

**表格**：需要对比或查阅的多维度参考内容（配置字段的名称 + 类型 + 是否必填 + 说明；键盘快捷键；平台对比）。单元格内容需要换行才能读清时，避免用表格。

**段落文字**：解释、动机、注意事项，以及其他适合用连贯句子自然展开的内容。不要只为了增加视觉上的结构，就把段落文字改成列表。

## 交叉引用

读者从来不会只读一个页面。完整的理解通常分散在好几个页面里。只要链接有帮助，就加上。

**以下情况一定要加链接**：
1. 本页提到的某个概念在另一个页面有完整解释：第一次提到时就链接过去，不要等到第二次或第三次。相关内容在某个具体章节时，优先链接到锚点（`#section`），而不是页面顶部。
2. 本页只给了简要概述，而另一个页面有完整的字段参考或示例：从概述链接到详细内容。
3. 本页靠后的章节依赖本页前面定义的概念：用 `[term](#anchor)` 链回去，让读者不用来回滚动。

**不要这样写**：
- 「See related documentation」：到底是哪份文档？读者会直接跳过这种话。
- 只在页面底部的「Next steps」列表里放链接：读到一半卡住的读者，不会滚到页尾去找链接。
- 第一次提到时不加链接，第二次或第三次提到时才加：第一次提到时，正是读者最想点链接的时候。

**行内链接与「Next steps」**：行内链接服务于读到一半需要补充信息的读者。页面结尾的「Next steps」小节，服务于读完整页、想顺着往下读的读者。两者各有用处，谁也替代不了谁。

## 页面结构

```
# Title (noun phrase, no period)

Opening sentence or two + plain-English summary (only when the concept has a learning curve)

> blockquote (optional: Beta notice, prerequisites)

Supplementary context / use-case list (optional)

Diagram (optional)

::: warning Banner (deprecation, breaking change, security notice — after opening content, before first ##)

## First section

Body…

## Next steps (optional, only when related pages exist)
- [Page name](/path) — one sentence describing what the reader can do there
```

**横幅位置规则**：横幅必须放在所有开头内容（开头的句子、引用块、图示）之后、第一个 `##` 之前。横幅绝不能是页面上的第一项内容。

## 内容完整性

**默认做法：全部保留**。编辑页面时，原有内容的每一块都要有明确的去向：要么保留，要么有意删掉并写明理由。

**可以删减内容的正当理由**：
- 过于底层 / 纯属实现细节，用户永远不需要据此做任何操作
- 另一个页面已经讲得更完整，而且本页链接到了那个页面
- 内容含糊或疑似过时：把它标出来，而不是悄悄删掉

**不成立的理由**：
- 「看起来不重要」：这是猜测，不是理由
- 「我对这块不太确定」：去查清楚，而不是删掉
- 「页面越来越长了」：调整结构，不要删减

如果删减了内容，在 PR 描述或提交说明里明确写出来。不要在文档正文里写删减说明。

## 检查清单

任何文档改动在标记为可以评审之前，都要先过一遍这份清单。

### 格式

| 问题 | 修正方法 |
|---|---|
| `::::` 未闭合或不匹配 | 闭合围栏；如果不需要嵌套，换成 `:::` |
| callout 容器互相嵌套 | 把内层的改成 `>` 引用块 |
| 横幅在第一个 `##` 之前，但也在开头内容之前 | 移到开头的句子 / 引用块 / 图示之后 |
| 步骤写成了无序列表 | 改成有序列表 |
| 多维度的对比写成了段落文字 | 改成表格 |
| 技术术语第一次出现时没有解释，读者无法继续操作 | 用一个短分句或链接给出白话解释，不要一律塞括号 |
| 括号里塞了枚举举例、循环解释或大段补充说明 | 删掉枚举与循环解释，改写成短句、列表或表格；括号只保留默认值、权限数字、路径规则、版本范围 |
| 小节开头直接堆细节，读者读不到结论 | 先写结论和适用规则，再按同一维度展开细节 |
| 交叉引用写成「see …」，却没有链接 | 加行内链接；优先链接到章节锚点，而不只是页面顶部 |
| 概念依赖前文的定义，却没有回链 | 加上 `[term](#anchor)` |
| 改了 zh 却没改 en（或者反过来） | 两个语言版本都更新 |
| 代码块没有语言标记 | 加上语言（例如 `sh`、`toml`、`json`）；例外：自然语言的提示词示例可以不加标记 |

### Kimi 相关的一致性

发布之前，确认下面这些值和文档其他部分一致：

- **Base URL**：与 [Kimi 平台规则](../../../../docs/AGENTS.md#kimi-平台规则) 里的表格一致
- **升级命令**：与对应语言的入门指南一致（[中文](../../../../docs/zh/guides/getting-started.md) / [English](../../../../docs/en/guides/getting-started.md)）
- **模型 ID**：用 `kimi-for-coding`，不用带版本号的模型名
- **登录命令**：`/login`，不是 `/setup`
- **产品全称**：**Kimi Code CLI** 或 **Kimi Code for VS Code**，绝不能写成「Kimi CLI」
- **平台 URL**：Kimi Code 平台用 `api.kimi.com/coding/…`；Open Platform 用 `api.moonshot.cn/v1`，两者绝不能混用
