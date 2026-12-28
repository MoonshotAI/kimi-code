import {
  matchesKey,
  Key,
  decodeKittyPrintable,
  type TuiMode,
  truncateToWidth,
  visibleWidth,
} from '@moonshot-ai/pi-tui';
import {
  Box,
  eventMap,
  ScrollView,
  Span,
  TextBlock,
  themeColor,
  TuiCustomEvent,
  type ElementEventMap,
} from '@moonshot-ai/pi-tui/dom';
import {
  DEFAULT_FOLLOW_UP_BEHAVIOR,
  FOLLOW_UP_KEYMAP,
  type FollowUpBehavior,
  type FollowUpDelivery,
} from '#/tui/config';
import { t, type LocalizedText } from '#/tui/i18n';
import { currentTheme, type ColorToken } from '#/tui/theme';
import { padEndToWidth } from '#/tui/utils/text-width';

import { ElementDialog, listView, ONE_ROW } from './dialog-elements';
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
        zh: '把消息立即插入当前回合',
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

export interface HelpPanelViewOptions {
  shortcuts?: readonly KeyboardShortcut[];
  commands?: readonly HelpPanelCommand[];
  scrollTop?: number;
  contentHeight?: number;
  scrollNoteText?: string;
  scrolls?: boolean;
}

export interface HelpPanelViewEventMap extends ElementEventMap {
  scrollwheel: TuiCustomEvent<{ readonly deltaY: number }>;
}

export class HelpPanelView extends ScrollView {
  declare readonly [eventMap]: HelpPanelViewEventMap;

  readonly #content = listView();
  readonly #scrollNote = new HintRow(
    { ...ONE_ROW, color: themeColor('textMuted') },
    { paddingLeft: 1 },
  );
  #shortcuts: readonly KeyboardShortcut[] = [];
  #commands: readonly HelpPanelCommand[] = [];
  #scrolls = false;

  constructor(options: HelpPanelViewOptions = {}) {
    super();

    this.style.borderTopStyle = 'solid';
    this.style.borderBottomStyle = 'solid';
    this.style.borderColor = themeColor('primary');

    this.#content.style.overflowY = 'hidden';
    this.addEventListener('wheel', (event) => {
      if (!this.#scrolls) return;
      event.preventDefault();
      if (event.deltaY === 0) return;
      this.dispatchEvent(new TuiCustomEvent('scrollwheel', { detail: { deltaY: event.deltaY } }));
    });
    this.append(this.#content, this.#scrollNote.element);

    this.#shortcuts = options.shortcuts ?? [];
    this.#commands = options.commands ?? [];
    this.#rebuildContent();
    this.scrolls = options.scrolls ?? false;
    this.contentHeight = options.contentHeight;
    this.scrollTopOffset = options.scrollTop ?? 0;
    this.scrollNoteText = options.scrollNoteText ?? '';
  }

  get shortcuts(): readonly KeyboardShortcut[] {
    return this.#shortcuts;
  }

  set shortcuts(value: readonly KeyboardShortcut[]) {
    this.#shortcuts = value;
    this.#rebuildContent();
  }

  get commands(): readonly HelpPanelCommand[] {
    return this.#commands;
  }

  set commands(value: readonly HelpPanelCommand[]) {
    this.#commands = value;
    this.#rebuildContent();
  }

  get scrolls(): boolean {
    return this.#scrolls;
  }

  set scrolls(value: boolean) {
    this.#scrolls = value;
    this.#scrollNote.element.hidden = !value;
  }

  get contentHeight(): number | undefined {
    return this.#content.style.height;
  }

  set contentHeight(value: number | undefined) {
    this.#content.style.height = value;
  }

  get scrollTopOffset(): number {
    return this.#content.scrollTop;
  }

  set scrollTopOffset(value: number) {
    this.#content.scrollTop = value;
  }

  get scrollNoteText(): string {
    return this.#scrollNote.text;
  }

  set scrollNoteText(value: string) {
    this.#scrollNote.text = value;
  }

  get measuredScrollHeight(): number {
    return this.#content.scrollHeight;
  }

  get measuredClientHeight(): number {
    return this.#content.clientHeight;
  }

  #rebuildContent(): void {
    const shortcuts = this.#shortcuts;
    const commands = this.#commands;
    const labels = commands.map(commandLabel);
    const kbdWidth = Math.max(8, ...shortcuts.map((s) => visibleWidth(s.keys)));
    const cmdWidth = Math.max(12, ...labels.map((l) => visibleWidth(l)));

    const title = new KeyHints('textMuted', { paddingLeft: 1, flexShrink: 0 }, t(CLOSE_HINT));
    const name = new TextBlock('');
    name.style.textWrap = 'nowrap';
    name.style.textOverflow = 'ellipsis';
    name.style.color = themeColor('textMuted');
    const helpSpan = new Span(t({ en: 'help', zh: '帮助' }));
    helpSpan.style.color = themeColor('primary');
    helpSpan.style.bold = true;
    name.append(helpSpan, ' · ');
    title.element.insertBefore(name, title.element.children[0] ?? null);

    const greeting = new TextBlock(t(GREETING));
    greeting.style.color = themeColor('textDim');
    const greetingRow = new Box();
    greetingRow.style.paddingLeft = 2;
    greetingRow.append(greeting);

    const shortcutsHeading = new TextBlock(t({ en: 'Keyboard shortcuts', zh: '快捷键' }));
    shortcutsHeading.style.textWrap = 'nowrap';
    shortcutsHeading.style.textOverflow = 'ellipsis';
    shortcutsHeading.style.bold = true;
    const shortcutsHeadingRow = new Box();
    shortcutsHeadingRow.style.paddingLeft = 2;
    shortcutsHeadingRow.append(shortcutsHeading);

    const commandsHeading = new TextBlock(t({ en: 'Slash commands', zh: '斜杠命令' }));
    commandsHeading.style.textWrap = 'nowrap';
    commandsHeading.style.textOverflow = 'ellipsis';
    commandsHeading.style.bold = true;
    const commandsHeadingRow = new Box();
    commandsHeadingRow.style.paddingLeft = 2;
    commandsHeadingRow.append(commandsHeading);

    const spacer = (): Box => {
      const box = new Box();
      box.style.height = 1;
      return box;
    };

    this.#content.replaceChildren(
      title.element,
      spacer(),
      greetingRow,
      spacer(),
      shortcutsHeadingRow,
      ...shortcuts.map((s) => entryRow(s.keys, kbdWidth, 'warning', s.description)),
      spacer(),
      commandsHeadingRow,
      ...commands.map((command, index) => entryRow(labels[index]!, cmdWidth, 'primary', command.description)),
      spacer(),
    );
  }
}

interface HelpElements {
  readonly root: HelpPanelView;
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
    const contentRows = elements.root.measuredScrollHeight;
    const viewRows = elements.root.measuredClientHeight;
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
    const root = new HelpPanelView({
      shortcuts: this.shortcuts(),
      commands: this.sortedCommands(),
    });
    root.addEventListener('scrollwheel', ({ detail }) => {
      this.scrollTop += detail.deltaY;
      this.updateElements();
    });
    return { root };
  }

  protected syncElements({ root }: HelpElements): void {
    const rows = this.contentRows();
    const viewRows = this.viewRows();
    const scrolls = this.scrolls();
    this.scrollTop = scrolls ? Math.max(0, Math.min(this.scrollTop, rows - viewRows)) : 0;
    root.scrolls = scrolls;
    root.contentHeight = scrolls ? Math.min(rows, this.maxVisible()) : undefined;
    root.scrollTopOffset = this.scrollTop;
    root.scrollNoteText = scrolls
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
  const labelBlock = new TextBlock(label);
  labelBlock.style.textWrap = 'nowrap';
  labelBlock.style.textOverflow = 'ellipsis';
  labelBlock.style.color = themeColor(tone);
  labelBlock.style.width = labelWidth;
  labelBlock.style.flexShrink = 0;
  const descBlock = new TextBlock(description);
  descBlock.style.textWrap = 'nowrap';
  descBlock.style.textOverflow = 'ellipsis';
  descBlock.style.color = themeColor('textDim');
  const row = new Box();
  row.style.flexDirection = 'row';
  row.style.gap = 2;
  row.style.paddingLeft = 4;
  row.append(labelBlock, descBlock);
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
