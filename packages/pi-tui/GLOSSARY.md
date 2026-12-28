# pi-tui 术语表

本表只记录 `pi-tui` 特有、与标准浏览器不同或仓库内曾混用多种叫法的概念。标准 DOM 与 CSS 概念直接以 WHATWG、W3C 规范为准。

## 屏幕渲染器

**主屏 `TuiMainScreen`**:
不切换终端备用屏幕缓冲区，在普通输出流中按行增量重画的线上渲染器。
_不用_：regular 模式、inline 模式、普通屏

**旧全屏 `TuiAltScreen`**:
切换终端备用屏幕缓冲区，拼接 **旧组件** 返回的 ANSI 字符串行的线上全屏渲染器。
_不用_：默认界面、alt-screen、旧引擎

**DOM 全屏 `TuiDomScreen`**:
切换终端备用屏幕缓冲区，将 `TuiDocument` 节点树排版并绘制到单元格缓冲区的实验性全屏渲染器。
_不用_：新界面、新全屏、DOM host

## 节点与桥接

**旧组件 `Component`**:
实现 `render(width): string[]` 输出 ANSI 文本行的旧版组件。在 **DOM 全屏** 中需经 `AnsiComponentElement` 包装。
_不用_：legacy element、ANSI 节点

## 焦点与输入特例

**`focusable`**:
元素能否通过点击或调用 `focus()` 获得键盘焦点，用来替代浏览器的 `tabindex="-1"` 与 `tabindex="0"`。
_不用_：`tabIndex`

**`tabbable`**:
`focusable` 元素是否参与 `Tab` 与 `Shift+Tab` 的焦点移动。`focusable` 为 `true` 且 `tabbable` 为 `false` 时，可点击获焦但 `Tab` 跳过。
_不用_：`tabStop`、`tabIndex`

**`ghostText`**:
`Input` 与 `TextArea` 在光标后绘制的单行灰字建议，不属于 `value`。区别于仅在 `value` 为空时显示的 `placeholder`。
_不用_：预测占位符、虚影文本

**文本标记 `TextAreaMark`**:
附加在 `TextArea.value` 某段字符区间上的局部样式或原子折叠数据，例如折叠粘贴块与图片占位符。复制或读取展开值时可替换为 `expandedText`，浏览器 `<textarea>` 无此概念。
_不用_：富文本节点、内联附件节点
