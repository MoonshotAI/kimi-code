# 输入

用户放进提示里的东西，模型收到的就是用户选的那一个：用 `@` 提到的文件，模型拿到的路径能打开它；附上的文件，模型能读到它的内容；附上或粘贴的图片，作为图片发给模型，重启后随历史再发一次。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `mentioned-file-is-the-one-the-model-opens` | 用户输入 `@beta.ts` 并从菜单里选中 `src/beta.ts`，模型收到的消息里有 `src/beta.ts`、没有旁边的 `alpha.ts`；模型按收到的路径读文件，读到的是 `beta.ts` 的内容 | #6012 | 契约：用户消息里带着能打开这个文件的路径。造景：模型从用户消息里取出以 `src/beta.ts` 结尾的路径去读，各面写法不同（TUI 是 `@src/beta.ts`，Desktop 和 Web 是 `[beta.ts](src/beta.ts)`，ACP 是绝对路径） |
| `attached-file-is-the-one-the-model-opens` | 附上的文本文件，模型按消息里给的位置读到的就是它的内容；重启后对话里还有这条消息，之后的请求里还带着同一个位置 | #6012 | 契约：附件的位置随消息进了请求，重启不丢。造景：模型从 `Attached file … — open it with the Read tool`（Desktop、Web）或 `<resource uri="file://…">`（ACP）里取位置去读。TUI 没有文件选择框，不跑 |
| `attached-image-reaches-the-model` | 模型声明能看图时，附上的图片作为图片部分进了请求；重启后再发一条，历史里的这张图还在 | #6012 | 契约：请求里的图片部分。造景：假模型声明 `image_in`。TUI 不跑（见下一条） |
| `pasted-image-reaches-the-model` | 同上，换成 TUI 里用 Ctrl+V 从剪贴板粘贴图片 | #6012 | 契约同上。造景：剪贴板是驱动放在 `PATH` 里的替身命令；Windows 上 TUI 只读原生剪贴板，不跑 |

## 不在这里

- TUI 补全菜单的排序、同名文件显示完整路径、带空格的路径加引号、没有 `fd` 时的文件系统回退：`apps/kimi-code/test/tui/components/editor/file-mention-provider.test.ts`。
- Desktop 和 Web 的提及标签怎么写进消息：`packages/app-composer/test/model/mention-matrix.test.ts`。
- ACP 的 `resource_link` 和内嵌资源怎么变成模型看到的文字：`packages/acp-server/test/convert.test.ts`。
- 粘贴一大段文字后折叠成占位、发送时展开：没有场景。Desktop 和 Web 的折叠只在浏览器的粘贴事件里发生，驱动只按键和点击，造不出这个事件；两边的折叠和展开由 `packages/app-composer/test/runtime/pasted-text-paste.test.ts` 和 `apps/kimi-code/test/tui/components/editor/custom-editor.test.ts` 覆盖。
- 模型没声明能看图时图片怎么处理：没有场景。现状是 TUI、Desktop、Web 的图片被引擎换成「不支持图片」的文字，ACP 的图片照样发给模型，两边不一致，等产品给出结论再定契约。

## 红了先看

- 只有 TUI 在 `sendMention()` 里等不到菜单：TUI 的补全菜单只在逐键输入时弹出，先看驱动是不是还在一个键一个键地输入、每个键等回显。
- 模型读文件失败：先看请求里的用户消息，路径是不是和前面的文字粘在了一起，或者只剩文件名没有目录。
- 图片场景里请求的图片数是 0：先看用户消息里是不是 `[image omitted: …]`，再看场景有没有给假模型声明 `image_in`。
- 只有 TUI 粘贴图片失败、输入框里没出现 `[image #…]`：先看产品读剪贴板的命令有没有变（`apps/kimi-code/src/utils/clipboard/clipboard-image.ts`），驱动的替身只接管 Linux 的 `wl-paste` 和 macOS 的 `osascript`。
