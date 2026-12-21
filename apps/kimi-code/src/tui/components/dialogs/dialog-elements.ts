import type { Focusable } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  ScrollView,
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
import type { SearchableList } from '#/tui/utils/searchable-list';
import { isSettlingClick } from '#/tui/utils/terminal-focus';

export const UNFOCUSED_OPACITY = 0.55;

export function span(text: string, style: SpanStyle): Span {
  const node = new Span(text);
  Object.assign(node.style, style);
  return node;
}

export function splitAnsiPrefixUnselectable(
  nodes: readonly (Span | string)[],
  prefixChars: number,
): (Span | string)[] {
  if (prefixChars <= 0) return [...nodes];
  const out: (Span | string)[] = [];
  let remaining = prefixChars;
  for (const node of nodes) {
    const text = typeof node === 'string' ? node : node.textContent;
    const baseStyle = typeof node === 'string' ? {} : { ...node.style };
    if (remaining <= 0) {
      out.push(node);
      continue;
    }
    if (text.length <= remaining) {
      out.push(span(text, { ...baseStyle, userSelect: 'none' }));
      remaining -= text.length;
      continue;
    }
    out.push(span(text.slice(0, remaining), { ...baseStyle, userSelect: 'none' }));
    const rest = text.slice(remaining);
    out.push(typeof node === 'string' ? rest : span(rest, baseStyle));
    remaining = 0;
  }
  return out;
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

export interface SelectableItemBinding {
  readonly active?: () => boolean;
  readonly clickActive?: () => boolean;
  readonly selectOnHover?: () => boolean;
  readonly shownAt: number;
  readonly select: () => void;
  readonly activate: (event: TuiPointerEvent) => void;
}

const WHEEL_HOVER_SYNC_MS = 250;

function ancestorScrollView(element: Element): ScrollView | undefined {
  for (let current: Element | null = element; current !== null; current = current.parent) {
    if (current instanceof ScrollView) return current;
  }
  return undefined;
}

export class PointerPressTracker {
  private readonly boundItems = new Map<Element, SelectableItemBinding>();
  private press: { readonly x: number; readonly y: number; moved: boolean } | undefined;
  private pressedItem:
    | { readonly element: Element; readonly options: SelectableItemBinding }
    | undefined;
  private wheelSyncUntil = Number.NEGATIVE_INFINITY;
  private wheelScrollTop: number | undefined;
  private wheelBatchStartTop: number | undefined;
  private wheelTurn = 0;

  watch(root: Element): void {
    root.addEventListener(
      'pointerdown',
      ({ x, y, button }) => {
        this.pressedItem = undefined;
        this.press = button === 'left' ? { x, y, moved: false } : undefined;
        this.clearWheelSync();
      },
      { capture: true },
    );
    root.addEventListener('click', (event) => {
      const item = this.pressedItem;
      if (item === undefined || event.defaultPrevented) return;
      this.activateClick(item.element, item.options, event);
    });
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
    root.addEventListener('pointerleave', ({ x, y }) => {
      if (this.press !== undefined && (x !== this.press.x || y !== this.press.y)) {
        this.press.moved = true;
      }
    });
    root.addEventListener(
      'wheel',
      ({ deltaX, deltaY }) => {
        if (deltaX === 0 && deltaY === 0) return;
        const scroll = ancestorScrollView(root);
        if (scroll === undefined) return;
        if (this.wheelBatchStartTop === undefined) {
          this.wheelBatchStartTop = scroll.scrollTop;
        }
        const turn = ++this.wheelTurn;
        this.wheelSyncUntil = performance.now() + WHEEL_HOVER_SYNC_MS;
        this.wheelScrollTop = undefined;
        queueMicrotask(() => {
          if (this.wheelTurn !== turn) return;
          const startTop = this.wheelBatchStartTop;
          this.wheelBatchStartTop = undefined;
          if (this.wheelSyncUntil === Number.NEGATIVE_INFINITY) return;
          if (scroll.scrollTop === startTop) {
            this.clearWheelSync();
            return;
          }
          this.wheelScrollTop = scroll.scrollTop;
        });
      },
      { capture: true },
    );
  }

  clearWheelSync(): void {
    this.wheelSyncUntil = Number.NEGATIVE_INFINITY;
    this.wheelScrollTop = undefined;
    this.wheelBatchStartTop = undefined;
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

  refreshCursors(): void {
    for (const [element, options] of this.boundItems) {
      if (!element.isConnected && element.parent === null) {
        this.boundItems.delete(element);
        continue;
      }
      this.syncItemCursor(element, options);
    }
  }

  private syncItemCursor(element: Element, options: SelectableItemBinding): void {
    const canClick =
      options.clickActive !== undefined ? options.clickActive() : (options.active?.() ?? true);
    element.style.cursor = canClick ? 'pointer' : undefined;
  }

  bind(element: Element, options: SelectableItemBinding): void {
    this.boundItems.set(element, options);
    this.syncItemCursor(element, options);
    const canSelect = (): boolean =>
      (options.active?.() ?? true) && (options.selectOnHover?.() ?? true);
    const canSelectOnWheelHover = (): boolean => {
      if (performance.now() > this.wheelSyncUntil) return false;
      const scroll = ancestorScrollView(element);
      if (scroll === undefined) return false;
      if (this.wheelScrollTop !== undefined && scroll.scrollTop !== this.wheelScrollTop) {
        this.clearWheelSync();
        return false;
      }
      return canSelect();
    };
    element.addEventListener('pointermove', (event) => {
      this.syncItemCursor(element, options);
      if (event.buttons === 0 && canSelect()) options.select();
    });
    element.addEventListener('pointerenter', (event) => {
      this.syncItemCursor(element, options);
      if (event.buttons === 0 && canSelectOnWheelHover()) options.select();
    });
    element.addEventListener('pointerdown', (event) => {
      if (event.button !== 'left') return;
      this.pressedItem = { element, options };
      if (canSelect()) options.select();
    });
    element.addEventListener('click', (event) => {
      this.activateClick(element, options, event);
    });
  }

  private activateClick(
    element: Element,
    options: SelectableItemBinding,
    event: TuiPointerEvent,
  ): void {
    this.pressedItem = undefined;
    if (!element.isConnected || element.hidden || !this.isPlainClick(event)) return;
    const canClick =
      options.clickActive !== undefined ? options.clickActive() : (options.active?.() ?? true);
    if (!canClick) return;
    event.preventDefault();
    if (isSettlingClick(options.shownAt)) return;
    options.select();
    options.activate(event);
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
