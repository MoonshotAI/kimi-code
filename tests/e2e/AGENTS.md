# 端到端场景

一个场景描述一项用户行为。通过真实产品入口操作，把用户看到的结果、主通道模型收到的内容和工作区的实际变化联系起来。思考文本、命令回显和预置夹具里都不要出现用来证明成功的文字。要检测重复显示，在回合结束后数回复。

假模型按用户最常用的 `k3.1-pro` 和 `k3.2-flash` 回答，用哪个由 Playwright project 决定（见 [`kimi-models.ts`](support/kimi-models.ts)），场景里不写死模型名。它们有 100 万上下文，每次回答前先思考；MCP 和插件的工具要先用 `selectTools(...)` 加载再调用。要触发自动压缩，就让假模型报告约 90 万 token 的用量，不要把窗口改小；确实需要小窗口的场景在代码里写明理由。

优先在四个面运行同一场景。只在协议、终端或产品确实缺少能力时排除某个面，并说明理由。界面故障要从用户能看到或操作的位置验证。

场景默认在一个 git 仓库里跑，和多数用户的项目一样：macOS、Linux 上默认权限模式改仓库里的文件不问，Windows 上问。改文件只是铺垫时用 `approveRepositoryEdit`，它只在会问的系统上批准。要验证审批本身时用 `outsideGit: '理由'` 把工作区放到仓库外，三个系统都会问。带 `kimiAccount` 的场景会收到官方服务真实下发的配置，例如换模型、换思考强度前的确认框，用 `switchModel(name, { asks })` 回答。

新增驱动动作时，在 [动作表](support/verbs.ts) 声明适用面，用 [驱动自测](self-test/) 覆盖成功和应拒绝的操作。等待界面给出动作生效的证据；驱动需要的新能力先核对是否能通过公开的用户操作表达。

`restart()` 和 `reopenOnAnotherPort()` 会自己比对重开前后屏幕上的对话：用户的话、回答、工具小结都要原样回来，时长、折叠状态和产品自己的提示不算。如果只是在窗口里切到旧会话看一眼，重启会回到最近活动的会话。用 `restart({ resumes: [...] })` 按显示顺序写明应当恢复的提问、工具小结和回答，再打开旧会话核对。`restartDuringTurn()`、`relaunch()`、`reconnect()` 不比，用到它们的场景要自己写明该回来什么。

Web 用 CLI 携带的界面，验证渲染改动前运行 `pnpm sync:web`。Desktop 需要先运行 `pnpm --filter kimi-code-app run build`。排查失败时先看该步保留的终端画面、窗口或编辑器事件，再定位驱动和产品。

验证升级后的会话时，用 `releasedSession` 选定发布版语料，从产品会话列表重开。见[旧会话场景](scenarios/sessions/README.md)。

场景来源和断言的维护责任见 [README](README.md)。从仓库根目录用 `pnpm --filter @moonshot-ai/e2e exec playwright test --project=tui` 运行 TUI 场景。验证其他面时选择对应的 Playwright project。

Desktop 安静模式无法证明系统焦点、真实帧调度和窗口行为。焦点逻辑用组件测试，滚动用 Web 面，窗口和系统集成用主进程测试；要求真实系统前台的行为应注明验证范围。
