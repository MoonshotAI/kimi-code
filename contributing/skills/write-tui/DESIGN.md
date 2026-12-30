# TUI 对话框规范

> 适用于 `TuiMainScreen`（普通模式）和 `TuiAltScreen`（默认的全屏模式）里的对话框、选择器和输入框。文中的相对路径从 `apps/kimi-code/src/tui` 算起。
>
> **不适用于 `TuiDomScreen`**，也就是 `/lab` 里的 New fullscreen renderer。它的规范正在制定。给它画元素时沿用同类元素现在的写法，不要按这份文件改，也不要把它的写法带回这里。两边共用的文字，例如同一个组件的提示行，按这份写。

列表型对话框以 `components/dialogs/model-selector.ts` 为准，提示行的用词以第 4 节的表为准。

## 1. 视觉状态

| 语义 | 写法 | 常量或 token |
|---|---|---|
| 选中项指针 | `❯ `（`primary`） | `constant/symbols.ts` 的 `SELECT_POINTER` |
| 选中项文字 | `primary` 加粗 | `currentTheme.boldFg('primary', …)` |
| 当前生效的项 | 行尾 ` ← current`（`success`） | `constant/symbols.ts` 的 `CURRENT_MARK` |
| 危险项 | `error`，选中时加粗 | `currentTheme.fg('error', …)` |
| 危险确认 `[y/N]` | `warning` 加粗 | `currentTheme.boldFg('warning', …)` |
| 开关：开 | 名称后 `  enabled`（`success`） | `currentTheme.fg('success', …)` |
| 开关：关 | 名称后 `  disabled`（`textDim`） | `currentTheme.fg('textDim', …)` |
| 列表边框 | 顶部和底部各一条 `─`（`primary`） | |
| 输入框边框 | 圆角 `╭ ╮ ╰ ╯`（`primary`） | |

- 不要自造指针（`>`、`▶`、`→`）和当前项标记（`● `、`(current)`）。
- 当前项是现在生效的值，选中项是光标所在的行。两者互相独立，可以落在同一行。

## 2. 颜色

- 渲染时从 `currentTheme` 取语义 token，切换主题后已显示的组件才会变色。token 见 `theme/colors.ts`。
- 提示行整行用 `textMuted`，不给按键单独上色。

## 3. 列表布局

```
─────────────────────────────────────────  ① 顶部边框
 Select a model  (type to search)          ② 标题，可搜索且还没输入时加后缀
 ↑↓ navigate · Enter select · Esc cancel    ③ 提示，紧贴标题
                                            ④ 空行
 Search: gpt                                ⑤ 搜索行，有搜索词时才出现
  ❯ GPT-5            openai                  ⑥ 列表项：指针、名称、次要列（textMuted）
    Kimi K2          Kimi Code ← current
                                            ⑦ 空行
 ▼ 3 more                                   ⑧ 没有搜索词时写 `▼ N more`，有时写 `x / y`
─────────────────────────────────────────  ⑨ 底部边框
```

- 每行最后经过 `truncateToWidth(line, width)`，中文和窄终端才不会超宽。
- 有搜索词时，提示行追加 `Backspace clear`。
- 有标签条时放在提示行下面，上下各空一行，用 `utils/tab-strip.ts`，提示写 `Tab switch`。

## 4. 提示行用词

每段是“按键 + 说明”，段间用 ` · ` 分隔。按键首字母大写，英文说明小写，方向符用 `↑↓` 和 `←→`。

| 动作 | 英文 | 中文 |
|---|---|---|
| 移动 | `↑↓ navigate` | `↑↓ 移动` |
| 翻页 | `←→ page` 或 `PgUp/PgDn page` | `←→ 翻页` |
| 选中 | `Enter select` | `Enter 确认` |
| 提交 | `Enter submit` | `Enter 提交` |
| 关闭 | `Esc cancel` | `Esc 取消` |
| 切换开关 | `Space toggle` | `Space 切换` |
| 切换标签 | `Tab switch` | `Tab 切换` |
| 删除 | `D delete` 或 `Ctrl+X delete` | `D 删除` 或 `Ctrl+X 删除` |
| 移除 | `D remove` | `D 移除` |
| 清空搜索 | `Backspace clear` | `Backspace 清空` |

- 只关闭对话框时说 `cancel`，不用 close、back、exit、dismiss。按键还会做别的事时写真正的结果，例如退出程序写 `Esc exit`。只读的查看器中文说“关闭”。
- 东西没了用 `delete`。只去掉记录、文件还在用 `remove`。

## 5. 按键

- 字符比较用 `printableChar()`，功能键用 `matchesKey(data, Key.*)`。部分终端把字母发成转义序列，直接比较 `data === 'd'` 不会成立。
- 可搜索的列表里，`Esc` 先清空搜索词，没有搜索词时才关闭。
- 删除用 `D`。列表可以搜索时改用 `Ctrl+X`，因为字母会进搜索框。
- `←→` 在有横向取值的组件里切换取值，在其他列表里翻页。同一个组件只能选一种。
- 每行可以独立开关的列表用 `Space` 切换，立即生效，不关闭对话框。`Enter` 留给别的动作，例如查看详情。

## 6. 多字段输入框

- `Tab`、`Shift+Tab`、`↑`、`↓` 切换字段。`Enter` 进入下一个字段，在最后一个字段提交。底部提示跟着变成 `Enter next` 或 `Enter submit`。
- `Esc`、`Ctrl+C`、`Ctrl+D` 都是取消。
- 必填字段为空时，光标回到第一个空字段，并说明缺什么。

## 7. 共享组件

- 可搜索的列表用 `utils/searchable-list.ts` 的 `SearchableList`，它管光标、搜索和翻页。
- 分页用 `utils/paging.ts` 的 `pageView`。
