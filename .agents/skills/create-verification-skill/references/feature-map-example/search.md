# 搜索笔记

用户可以按标题或正文搜索笔记，查看匹配的笔记，并能区分“没有匹配结果”和“搜索不可用”。

## Sub-features

- `search-open` 从浏览器中每个受支持的入口打开搜索。
- `search-match` 返回标题和正文的匹配结果，不修改笔记数据。
- `search-open-result` 在笔记编辑器中打开一条结果。
- `search-empty` 在没有匹配结果时，显示完整的空状态。
- `search-clear` 清除搜索词，恢复最近笔记的列表。
- `search-cli` 在终端中返回同样的匹配笔记。

## How to get to it (user POV)

- 点击浏览器工具栏中的 `Search` 按钮。
- 在浏览器中，焦点不在可编辑的区域时按 `/`。
- 在终端中运行 `notes search <query>`。

## Driving it with control-notes

Preconditions:

- Notes 在 `http://127.0.0.1:4173` 正常运行。
- 临时数据目录中有 `Quarterly plan`，正文是 `Draft budget`。
- `control-notes doctor` 报告的 URL 和数据目录符合预期。

- **工具栏入口。** 点击 `Search` 按钮。运行 `control-notes browser click --role button --name "Search"`。出现名为 `Search notes` 的对话框，焦点在搜索框中。
- **键盘入口。** 关闭对话框，让焦点回到页面，按 `/`。运行 `control-notes browser press --key "/"`。出现同一个对话框，页面中没有输入斜杠。
- **标题匹配。** 输入 `quarterly`。运行 `control-notes browser fill --role searchbox --name "Search notes" --value "quarterly"`。`Search results` 列表包含 `Quarterly plan`，不包含 `Grocery list`。
- **正文匹配。** 把搜索词换成 `budget`。运行 `control-notes browser fill --role searchbox --name "Search notes" --value "budget"`。结果中仍然有 `Quarterly plan`，并显示正文中匹配的片段。
- **打开结果。** 点击 `Quarterly plan`。运行 `control-notes browser click --role link --name "Quarterly plan"`。对话框关闭，编辑器标题显示 `Quarterly plan`。
- **空状态。** 重新打开搜索，输入 `volcano`。运行 `control-notes browser fill --role searchbox --name "Search notes" --value "volcano"`。搜索完成后，出现名为 `No matching notes` 的状态提示。
- **清除搜索词。** 点击 `Clear search`。运行 `control-notes browser click --role button --name "Clear search"`。搜索框变空，`Recent notes` 区域代替了结果列表。
- **CLI 有匹配。** 在终端中搜索。运行 `control-notes cli -- notes search "quarterly" --format json`。退出码为 `0`，stdout 包含一个标题为 `Quarterly plan` 的对象。
- **CLI 没有匹配。** 搜索一个不存在的词。运行 `control-notes cli -- notes search "volcano" --format json`。退出码为 `0`，stdout 是 `[]`。
- **证明。** 收集有结果时的状态。运行 `control-notes browser snapshot --aria --path artifacts/search/results.aria.txt` 和 `control-notes browser screenshot --path artifacts/search/results.png`。两份产物都能看出是 Notes、搜索词是什么，以及 `Quarterly plan`。

## Gotchas

- 焦点在编辑器或搜索框中时按 `/`，会输入这个字符，不会打开搜索。
- 输入之后要等一小段时间，结果才会更新。等待结果列表或空状态出现，不要等待固定的时间。
- 默认不包括已归档的笔记，除非用户打开 `Include archived`。
- CLI 默认输出给人看的格式。需要稳定的断言时，使用 `--format json`。
- 打开一条结果会改变浏览器的状态。证明另一个搜索词之前，先重新打开搜索。
