# 反馈

用户给 Kimi Code 提交反馈时，只有用户自己勾选「Submit this conversation」（给回复点踩时是「Also submit this conversation」），这段对话才会随反馈上传；不勾选时，反馈只带用户写的文字。这是隐私上的承诺。给某条回复点赞、点踩，评价要落在这条回复所在的回合和回复上，用户撤销评价时要告诉服务撤回。发反馈要先登录 Kimi 账号，场景用 testkit 的 Kimi 服务替身登录、接住反馈和上传。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `only-the-selected-conversation-is-in-the-feedback-archive` | 从另一会话切回后给较早回复点踩。对照打开的会话和具体回复，解包服务端收到的两份 ZIP，检查各自的真实内容和额外夹带 | #6424 | 契约。造景：用两份互不包含的问答作标记，反馈只上传勾选的会话 |
| `reply-ratings-reach-the-service-for-the-reply-rated` | 登录后给第一条回复点赞、给第二条点踩并选原因、写说明，再撤销第一条的赞、改成点踩并勾选附上对话：每次评价带着被评回复的回合和回复 ID（两条回复的不同，同一条回复两次评价的相同）；不勾选的说明里标着不带会话、没有任何上传，勾选的上传恰好一个 `session.zip`；撤销的那条收到撤回。重启后再给第二条回复点赞，评价仍落在重启前同一个回合和回复上 | #6091，迁自旧 Desktop 旅程 `desktop-feedback` 的回复评价部分 | 契约：评价指向被评的回复、不勾选就没有上传、撤销会撤回、重启后归属不变。现状：评价的按下状态只存在界面内存里，重启后按钮回到没评价的样子，所以重启后能再评一次；只在 Desktop 和 Web 跑（TUI 只有整场会话的评分问卷，ACP 没有评价请求）；原因按钮的名字来自产品自带的原因列表。造景：两条回复、原因和说明文字 |
| `feedback-carries-the-conversation-only-when-the-user-opts-in` | 登录后用 `/feedback` 提交两次：不勾选时反馈标着不带会话、没有任何上传；勾选后标着带会话，上传恰好一个 `session.zip` 并且传完。两次反馈指向同一个会话 | #5981，迁自旧 Desktop 旅程 `desktop-feedback`；#6012 加上 Desktop | 契约：不勾选就没有上传。`session.zip` 这个文件名是现状。只在 Desktop 和 Web 跑是现状：驱动还不会操作 TUI 的 `/feedback` 面板，ACP 没有发反馈的请求 |
| `a-picked-image-reaches-the-feedback-service-unchanged` | 登录后用 `/feedback` 提交反馈，用 `Add media` 选一张图片：反馈标着不带会话、不带诊断日志，图片是这条反馈唯一的上传，文件名和大小对，传到存储的字节和原图完全相同 | #5150，迁自旧 Desktop 旅程 `desktop-feedback` | 契约：用户选的图片原样到达反馈服务，只传一次。只在 Desktop 和 Web 跑：TUI 的 `/feedback` 和 ACP 都不能附图片 |
| `diagnostic-logs-go-out-only-when-the-user-ticks-them` | 登录后用 `/feedback` 提交两次：不勾 `Submit diagnostics (logs and crash reports)` 时反馈标着不带日志、没有任何上传；勾上后标着带日志，上传恰好一个 `.zip`，是 Desktop 真实采集的 ZIP 归档 | #5150，迁自旧 Desktop 旅程 `desktop-feedback` | 契约：不勾选就不上传诊断信息，这是隐私上的承诺。文件名后缀 `.zip` 和 ZIP 文件头是现状。只在 Desktop 跑：诊断信息是 Desktop 从自己的日志和崩溃转储里采集的，Web 没有这个选项，TUI、ACP 也没有 |

## 不在这里

- 旧 Desktop 旅程 `desktop-feedback` 里组件层就能精确造出来的行为放在单测里。账户菜单里的 Feedback 在登录前后都有、点了让应用打开反馈：`apps/desktop/tests/renderer/userMenu.test.ts`（之后要不要先登录和 `/feedback` 走同一段，新 E2E 守着）；反馈对话框的草稿（取消后换个入口重开还在、换到别的会话后仍归原会话、上传会话的同意不带到别的会话）、提交失败和反馈服务拒绝访问（40112）时保留表单且不弹登录、空图片和空视频报错（和合法图片一起选时只加上合法的，删掉它错误消失）、默认选项和说明链接：`apps/desktop/tests/renderer/globalFeedbackDialog.test.ts`；点踩说明没选原因不能提交、超长不能提交且文字不丢、提交失败后改了再提交、40112 时赞踩按钮恢复：`turnFeedbackPopover.test.ts`；诊断日志上传失败后 Retry submission 只重传日志，不重发反馈和已传的图片，失败提示和 `Submitting…` 都收掉：`useDesktopFeedback.test.ts`；回答还在流式输出时不显示赞踩：`apps/desktop/packages/app-components/test/chatPaneTranscriptList.test.ts`。失败类的行为不进新 E2E：新 E2E 不许拦截请求，Kimi 服务替身也还不能让一次反馈请求失败。
- 菜单图标颜色、对话框尺寸、勾选框像素这类外观断言不迁。
- 服务端把反馈和附件转给 Kimi 服务：`packages/kap-server/test/feedback.e2e.test.ts`。

## 红了先看

- `sendFeedback()` 或 `rateReply()` 报「ticked before the user chose it」：附上对话的选项默认就勾上了。这是隐私问题，不要改驱动，先查产品。
- 第二次反馈等不到上传：附件是提交之后在后台上传的。先看替身收尾时报出的问题，例如存储请求的方法不对、带了 Authorization、etag 对不上；没有问题，就看 `kimi.feedback()[1].uploads` 停在哪一步：没有这一项是没要上传地址，没有 `bytes` 是没传到存储，没有 `completion` 是没报上传完成。
