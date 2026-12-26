import {
  matchesKey,
  Key,
  decodeKittyPrintable,
  type TuiMode,
  truncateToWidth,
  visibleWidth,
} from '@moonshot-ai/pi-tui';
import { Box, ScrollView, themeColor } from '@moonshot-ai/pi-tui/dom';
import {
  DEFAULT_FOLLOW_UP_BEHAVIOR,
  FOLLOW_UP_KEYMAP,
  type FollowUpBehavior,
  type FollowUpDelivery,
} from '#/tui/config';
import { t, type LocalizedText } from '#/tui/i18n';
import { currentTheme, type ColorToken } from '#/tui/theme';
import { padEndToWidth } from '#/tui/utils/text-width';

import {
  blankRow,
  ElementDialog,
  indented,
  listView,
  multiLine,
  ONE_ROW,
  RULED_FRAME_STYLE,
  singleLine,
  span,
} from './dialog-elements';
import { scrollingFrame } from './form-elements';
import { HintRow, KeyHints } from './key-hints';

export interface KeyboardShortcut {
  readonly keys: string;
  readonly description: string;
}

export interface HelpPanelCommand {
  readonly name: string;
  readonly aliases: readonly string[];
  readonly description: string;
}

const SUBMIT_DESCRIPTIONS: Readonly<Record<FollowUpDelivery, LocalizedText>> = {
  default: { en: 'Submit; queues while Kimi is working', zh: '提交；Kimi 工作时加入队列' },
  'steer-draft': {
    en: 'Submit; steers into the running turn',
    zh: '提交；Kimi 工作时立即插入当前回合',
  },
  queue: { en: 'Submit; queues while Kimi is working', zh: '提交；Kimi 工作时加入队列' },
};

export function keyboardShortcuts(
  followUpBehavior: FollowUpBehavior,
  ctrlEnterRecognized: boolean,
  tuiMode: TuiMode = 'regular',
): readonly KeyboardShortcut[] {
  const submit = FOLLOW_UP_KEYMAP[followUpBehavior];
  return [
    { keys: 'Shift-Tab', description: t({ en: 'Toggle plan mode', zh: '切换计划模式' }) },
    ...(tuiMode === 'fullscreen'
      ? [{ keys: 'Ctrl-F', description: t({ en: 'Search conversation', zh: '搜索对话内容' }) }]
      : []),
    {
      keys: 'Ctrl-G',
      description: t({
        en: 'Edit in external editor ($VISUAL / $EDITOR)',
        zh: '在外部编辑器中编辑（$VISUAL / $EDITOR）',
      }),
    },
    {
      keys: 'Ctrl-O',
      description: t({
        en: 'Toggle tool output / compaction summary expansion',
        zh: '展开或收起工具输出和压缩摘要',
      }),
    },
    {
      keys: 'Ctrl-S',
      description: t({
        en: 'Steer — inject a follow-up during streaming',
        zh: 'Kimi 工作时，把消息立即插入当前回合',
      }),
    },
    { keys: 'Shift-Enter / Ctrl-J', description: t({ en: 'Insert newline', zh: '换行' }) },
    {
      keys: 'Ctrl-C',
      description: t({ en: 'Interrupt stream / clear input', zh: '中断回复 / 清空输入' }),
    },
    { keys: 'Ctrl-D', description: t({ en: 'Exit (on empty input)', zh: '退出（输入框为空时）' }) },
    {
      keys: 'Esc',
      description: t({ en: 'Close dialogs / interrupt streaming', zh: '关闭对话框 / 中断回复' }),
    },
    { keys: '↑ / ↓', description: t({ en: 'Browse input history', zh: '浏览输入历史' }) },
    { keys: 'Enter', description: t(SUBMIT_DESCRIPTIONS[submit.enter]) },
    ...(ctrlEnterRecognized
      ? [{ keys: 'Ctrl-Enter', description: t(SUBMIT_DESCRIPTIONS[submit['mod-enter']]) }]
      : []),
    { keys: 'Ctrl-Q', description: t(SUBMIT_DESCRIPTIONS[submit['ctrl-q']]) },
  ];
}

export interface HelpPanelOptions {
  readonly commands: readonly HelpPanelCommand[];
  readonly shortcuts?: readonly KeyboardShortcut[];
  readonly onClose: () => void;
  readonly maxVisible?: number;
}

const GREETING: LocalizedText = {
  en: 'Sure, Kimi is ready to help! Just send a message to get started.',
  zh: 'Kimi 随时可以帮忙，发送一条消息即可开始。',
};
const CLOSE_HINT: LocalizedText = {
  en: 'Esc / Enter / q to cancel · ↑↓ scroll',
  zh: 'Esc / Enter / q 关闭 · ↑↓ 滚动',
};

interface HelpElements {
  readonly root: Box;
  readonly content: ScrollView;
  readonly scrollNote: HintRow;
}

export class HelpPanelComponent extends ElementDialog<HelpElements> {
  private readonly opts: HelpPanelOptions;
  private scrollTop = 0;
  private laidOut: { readonly contentRows: number; readonly viewRows: number } | undefined;

  constructor(opts: HelpPanelOptions) {
    super();
    this.opts = opts;
  }

  protected applyInput(data: string): void {
    const printable = decodeKittyPrintable(data) ?? data;
    if (
      matchesKey(data, Key.escape) ||
      matchesKey(data, Key.enter) ||
      printable === 'q' ||
      printable === 'Q'
    ) {
      this.opts.onClose();
      return;
    }
    if (matchesKey(data, Key.up)) {
      this.scrollTop = Math.max(0, this.scrollTop - 1);
      return;
    }
    if (matchesKey(data, Key.down)) {
      this.scrollTop += 1;
      return;
    }
    if (matchesKey(data, Key.pageUp)) {
      this.scrollTop = Math.max(0, this.scrollTop - 10);
      return;
    }
    if (matchesKey(data, Key.pageDown)) {
      this.scrollTop += 10;
    }
  }

  render(width: number): string[] {
    const accent = (text: string) => currentTheme.fg('primary', text);
    const dim = (text: string) => currentTheme.fg('textDim', text);
    const muted = (text: string) => currentTheme.fg('textMuted', text);
    const kbdColor = (text: string) => currentTheme.fg('warning', text);
    const slashColor = (text: string) => currentTheme.fg('primary', text);

    const shortcuts = this.shortcuts();
    const kbdWidth = Math.max(8, ...shortcuts.map((s) => visibleWidth(s.keys)));
    const sortedCmds = this.sortedCommands();
    const cmdLabels = sortedCmds.map(commandLabel);
    const cmdWidth = Math.max(12, ...cmdLabels.map((l) => visibleWidth(l)));
    const lines: string[] = [
      accent('─'.repeat(width)),
      currentTheme.boldFg('primary', t({ en: ' help ', zh: ' 帮助 ' })) +
        muted(`· ${t(CLOSE_HINT)}`),
      '',
      `  ${dim(t(GREETING))}`,
      '',
      `  ${currentTheme.bold(t({ en: 'Keyboard shortcuts', zh: '快捷键' }))}`,
      ...shortcuts.map(
        (s) => `    ${kbdColor(padEndToWidth(s.keys, kbdWidth))}  ${dim(s.description)}`,
      ),
      '',
      `  ${currentTheme.bold(t({ en: 'Slash commands', zh: '斜杠命令' }))}`,
      ...sortedCmds.map((cmd, i) => {
        const label = cmdLabels[i] ?? `/${cmd.name}`;
        return `    ${slashColor(padEndToWidth(label, cmdWidth))}  ${dim(cmd.description)}`;
      }),
      '',
      accent('─'.repeat(width)),
    ];

    const content = lines.slice(1, lines.length - 1);
    const maxVisible = this.maxVisible();
    if (content.length > maxVisible) {
      this.scrollTop = Math.max(0, Math.min(this.scrollTop, content.length - maxVisible));
      const slice = content.slice(this.scrollTop, this.scrollTop + maxVisible);
      const scrollInfo = muted(
        t({
          en: ` showing ${String(this.scrollTop + 1)}-${String(this.scrollTop + slice.length)} of ${String(content.length)}`,
          zh: ` 第 ${String(this.scrollTop + 1)}-${String(this.scrollTop + slice.length)} 行，共 ${String(content.length)} 行`,
        }),
      );
      return [lines[0] ?? '', ...slice, scrollInfo, lines.at(-1) ?? ''].map((line) =>
        truncateToWidth(line, width),
      );
    }
    this.scrollTop = 0;
    return lines.map((line) => truncateToWidth(line, width));
  }

  private shortcuts(): readonly KeyboardShortcut[] {
    return this.opts.shortcuts ?? keyboardShortcuts(DEFAULT_FOLLOW_UP_BEHAVIOR, false);
  }

  private sortedCommands(): HelpPanelCommand[] {
    return [...this.opts.commands].toSorted(compareSlashCommandsForDisplay);
  }

  private maxVisible(): number {
    return Math.max(5, this.opts.maxVisible ?? 24);
  }

  override consumeLayoutChange(): boolean {
    const { elements } = this;
    if (elements?.root.isConnected !== true) return false;
    const { scrollHeight: contentRows, clientHeight: viewRows } = elements.content;
    if (contentRows === this.laidOut?.contentRows && viewRows === this.laidOut.viewRows) return false;
    this.laidOut = { contentRows, viewRows };
    this.updateElements();
    return true;
  }

  private contentRows(): number {
    return this.laidOut?.contentRows ?? 8 + this.shortcuts().length + this.opts.commands.length;
  }

  private viewRows(): number {
    return Math.min(this.maxVisible(), this.laidOut?.viewRows ?? Infinity);
  }

  private scrolls(): boolean {
    return this.contentRows() > this.viewRows();
  }

  protected createElements(): HelpElements {
    const shortcuts = this.shortcuts();
    const commands = this.sortedCommands();
    const labels = commands.map(commandLabel);
    const kbdWidth = Math.max(8, ...shortcuts.map((s) => visibleWidth(s.keys)));
    const cmdWidth = Math.max(12, ...labels.map((l) => visibleWidth(l)));
    const title = new KeyHints('textMuted', { paddingLeft: 1, flexShrink: 0 }, t(CLOSE_HINT));
    const name = singleLine('', { color: themeColor('textMuted') });
    name.append(
      span(t({ en: 'help', zh: '帮助' }), { color: themeColor('primary'), bold: true }),
      ' · ',
    );
    title.element.insertBefore(name, title.element.children[0] ?? null);
    const content = listView();
    content.style.scrollbarWidth = 'none';
    content.append(
      title.element,
      blankRow(),
      indented(2, multiLine(t(GREETING), { color: themeColor('textDim') })),
      blankRow(),
      indented(2, singleLine(t({ en: 'Keyboard shortcuts', zh: '快捷键' }), { bold: true })),
      ...shortcuts.map((s) => entryRow(s.keys, kbdWidth, 'warning', s.description)),
      blankRow(),
      indented(2, singleLine(t({ en: 'Slash commands', zh: '斜杠命令' }), { bold: true })),
      ...commands.map((command, index) => entryRow(labels[index]!, cmdWidth, 'primary', command.description)),
      blankRow(),
    );
    const scrollNote = new HintRow({ ...ONE_ROW, color: themeColor('textMuted') }, { paddingLeft: 1 });
    const elements: HelpElements = { root: scrollingFrame(RULED_FRAME_STYLE), content, scrollNote };
    elements.root.addEventListener('wheel', (event) => {
      if (!this.scrolls()) return;
      event.preventDefault();
      if (event.deltaY === 0) return;
      this.scrollTop += event.deltaY;
      this.updateElements();
    });
    elements.root.append(content, elements.scrollNote.element);
    return elements;
  }

  protected syncElements(elements: HelpElements): void {
    const rows = this.contentRows();
    const viewRows = this.viewRows();
    const scrolls = this.scrolls();
    this.scrollTop = scrolls ? Math.max(0, Math.min(this.scrollTop, rows - viewRows)) : 0;
    elements.content.style.height = scrolls ? Math.min(rows, this.maxVisible()) : undefined;
    elements.content.scrollTop = this.scrollTop;
    elements.scrollNote.element.hidden = !scrolls;
    elements.scrollNote.text = scrolls
      ? t({
          en: `showing ${String(this.scrollTop + 1)}-${String(this.scrollTop + viewRows)} of ${String(rows)}`,
          zh: `第 ${String(this.scrollTop + 1)}-${String(this.scrollTop + viewRows)} 行，共 ${String(rows)} 行`,
        })
      : '';
  }
}

function commandLabel(command: HelpPanelCommand): string {
  const aliases = command.aliases.length > 0 ? ` (${command.aliases.map((a) => '/' + a).join(', ')})` : '';
  return `/${command.name}${aliases}`;
}

function entryRow(label: string, labelWidth: number, tone: ColorToken, description: string): Box {
  const row = new Box();
  Object.assign(row.style, { flexDirection: 'row', gap: 2, paddingLeft: 4 });
  row.append(
    singleLine(label, { color: themeColor(tone), width: labelWidth, flexShrink: 0 }),
    singleLine(description, { color: themeColor('textDim') }),
  );
  return row;
}

function compareSlashCommandsForDisplay(a: HelpPanelCommand, b: HelpPanelCommand): number {
  return (
    getSlashCommandDisplayGroup(a.name) - getSlashCommandDisplayGroup(b.name) ||
    a.name.localeCompare(b.name)
  );
}

function getSlashCommandDisplayGroup(name: string): number {
  return name.startsWith('skill:') ? 1 : 0;
}
