# 目标

用户开始一个目标后，agent 一轮接一轮地续跑，直到它自己标记完成或被卡住；用户暂停、恢复、取消目标的结果和界面上显示的一样，重启后不会凭空恢复目标。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `editor-receives-goal-summary` | 编辑器批准创建目标，收到中间进度和完成总结。重开会话后总结只出现一次，模型也只读到一份，查询确认目标已结束 | #6448 的 ACP 目标场景、#4944 | 契约：原请求返回后仍在原会话收到总结，重开回放不能代替实时送达。现状：总结在标记完成的同一轮内生成（不再另开总结轮），所以编辑器收到 2 次轮末用量更新（原实现为 3 次）。造景：模型通过工具管理目标，编辑器无需启用额外能力。 |
| `goal-resumed-during-another-turn-carries-on` | 目标暂停时用户问了别的问题，回答还没结束就用 `/goal resume` 恢复目标；回答照常说完，然后目标自动续跑到完成 | #6818 | 契约：回合进行中能恢复目标，不打断正在进行的回答。只在 TUI 上跑，其他面的驱动只在空闲时恢复 |
| `goal-starts-with-its-image` | 附上图片再敲 `/goal` 开始目标，第一次请求带着目标原文和这张图 | #6847，图片丢了没有测试发现 | 契约：目标的附件和文字一起发给模型。造景：1×1 的 PNG，假模型声明 `image_in`；图片写法 `data:` 或 `ms://` 都认 |
| `typed-command-pauses-and-resumes-the-goal` | 在 Desktop 和 Web 的输入框里敲 `/goal pause`，目标只是暂停，还在；敲 `/goal resume` 后接着做同一个目标到完成；命令本身不发给模型 | #6847，暂停变成取消没有测试发现 | 契约。其他场景在这两个面上按面板里的按钮，走不到输入框命令这条路。造景：在续跑回合里暂停，理由同下一行 |
| `goal-runs-until-the-agent-completes-it` | 开始目标后第一轮请求带着目标原文和目标提醒，接着自动开续跑的一轮；续跑时暂停，这一轮被中止、回复不显示，也不再续跑；恢复后续跑到 agent 标记被卡住、目标显示为被卡住；再恢复续跑到 agent 标记完成、目标消失；重启后这几轮的回复还在、没有目标，下一次请求不带目标提醒 | #5981，迁自旧 Desktop journey `agents-goal`、`composer-commands` | 契约：续跑请求里的用户文字以 `Continue working toward the active goal.` 开头，目标提醒以 `You are working under an active goal (goal mode).` 开头，工具结果以 `Goal blocked.`、`Goal completed successfully.` 开头，这些是发给模型的文字，改了要同步。契约：续跑回合进行中暂停，引擎中止这一轮，各面一致（TUI 显示 `Error: Goal continuation cancelled`）。现状：目标第一轮（用户发出目标的那一轮）进行中暂停，只有 TUI 会打断，Desktop 和 Web 让它跑完，所以场景在续跑回合里暂停，不在第一轮里暂停。ACP 排除：`kimi acp` 不公布 `/goal`，ACP 也没有开始、暂停、恢复、取消目标的请求。造景：回复文字随意 |
| `cancelled-goal-stops-its-turn` | 目标的一轮正在跑时取消目标，这一轮被中止、回复不显示，也不再续跑；重启后没有目标，下一次请求告诉模型目标已被用户取消，并且不再加新的目标提醒 | #5981，迁自旧 Desktop journey `agents-goal`、`composer-commands` | 契约：取消会中止正在跑的回合，各面一致；取消提醒以 `The user cancelled the current goal.` 开头，是发给模型的文字。被中止的那一轮没有回复，它的目标提醒留在历史里，所以场景比的是重启后的请求和被中止的请求带的目标提醒一样，而不是没有目标提醒。现状：TUI 在转录里显示 `Error: Goal cancelled`。ACP 排除，理由同上。造景：回复文字随意 |
| `skill-typed-with-goal-mode-on-during-a-turn-runs-once` | 回合进行中用户选了目标模式，再手打技能命令按回车：技能只跑一次，不建目标 | #7227 复审时发现：整句命令被当成目标内容，模型自己一轮轮接着跑 | 契约：技能命令不是目标，忙不忙都一样。请求数多了就是又建了目标 |
| `undo-a-completed-goal-withdraws-the-goal` | 目标刚完成就撤回它：目标和它的过程从屏幕上消失，原文回到输入框；重新提交后，模型只收到更早的问答和这一句 | #7313 核对终端撤回时发现：目标完成后的总结被记成一条空的用户提问，撤回少撤一条；现在收尾总结直接在标记完成/阻塞的同一轮里生成（不再有叫醒轮），旧版落盘的空提问在撤回计数里同步跳过 | 契约：撤回之后，屏幕上没有的内容模型也不再收到；完成/阻塞目标的总结在标记的同一轮里交付（工具结果以 `Goal blocked.`、`Goal completed successfully.` 开头，并指示写总结，改了要同步） |

## 不在这里

- 开始目标时的权限模式提示（TUI 问要不要切换权限模式）：上面两个从 TUI 开始目标的场景都会经过这个提示，由 `startGoal()` 选择保持当前模式。从不询问的模式下没有提示，只有自测 `self-test/start-goal.spec.ts` 覆盖。
- Desktop 取消目标时的确认框，选 No 目标保留、选 Yes 才取消：`apps/desktop/tests/renderer/chat-dock-goal.test.ts`。

## 红了先看

- 只有 Desktop、Web 在暂停那一步红：先确认暂停的是续跑回合，不是第一轮；第一轮暂停时不打断是现状。
- 请求数对不上：目标续跑由引擎在每轮结束后决定，先看 agent 标记的状态（`updateGoal`）有没有进到工具结果里。
