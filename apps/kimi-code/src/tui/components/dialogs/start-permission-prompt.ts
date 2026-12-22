import {
  Key,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  type Focusable,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import { Box, TextBlock, themeColor, type Span } from '@moonshot-ai/pi-tui/dom';

import { DockSection, type DockLayout, type DockPart } from '#/tui/components/chrome/dock-section';
import { SELECT_POINTER } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';
import { isSettlingClick } from '#/tui/utils/terminal-focus';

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

const NAVIGATION_HINT = '↑↓ navigate · Enter select · Esc cancel';
const SCROLL_HINT = ' · shift+↑/↓ scroll';
const MODE_NAMES = /(\b(?:Always Ask|Ask When Needed|Never Ask)\b)/;

interface OptionElements {
  readonly row: TextBlock;
  readonly pointer: Span;
  readonly words: readonly { readonly span: Span; readonly modeName: boolean }[];
}

interface FootElements {
  readonly box: Box;
  readonly options: readonly OptionElements[];
  readonly area: Box | undefined;
  readonly hint: TextBlock;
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
  private footWidth = 0;
  private foot: FootElements | undefined;

  constructor(private readonly opts: StartPermissionPromptOptions<TChoice>) {
    super(opts.layout);
  }

  handleInput(data: string): void {
    this.applyInput(data);
    this.showSelected();
  }

  override consumeOverflowChange(): boolean {
    let changed = super.consumeOverflowChange();
    const foot = this.foot;
    if (foot?.box.isConnected === true) {
      const width = foot.box.getBoundingClientRect().width;
      if (width > 0 && width !== this.footWidth) {
        this.footWidth = width;
        this.showSelected();
        changed = true;
      }
      if (changed) {
        foot.hint.textContent = footHint(this.bodyOverflows(width));
      }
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
          lines.push(currentTheme.fg('textMuted', ` ${NAVIGATION_HINT}`));
        }
        lines.push('');
        return lines.map((line) => truncateToWidth(line, width));
      }
      case 'body': {
        const lines: string[] = [];
        const textWidth = Math.max(20, width - 2);
        for (const paragraph of this.opts.noticeLines) {
          for (const line of wrapPlain(paragraph, textWidth)) {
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
        for (const line of wrapPlain(option.description, Math.max(20, width - 4))) {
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

  private computeDescriptionRows(
    width: number,
    shown: number,
  ): { readonly areaHeight: number; readonly lines: readonly string[] } {
    const descriptions = this.opts.options.map((option) =>
      wrapPlain(option.description, Math.max(20, width)),
    );
    const areaHeight = Math.min(3, Math.max(0, ...descriptions.map((rows) => rows.length)));
    const rows = descriptions[shown] ?? [];
    const lines = Array.from({ length: Math.min(areaHeight, rows.length) }, (_, row) => {
      const cut = row === areaHeight - 1 && rows.length > areaHeight;
      return cut ? `${truncateToWidth(rows[row]!, Math.max(1, width - 1), '')}…` : rows[row]!;
    });
    return { areaHeight, lines };
  }

  private descriptionArea(width: number, shown: number): string[] {
    const { areaHeight, lines } = this.computeDescriptionRows(width, shown);
    return Array.from({ length: areaHeight }, (_, row) =>
      styleModeNames(lines[row] ?? '', 'textMuted'),
    );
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
      for (const part of paragraph.split(MODE_NAMES)) {
        if (part.length === 0) continue;
        block.append(
          isModeName(part)
            ? span(part, { color: themeColor('textStrong'), bold: true })
            : span(part, { color: themeColor('textMuted') }),
        );
      }
      body.append(block, blankRow());
    }
    return body;
  }

  private footElement(): Box {
    const options = this.opts.options.map((option) => optionElements(option.label));
    const hasArea = this.opts.options.some((option) => option.description.trim() !== '');
    const area = hasArea ? new Box() : undefined;
    if (area !== undefined) area.style.paddingLeft = 4;
    const hint = singleLine(footHint(false), { color: themeColor('textMuted') });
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
    box.append(
      ...options.map((option) => option.row),
      ...(area !== undefined ? [blankRow(), area] : []),
      blankRow(),
      indented(1, hint),
    );
    this.foot = { box, options, area, hint };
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
    const area = this.foot?.area;
    if (area !== undefined && this.foot !== undefined) {
      const measured = this.footWidth > 0 ? this.footWidth : this.foot.box.getBoundingClientRect().width;
      const areaWidth = measured > 0 ? Math.max(1, measured - 4) : 74;
      const { areaHeight, lines } = this.computeDescriptionRows(areaWidth, this.selectedIndex);
      area.style.height = areaHeight;
      area.replaceChildren(
        ...lines.map((line) => {
          const row = singleLine('');
          for (const part of line.split(MODE_NAMES)) {
            if (part.length === 0) continue;
            row.append(
              isModeName(part)
                ? span(part, { color: themeColor('textStrong'), bold: true })
                : span(part, { color: themeColor('textMuted') }),
            );
          }
          return row;
        }),
      );
    }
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
  return bodyOverflows ? `${NAVIGATION_HINT}${SCROLL_HINT}` : NAVIGATION_HINT;
}

function optionElements(label: string): OptionElements {
  const pointer = pointerSpan();
  const words = label
    .split(MODE_NAMES)
    .filter((text) => text.length > 0)
    .map((text) => ({ span: span(text, {}), modeName: isModeName(text) }));
  const row = singleLine('');
  row.append(pointer, ...words.map((word) => word.span));
  return { row, pointer, words };
}

function styleLabel(label: string, selected: boolean): string {
  if (selected) return currentTheme.boldFg('primary', label);
  return styleModeNames(label, 'text');
}

function styleModeNames(text: string, baseToken: 'text' | 'textMuted'): string {
  return text
    .split(MODE_NAMES)
    .map((part) => {
      if (isModeName(part)) return currentTheme.boldFg('textStrong', part);
      return currentTheme.fg(baseToken, part);
    })
    .join('');
}

function isModeName(text: string): boolean {
  return text === 'Always Ask' || text === 'Ask When Needed' || text === 'Never Ask';
}

function wrapPlain(text: string, width: number): string[] {
  const words = text.split(/\s+/).filter((word) => word.length > 0);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current.length === 0 ? word : `${current} ${word}`;
    if (visibleWidth(candidate) <= width) {
      current = candidate;
      continue;
    }
    if (current.length > 0) lines.push(current);
    current = visibleWidth(word) <= width ? word : truncateToWidth(word, width, '…');
  }
  if (current.length > 0) lines.push(current);
  return lines.length > 0 ? lines : [''];
}
