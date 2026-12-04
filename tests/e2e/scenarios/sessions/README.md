# 多个会话

对一个会话的操作（归档、删除、分叉、移除项目）只影响它自己，其他会话的历史和后续对话不受影响，重启之后结果仍然成立。后台会话的状态（有未读、等审批）在列表上看得到。

这组场景都是 #5623 从旧 Desktop journey 迁来的，其中几条只有 Desktop、Web 有对应的操作。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `deleted-session-stays-gone-and-others-keep-theirs` | 删掉一个会话后，其他会话还在、能接着聊，模型收不到被删会话的内容；重启后被删的仍然不在 | #5623 | 契约：其他会话的历史不受影响 |
| `archived-session-leaves-the-list-and-others-stay` | 归档一个会话后它离开列表，当前会话照常对话；重启后仍不在列表里 | #5623 | 契约。只在 Desktop、Web 跑是现状：TUI 和 ACP 只能删除 |
| `fork-and-source-continue-apart` | 分叉出的会话和原会话共享分叉前的历史，之后各说各的，互不出现对方的消息 | #5623 | 契约：两边的请求互不包含。列表里的 `Fork: <标题>` 命名是现状 |
| `background-session-marks-unread-and-pending-approval` | 后台会话完成时标未读、等审批时标审批，打开后标记消失；审批前不执行命令 | #5623 | 契约：审批前磁盘不变。标记的种类是现状。只在 Desktop、Web 跑：TUI 一次只显示一个会话，ACP 的会话列表归编辑器 |
| `removed-project-keeps-its-folder-and-comes-back-empty` | 从侧栏移除项目不动它的文件夹；再加回来时没有旧会话，和确认框里说的一致 | #5623 | 契约：文件夹不动（数据安全）。「加回来时没有旧会话」是现状，和确认框文案绑在一起，产品改了确认框的承诺就同步改。只在 Web 跑：Desktop 用系统的文件夹选择框 |

## 不在这里

- 回到之前的会话后缓存前缀不变：`cache/going-back-to-an-earlier-session-keeps-its-prefix`。
- 置顶会话：`sidebar/`。
- 会话索引在重建、并发写入时的一致性：KAP 层和 kap-server 的测试。

## 红了先看

- 别的会话的内容出现在请求里，或者删掉、移除之后文件丢了：这是数据安全问题，按产品回归查，不要改断言。
