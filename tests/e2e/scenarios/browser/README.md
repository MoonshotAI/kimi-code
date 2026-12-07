# 内置浏览器

agent 控制 Desktop 内置浏览器时用户守得住的边界：用户接管之后，本回合的下一次浏览器操作必须被拒绝；工作区外的文件只有用户明确允许一次，页面才能收到；网页弹出的对话框用户看得到、谁在回答一目了然，用户的回答原样到达页面、也告诉 agent，agent 没看到的变化在下一回合补上一次；有未保存编辑的页面不让走时，要等 agent 或用户选 Stay 或 Leave，Stay 留住编辑，Leave 才离开，被拦下的表单不会自己重发。场景都从暂停的旧 Desktop E2E 迁来（#6069、#PR4），只在有内置浏览器的 Desktop 上跑。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `taking-over-prevents-the-next-browser-action` | 模型打开并读 Save 页面，回合结束后控制工具栏消失；下一回合模型重新拿到标签、在点击前挂起，用户接管后点击被拒绝，服务端保存次数为零，模型收到 BROWSER_USER_TAKEOVER，后续回复显示出来 | #6069 | 契约：回合结束就交还浏览器；接管立即阻止本回合的后续操作，模型必须知道原因。现状：Agent is in control 工具栏和 Take over 按钮的文案。造景：页面、提示词和回复 |
| `outside-workspace-uploads-need-user-approval` | 工作区文件直接上传；工作区外文件先返回 WAITING_FOR_USER，拒绝时页面收不到文件且模型知道已拒绝，允许一次时服务端只收到获批文件名；源文件不变 | #6069 | 契约：未批准的文件不能到页面，批准必须对应完整路径，决定交给模型。现状：Allow upload?、Allow once、Deny 文案。造景：文件名、内容、回复；工作区外的文件放在测试根目录的 `outside/`，不在工作区、用户目录和下载目录里，各平台都必须问用户 |
| `agent-answers-a-confirm-it-opened-and-other-page-work-waits` | agent 点了会弹 `confirm` 的按钮，工具结果里有这个待回答的对话框（回答者是 agent），浮层上用户看得到它、标着 agent；没回答之前 agent 读页面被拒绝（`DIALOG_OPEN`），页面也还没拿到结果；agent 用 `page.dialog.respond` 接受之后页面才收到「确定」 | #PR4 | 契约：对话框挂着时页面一直等、agent 不能接着操作页面，回答只到达页面一次。现状：工具结果的表格写法、`DIALOG_OPEN` 错误码、`Agent in control` 标记。造景：测试站点的 `/desk` 页，页面把结果报给站点服务端 |
| `user-answers-a-page-dialog-the-agent-waits-on-and-the-agent-learns-it` | agent 等着的 `confirm` 用户点 `Cancel`，页面收到「取消」，agent 下一个结果里记着「用户拒绝」；agent 两步之间才弹出的 `alert`（页面等站点放行后才弹）用户点 `OK`，页面继续，agent 下一个结果里记着「用户确认」 | #PR4 | 契约：用户的选择原样到达页面，不被当成 agent 的回答；agent 知道是用户答的、答了什么。现状：`handledDialogs` 的字段顺序。造景：站点服务端挂住 `/later` 请求，场景放行后页面才弹 `alert`，不靠定时器 |
| `taking-over-hands-a-waiting-dialog-to-the-user-and-closing-the-tab-ends-control` | agent 等着的 `confirm` 在用户点 `Take over` 后去掉 agent 标记、留给用户，agent 下一步被拒绝（`BROWSER_USER_TAKEOVER`），用户点 `OK` 页面才删除；下一回合 agent 等着 `alert` 时用户关掉这个标签，agent 下一步同样被拒绝 | #PR4 | 契约：接管后对话框归用户、agent 不能再动这个页面；关掉受控标签等于接管。现状：标签栏的 `Close tab` 按钮。造景：同一个 `/desk` 页 |
| `a-dialog-left-open-when-the-turn-ends-reaches-the-next-turns-once` | agent 最后一步之后才弹出的 `alert` 在回合结束时还挂着，标记去掉、留给用户；下一回合开头的提醒里说一次它还在等回答，再下一回合不再提；用户点 `OK` 后，下一回合开头提醒一次「用户已确认」，工具结果里不再重复 | #PR4 | 契约：agent 没看到的对话框变化恰好交付一次，不丢、不重复。现状：提醒以 `The built-in browser had page dialogs you have not seen` 开头。造景：同上的放行办法 |
| `leaving-an-edited-page-waits-and-stay-keeps-the-edits` | agent 在有未保存编辑的页面上导航，工具结果说导航没发生、有一个待回答的离开对话框；用户看得到它标着 agent、写着要去的地址；agent 选 Stay 后还在原页面、编辑还在，再导航一次选 Leave 才真的到了下一页 | #PR4 | 契约：离开前必须有人回答，Stay 不丢编辑，Leave 才离开并重做导航。现状：对话框里的 `Next page: 地址` 文案；标签状态 `loading: false` 且标题是目标页才算到了（刚接受时 url 已变、页面还没加载）。造景：测试站点的 `/editor` 和 `/next` |
| `the-user-leaves-an-edited-page-for-the-agent-and-going-back-finishes` | agent 在有编辑的页面上后退被拦，用户在浮层里替 agent 点 `Leave`，标签随后退回上一页，agent 的结果里记着「用户离开」 | #PR4 | 契约：用户的 Leave 让被拦的历史后退真的完成，agent 知道是用户答的。现状：离开对话框的 `Changes you made may not be saved` 文案和 `Leave` 按钮。造景：`/save` → `/editor` 两页的历史 |
| `a-form-the-agent-leaves-is-not-sent-again-until-the-agent-repeats-it` | agent 提交有编辑的 POST 表单被离开对话框拦下，用户看得到「选 Leave 后要重新提交」的说明；agent 选 Leave 后表单不会自己重发、内容还在，工具结果提示要重做；agent 再点一次提交，服务端恰好收到一次 | #PR4 | 契约：POST 表单不被产品自动重发，重做后只到一次，不会重复提交数据。现状：`Leaving the page is allowed now; repeat the action that navigates away.` 提示。造景：`/form` 表单，站点服务端计数 |

## 不在这里

- 原生 Choose files… 选择器及接管后用户亲自选择文件：新 E2E 不给原生对话框注入回答，留在主进程单元测试层。
- 浏览器的跨站导航、表单填充、地址栏、控制标记及工具卡各操作的展示：本组只保留接管与上传的数据安全边界，其他浏览器行为由相应的主进程和渲染端测试覆盖。
- 旧上传用例中重用已结束 dialogId 的 DIALOG_NOT_FOUND、对话框 answerer、origin 和 handledDialogs 的完整字段组合：这些协议变体留在浏览器自动化的主进程测试，本组通过真实模型调用观察等待、拒绝、允许与上传结果。
- 记录弹层（`Handled page dialogs`）的角标数字、每条记录的文案，回复下 Sources 里的弹窗分组：`apps/desktop/tests/renderer/browser-control-dialogs.test.ts`、`packages/app-components/test/browserSourcesDialogs.test.ts`。
- 对话框挂着时各种浏览器操作都被拒、重复读取只交付一次、控制结束时去掉标记：`apps/desktop/tests/main/browser/browser-automation.test.ts`、`browser-dialogs.test.ts`，`apps/desktop/tests/renderer/browser-page-dialog-agent.test.ts`。
- 删除仍挂着对话框的当前会话后对话框消失、记录清掉：`deleteSession()` 的契约是不删当前会话，先切走再删的话界面上没有证据；清理逻辑由 `browser-automation.test.ts` 的 `detaches pending dialogs and drops queued records when the session is deleted` 守着。
- 关掉标签后浮层里的对话框也不见了：新 E2E 只查 agent 被拒绝，对话框随页面一起消失由 `browser-dialogs.test.ts` 的 `forgets the notices and history of a closed tab` 守着。
- 下拉框改选时弹出的 alert 和「操作可能在回答后才生效」的提示、改选卡住后报 `ACTION_UNDETERMINED`：旧用例靠页面忙等 17 秒跨过产品超时，时间不确定；提示文字由 `browser-automation.test.ts` 守着，超时由 `browser-page.test.ts` 用假时钟守着。
- 弹出窗口里的导航被离开对话框拦下、Leave 后重做，以及用户拒绝后不重做：`browser-view.test.ts` 的 `replays a popup navigation after leaving is confirmed and asks to repeat unknown or form navigations` 等用例。

## 红了先看

- 接管之后仍有保存，或拒绝的文件出现在服务端：按数据安全回归处理，不改断言。
- tabId、dialogId、snapshotId 或 ref 提取失败：报错包含模型收到的工具原文，先核对 TOON 格式与浏览器工具结果。
- 站点只监听回环地址，断言读取服务器记录；不通过网页 DOM 或测试专用产品接口证明上传成功。
