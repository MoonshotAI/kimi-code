import { wrapTextWithAnsi, type Focusable } from '@moonshot-ai/pi-tui';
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

export const ONE_ROW = { textWrap: 'nowrap', textOverflow: 'ellipsis' } as const satisfies Partial<TextBlockStyle>;

export const DECORATION = {
  userSelect: 'none',
  pointerEvents: 'none',
} as const satisfies SpanStyle;

export function textRows(text: string, width: number): number {
  return wrapTextWithAnsi(text, Math.max(1, width)).length;
}

export function listView(): ScrollView {
  const view = new ScrollView();
  view.style.flexShrink = 1;
  view.style.minHeight = 1;
  return view;
}

export function revealRow(row: Element | undefined): void {
  row?.scrollIntoView({ block: 'nearest' });
  row?.children[0]?.scrollIntoView({ block: 'nearest' });
}

export function pointerSpan(): Span {
  const node = new Span('');
  node.style.userSelect = 'none';
  node.style.pointerEvents = 'none';
  return node;
}

export interface ChoiceLine {
  readonly line: TextBlock;
  readonly pointer: Span;
  readonly label: Span;
}

export function choiceLine(label: string): ChoiceLine {
  const pointer = pointerSpan();
  const text = new Span(label);
  const line = new TextBlock('');
  line.style.textWrap = 'nowrap';
  line.style.textOverflow = 'ellipsis';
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
  const spinner = new Span('');
  spinner.style.color = themeColor('accent');
  spinner.style.userSelect = 'none';
  spinner.style.pointerEvents = 'none';
  const text = new Span('');
  text.style.color = themeColor('text');
  const line = new TextBlock('');
  line.style.textWrap = 'nowrap';
  line.style.textOverflow = 'ellipsis';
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
  readonly shownAt: number | (() => number);
  readonly select: () => void;
  readonly activate: (event: TuiPointerEvent) => void;
}

const WHEEL_HOVER_SYNC_MS = 250;

function ancestorScrollView(element: Element): ScrollView | undefined {
  for (let current: Element | null = element; current !== null; current = current.parentElement) {
    if (current instanceof ScrollView) return current;
  }
  return undefined;
}

export class PointerPressTracker {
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

  bind(element: Element, options: SelectableItemBinding): void {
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
      if (event.buttons === 0 && canSelect()) options.select();
    });
    element.addEventListener('pointerenter', (event) => {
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
    const shownAt = typeof options.shownAt === 'function' ? options.shownAt() : options.shownAt;
    if (isSettlingClick(shownAt)) return;
    options.select();
    options.activate(event);
  }

  bindListItem<TItem>(
    element: Element,
    list: SearchableList<TItem>,
    options: {
      readonly active: () => boolean;
      readonly shownAt: number | (() => number);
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

export interface FocusedPressBoxOptions {
  focused?: boolean;
  shownAt?: number;
  fadeOnBlur?: boolean;
}

export class FocusedPressBox extends ScrollView {
  protected readonly press = new PointerPressTracker();
  #focused = false;
  #shownAt = 0;
  #fadeOnBlur = true;

  constructor(options: FocusedPressBoxOptions = {}) {
    super();
    this.press.watch(this);
    this.#shownAt = options.shownAt ?? Date.now();
    this.#fadeOnBlur = options.fadeOnBlur ?? true;
    this.#focused = options.focused ?? false;
    this.#syncFade();
  }

  get shownAt(): number {
    return this.#shownAt;
  }

  set shownAt(value: number) {
    this.#shownAt = value;
  }

  get fadeOnBlur(): boolean {
    return this.#fadeOnBlur;
  }

  set fadeOnBlur(value: boolean) {
    this.#fadeOnBlur = value;
    this.#syncFade();
  }

  get focused(): boolean {
    return this.#focused;
  }

  set focused(value: boolean) {
    if (value === this.#focused) return;
    this.#focused = value;
    this.#syncFade();
    this.onFocusChange(value);
  }

  clearWheelSync(): void {
    this.press.clearWheelSync();
  }

  protected onFocusChange(_focused: boolean): void {}

  #syncFade(): void {
    if (this.#fadeOnBlur) fadeUnlessFocused(this, this.#focused);
    else this.style.opacity = undefined;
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

  private connectedSynced = false;

  consumeLayoutChange(): boolean {
    const root = this.elements?.root;
    if (root?.isConnected !== true) {
      this.connectedSynced = false;
      return false;
    }
    if (this.connectedSynced) return false;
    this.connectedSynced = true;
    this.updateElements();
    return true;
  }

  protected updateElements(): void {
    if (this.elements !== undefined) this.syncElements(this.elements);
  }

  abstract render(width: number): string[];

  protected abstract applyInput(data: string): void;

  protected abstract createElements(): TElements;

  protected abstract syncElements(elements: TElements): void;
}
