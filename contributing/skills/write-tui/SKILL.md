---
name: write-tui
description: Use when writing or modifying the kimi-code terminal UI in apps/kimi-code/src/tui — components, dialogs/selectors, slash commands, themes, streaming render, or the KimiTUI controllers. Covers the architecture, where new features go, test placement, the theme system mechanics, and the dialog interaction/visual spec (DESIGN.md).
---

# Write TUI (apps/kimi-code)

Use the [dialog and selector specification](./DESIGN.md) for product interaction decisions.

## Where new features go

The feature type decides the landing spot:

- **CLI arguments** → `src/cli/commands.ts` / `src/cli/options.ts`, passed into the TUI via `src/cli/run-shell.ts`. The CLI never operates on the session directly.
- **CLI subcommands** → `src/cli/sub/`, non-interactive only; reach core via `@moonshot-ai/kimi-code-sdk`.
- **Slash commands** → declare/parse/type under `src/tui/commands/`; add the execution entry in `KimiTUI`'s slash-command handler section; sink complex logic into `utils` or a focused component.
- **Skill-derived commands** → hook into `buildSkillSlashCommands` / the skill command map; do not hard-code a single skill.
- **Transcript message types** → define the shape in `src/tui/types.ts`, add/extend a `components/messages/` component, register the renderer in the transcript builder.
- **Tool-result display** → extend `components/messages/tool-renderers/registry.ts` and the renderer; do not stack branches inside `ToolCallComponent`.
- **Popup / selector** → `components/dialogs/`, mounted via `mountEditorReplacement`; follow [DESIGN.md](./DESIGN.md). If triggered by an SDK callback, check whether `reverse-rpc/` needs an adapter/controller/handler.
- **SDK event handling** → add the dispatch in `session-event-handler.ts`'s `handleEvent`, then the matching `handleXxx`.
- **Streaming render** → `controllers/streaming-ui.ts`.
- **Session start / resume behavior** → the session-management section of `KimiTUI`; replay behavior → `controllers/session-replay.ts`, reusing live render paths.
- **Status bar / activity / queue** → `chrome/footer`, `panes/activity`, `panes/queue`, and the matching `updateXxx`.
- **Configuration option** → read/write + schema in `src/tui/config.ts`, then the settings UI; persist through `saveTuiConfig` (a component never writes the config file itself).
- **Constants** → shared CLI/TUI non-copy constants in `src/constant/`; TUI-only non-copy constants in `src/tui/constant/`. Component-local copy, option labels, help text, dialog titles/footers stay next to their component — do not centralize copy into a global module.
- **General capability** → no TUI-state dependency → `src/utils/`; depends on TUI state or a component → `src/tui/utils/`.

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
- A component that stays on screen reads its text while drawing or in `invalidate()`, so a language change reaches it.
- Text sent to the model, saved to a session or written to a file stays English. Text from the engine, plugins, skills and models is shown as received.
- The TUI has its own wording, but a product concept has the same Chinese name as in the desktop app, for example 计划模式, 技能, 子智能体 and 工作树. Look up others in `apps/desktop/src/renderer/i18n/locales/zh`. Three names are settled for the TUI: 工作区 is a folder-level workspace (项目 in the desktop app), 工作空间 is the workspace of an account and is never shortened to 空间, and 智能体 is an agent.
- Translate other words by what reads naturally in the sentence. A turn is 当前回合, 本轮 or 3 轮, and "a turn is running" is 正在生成回复.
- Key hints follow [DESIGN.md](./DESIGN.md) section 4.
