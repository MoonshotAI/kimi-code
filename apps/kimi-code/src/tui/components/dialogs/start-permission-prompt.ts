import {
  Key,
  matchesKey,
  truncateToWidth,
  type Focusable,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import {
  AnsiComponentElement,
  Box,
  eventMap,
  Span,
  TextBlock,
  themeColor,
  TuiCustomEvent,
  type Element,
  type ElementEventMap,
} from '@moonshot-ai/pi-tui/dom';

import { DockSection, type DockLayout, type DockPart } from '#/tui/components/chrome/dock-section';
import { SELECT_POINTER } from '#/tui/constant/symbols';
import { t, type LocalizedText } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import { PERMISSION_MODE_DISPLAY_NAMES } from '#/tui/utils/permission-mode';
import { isSettlingClick } from '#/tui/utils/terminal-focus';
import { wrapWords } from '#/tui/utils/text-width';

import { DialogTitleRow } from './choice-picker';
import { PointerPressTracker, pointerSpan, showPointer } from './dialog-elements';
import { KeyHints } from './key-hints';
import { paintHoverRow } from './hover-row';

export type StartPermissionChoice = 'auto' | 'yolo' | 'manual' | 'cancel';

export interface StartPermissionOption<TChoice extends StartPermissionChoice = StartPermissionChoice> {
  readonly value: TChoice;
  readonly label: string;
  readonly description: string;
}

export interface StartPermissionPromptOptions<
  TChoice extends StartPermissionChoice = StartPermissionChoice,
> {
  readonly title: string;
  readonly noticeLines: readonly string[];
  readonly options: readonly StartPermissionOption<TChoice>[];
  readonly onSelect: (choice: TChoice) => void;
  readonly onCancel: () => void;
  readonly layout?: DockLayout;
}

export const switchToAskWhenNeededOption = (): StartPermissionOption<'yolo'> => ({
  value: 'yolo',
  label: t({ en: 'Switch to Ask When Needed and start', zh: '切换到「必要时询问」并开始' }),
  description: t({
    en: 'Tools are approved automatically. Kimi Code may still ask you questions.',
    zh: '工具自动批准，但 Kimi Code 仍可能向你提问。',
  }),
});

const NAVIGATION_HINT: LocalizedText = {
  en: '↑↓ navigate · Enter select · Esc cancel',
  zh: '↑↓ 移动 · Enter 确认 · Esc 取消',
};
const SCROLL_HINT: LocalizedText = { en: ' · shift+↑/↓ scroll', zh: ' · shift+↑/↓ 滚动' };

interface OptionElements {
  readonly row: TextBlock;
  readonly pointer: Span;
  readonly words: readonly { readonly span: Span; readonly modeName: boolean }[];
}

export class StartPermissionHeadView extends Box {
  readonly #titleRow = new DialogTitleRow();

  constructor(options: { title?: string } = {}) {
    super();

    this.style.borderTopStyle = 'solid';
    this.style.borderColor = themeColor('primary');

    const spacer = new Box();
    spacer.style.height = 1;
    this.append(this.#titleRow, spacer);
    this.title = options.title ?? '';
  }

  get title(): string {
    return this.#titleRow.title;
  }

  set title(value: string) {
    this.#titleRow.title = value;
  }
}

export class StartPermissionBodyView extends Box {
  #noticeLines: readonly string[] = [];

  constructor(options: { noticeLines?: readonly string[] } = {}) {
    super();

    this.style.paddingLeft = 1;
    this.style.paddingRight = 1;
    this.noticeLines = options.noticeLines ?? [];
  }

  get noticeLines(): readonly string[] {
    return this.#noticeLines;
  }

  set noticeLines(value: readonly string[]) {
    this.#noticeLines = value;
    const nodes: Element[] = [];
    for (const paragraph of value) {
      const block = new TextBlock('');
      for (const { text, modeName } of splitModeNames(paragraph)) {
        const node = new Span(text);
        if (modeName) {
          node.style.color = themeColor('textStrong');
          node.style.bold = true;
        } else {
          node.style.color = themeColor('textMuted');
        }
        block.append(node);
      }
      const spacer = new Box();
      spacer.style.height = 1;
      nodes.push(block, spacer);
    }
    this.replaceChildren(...nodes);
  }
}

export interface StartPermissionFootViewEventMap extends ElementEventMap {
  optionselect: TuiCustomEvent<{ readonly index: number }>;
  optionactivate: TuiCustomEvent<{ readonly index: number }>;
}

export class StartPermissionFootView extends Box {
  declare readonly [eventMap]: StartPermissionFootViewEventMap;

  readonly #optionsBox = new Box();
  readonly #areaSpacer = new Box();
  readonly #area = new Box();
  readonly #hint = new KeyHints('textMuted', { paddingLeft: 1 }, footHint(false));
  readonly #press = new PointerPressTracker();
  #optionRows: OptionElements[] = [];
  #labels: readonly string[] = [];
  #selectedIndex = 0;
  #focused = false;
  #shownAt = 0;

  constructor(
    options: {
      labels?: readonly string[];
      hasDescription?: boolean;
      selectedIndex?: number;
      focused?: boolean;
      shownAt?: number;
      hint?: string;
    } = {},
  ) {
    super();

    this.style.borderBottomStyle = 'solid';
    this.style.borderColor = themeColor('primary');

    this.#areaSpacer.style.height = 1;
    this.#area.style.paddingLeft = 4;
    const bottomSpacer = new Box();
    bottomSpacer.style.height = 1;

    this.#press.watch(this);
    this.append(this.#optionsBox, this.#areaSpacer, this.#area, bottomSpacer, this.#hint.element);

    this.shownAt = options.shownAt ?? Date.now();
    this.#selectedIndex = options.selectedIndex ?? 0;
    this.#focused = options.focused ?? false;
    this.hasDescription = options.hasDescription ?? false;
    this.hint = options.hint ?? footHint(false);
    this.labels = options.labels ?? [];
  }

  get shownAt(): number {
    return this.#shownAt;
  }

  set shownAt(value: number) {
    this.#shownAt = value;
  }

  get labels(): readonly string[] {
    return this.#labels;
  }

  set labels(value: readonly string[]) {
    this.#labels = value;
    this.#optionRows = value.map((label) => optionElements(label));
    this.#optionRows.forEach((option, index) => {
      this.#press.bind(option.row, {
        active: () => this.#focused,
        clickActive: () => true,
        shownAt: () => this.#shownAt,
        select: () => {
          this.dispatchEvent(new TuiCustomEvent('optionselect', { detail: { index } }));
        },
        activate: () => {
          this.dispatchEvent(new TuiCustomEvent('optionactivate', { detail: { index } }));
        },
      });
    });
    this.#optionsBox.replaceChildren(...this.#optionRows.map((option) => option.row));
    this.#syncSelected();
  }

  get hasDescription(): boolean {
    return !this.#area.hidden;
  }

  set hasDescription(value: boolean) {
    this.#areaSpacer.hidden = !value;
    this.#area.hidden = !value;
  }

  get descriptionNode(): Element | undefined {
    return this.#area.children[0];
  }

  set descriptionNode(value: Element | undefined) {
    if (value === undefined) this.#area.replaceChildren();
    else this.#area.replaceChildren(value);
  }

  get selectedIndex(): number {
    return this.#selectedIndex;
  }

  set selectedIndex(value: number) {
    this.#selectedIndex = value;
    this.#syncSelected();
  }

  get focused(): boolean {
    return this.#focused;
  }

  set focused(value: boolean) {
    this.#focused = value;
  }

  get hint(): string {
    return this.#hint.text;
  }

  set hint(value: string) {
    this.#hint.text = value;
  }

  #syncSelected(): void {
    this.#optionRows.forEach((option, index) => {
      const selected = index === this.#selectedIndex;
      showPointer(option.pointer, selected);
      for (const { span: word, modeName } of option.words) {
        word.style.color = themeColor(selected ? 'primary' : modeName ? 'textStrong' : 'text');
        word.style.bold = selected || modeName;
      }
    });
  }
}

export class StartPermissionPromptComponent<
  TChoice extends StartPermissionChoice = StartPermissionChoice,
> extends DockSection implements Focusable {
  private isFocused = false;
  private selectedIndex = 0;
  private choiceRows: readonly number[] = [];
  private hoverIndex: number | undefined;
  private readonly shownAt = Date.now();
  private foot: StartPermissionFootView | undefined;

  constructor(private readonly opts: StartPermissionPromptOptions<TChoice>) {
    super(opts.layout);
  }

  get focused(): boolean {
    return this.isFocused;
  }

  set focused(focused: boolean) {
    this.isFocused = focused;
    if (this.foot !== undefined) this.foot.focused = focused;
  }

  handleInput(data: string): void {
    this.applyInput(data);
    this.showSelected();
  }

  override consumeOverflowChange(): boolean {
    const changed = super.consumeOverflowChange();
    const foot = this.foot;
    if (changed && foot?.isConnected === true) {
      foot.hint = footHint(this.bodyOverflows(foot.getBoundingClientRect().width));
    }
    return changed;
  }

  private applyInput(data: string): void {
    this.hoverIndex = undefined;
    if (matchesKey(data, Key.escape)) {
      this.opts.onCancel();
      return;
    }
    if (this.layout !== undefined && (matchesKey(data, 'shift+up') || matchesKey(data, 'shift+down'))) {
      this.scrollBody(matchesKey(data, 'shift+up') ? -1 : 1);
      return;
    }
    if (matchesKey(data, Key.up)) {
      this.selectedIndex = Math.max(0, this.selectedIndex - 1);
      return;
    }
    if (matchesKey(data, Key.down)) {
      this.selectedIndex = Math.min(this.opts.options.length - 1, this.selectedIndex + 1);
      return;
    }
    if (matchesKey(data, Key.enter) || matchesKey(data, Key.space)) {
      this.opts.onSelect(this.opts.options[this.selectedIndex]!.value);
    }
  }

  protected renderPart(part: DockPart, width: number): string[] {
    switch (part) {
      case 'head': {
        const lines = [
          currentTheme.fg('primary', '─'.repeat(width)),
          currentTheme.boldFg('primary', ` ${this.opts.title}`),
        ];
        if (this.layout === undefined) {
          lines.push(currentTheme.fg('textMuted', ` ${t(NAVIGATION_HINT)}`));
        }
        lines.push('');
        return lines.map((line) => truncateToWidth(line, width));
      }
      case 'body': {
        const lines: string[] = [];
        const textWidth = Math.max(20, width - 2);
        for (const paragraph of this.opts.noticeLines) {
          for (const line of wrapWords(paragraph, textWidth)) {
            lines.push(` ${styleModeNames(line, 'textMuted')}`);
          }
          lines.push('');
        }
        return lines.map((line) => truncateToWidth(line, width));
      }
      case 'foot':
        return this.renderFoot(width);
    }
  }

  private renderFoot(width: number): string[] {
    const docked = this.layout !== undefined;
    const hoverBackground = this.focused ? currentTheme.hoverBackground() : undefined;
    const hovered = hoverBackground === undefined ? undefined : this.hoverIndex;
    const lines: string[] = [];
    const choiceRows: number[] = [];
    for (let i = 0; i < this.opts.options.length; i += 1) {
      const option = this.opts.options[i]!;
      const selected = i === this.selectedIndex;
      const pointer = selected ? SELECT_POINTER : ' ';
      const label = styleLabel(option.label, selected);
      choiceRows.push(lines.length);
      const line =
        currentTheme.fg(selected ? 'primary' : 'textDim', `  ${pointer} `) + label;
      lines.push(
        i === hovered && hoverBackground !== undefined
          ? paintHoverRow(line, width, hoverBackground)
          : line,
      );
      if (!docked) {
        for (const line of wrapWords(option.description, Math.max(20, width - 4))) {
          lines.push(`    ${styleModeNames(line, 'textMuted')}`);
        }
        lines.push('');
      }
    }
    this.choiceRows = choiceRows;

    if (docked) {
      const area = this.descriptionArea(width - 4, hovered ?? this.selectedIndex);
      if (area.length > 0) {
        lines.push('');
        lines.push(...area.map((text) => `    ${text}`));
      }
      lines.push('');
      lines.push(currentTheme.fg('textMuted', ` ${footHint(this.bodyOverflows(width))}`));
    }

    lines.push(currentTheme.fg('primary', '─'.repeat(width)));
    return lines.map((line) => truncateToWidth(line, width));
  }

  private descriptionArea(width: number, shown: number): string[] {
    const descriptions = this.opts.options.map((option) =>
      wrapWords(option.description, Math.max(20, width)),
    );
    const areaHeight = Math.min(3, Math.max(0, ...descriptions.map((rows) => rows.length)));
    const rows = descriptions[shown] ?? [];
    return Array.from({ length: areaHeight }, (_, row) => {
      const cut = row === areaHeight - 1 && rows.length > areaHeight;
      const text = cut ? `${truncateToWidth(rows[row]!, Math.max(1, width - 1), '')}…` : (rows[row] ?? '');
      return styleModeNames(text, 'textMuted');
    });
  }

  protected override partElement(part: DockPart): (() => Box) | undefined {
    if (this.layout === undefined) return undefined;
    if (part === 'head') return () => this.headElement();
    if (part === 'body') return () => this.bodyElement();
    return () => this.footElement();
  }

  private headElement(): StartPermissionHeadView {
    return new StartPermissionHeadView({ title: this.opts.title });
  }

  private bodyElement(): StartPermissionBodyView {
    return new StartPermissionBodyView({ noticeLines: this.opts.noticeLines });
  }

  private footElement(): StartPermissionFootView {
    const foot = new StartPermissionFootView({
      labels: this.opts.options.map((option) => option.label),
      hasDescription: this.opts.options.some((option) => option.description.trim() !== ''),
      selectedIndex: this.selectedIndex,
      focused: this.isFocused,
      shownAt: this.shownAt,
      hint: footHint(false),
    });
    foot.descriptionNode = new AnsiComponentElement({
      render: (width) =>
        this.descriptionArea(width, this.selectedIndex).map((line) => truncateToWidth(line, width)),
      invalidate: () => {},
    });
    foot.addEventListener('optionselect', ({ detail }) => {
      if (this.selectedIndex !== detail.index) {
        this.selectedIndex = detail.index;
        this.showSelected();
      }
    });
    foot.addEventListener('optionactivate', ({ detail }) => {
      this.opts.onSelect(this.opts.options[detail.index]!.value);
    });
    this.foot = foot;
    return foot;
  }

  private showSelected(): void {
    if (this.foot !== undefined) this.foot.selectedIndex = this.selectedIndex;
  }

  protected override handlePartMouse(
    part: DockPart,
    event: TuiMouseEvent,
  ): TuiMouseEventResult | undefined {
    if (this.foot?.isConnected === true) return undefined;
    if (this.layout === undefined) return undefined;
    const index = part === 'foot' ? this.choiceRows.indexOf(event.y) : -1;
    if (event.type === 'move') {
      const hovered = index === -1 ? undefined : index;
      if (hovered === this.hoverIndex) return index === -1 ? undefined : { handled: true };
      this.hoverIndex = hovered;
      return { handled: true, render: true };
    }
    if (index === -1 || event.button !== 'left') return undefined;
    if (event.type === 'click' && !isSettlingClick(this.shownAt)) {
      this.opts.onSelect(this.opts.options[index]!.value);
    }
    return { handled: true };
  }
}

function footHint(bodyOverflows: boolean): string {
  return bodyOverflows ? `${t(NAVIGATION_HINT)}${t(SCROLL_HINT)}` : t(NAVIGATION_HINT);
}

function optionElements(label: string): OptionElements {
  const pointer = pointerSpan();
  const words = splitModeNames(label).map(({ text, modeName }) => ({
    span: new Span(text),
    modeName,
  }));
  const row = new TextBlock('');
  row.style.textWrap = 'nowrap';
  row.style.textOverflow = 'ellipsis';
  row.append(pointer, ...words.map((word) => word.span));
  return { row, pointer, words };
}

function styleLabel(label: string, selected: boolean): string {
  if (selected) return currentTheme.boldFg('primary', label);
  return styleModeNames(label, 'text');
}

function styleModeNames(line: string, baseToken: 'text' | 'textMuted'): string {
  return splitModeNames(line)
    .map(({ text, modeName }) =>
      modeName ? currentTheme.boldFg('textStrong', text) : currentTheme.fg(baseToken, text),
    )
    .join('');
}

function splitModeNames(line: string): { readonly text: string; readonly modeName: boolean }[] {
  const names = Object.values(PERMISSION_MODE_DISPLAY_NAMES).map((name) => t(name));
  return line
    .split(new RegExp(`(${names.join('|')})`))
    .filter((text) => text.length > 0)
    .map((text) => ({ text, modeName: names.includes(text) }));
}
