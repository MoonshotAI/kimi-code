# 创建笔记

用户可以在浏览器或 CLI 中保存一条带标题的笔记，取消没写完的草稿，并在另一个用户界面中确认笔记已经保存。

## Sub-features

- `create-open` 从浏览器的每个入口打开空白编辑器。
- `create-save` 保存标题和正文。
- `create-cancel` 放弃浏览器中没写完的草稿。
- `create-cli` 在终端中创建同样格式的笔记。

## How to get to it (user POV)

- 点击浏览器工具栏中的 `New note` 按钮。
- 在浏览器中，焦点不在可编辑的区域时按 `n`。
- 在终端中运行 `notes create --title <title> --body <body>`。

## Driving it with control-notes

Preconditions:

- Notes 在 `http://127.0.0.1:4173` 正常运行。
- 没有标题为 `Release checklist` 的笔记。
- `control-notes doctor` 报告的 URL 和临时数据目录符合预期。

- **打开编辑器。** 点击 `New note`。运行 `control-notes browser click --role button --name "New note"`。出现名为 `Note editor` 的表单，焦点在 `Title` 文本框中。
- **输入内容。** 输入标题和正文。运行 `control-notes browser fill --role textbox --name "Title" --value "Release checklist"` 和 `control-notes browser fill --role textbox --name "Body" --value "Tag and publish"`。`Save note` 按钮变为可用。
- **保存笔记。** 点击 `Save note`。运行 `control-notes browser click --role button --name "Save note"`。出现名为 `Note saved` 的状态提示，标题显示 `Release checklist`。
- **确认已保存。** 回到笔记列表，重新打开这条笔记。运行 `control-notes browser click --role link --name "All notes"` 和 `control-notes browser click --role link --name "Release checklist"`。编辑器显示保存的标题和正文。
- **取消草稿。** 打开一条新笔记，输入 `Discard me`，点击 `Cancel`。运行 `control-notes browser click --role button --name "New note"`、`control-notes browser fill --role textbox --name "Title" --value "Discard me"` 和 `control-notes browser click --role button --name "Cancel"`。回到笔记列表，列表中没有 `Discard me` 链接。
- **CLI 入口。** 创建第二条笔记。运行 `control-notes cli -- notes create --title "CLI note" --body "Created from terminal" --format json`。退出码为 `0`，stdout 包含新笔记的 ID 和标题。
- **证明。** 从 `All notes` 重新打开两条保存的笔记。运行 `control-notes browser snapshot --aria --path artifacts/create-note/list.aria.txt` 和 `control-notes browser screenshot --path artifacts/create-note/list.png`。产物中显示 `Release checklist` 和 `CLI note`。

## Gotchas

- 焦点在文本框中时按 `n`，会输入这个字符，不会打开新的编辑器。
- 保存时会去掉标题首尾的空格。断言时使用显示出来的标题，不要用草稿的输入值。
- 看到保存提示，还不能证明笔记已经保存。要从列表中重新打开笔记。
- 清理测试数据时删除 `Release checklist` 和 `CLI note`，但保留它们的证明产物。
