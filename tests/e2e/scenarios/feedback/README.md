# 反馈

用户给 Kimi Code 提交反馈时，只有用户自己勾选「Submit this conversation」，这段对话才会随反馈上传；不勾选时，反馈只带用户写的文字。这是隐私上的承诺。发反馈要先登录 Kimi 账号，场景用 testkit 的 Kimi 服务替身登录、接住反馈和上传。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `feedback-carries-the-conversation-only-when-the-user-opts-in` | 登录后用 `/feedback` 提交两次：不勾选时反馈标着不带会话、没有任何上传；勾选后标着带会话，上传恰好一个 `session.zip` 并且传完。两次反馈指向同一个会话 | #5981，迁自旧 Desktop 旅程 `desktop-feedback` 的 Web 一半 | 契约：不勾选就没有上传。`session.zip` 这个文件名是现状。只在 Web 跑是现状：TUI 和 Desktop 用系统浏览器登录，驱动接不住（Desktop 等驱动能接住 `shell.openExternal` 打开的授权页再补上），ACP 没有发反馈的请求 |

## 不在这里

- 旧 Desktop 旅程 `desktop-feedback` 里的其余行为还在那条旧用例里：回复上的赞、踩和踩之后的详情框，反馈对话框里的图片、视频附件和 Desktop 独有的「Submit diagnostic logs」，提交失败后 Resubmit、上传失败后 Retry submission，换到新会话后反馈仍指向原来的会话，反馈服务拒绝访问时保留草稿。等 Desktop 能在 E2E 里登录再逐项定去处。
- 菜单图标颜色、对话框尺寸、勾选框像素这类外观断言不迁。
- 服务端把反馈和附件转给 Kimi 服务：`packages/kap-server/test/feedback.e2e.test.ts`。

## 红了先看

- `sendFeedback()` 报「ticked before the user chose it」：「Submit this conversation」默认就勾上了。这是隐私问题，不要改驱动，先查产品。
- 第二次反馈等不到上传：附件是提交之后在后台上传的。先看替身收尾时报出的问题，例如存储请求的方法不对、带了 Authorization、etag 对不上；没有问题，就看 `kimi.feedback()[1].uploads` 停在哪一步：没有这一项是没要上传地址，没有 `bytes` 是没传到存储，没有 `completion` 是没报上传完成。
