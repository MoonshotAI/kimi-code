# Projects

用户在侧栏新建项目，在项目对话里把事情交给协调者，协调者派出并行的线程。右侧 Threads 列出每个线程的状态，用户点开线程看经过、插话、作答；Details 管说明、文件、角色和记忆；项目设置管名称、模型、通知、工作树。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `coordinator-runs-threads-and-the-user-answers-one` | 协调者一次派出两个线程：一个做完，一个提问；用户在项目对话里作答，答案交给提问的线程，结果回到协调者；点对话里的那一行打开对应的线程，在里面直接追问 | #6506（Projects 重做） | 契约：线程的结果会报告给协调者，用户的答案原样交给提问的线程。造景：线程名、问题和回复 |
| `failed-and-interrupted-threads-are-shown-and-continue` | 模型出错的线程标成没能完成；退出时还在工作的线程重开后标成中断，点“全部继续”后接着做完，出错的线程不受影响 | #6506（Projects 重做） | 契约：重启不会让线程自己重跑，也不会丢掉它；只有用户点了才继续。造景：错误码和回复 |

只在 Desktop、Web：TUI 和 ACP 没有 Projects。

## 不在这里

- 全部状态变化、排队次序、用量限制、重启后的投递次数：`tests/scenarios/projects-threads.test.ts`、`tests/scenarios/projects-queue.test.ts`。
- 目录守卫、只读线程的命令分类、角色与文件接口：`tests/scenarios/projects-roles-files.test.ts`、`tests/scenarios/projects-agent-rules.test.ts`。
- 工作树的保留与删除规则、合并冲突、清理脚本、磁盘不足：`tests/scenarios/projects-worktrees.test.ts`。
- 单个组件的各种状态、深色主题、窄窗口和长标题：`packages/app-components/test/project*.test.ts`。

## 红了先看

- 项目没打开：看侧栏那一行有没有标成当前项，欢迎语由服务端写进会话（`packages/agent-core-v2/src/features/project/projectSessionService.ts`）。
- 线程状态不对：先看 `model-requests` 附件里那个线程的请求有没有结束，再看 `session.threads.updated` 之后客户端有没有重新取线程列表（`packages/app-client/src/stores/projects.ts`）。
- 假模型说没有剧本：线程按首条用户文字（任务说明）分流，说明里的文字要能和别的线程区分开；协调者每收到一次报告都会多一个回合。
