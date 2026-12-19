# llm 模块指南

llm 是 `@moonshot-ai/core` 内独立的 LLM 请求库（`packages/core/src/llm/`），负责一次完整请求：类型化请求契约、协议编解码、流式事实、thinking、媒体、错误分类以及政策驱动的 attempt。provider catalog 状态、媒体存储、OAuth 和 turn 编排留在 agent-core-v2，但调用方直接传递 core 请求与结果类型，不再经过 adapter。

## 设计原则

1. **最小边界：llm = 「单次请求」**。核心通过 `createRequester().with(...)` 组合请求，并由 `generate` 返回 `LlmOutcome`。请求内容直接使用带可选 `MessageAttributes` 的 `Message`，随行属性在 resolver 与 legalize 阶段全程保留，仅在最终转换为 `NativeModule` 时一次收敛（同时完成工具错误与空输出状态渲染）；返回结果包含带真实 model、usage、finish 等 `attributes` 的 `AssistantMessage`。catalog 刷新状态、session 用量台账、compaction、switch、媒体文件系统和 turn 编排都不在核心内，也不存在外层 `HistoryEntry` 包装、第二套 requester 或兼容事件协议。
2. **流式优先；outcome 与事件各司其职**。核心执行返回 `done / failed / aborted` 的 `LlmOutcome`，同时按到达顺序发出 `LlmRunEvent`。完成、失败、中断和重试 partial 输出共用 `AssistantMessage` 构造；retry 事件中的 partial 仅用于诊断和流式重置，不写入历史，Loop 只把最终 outcome message 追加到历史，无需重建模型元数据。`streamLlmRequest` 把同一事件联合以 `AsyncIterable` 暴露给 transport，最终以携带 outcome 的 `llm.ended` 收尾。流式与非流式共用解码器：`stream: false` 使用 `send`，再把完整响应经同一解码器 replay。事件词汇统一为 `llm.started / requested / queued / notice / delta.* / retry / ended`；生成失败直接返回，tool-call 边界使用 decoder 回调，不再使用 `attempt.*` 事件。
3. **pipeline 屏蔽协议差异；协议补丁表达供应商定制**。每个协议都是 `defineProtocol` 对象（`packages/core/src/llm/protocol/protocol.ts`）：`runPipeline` 组合编码阶段（cacheKey → thinking → responseFormat → maxOutputTokens → sampling → tool → message → mergeTurns → annotate → finalize → flatten），前置 legalize 处理媒体、工具调用 id、供应商 pattern、thinking 历史和模型规则。协议同时提供流式 decoder、非流式 replay、错误 decoder 以及 client/send/sendStream 传输。供应商经 `protocol.with(patch)` 派生协议；Kimi 位于 `packages/core/src/llm/builtin/provider/kimi/protocol.ts`。endpoint 声明和环境变量回退统一由 `packages/core/src/llm/endpoint.ts` 解析。
4. **两层错误模型**。本地校验抛出 `llm/protocol/errors.ts` 的 `SyntaxRequestFormatError`，由 `toLlmSyntaxErrorMessage` 转换。协议与传输失败形成 failed `LlmOutcome` 中的 `LlmErrorMessage`，保留 status 字段、原始错误、request id 和协议诊断。协议可通过可选 `diagnoseError` 从当前 attempt 提取供应商专属信息，不再对外暴露通用 `traceId`。协议可声明 `errorWording`（按 `quota_exhausted` / `overloaded` / `rate_limit` 列出供应商专属文案），`generate` 经 `applyErrorWording` 对抛出错误和流内错误统一应用，只细分粗粒度的 `status` / `auth` / `rate_limit` 分类，并保留解码出的元数据。调用方直接消费 core 错误值，不再经过第二套错误联合。
5. **不可变配置 + 作用域内执行记忆**。核心 requester 是 protocol、endpoint、model、profile、content 和 policy 各维度的不可变组合；派生 requester 共享含可复用 recovery 条目的 execution，每次 generate 恢复独立 ledger，保证并发调用相互隔离。普通 Turn 与旁路 operation 复用这些条目，Loop reset 成功后清理它们，避免 Undo 或历史替换继承旧重写。`AgentLoopService.syncRequester` 创建或刷新 Loop 底座 requester 时由 `ProviderCatalogService.createRequester` 初始化配置，`AgentLoopService` 持有 Loop 及其 execution。`requester` getter 直接暴露原始 `loop.requester`，其他 Agent Service 通过 `loopService.requester.with(...)` 携带请求 `attributes` 与 policy 覆盖发起 side request，不再注入另一套 requester Service 或装饰器。结构投影、媒体解析及其 recovery 都通过已注册 policy 在每个 attempt 内运行，外层重试仍由 turn 机器与 Loop 驱动，凭据恢复使用 core 共享 policy。settle 持有 attempt 级消息累积器、发出规范化流式 parts、把非 JSON 对象的完整 tool-call 参数归一化为 `'{}'` 并记录 `argumentsError`、判定空响应、记录计时，在每个 attempt 入口发出带旧版请求摘要的 `llm.requested`，并合成 outcome。参数校验由工具执行器完成：携带 `argumentsError` 的调用在 `parse` 阶段、任何钩子运行之前即被拒绝；schema 校验在 `validating` 门禁（含 `ToolSelect` 重载门禁与 `PreToolUse`）之后、工具 `prepare` 与执行之前执行。参数非法时返回失败的 tool-result，不作为 LLM 重试错误，也不注入临时 system 纠错提醒。每次重试/恢复都会创建新的累积器；Loop 使用最终 outcome message 写入完成或中断历史，不再维护另一份累积器。
6. **不做静默回退**。配置严格按给定使用；不支持的 beta 特性、thinking 配置、媒体和空响应会明确失败，不会暗中切换行为。参数归一化只覆盖新完成的 tool-call，既有会话历史保持原来的编码与回放行为。空参数或缺省参数保持原样，由工具执行器按工具 schema 校验是否接受 `{}`。
7. **一切可变能力都是贡献点**。协议补丁、媒体上传/降级、usage、协议错误诊断和恢复策略围绕核心接入。核心不引用 v2 DI、models-dev 或 catalog 状态。
8. **数据即数据**。`LlmModelSpec` 和 `LlmRequest` 都是可序列化的核心契约。核心消息沿用既有 `imageUrl/audioUrl/videoUrl` 媒体 part；data URL、`kimi-file://` 会话引用和上传后的 `ms://` 文件 id 都保留在这些 part 中。`ProviderCatalogService` 负责模型与供应商配置记录、catalog 元数据和默认模型选择；它统一初始化 requester，但不缓存 requester，也不提供 generate/ping，并在不可变 requester 上写入 `protocol.name` 与 `attributes.modelAlias/providerType`，使派生出的每个 `LlmRequest` 都携带创建时的模型身份。上传能力由 `LlmEndpoint.files` 声明；注册在 `loop.policy` 上的 Agent 媒体 resolver 直接接收当前 `LlmRequest`，从 `request.model.spec` 读取能力、经 `requestModelOf(request)` 读取供应商/协议身份、从 `request.endpoint` 读取上传与凭据钩子；`LoopLlmRunObserver.start(request)` 读取同一份请求携带的身份，保证回合中途切换配置或旁路请求重试时，usage、模型归因与缓存断裂遥测始终与实际发往 wire 的模型一致。`SessionMediaStore.put` 保存 bytes 与元数据并返回 `kimi-file://` 引用，`get` 负责读回。ReadMediaFile 只生成引用；Media Resolver 在下一次请求中根据本次模型、协议媒体能力、endpoint files 与 endpoint 凭据恢复完成物化。v2 历史与外部 wire 的消息形状保留在 `src/human/message.ts`；codec 只处理 role 与 envelope，不再引入第二套媒体表示。
9. **消息转换用编译器范式**。通用消息经有序、独立的 pattern 和最终 lowering 转成协议载荷；工具消息转换与媒体映射也是 pattern。main 的工具结果占位、reasoning details 和各供应商特有 wire 行为继续由既有测试约束。

## 已否决方案（勿重新引入）

- `ModelRequester` 包装、scoped `AgentLLMRequesterService` / `AgentContextProjectorService`，或独立的 catalog/requester 门面——`ProviderCatalogService` 负责初始化，Loop 持有 raw requester 与 execution，human catalog 只负责刷新状态与元数据。
- 把请求 actor 拆成 llmActor / llmStreamActor——一次请求一个 actor；非流式同样在流上累积。
- 用专门的 llm 状态机包装请求 actor——turn 直接调用 actor 并持有重试/恢复。
- DDD 领域方法包装（Generation Domain 等）——使用 pipeline/protocol/provider 分层。
- 传给 requester 工厂的按请求 trait 钩子对象——供应商定制属于 `protocol.with(patch)` 组合。
- 把定制以闭包绑进 format——供应商补丁协议 spec，而不是包装 requester。
- 第二套 `ProviderDefinition` / `Provider.createRequester()` 路由——内置供应商仍是 core requester 预设数据，`ProviderCatalogService.createRequester` 在同一处完成组合。
- 与 `llm/` 平行的第二套 requester 或 request adapter——调用方直接使用 core 请求、事件、outcome 和错误类型。
- 出站时把 system 消息从原位提出来——system 消息在历史中原位保留、原位转换。
- llm 发 `{message, meta}` Context 对象——meta 属于 turn 域。
- 在 Loop/turn 内维护第二份消息累积器——settle 持有 attempt 级累积器与规范化流，Loop 只消费其事件和最终 outcome。
- beta 特性无限回退——协议显式选择，`betaApi` 仍由 options/model 显式启用。
