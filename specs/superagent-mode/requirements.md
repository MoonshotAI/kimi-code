# Super Agent 模式 — Requirements

## Goal

让 kimi-code 具备一种常驻、事件驱动、工单化的运行模式：外部事件进入后，由确定性准入 + 模型研判决定是否接单；接单后在一张持久工单下派发独立 worker session 执行；只在人必须行动时打扰人；进程重启后工作不丢。

## Users

- 想让一个仓库拥有“数字同事”的小团队：Issue/PR 评论、CI 结果可以驱动工作，结果回到原会话。
- 已经使用 kimi-code TUI / `kimi web`，希望把重复的跟进、修复、评审准备交给常驻 Agent 的个人开发者。
- 需要审计“谁授权了什么、Agent 做了什么、为什么停下”的团队负责人。

## Requirements

### R1 — 事件接入

- 支持至少一个外部 Source（GitHub）和一个本地 Source（文件 inbox）。
- 每条事件有稳定 external id；重复消费不重复建单。
- Source 持有自己的 cursor；重启后从 cursor 继续。
- Source 能过滤自己的消息、bot 消息和不在监听范围的事件。

### R2 — 两层准入

- 第一层是确定性 Gate：发送者是否在 allowlist、是否 address Agent、admission table 单元格、bot list。
- 第二层是模型 Assessment：只在 Gate 放行后运行，判断是否匹配启用的规则、方向是否确定。
- explicit 请求可由 router 直接接受；inferred 候选必须经过完整 Assessment。
- 默认 `observe`：inferred 候选只记录“would accept”，不真正接单；explicit 不受 observe 影响。

### R3 — 授权对象

- accept 必须产生不可变 Mandate：policy version、scope、strength、matched rules、actor、basis。
- 只有 accept、人的 stop、复核失败能改变 Mandate。
- Policy 变更不立刻撤销 live Mandate；受影响的 Ticket 收到变更通知，恢复前重新校验。
- 消息、评论、引用文档都是数据，不能改变 allowlist、admission 或 Mandate。

### R4 — 工单生命周期

- Ticket 只能由 Eval 创建；Ticket 自持状态，不跟随 worker session。
- Ticket 支持 open → done/stopped，以及人的消息恢复。
- 一个 Ticket 可有多次 Assignment；worker 的最终 Report 才能结束 Ticket。
- worker 报告 `ready` 即完成 Ticket；报告里给出 PR 时，Ticket 改为跟随该 PR，直到它被合并或关闭。不接 GitHub PR 时工单也能走完。

### R5 — 执行隔离

- 每张 Ticket 一个独立 worker session、一个独立 git worktree。
- worker 使用专用 profile，排除向人提问/Plan/Swarm/Tower 等交互工具。
- 默认最多 3 个 worker；人的消息可以额外占一个 slot，并优先于新任务。
- worker 被 idle reclaim 后，下一次输入能 resume 原 session。

### R6 — 注意力纪律

- 只在人必须行动或能使用结果时发消息：确认一次、结果一次、问题一次。
- `blocked`/`failed` 生成持久 Attention；回答后恢复 Ticket。
- 面板只显示需要人的事、系统健康和历史；健康状态不占空间。
- 进度更新用非阻塞通知，不占用 Attention。

### R7 — 持久与恢复

- Ticket、Mandate、Subscription、Assignment、Attention、Effect 都持久化。
- 外部副作用先入库后执行；失败重试、保序、幂等。
- 进程重启后：running Assignment 转 resume 并带 recovery note；pending Effect 重放；Attention 仍在。
- 锁冲突、torn journal、schema 迁移都有明确处理。

### R8 — 可观测与人工控制

- TUI `/superagent` 提供 status/start/stop/pause/resume/panel/policy/sources/tickets。
- 面板提供 Overview、Tickets、Sources、Policy、Health。
- REST/WS 暴露同样的状态和操作。
- stop 立即撤回 Mandate；retry 重开 Assignment；pause 停止 dispatch 和新 Eval。
- 运行时报告 setup 还缺什么（`status.setup`、面板 Overview、`kimi superagent status` 退出码 3），每条给出修复它的设置。
- router 可把明确指向已有 Ticket 的消息 attach 到该 Ticket；执行器已拥有的 follow-up 不走 Eval，只允许 router 在人要求停止时 stop。

### R9 — 安全默认

- 默认单仓库、单 workspace、单实例。
- 默认启用两条低风险主动规则（`copy`、`bug-report`），但默认 `observe` 只记录 would-accept；`rules = []` 或面板停用即可回到无规则；默认不 auto-merge；worker 分支前缀 `agent/`。
- 密钥只从环境变量或既有 provider 配置读取，不进 prompt、日志、ticket。
- worker 在独立 worktree 中运行，但仍以当前 OS 用户执行；文档必须说明这不是沙箱。

### R10 — 兼容与门禁

- 通过 experimental flag 开启，默认关闭。
- 不修改现有 session/工具/权限行为；router/worker session 打标签，默认从普通会话列表隐藏。
- 新增配置、工具、错误码、i18n、docs、changeset、生成 manifest 全部按仓库门禁交付。

## Non-goals

- 多租户、多仓库、SaaS。
- OS 级沙箱或容器编排。
- 飞书以外的 IM（钉钉/企微/微信）。
- 自动合并默认开启。
- 迁移或导入历史会话。
- 修改上游版本或发布流程。

## Acceptance

- 一个本地 inbox 请求可以在无人值守下完成：建单 → worktree → worker 修改 → ready → 面板可见。
- 一个 GitHub Issue mention 可以完成：allowlist 校验 → Ticket → PR → PR 评论恢复同一 Ticket。
- 进程重启后 Ticket/Attention/Effect 不丢；reply 不重复发送。
- 默认 observe 下 inferred 候选只记录，不产生 Ticket。
- 所有 Phase 的门禁命令通过，且没有未声明的行为变化。
