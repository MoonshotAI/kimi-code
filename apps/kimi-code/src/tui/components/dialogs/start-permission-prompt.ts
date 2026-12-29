import {
  Key,
  matchesKey,
  truncateToWidth,
  type Focusable,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import { AnsiComponentElement, Box, TextBlock, themeColor, type Span } from '@moonshot-ai/pi-tui/dom';

import { DockSection, type DockLayout, type DockPart } from '#/tui/components/chrome/dock-section';
import { SELECT_POINTER } from '#/tui/constant/symbols';
import { t, type LocalizedText } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import { PERMISSION_MODE_DISPLAY_NAMES } from '#/tui/utils/permission-mode';
import { isSettlingClick } from '#/tui/utils/terminal-focus';
import { wrapWords } from '#/tui/utils/text-width';

import {
  blankRow,
  indented,
  PointerPressTracker,
  pointerSpan,
  ruledFoot,
  ruledHead,
  showPointer,
  singleLine,
  span,
} from './dialog-elements';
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

interface FootElements {
  readonly box: Box;
  readonly options: readonly OptionElements[];
  readonly hint: KeyHints;
}

export class StartPermissionPromptComponent<
  TChoice extends StartPermissionChoice = StartPermissionChoice,
> extends DockSection implements Focusable {
  focused = false;
  private selectedIndex = 0;
  private choiceRows: readonly number[] = [];
  private hoverIndex: number | undefined;
  private readonly shownAt = Date.now();
  private readonly press = new PointerPressTracker();
  private foot: FootElements | undefined;

  constructor(private readonly opts: StartPermissionPromptOptions<TChoice>) {
    super(opts.layout);
  }

  handleInput(data: string): void {
    this.applyInput(data);
    this.showSelected();
  }

  override consumeOverflowChange(): boolean {
    const changed = super.consumeOverflowChange();
    const foot = this.foot;
    if (changed && foot?.box.isConnected === true) {
      foot.hint.text = footHint(this.bodyOverflows(foot.box.getBoundingClientRect().width));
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

  private headElement(): Box {
    const head = ruledHead();
    head.append(indented(1, singleLine(this.opts.title, { color: themeColor('primary'), bold: true })), blankRow());
    return head;
  }

  private bodyElement(): Box {
    const body = new Box();
    Object.assign(body.style, { paddingLeft: 1, paddingRight: 1 });
    for (const paragraph of this.opts.noticeLines) {
      const block = new TextBlock('');
      for (const { text, modeName } of splitModeNames(paragraph)) {
        block.append(
          modeName
            ? span(text, { color: themeColor('textStrong'), bold: true })
            : span(text, { color: themeColor('textMuted') }),
        );
      }
      body.append(block, blankRow());
    }
    return body;
  }

  private footElement(): Box {
    const options = this.opts.options.map((option) => optionElements(option.label));
    const area = new Box();
    area.style.paddingLeft = 4;
    area.append(
      new AnsiComponentElement({
        render: (width) => this.descriptionArea(width, this.selectedIndex).map((line) => truncateToWidth(line, width)),
        invalidate: () => {},
      }),
    );
    const hint = new KeyHints('textMuted', { paddingLeft: 1 }, footHint(false));
    const hasArea = this.opts.options.some((option) => option.description.trim() !== '');
    const box = ruledFoot();
    this.press.watch(box);
    options.forEach((option, index) => {
      this.press.bind(option.row, {
        active: () => this.focused,
        clickActive: () => true,
        shownAt: this.shownAt,
        select: () => {
          if (this.selectedIndex !== index) {
            this.selectedIndex = index;
            this.showSelected();
          }
        },
        activate: () => {
          this.opts.onSelect(this.opts.options[index]!.value);
        },
      });
    });
    box.append(...options.map((option) => option.row), ...(hasArea ? [blankRow(), area] : []), blankRow(), hint.element);
    this.foot = { box, options, hint };
    this.showSelected();
    return box;
  }

  private showSelected(): void {
    this.foot?.options.forEach((option, index) => {
      const selected = index === this.selectedIndex;
      showPointer(option.pointer, selected);
      for (const { span: word, modeName } of option.words) {
        Object.assign(word.style, {
          color: themeColor(selected ? 'primary' : modeName ? 'textStrong' : 'text'),
          bold: selected || modeName,
        });
      }
    });
  }

  protected override handlePartMouse(
    part: DockPart,
    event: TuiMouseEvent,
  ): TuiMouseEventResult | undefined {
    if (this.foot?.box.isConnected === true) return undefined;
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
    span: span(text, {}),
    modeName,
  }));
  const row = singleLine('');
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
