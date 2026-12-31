# 模型常用的工具

用户没有直接点这些工具，是模型在替用户办事时用的：上网查资料、按时间提醒自己、临时加载一个工具。要保证的是：工具拿到的内容完整地交给模型，重启之后还在，用户让它停就真的停。

读写文件和跑命令在 [`files/`](../files/README.md)、[`shell/`](../shell/README.md)，等后台命令在 [`turn/`](../turn/README.md)。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `web-search-and-page-reach-the-model` | 登录后搜索网页，再打开其中一页：三条结果和整页内容都交给模型，重启后追问时还在 | #1260（搜索只给标题、地址和摘要，正文另外打开）。以前没有场景，低层测试只有一条结果和几个字的网页，丢掉一部分查不出来 | 契约：每条结果的标题、地址、摘要都在，网页从头到尾完整，两个服务都用这次登录的令牌。造景：结果和网页写在 `accountWeb` 里，由 testkit 的账号服务回答；打开没写进去的地址会让场景失败 |
| `scheduled-prompt-fires-after-a-restart-until-deleted` | 模型定了每小时一次的任务，关掉重开后到点触发；用户让它停，删除后再过两个整点也不触发，重启后任务没有回来 | #157 的定时任务，以前没有场景 | 契约：触发的提示原样交给模型一次，删除后列表是空的。造景：`clock()` 同时拨动产品的日期和定时任务的时钟，不真等一小时；半点触发检查，避开整点附近的随机延迟。ACP 排除：编辑器看不到产品自己开的回合从哪开始 |
| `tool-loaded-on-demand-works-after-a-restart` | 服务有两个工具，模型只加载其中一个，马上能用；重启后不用再加载也能用，没点名的那个始终不出现 | #1369 的按需加载。以前的场景只查了模型看得到加载工具，没有真的加载 | 契约：加载之前请求里没有这个工具的用法，加载后每次请求都有。造景：调用写了 `invalid: true`，因为假模型只认固定的工具列表，不认随消息加进来的工具 |

## 不在这里

- 搜索和抓取失败、超时、改用本机抓取：`packages/agent-core-v2/test/features/web/`。
- 时间表达式、随机延迟、任务上限，以及同一个整点会不会反复触发、重开后会不会补触发：`packages/agent-core-v2/test/features/cron/`。场景里用户的下一句话总赶在产品的下一次检查之前，看不出反复触发。
- 加载工具的各种组合（撤回、压缩、服务断开）：`packages/agent-core-v2/test/features/toolSelect/` 和 `packages/agent-core-v2/test/integration/conversation/loadable-tools.test.ts`。

## 红了先看

- 收尾报 `which is not one of the webPages the test declared`：产品打开了场景没写的地址，或者改了地址的写法。
- 等定时任务的那次请求超时：先看产品有没有读到 `KIMI_CRON_CLOCK` 指的文件。它和产品的日期文件是两份，由 `clock()` 一起写。
