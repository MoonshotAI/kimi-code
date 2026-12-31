---
name: write-tui
description: Use when writing or modifying the kimi-code terminal UI in apps/kimi-code/src/tui — components, dialogs/selectors, slash commands, themes, streaming render, or the KimiTUI controllers. Covers component rules, bilingual interface text, and the dialog specification for the main and alternate screens (DESIGN.md).
---

# Write TUI (apps/kimi-code)

For dialogs, selectors and input boxes on `TuiMainScreen` and `TuiAltScreen`, follow the [dialog specification](./DESIGN.md). It does not cover `TuiDomScreen` (New fullscreen renderer in `/lab`), whose specification is being written: match how similar elements there look now.

## Component rules

- Get skill commands from `buildSkillSlashCommands`. Do not hard-code a single skill.
- Show a tool's result through `components/messages/tool-renderers/registry.ts`. Do not add branches to `ToolCallComponent`.
- Save settings through `saveTuiConfig`. A component never writes the config file itself.

## Interface text

The TUI shows English by default and Chinese when the user picks it in `/settings`. Write both languages where the text is used:

```ts
import { t } from '#/tui/i18n';

host.showStatus(t({ en: 'Theme unchanged.', zh: '主题没有变化。' }));
```

- Lint reports an English phrase that goes to the screen without Chinese. If it is a name that stays in English, disable the rule on that line.
- At module scope the user's language is not loaded yet. Keep the text there as `LocalizedText` data and call `t()` where it is drawn. Lint reports `t()` calls at module scope.
- Never branch on displayed text. Branch on the state or enum behind it.
- A Chinese character takes two columns, and a Chinese sentence has no spaces. Measure with `visibleWidth`, pad with `padEndToWidth`, wrap with `wrapWords`.
- A component that stays on screen reads its text, and its styles from `currentTheme`, while drawing or in `invalidate()`, so a language or theme change reaches it.
- Text sent to the model, saved to a session or written to a file stays English. Text from the engine, plugins, skills and models is shown as received.
- The TUI has its own wording, but a product concept has the same Chinese name as in the desktop app, for example 计划模式, 技能, 子智能体 and 工作树. Look up others in `apps/desktop/src/renderer/i18n/locales/zh`. Three names are settled for the TUI: 工作区 is a folder-level workspace (项目 in the desktop app), 工作空间 is the workspace of an account and is never shortened to 空间 except in 企业空间 and 个人空间, and 智能体 is an agent.
- Translate other words by what reads naturally in the sentence. A turn is 当前回合, 本轮 or 3 轮, and "a turn is running" is 正在生成回复.
- Key hints on `TuiMainScreen` and `TuiAltScreen` follow [DESIGN.md](./DESIGN.md) section 4.
