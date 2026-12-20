import type { Focusable } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  Span,
  TextBlock,
  themeColor,
  type DomComponent,
  type Element,
  type SpanStyle,
  type TextBlockStyle,
  type ThemeColor,
  type TuiPointerEvent,
} from '@moonshot-ai/pi-tui/dom';

import { SELECT_POINTER } from '#/tui/constant/symbols';
import type { ColorToken } from '#/tui/theme';
import type { MouseRowRegion } from '#/tui/utils/mouse-hit-test';
import type { SearchableList } from '#/tui/utils/searchable-list';
import { isSettlingClick } from '#/tui/utils/terminal-focus';

export const UNFOCUSED_OPACITY = 0.55;

export function span(text: string, style: SpanStyle): Span {
  const node = new Span(text);
  Object.assign(node.style, style);
  return node;
}

export function singleLine(text: string, style: Partial<TextBlockStyle> = {}): TextBlock {
  const block = new TextBlock(text);
  Object.assign(block.style, { textWrap: 'nowrap', textOverflow: 'ellipsis' }, style);
  return block;
}

export function blankRow(): Box {
  const box = new Box();
  box.style.height = 1;
  return box;
}

export function wrapped(text: string, tone: ColorToken): TextBlock | undefined {
  const words = text.trim().split(/\s+/).join(' ');
  if (words.length === 0) return undefined;
  const block = new TextBlock(words);
  block.style.color = themeColor(tone);
  return block;
}

export function wrappedText(indent: number, text: string, tone: ColorToken): Box[] {
  const block = wrapped(text, tone);
  return block === undefined ? [] : [indented(indent, block)];
}

export function indented(indent: number, block: TextBlock): Box {
  const box = new Box();
  box.style.paddingLeft = indent;
  box.append(block);
  return box;
}

export function indentedLine(text: string, style: Partial<TextBlockStyle>): Box {
  const shown = text.trimStart();
  return indented(text.length - shown.length, singleLine(shown, style));
}

export function ruledFrame(): Box {
  const frame = new Box();
  Object.assign(frame.style, {
    borderTopStyle: 'solid',
    borderBottomStyle: 'solid',
    borderColor: themeColor('primary'),
    flexShrink: 0,
  });
  return frame;
}

export function ruledHead(): Box {
  const head = new Box();
  Object.assign(head.style, { borderTopStyle: 'solid', borderColor: themeColor('primary') });
  return head;
}

export function ruledFoot(): Box {
  const foot = new Box();
  Object.assign(foot.style, { borderBottomStyle: 'solid', borderColor: themeColor('primary') });
  return foot;
}

export function pointerSpan(): Span {
  return span('', { userSelect: 'none' });
}

export interface ChoiceLine {
  readonly line: TextBlock;
  readonly pointer: Span;
  readonly label: Span;
}

export function choiceLine(label: string): ChoiceLine {
  const pointer = pointerSpan();
  const text = new Span(label);
  const line = singleLine('');
  line.append(pointer, text);
  return { line, pointer, label: text };
}

const TOKEN_COLORS = new Map<ColorToken, ThemeColor>();

function tokenColor(token: ColorToken): ThemeColor {
  let cached = TOKEN_COLORS.get(token);
  if (cached === undefined) {
    cached = themeColor(token);
    TOKEN_COLORS.set(token, cached);
  }
  return cached;
}

export function showPointer(pointer: Span, selected: boolean): void {
  const mark = `  ${selected ? SELECT_POINTER : ' '} `;
  if (pointer.textContent !== mark) pointer.textContent = mark;
  pointer.style.color = tokenColor(selected ? 'primary' : 'textDim');
}

export function showChoice(
  pointer: Span,
  label: Span,
  selected: boolean,
  tone: ColorToken = 'text',
): void {
  showPointer(pointer, selected);
  Object.assign(label.style, { color: tokenColor(selected ? 'primary' : tone), bold: selected });
}

export interface SpinnerLine {
  readonly line: TextBlock;
  readonly spinner: Span;
  readonly text: Span;
}

export function spinnerLine(): SpinnerLine {
  const spinner = span('', { color: themeColor('accent'), userSelect: 'none' });
  const text = span('', { color: themeColor('text') });
  const line = singleLine('');
  line.append(spinner, text);
  return { line, spinner, text };
}

export function showSpinner(row: SpinnerLine, frame: string, text: string): void {
  showText(row.spinner, `  ${frame}  `);
  showText(row.text, text);
}

export function showText(node: Span | TextBlock, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

export function fadeUnlessFocused(box: Box, focused: boolean): void {
  box.style.opacity = focused ? undefined : UNFOCUSED_OPACITY;
}

export function rowRegions(rows: readonly Element[], origin: Element, firstIndex: number): MouseRowRegion[] {
  const top = origin.getBoundingClientRect().y;
  return rows.map((row, offset) => {
    const rect = row.getBoundingClientRect();
    return { start: rect.y - top, end: rect.y + rect.height - top, index: firstIndex + offset };
  });
}

export interface SelectableItemBinding {
  readonly active?: () => boolean;
  readonly clickActive?: () => boolean;
  readonly selectOnHover?: () => boolean;
  readonly shownAt: number;
  readonly select: () => void;
  readonly activate: (event: TuiPointerEvent) => void;
}

export class PointerPressTracker {
  private press: { readonly x: number; readonly y: number; moved: boolean } | undefined;

  watch(root: Element): void {
    root.addEventListener(
      'pointerdown',
      ({ x, y, button }) => {
        this.press = button === 'left' ? { x, y, moved: false } : undefined;
      },
      { capture: true },
    );
    root.addEventListener(
      'pointermove',
      ({ x, y, buttons }) => {
        if (
          this.press !== undefined &&
          buttons !== 0 &&
          (x !== this.press.x || y !== this.press.y)
        ) {
          this.press.moved = true;
        }
      },
      { capture: true },
    );
  }

  pressedX(): number | undefined {
    return this.press?.x;
  }

  isPlainClick(event: TuiPointerEvent): boolean {
    const { press } = this;
    return (
      event.button === 'left' &&
      press !== undefined &&
      !press.moved &&
      press.y === event.y &&
      Math.abs(press.x - event.x) <= 1
    );
  }

  bind(element: Element, options: SelectableItemBinding): void {
    const canSelect = (): boolean =>
      (options.active?.() ?? true) && (options.selectOnHover?.() ?? true);
    element.addEventListener('pointermove', (event) => {
      if (event.buttons === 0 && canSelect()) options.select();
    });
    element.addEventListener('pointerdown', (event) => {
      if (event.button === 'left' && canSelect()) options.select();
    });
    element.addEventListener('click', (event) => {
      if (!this.isPlainClick(event)) return;
      const canClick =
        options.clickActive !== undefined ? options.clickActive() : (options.active?.() ?? true);
      if (!canClick) return;
      event.preventDefault();
      if (isSettlingClick(options.shownAt)) return;
      options.select();
      options.activate(event);
    });
  }

  bindListItem<TItem>(
    element: Element,
    list: SearchableList<TItem>,
    options: {
      readonly active: () => boolean;
      readonly shownAt: number;
      readonly index: () => number;
      readonly onChange: () => void;
      readonly activate: (item: TItem) => void;
    },
  ): void {
    this.bind(element, {
      active: options.active,
      shownAt: options.shownAt,
      select: () => {
        const index = options.index();
        if (list.view().selectedIndex !== index) {
          list.moveTo(index);
          options.onChange();
        }
      },
      activate: () => {
        const item = list.view().items[options.index()];
        if (item !== undefined) {
          options.activate(item);
          options.onChange();
        }
      },
    });
  }
}

export abstract class ElementDialog<TElements extends { readonly root: Box }>
  implements DomComponent, Focusable
{
  protected elements: TElements | undefined;
  private isFocused = false;

  get focused(): boolean {
    return this.isFocused;
  }

  set focused(focused: boolean) {
    this.isFocused = focused;
    this.updateElements();
  }

  invalidate(): void {}

  handleInput(data: string): void {
    this.applyInput(data);
    this.updateElements();
  }

  [DOM_ELEMENT](): Box {
    if (this.elements === undefined) {
      this.elements = this.createElements();
      this.updateElements();
    }
    return this.elements.root;
  }

  protected updateElements(): void {
    if (this.elements !== undefined) this.syncElements(this.elements);
  }

  abstract render(width: number): string[];

  protected abstract applyInput(data: string): void;

  protected abstract createElements(): TElements;

  protected abstract syncElements(elements: TElements): void;
}
