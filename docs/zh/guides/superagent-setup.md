# SuperAgent 安装（让编码 agent 带着你做）

> 本文是写给编码 agent 的安装脚本：让它带着你把 SuperAgent 从"开着但什么都不会发生"配到"真的在接单"。如果你是人，直接让编码 agent 读这一篇并照着做。
>
> SuperAgent 的原则是**尽量少占人的注意力，尽量多给价值**。安装过程也一样：一次只问一个问题，每个问题都有一个可以一个词接受的推荐答案。

## 怎么跑这个安装

- **先只读这一篇**，并跑一次下面的探测；在收集完所有回答之前不要读别的文档。
- **一次只问一个问题**，等回答后再问下一个；探测已经回答的问题直接跳过。
- **每条消息不超过 300 字**，除非 operator 要求更多。每个问题给一个推荐答案和一句"为什么重要"。
- **问的时候不要执行**。收集完所有答案后发一条完整计划，operator 确认后再动手。
- **不要在对话里索要密钥**。需要 operator 亲手做的事（建账号、登录 CLI、填应用密钥）单独发一条消息，写清要在他自己的终端里跑什么。
- **通过问题讲原则**，一次一句，不要说教。

## 1. 探测

在仓库里跑一次，结果自己留着：

```sh
bun --version; git --version; gh --version | head -1
gh api user --jq .login
echo "${KIMI_CODE_EXPERIMENTAL_SUPERAGENT:-unset}"
ls "${KIMI_CODE_HOME:-$HOME/.kimi-code}/superagent" 2>/dev/null
```

- **operator 的 GitHub 登录**：`gh api user` 的结果，用作问题 5 的推荐答案。
- **已有状态目录**：说明之前装过。问是否继续，保留它的配置，不要覆盖。
- **缺前置**（`gh` 未登录等）写进计划，不单独问。

## 2. 问题

按工作流顺序问：先问事件从哪来，再问谁能发起工作，最后问工单怎么执行。

**事件源**

1. **事件源**：只接本地 inbox，还是也接 GitHub？需要的话再加飞书。[先只接 GitHub；团队真的在飞书里工作再加飞书。]
2. **仓库**：SuperAgent 盯哪个 `owner/name` 仓库？
3. **agent 账号**：用哪个 GitHub 账号发评论、开 PR？[专用账号，不要用 operator 自己的：它写下的每一条都署这个名字。] token 放在哪个环境变量？[`SUPERAGENT_GITHUB_TOKEN`]
4. **飞书**（如果接）：机器人在哪些群、允许哪些用户？[同时建议配置 Encrypt Key：不配置时 webhook 只校验静态的 verification token，拿到它的人可以重放或伪造事件。]

**授权**

5. **谁能发起工作**？[只有 `<operator 登录>`：名单越短，团队受到的打扰越少，也更容易看清它的行为。]
6. **接单模式**：先 `observe` 还是直接 `auto`？[`observe`：先只记录"would accept"，看完再切 `auto`。]

**执行**

7. **工作目录**：每张工单在当前项目自己的 git worktree 里执行，可以吗？[可以；worktree 在状态目录下，分支前缀 `agent/`。]

不要问已有好默认值的东西，把它们列进计划：分支前缀 `agent/`；内置的两条规则 `copy` 与 `bug-report`；`observe` 起步；不自动合并（人合并）。

## 3. 计划

发一条不超过 300 字的消息：会写哪些配置、需要哪些账号和 CLI、operator 要做什么、默认值是什么。要一个确认。

## 4. 执行

1. **operator 步骤先做**：创建 agent 账号并导出 token；需要时在它自己的终端里登录 CLI。等 operator 说完成，再验证。
2. **写配置**：`~/.kimi-code/config.toml`
   ```toml
   [experimental]
   superagent = true

   [superagent]
   accept_mode = "observe"
   allowed = ["<operator 登录>"]

   [superagent.github]
   repo = "owner/name"
   token_env = "SUPERAGENT_GITHUB_TOKEN"
   mention = "@<agent 账号>"
   ```
   也可以在服务起来之后用 `PATCH /api/v1/superagent/policy` 改策略；一旦 PATCH 过，策略就归 API 所有，`POST /policy:reset` 才交还给配置。
3. **重启服务**：实验开关只在启动时读取，改完必须重启 `kimi web`（或 `kimi superagent start --daemon`）。

## 5. 验证与交接

`kimi superagent status` 退出码 0 表示运行时正常。**退出码 3 表示 setup 还在等**：输出会逐条列出缺什么、去哪个设置补。

试一次：

- 本地 inbox：往 `<inbox_dir>/inbox/` 丢一个 JSON（`actor.id` 与 `text` 必填），一分钟内面板上出现工单。
- GitHub：用 allowlist 里的账号在仓库的 Issue 上评论 `@<agent 账号> <请求>`。

然后给 operator 三条纪律：**名单从窄开始**、**吵了就调短提示词而不是多发消息**、**它以你的名义说的话你要看**。想读更多，从 [SuperAgent 模式](./superagent.md) 开始。
