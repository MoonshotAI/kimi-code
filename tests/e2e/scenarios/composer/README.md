# 在输入框里改草稿

用户在终端的输入框里打字、移动光标、选中、删除、粘贴，改的就是他看到的那一处，发出去的就是改完的那段话。查三样：输入框里显示的文字，终端自己的光标停在哪两段文字之间，模型最后收到的原文。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `mouse-selection-is-what-typing-and-deleting-change` | 用鼠标在输入框里拖选几个字，打字换掉的、退格删掉的就是选中的那几个字，光标停在改完的地方，模型收到改完的那句话 | 随 #6728 加入，新全屏渲染器的输入控件 | 契约：改动只落在选中的文字上。现状：只有新全屏渲染器能用鼠标改输入框里的文字。旧全屏的拖选只用来复制，常规模式的鼠标归终端，这几个工程在 [`playwright.config.ts`](../../playwright.config.ts) 的 `NEW_RENDERER_ONLY` 里排除。造景：具体句子随意，两次选中的文字在输入框里只出现一次 |
| `folded-paste-reaches-the-model-in-full` | 粘贴很多行后输入框里只留一个占位，按一次方向键整个跨过，按一次退格键整个删掉，前后还能接着打字；模型收到占位背后的完整原文，删掉的那次粘贴不在里面 | 随 #6728 加入，新全屏渲染器的输入控件 | 契约：占位是一个整体，发出的是完整原文。现状：占位写作 `[paste #1 +12 lines]`；紧挨着占位再粘贴会把它展开，所以误贴的那段贴在句尾。造景：行数只要多到会折叠 |
| `long-draft-keeps-the-cursor-in-view` | 草稿比输入框高时，边写边滚，用上下键走到头尾也跟着滚，终端的光标一直在输入框看得见的那一行，在两头都能接着打字；模型收到每一行，包括滚出去的 | 随 #6728 加入，新全屏渲染器的输入控件 | 契约：每按一次键，光标都在输入框里；滚出去的行不丢。终端的输入法候选框跟着这个光标走。造景：行数只要多过输入框的高度，每行一样长，上下移动时光标都在行尾 |

默认全屏把终端的光标藏起来，自己画一个。Windows 控制台不报告藏起来的光标在哪，所以驱动在 Windows 上改读输入框自己画的那个光标格；在其他平台读终端的光标，并核对它和画出来的那一格是同一格。鼠标拖选那条在 Windows 上排除：选区旁边画出来的光标和选中的格子长得一样，驱动分不出来（驱动缺口，不是产品缺口）。

## 不在这里

- 选中和删除的其他走法，包括双击选词、跨行拖选、向左拖、Shift 选择、剪切和撤销：`packages/pi-tui/test/dom-text-control.test.ts` 和 `apps/kimi-code/test/tui/components/editor/composer.test.ts`。
- 选中后自动复制：用例关掉了 `copy_on_select`，免得本机跑测试时覆盖用户的剪贴板，见 `composer.test.ts`。
- 用滚轮滚动长草稿、点击定位光标：`apps/kimi-code/test/tui/components/editor/composer.test.ts`。
- 占位的撤销、重做、展开、调回历史，旧输入框的占位：`composer.test.ts` 和同目录的 `custom-editor.test.ts`。
- 粘贴的图片：`files/`。
- 多行提示原样到达模型，在四个面上都查：`conversation/multi-line-prompt-reaches-the-model-as-typed`。
- Desktop 和 Web 的输入框：文字编辑归浏览器，折叠粘贴的编辑见 `conversation/edited-paste-replaces-the-original-text`。

## 红了先看

- `the cursor is outside the rows the input box shows`：终端的光标没有跟着草稿滚动，先看输入控件滚动到光标的那段逻辑。
- `selectInComposer()` 说高亮的文字不对：拖选本身就错了，和后面的替换、删除无关。
- 退出时等不到 `the input box to drop its selection`：左键没有取消选中。驱动停在这里，不按 Ctrl+C，否则会把选中的文字复制到用户的剪贴板。
