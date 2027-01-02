# 侧栏整理

用户在侧栏里新建、切换、改名、折叠、排序，打开的是选中的那个会话，做过的整理重启后还在。置顶等整理保存在产品这边，而不是浏览器的本地存储里，所以换一个地址打开 Web 界面也还在。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `pinned-conversation-stays-separate-from-work-queued-in-another-session` | 切回置顶会话后，另一会话在后台继续处理排队输入。重启并再次切换后，两个会话只把各自的历史交给模型 | 延伸 #5663 的置顶与 #6042 的队列 | 契约。先等待另一会话的未读标记，再在置顶会话追问，核对另一会话工作时侧栏显示正在工作、重启后的置顶状态及两边实际请求 |
| `pinned-session-stays-pinned-on-another-web-port` | 置顶的会话在 Web 换了端口（新的浏览器源，本地存储是空的）之后仍然置顶，对话能接着聊 | #5663（侧栏整理和引导在各窗口间共享） | 契约。只在 Web 跑：只有 Web 的地址用户能改；Desktop 每次启动都换端口，已由 `restart()` 覆盖 |
| `pinned-conversations-update-in-an-open-tab` | 一个标签页新置顶另一段对话，再把它拖到第一位。已经打开的标签页能看到两次变化，追问仍发到原对话 | #5663、#5767 | 契约。只在 Web 跑。第二页在变更前打开，先核对新增的行，再核对相同行的新顺序。在两次核对前都不能刷新或切换会话 |
| `shortcuts-start-and-switch-conversations` | 用快捷键新建会话、切到相邻的会话、搜到更早的会话，追问接在打开的那个会话后面 | #6818 | 契约。只在 Desktop 跑：浏览器自己占用了新建和切换的按键，Web 上不提供。搜索的快捷键在 Web 上由用键盘搜索的场景覆盖（仅 macOS 的浏览器放行） |
| `renamed-conversation-keeps-its-new-name` | 在侧栏双击改名，当前会话和别的会话都能改；重启后还是新名字，也能按新名字搜到，对话内容不变 | #6818 | 契约 |
| `flat-list-stays-flat-while-opening-conversations` | 改成平铺列表后，从搜索打开会话、重启，列表都保持平铺；改回分组后会话一个不少 | #6818 | 守住 #5258 |
| `folded-project-stays-folded-until-its-conversation-is-opened` | 收起的项目重启后仍收起；从搜索打开它的会话时自动展开 | #6818 | 契约 |
| `pinned-conversations-keep-the-order-the-user-drags` | 把置顶会话拖到最前面和最后一位，重启后顺序保持 | #6818 | 契约 |
| `project-chosen-in-a-new-conversation-is-the-one-it-works-in` | 新会话还没发消息时换一个项目，命令在换过去的项目里执行 | #6847，换项目点了没反应没有测试发现 | 契约。造景：两个项目各有同名文件、内容不同 |
| `project-with-several-folders-keeps-them-all` | 新建项目时一次选三个文件夹，文件树能切到每一个并看到各自的文件；重启后还在 | #6847，只留下第一个没有测试发现 | 契约。造景：三个文件夹有同名文件、内容不同 |
| `new-conversations-work-in-the-folder-of-their-project` | 两个项目各用自己的加号新建会话，命令在各自的文件夹里执行；重启后回到先前的会话，仍在原来的文件夹里 | #6818 | 契约：不会在别的项目里动手。只在 Web 跑：Desktop 用系统的文件夹选择框 |
| `new-session-stays-in-the-project-the-user-is-in` | 有两个项目时点 New Session，会话开在用户当前所在的项目里；切到另一个项目的会话再点，就开在那个项目里 | #6818 | 契约：命令不会在别的项目里执行。只在 Web 跑，原因同上 |
| `older-conversations-come-up-after-one-is-continued` | 继续了列表里最后一个会话之后，点「Show more」仍能列出更早的会话并打开 | #6818 | 契约。造景：7 个会话，刚好超过默认显示的 5 个。#6762 要 50 个以上会话才出现，由 `apps/desktop/tests/renderer/client/session-list-paging.test.ts` 守住 |

## 不在这里

- 会话的归档、删除、分叉：`sessions/`。

## 红了先看

- 换端口后置顶丢了：先看整理状态是不是又存回了浏览器本地存储。
