# 右侧面板

用户在对话旁边打开文件时，每个会话记得自己开着哪些标签页，看到的是磁盘上的最新内容；面板展开、还原不影响正在等待的审批。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `each-conversation-keeps-its-own-open-files` | 打开两个文件后去别的会话，那边没有这些标签页；回来时标签页和当前文件都还在，切换标签页看到磁盘上的新内容；关掉一个不影响另一个 | #6818 | 契约 |
| `esc-puts-the-expanded-panel-back-before-it-answers-an-approval` | 有审批在等时面板是展开的，按 Esc 只还原面板，审批还在，之后照常批准 | #6818 | 守住 #5764 |

## 不在这里

- 文件树里搜索文件、点回复里的文件链接：[`files/`](../files/README.md)。
- Git 变更标签页：[`changes/`](../changes/README.md)。
- 内置浏览器标签页：[`browser/`](../browser/README.md)。

## 红了先看

- 标签页在别的会话里出现或者回来后不见：先看切换会话时面板的快照有没有按会话存取。
- `restorePanelByKey` 等不到：先看焦点是不是落在了会自己处理 Esc 的控件里。
