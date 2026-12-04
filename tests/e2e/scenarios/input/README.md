# 输入

用户在输入框里用 `@` 提到的文件，模型拿到的路径能打开的正是这个文件。用户从菜单里只选了文件名，目录部分是产品补上的，所以文件放在子目录里，旁边再放一个同目录的文件。

三类断言（契约、现状、造景）的含义见 [`tests/e2e/README.md`](../../README.md)。

## 用例

| 场景 | 保障什么 | 来源 | 改动须知 |
|---|---|---|---|
| `mentioned-file-is-the-one-the-model-opens` | 用户输入 `@beta.ts` 并从菜单里选中 `src/beta.ts`，模型收到的消息里有 `src/beta.ts`、没有旁边的 `alpha.ts`；模型按收到的路径读文件，读到的是 `beta.ts` 的内容 | #6012 | 契约：用户消息里带着能打开这个文件的路径。造景：模型从用户消息里取出以 `src/beta.ts` 结尾的路径去读，各面写法不同（TUI 是 `@src/beta.ts`，Desktop 和 Web 是 `[beta.ts](src/beta.ts)`，ACP 是绝对路径） |

## 不在这里

- TUI 补全菜单的排序、同名文件显示完整路径、带空格的路径加引号、没有 `fd` 时的文件系统回退：`apps/kimi-code/test/tui/components/editor/file-mention-provider.test.ts`。
- Desktop 和 Web 的提及标签怎么写进消息：`packages/app-composer/test/model/mention-matrix.test.ts`。
- ACP 的 `resource_link` 和内嵌资源怎么变成模型看到的文字：`packages/acp-server/test/convert.test.ts`。

## 红了先看

- 只有 TUI 在 `sendMention()` 里等不到菜单：TUI 的补全菜单只在逐键输入时弹出，先看驱动是不是还在一个键一个键地输入、每个键等回显。
- 模型读文件失败：先看请求里的用户消息，路径是不是和前面的文字粘在了一起，或者只剩文件名没有目录。
