import {
  matchesKey,
  Key,
  decodeKittyPrintable,
  type Focusable,
  type TuiMode,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  truncateToWidth,
} from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, ScrollView, TextBlock, themeColor, type DomComponent } from '@moonshot-ai/pi-tui/dom';
import {
  DEFAULT_FOLLOW_UP_BEHAVIOR,
  FOLLOW_UP_KEYMAP,
  type FollowUpBehavior,
  type FollowUpDelivery,
} from '#/tui/config';
import { currentTheme, type ColorToken } from '#/tui/theme';

import { blankRow, indented, ruledFrame, showText, singleLine, span } from './dialog-elements';

export interface KeyboardShortcut {
  readonly keys: string;
  readonly description: string;
}

export interface HelpPanelCommand {
  readonly name: string;
  readonly aliases: readonly string[];
  readonly description: string;
}

const SUBMIT_DESCRIPTIONS: Readonly<Record<FollowUpDelivery, string>> = {
  default: 'Submit; queues while Kimi is working',
  'steer-draft': 'Submit; steers into the running turn',
  queue: 'Submit; queues while Kimi is working',
};

export function keyboardShortcuts(
  followUpBehavior: FollowUpBehavior,
  ctrlEnterRecognized: boolean,
  tuiMode: TuiMode = 'regular',
): readonly KeyboardShortcut[] {
  const submit = FOLLOW_UP_KEYMAP[followUpBehavior];
  return [
    { keys: 'Shift-Tab', description: 'Toggle plan mode' },
    ...(tuiMode === 'fullscreen' ? [{ keys: 'Ctrl-F', description: 'Search conversation' }] : []),
    { keys: 'Ctrl-G', description: 'Edit in external editor ($VISUAL / $EDITOR)' },
    { keys: 'Ctrl-O', description: 'Toggle tool output / compaction summary expansion' },
    { keys: 'Ctrl-S', description: 'Steer — inject a follow-up during streaming' },
    { keys: 'Shift-Enter / Ctrl-J', description: 'Insert newline' },
    { keys: 'Ctrl-C', description: 'Interrupt stream / clear input' },
    { keys: 'Ctrl-D', description: 'Exit (on empty input)' },
    { keys: 'Esc', description: 'Close dialogs / interrupt streaming' },
    { keys: '↑ / ↓', description: 'Browse input history' },
    { keys: 'Enter', description: SUBMIT_DESCRIPTIONS[submit.enter] },
    ...(ctrlEnterRecognized ? [{ keys: 'Ctrl-Enter', description: SUBMIT_DESCRIPTIONS[submit['mod-enter']] }] : []),
    { keys: 'Ctrl-Q', description: SUBMIT_DESCRIPTIONS[submit['ctrl-q']] },
  ];
}

export const DEFAULT_KEYBOARD_SHORTCUTS = keyboardShortcuts(DEFAULT_FOLLOW_UP_BEHAVIOR, false);

export interface HelpPanelOptions {
  readonly commands: readonly HelpPanelCommand[];
  readonly shortcuts?: readonly KeyboardShortcut[];
  readonly onClose: () => void;
  readonly maxVisible?: number;
}

const GREETING = 'Sure, Kimi is ready to help! Just send a message to get started.';
const CLOSE_HINT = '· Esc / Enter / q to cancel · ↑↓ scroll';

interface HelpElements {
  readonly root: Box;
  readonly content: ScrollView;
  readonly scrollRow: Box;
  readonly scrollNote: TextBlock;
}

export class HelpPanelComponent implements DomComponent, Focusable {
  focused = false;
  private readonly opts: HelpPanelOptions;
  private scrollTop = 0;
  private elements: HelpElements | undefined;

  constructor(opts: HelpPanelOptions) {
    this.opts = opts;
  }

  invalidate(): void {}

  handleInput(data: string): void {
    this.applyInput(data);
    this.updateElements();
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (this.elements?.root.isConnected !== true || event.type !== 'wheel' || !this.scrolls()) return undefined;
    const before = this.scrollTop;
    this.scrollTop += event.wheelDelta ?? 0;
    this.updateElements();
    return { handled: true, render: this.scrollTop !== before };
  }

  private applyInput(data: string): void {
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
    const kbdWidth = Math.max(8, ...shortcuts.map((s) => s.keys.length));
    const sortedCmds = this.sortedCommands();
    const cmdLabels = sortedCmds.map(commandLabel);
    const cmdWidth = Math.max(12, ...cmdLabels.map((l) => l.length));
    const lines: string[] = [
      accent('─'.repeat(width)),
      currentTheme.boldFg('primary', ' help ') + muted(CLOSE_HINT),
      '',
      `  ${dim(GREETING)}`,
      '',
      `  ${currentTheme.bold('Keyboard shortcuts')}`,
      ...shortcuts.map((s) => `    ${kbdColor(s.keys.padEnd(kbdWidth))}  ${dim(s.description)}`),
      '',
      `  ${currentTheme.bold('Slash commands')}`,
      ...sortedCmds.map((cmd, i) => {
        const label = cmdLabels[i] ?? `/${cmd.name}`;
        return `    ${slashColor(label.padEnd(cmdWidth))}  ${dim(cmd.description)}`;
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
        ` showing ${String(this.scrollTop + 1)}-${String(this.scrollTop + slice.length)} of ${String(content.length)}`,
      );
      return [lines[0] ?? '', ...slice, scrollInfo, lines.at(-1) ?? ''].map((line) =>
        truncateToWidth(line, width),
      );
    }
    this.scrollTop = 0;
    return lines.map((line) => truncateToWidth(line, width));
  }

  [DOM_ELEMENT](): Box {
    this.elements ??= this.createElements();
    return this.elements.root;
  }

  private shortcuts(): readonly KeyboardShortcut[] {
    return this.opts.shortcuts ?? DEFAULT_KEYBOARD_SHORTCUTS;
  }

  private sortedCommands(): HelpPanelCommand[] {
    return [...this.opts.commands].toSorted(compareSlashCommandsForDisplay);
  }

  private maxVisible(): number {
    return Math.max(5, this.opts.maxVisible ?? 24);
  }

  private contentRows(): number {
    return 8 + this.shortcuts().length + this.opts.commands.length;
  }

  private scrolls(): boolean {
    return this.contentRows() > this.maxVisible();
  }

  private createElements(): HelpElements {
    const shortcuts = this.shortcuts();
    const commands = this.sortedCommands();
    const labels = commands.map(commandLabel);
    const kbdWidth = Math.max(8, ...shortcuts.map((s) => s.keys.length));
    const cmdWidth = Math.max(12, ...labels.map((l) => l.length));
    const title = singleLine('');
    title.append(span('help', { color: themeColor('primary'), bold: true }), ' ', span(CLOSE_HINT, { color: themeColor('textMuted') }));
    const content = new ScrollView();
    content.style.scrollbarWidth = 'none';
    content.append(
      indented(1, title),
      blankRow(),
      indented(2, singleLine(GREETING, { color: themeColor('textDim') })),
      blankRow(),
      indented(2, singleLine('Keyboard shortcuts', { bold: true })),
      ...shortcuts.map((s) => entryRow(s.keys, kbdWidth, 'warning', s.description)),
      blankRow(),
      indented(2, singleLine('Slash commands', { bold: true })),
      ...commands.map((command, index) => entryRow(labels[index]!, cmdWidth, 'primary', command.description)),
      blankRow(),
    );
    const scrollNote = singleLine('', { color: themeColor('textMuted') });
    const elements: HelpElements = { root: ruledFrame(), content, scrollRow: indented(1, scrollNote), scrollNote };
    elements.root.append(content, elements.scrollRow);
    this.elements = elements;
    this.updateElements();
    return elements;
  }

  private updateElements(): void {
    const elements = this.elements;
    if (elements === undefined) return;
    const rows = this.contentRows();
    const maxVisible = this.maxVisible();
    const scrolls = this.scrolls();
    this.scrollTop = scrolls ? Math.max(0, Math.min(this.scrollTop, rows - maxVisible)) : 0;
    elements.content.style.height = scrolls ? maxVisible : undefined;
    elements.content.scrollTop = this.scrollTop;
    elements.scrollRow.hidden = !scrolls;
    showText(
      elements.scrollNote,
      scrolls ? `showing ${String(this.scrollTop + 1)}-${String(this.scrollTop + maxVisible)} of ${String(rows)}` : '',
    );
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
