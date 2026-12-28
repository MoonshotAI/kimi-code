import {
  Container,
  Key,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  type Component,
  type Focusable,
  type TuiMouseDispatchResult,
  type TuiMouseEvent,
} from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  Input as DomInput,
  ScrollView,
  TextArea,
  TextBlock,
  TextControl,
  themeColor,
  withAlpha,
  type DomComponent,
  type Element,
  type ScrollStyle,
  type TuiKeyboardEvent,
} from '@moonshot-ai/pi-tui/dom';

import {
  DockSection,
  mouseTarget,
  type DockLayout,
  type DockPart,
} from '#/tui/components/chrome/dock-section';
import { WIDTH_BEFORE_LAYOUT } from '#/tui/constant/rendering';
import { currentTheme, type ColorToken } from '#/tui/theme';
import { POINTER_TEXT_ALPHA } from '#/tui/theme/theme';
import { focusOnUnfocusedMouse } from '#/tui/utils/mouse-hit-test';
import { layoutStyledTabStrip } from '#/tui/utils/tab-strip';
import { isSettlingClick } from '#/tui/utils/terminal-focus';

import { blankRow, DECORATION, multiLine, showText, singleLine, span } from './dialog-elements';
import { KeyHints } from './key-hints';
import { ElementButtons } from './element-button';
import type { LegacyTextInput, TextField } from './text-field';

export const HOVER_BG = withAlpha(themeColor('text'), POINTER_TEXT_ALPHA.hovered);
export const PRESS_BG = withAlpha(themeColor('text'), POINTER_TEXT_ALPHA.pressed);

export function unfocusedContainerMouse(
  component: Component,
  focused: boolean,
  event: TuiMouseEvent,
): TuiMouseDispatchResult | undefined {
  if (focused) return undefined;
  const result = focusOnUnfocusedMouse(event);
  if (result === undefined) return undefined;
  return {
    ...result,
    handled: true,
    focusTarget: result.focus === true ? component : undefined,
    target: mouseTarget(component, event),
  };
}

function setHoverBg(node: Element, bg: typeof HOVER_BG | undefined): void {
  if (node instanceof TextBlock) {
    node.style.backgroundColor = bg;
    return;
  }
  for (const child of node.children) {
    setHoverBg(child, bg);
  }
}

export function bindHoverBackground(element: Element, active: () => boolean): () => void {
  let hovered = false;
  const paint = (): void => {
    setHoverBg(element, hovered && active() ? HOVER_BG : undefined);
  };
  element.addEventListener('pointerenter', (event) => {
    if (event.buttons === 0) {
      hovered = true;
      paint();
    }
  });
  element.addEventListener('pointermove', (event) => {
    if (event.buttons === 0 && !hovered) {
      hovered = true;
      paint();
    }
  });
  element.addEventListener('pointerleave', () => {
    hovered = false;
    paint();
  });
  return paint;
}

export function isMultilineSubmitKey(sequence: string): boolean {
  return sequence !== '\n' && matchesKey(sequence, Key.enter);
}

export function isCancelKey(data: string): boolean {
  return (
    matchesKey(data, Key.escape) ||
    matchesKey(data, Key.ctrl('c')) ||
    matchesKey(data, Key.ctrl('d'))
  );
}

function copiesSelectedText({ sequence, target }: TuiKeyboardEvent): boolean {
  return (
    target instanceof TextControl &&
    target.selectionStart < target.selectionEnd &&
    matchesKey(sequence, Key.ctrl('c'))
  );
}

export function bindPanelKeys(root: Box, handleKey: (data: string) => boolean): void {
  root.addEventListener('keydown', (event) => {
    if (!copiesSelectedText(event) && handleKey(event.sequence)) event.preventDefault();
  });
}

export interface DockKeyActions {
  readonly onFocusUpdates?: () => boolean;
  readonly onCancel: () => void;
  readonly onToggleToolOutput?: () => void;
  readonly onScroll?: (lines: number) => void;
}

export function handleDockKey(data: string, actions: DockKeyActions): boolean {
  if (matchesKey(data, Key.ctrl('n')) && actions.onFocusUpdates?.() === true) return true;
  if (isCancelKey(data)) {
    actions.onCancel();
    return true;
  }
  if (matchesKey(data, Key.ctrl('o'))) {
    actions.onToggleToolOutput?.();
    return true;
  }
  if (
    actions.onScroll !== undefined &&
    (matchesKey(data, 'shift+up') || matchesKey(data, 'shift+down'))
  ) {
    actions.onScroll(matchesKey(data, 'shift+up') ? -1 : 1);
    return true;
  }
  return false;
}

export function laidOutWidth(box: Box, lastWidth = 0): number {
  const width = lastWidth > 0 ? lastWidth : box.getBoundingClientRect().width;
  return width > 0 ? width : WIDTH_BEFORE_LAYOUT;
}

export function syncControlFocus(
  entries: readonly { readonly element: Element; readonly active: boolean }[],
  moveDomFocus: boolean,
): void {
  for (const entry of entries) {
    entry.element.autoFocus = entry.active;
  }
  if (!moveDomFocus) return;
  const target = entries.find((entry) => entry.active)?.element;
  if (target !== undefined) {
    if (target.isConnected && target.ownerDocument?.activeElement !== target) target.focus();
    return;
  }
  for (const entry of entries) {
    if (entry.element.ownerDocument?.activeElement === entry.element) entry.element.blur();
  }
}

export abstract class FormDialogContainer<TDom extends { readonly root: Box }>
  extends Container
  implements DomComponent, Focusable
{
  protected dom: TDom | undefined;
  private isDialogFocused = false;

  override handleMouse(event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
    if (this.dom?.root.isConnected !== true) return super.handleMouse(event);
    return unfocusedContainerMouse(this, this.isDialogFocused, event);
  }

  [DOM_ELEMENT](): Box {
    if (this.dom === undefined) {
      this.dom = this.createDom();
      this.syncDom(false);
    }
    return this.dom.root;
  }

  get focused(): boolean {
    return this.isDialogFocused;
  }

  set focused(next: boolean) {
    this.isDialogFocused = next;
    this.syncDom(false);
  }

  protected get isFocused(): boolean {
    return this.isDialogFocused;
  }

  protected abstract createDom(): TDom;

  protected abstract syncDom(moveFocus: boolean): void;
}

export abstract class DockInputSection<
  TDom extends { readonly head: Box; readonly body: Box; readonly foot: Box },
>
  extends DockSection
  implements Focusable
{
  protected dom: TDom | undefined;
  private focusState = false;

  get focused(): boolean {
    return this.focusState;
  }

  set focused(focused: boolean) {
    this.focusState = focused;
    this.onFocusStateChanged(focused);
    this.syncDom(false);
  }

  protected get isFocused(): boolean {
    return this.focusState;
  }

  protected onFocusStateChanged(_focused: boolean): void {}

  override setLayout(layout?: DockLayout): void {
    this.dom = undefined;
    super.setLayout(layout);
  }

  protected override partElement(part: DockPart): (() => Box) | undefined {
    return () => {
      if (this.dom === undefined) {
        this.dom = this.createDom();
        this.syncDom(false);
      }
      return part === 'head' ? this.dom.head : part === 'body' ? this.dom.body : this.dom.foot;
    };
  }

  protected abstract createDom(): TDom;

  protected abstract syncDom(moveFocus: boolean): void;
}

export function focusOnPress(area: Box, control: DomInput | TextArea): void {
  area.addEventListener('pointerdown', (event) => {
    if (event.button === 'left' && event.target !== control) control.focus();
  });
}

export function promptedRow(control: DomInput | TextArea): Box {
  Object.assign(control.style, {
    paddingLeft: 2,
    color: themeColor('text'),
    placeholderColor: themeColor('textDim'),
  });
  const row = new Box();
  row.append(singleLine('> ', { position: 'absolute', top: 0, left: 0, ...DECORATION }), control);
  return row;
}

export function scrollingFrame(style: ScrollStyle): ScrollView {
  const frame = new ScrollView();
  Object.assign(frame.style, style);
  return frame;
}

export interface FormCardShell {
  readonly root: Box;
  readonly card: Box;
  readonly title: TextBlock;
  readonly subtitleBox: Box;
  readonly footer: KeyHints;
  shownSubtitles: string;
}

export function createFormCardShell(
  titleText: string,
  bodyChildren: readonly Element[],
): FormCardShell {
  const root = new Box();
  const card = scrollingFrame({
    borderStyle: 'rounded',
    borderColor: themeColor('primary'),
    paddingTop: 1,
    paddingBottom: 1,
    paddingLeft: 2,
  });
  const title = singleLine(titleText, { color: themeColor('textStrong'), bold: true });
  const subtitleBox = new Box();
  const footer = new KeyHints('textDim', { flexShrink: 0 });
  card.append(
    title,
    blankRow(),
    subtitleBox,
    blankRow(),
    ...bodyChildren,
    blankRow(),
    footer.element,
  );
  root.append(blankRow(), card, blankRow());
  return { root, card, title, subtitleBox, footer, shownSubtitles: '' };
}

export function syncCardSubtitles(
  shell: FormCardShell,
  lines: readonly string[],
  tone: ColorToken = 'textDim',
): void {
  const key = `${tone}\u0000${lines.join('\n')}`;
  if (shell.shownSubtitles === key) return;
  shell.shownSubtitles = key;
  shell.subtitleBox.replaceChildren(
    ...lines.map((line) => multiLine(line, { color: themeColor(tone) })),
  );
}

export function renderFramedCard(
  width: number,
  buildContent: (innerWidth: number) => readonly string[],
): string[] {
  const safeWidth = Math.max(0, width);
  if (safeWidth <= 0) return [''];
  const innerWidth = Math.max(1, safeWidth - 4);
  const contentLines = buildContent(innerWidth);
  if (safeWidth < 4) {
    return ['', ...contentLines.map((line) => truncateToWidth(line, safeWidth, '…'))];
  }
  const side = currentTheme.fg('primary', '│');
  const innerSpan = safeWidth - 2;
  const horizontal = '─'.repeat(innerSpan);
  const spacerRow = `${side}${' '.repeat(innerSpan)}${side}`;
  const framedRows = [
    '',
    currentTheme.fg('primary', `╭${horizontal}╮`),
    spacerRow,
    ...contentLines.map((row) => {
      const trailing = ' '.repeat(Math.max(0, innerWidth - visibleWidth(row)));
      return `${side}  ${row}${trailing}${side}`;
    }),
    spacerRow,
    currentTheme.fg('primary', `╰${horizontal}╯`),
    '',
  ];
  return framedRows.map((row) => truncateToWidth(row, safeWidth, '…'));
}

export interface SingleFieldCardDom {
  readonly root: Box;
  readonly shell: FormCardShell;
}

export abstract class SingleFieldCardDialog extends FormDialogContainer<SingleFieldCardDom> {
  protected done = false;

  protected abstract readonly field: TextField<DomInput | TextArea, LegacyTextInput>;

  protected abstract cardTitle(): string;
  protected abstract cardFooter(): string;
  protected abstract cardSubtitleState(): {
    readonly lines: readonly string[];
    readonly tone: ColorToken;
  };
  protected abstract clearHint(): void;
  protected abstract isSubmitKey(data: string): boolean;
  protected abstract submit(): void;
  protected abstract cancel(): void;

  handleInput(data: string): void {
    if (this.done || this.handleCancelKey(data)) return;
    this.clearHint();
    this.field.legacy().handleInput(data);
  }

  private handleCancelKey(data: string): boolean {
    if (!isCancelKey(data)) return false;
    this.cancel();
    this.syncDom(false);
    return true;
  }

  private handleSubmitKey(data: string): boolean {
    if (!this.isSubmitKey(data)) return false;
    this.submit();
    this.syncDom(false);
    return true;
  }

  override invalidate(): void {
    super.invalidate();
    this.syncDom(false);
  }

  protected override createDom(): SingleFieldCardDom {
    const control = this.field.element();
    const shell = createFormCardShell(this.cardTitle(), [promptedRow(control)]);
    shell.footer.text = this.cardFooter();
    control.addEventListener('input', () => {
      this.clearHint();
      this.syncDom(false);
    });
    bindPanelKeys(
      shell.root,
      (data) => !this.done && (this.handleCancelKey(data) || this.handleSubmitKey(data)),
    );
    return { root: shell.root, shell };
  }

  protected override syncDom(moveFocus: boolean): void {
    const dom = this.dom;
    if (dom === undefined) return;

    const sub = this.cardSubtitleState();
    syncCardSubtitles(dom.shell, sub.lines, sub.tone);
    syncControlFocus(
      [{ element: this.field.element(), active: !this.done }],
      this.done || (moveFocus && this.isFocused),
    );
  }
}

export interface TabStripItem {
  readonly text: string;
  readonly tone?: ColorToken;
}

export interface DomTabStripOptions {
  readonly tone: ColorToken;
  readonly separator?: string;
  readonly shownAt: number;
  readonly active: () => boolean;
  readonly onSelect: (index: number) => void;
  readonly onWheelStep?: (delta: 1 | -1) => void;
}

function isInOverflowingView(element: Element): boolean {
  for (let around = element.parentElement; around !== null; around = around.parentElement) {
    if (around instanceof ScrollView && around.scrollHeight > around.clientHeight) return true;
  }
  return false;
}

export class DomTabStrip {
  readonly box = new Box();
  private readonly buttons: ElementButtons;
  private readonly tone: ColorToken;
  private readonly separator: string;
  private readonly shownAt: number;
  private readonly onSelect: (index: number) => void;
  private renderedKey = '';

  constructor(options: DomTabStripOptions) {
    this.tone = options.tone;
    this.separator = options.separator ?? ' ';
    this.shownAt = options.shownAt;
    this.onSelect = options.onSelect;
    this.buttons = new ElementButtons({
      active: options.active,
      cancelsPress: () => false,
    });
    Object.assign(this.box.style, { flexDirection: 'row', userSelect: 'none' });
    if (options.onWheelStep !== undefined) {
      const step = options.onWheelStep;
      this.box.addEventListener('wheel', (event) => {
        if (!options.active() || event.deltaY === 0 || isInOverflowingView(this.box)) return;
        event.preventDefault();
        step(event.deltaY > 0 ? 1 : -1);
      });
    }
  }

  sync(items: readonly TabStripItem[], activeIndex: number, availableWidth: number): void {
    const width = availableWidth > 0 ? availableWidth : Number.MAX_SAFE_INTEGER;
    const strip = layoutStyledTabStrip({
      segments: items.map((item) => item.text),
      activeIndex,
      width,
      separator: this.separator,
      styleMarker: (text) => text,
    });
    const hasLeft = strip.line.startsWith('< ');
    const hasRight = strip.line.endsWith(' >');
    const key = [
      String(activeIndex),
      String(width),
      ...items.map((item) => `${item.text}:${item.tone ?? this.tone}`),
      ...strip.hitRanges.map(
        (range) => `${String(range.index)}@${String(range.start)}-${String(range.end)}`,
      ),
    ].join('|');
    if (key === this.renderedKey) return;
    this.renderedKey = key;
    this.buttons.clear();

    const children: TextBlock[] = [];
    if (!hasLeft) {
      children.push(singleLine(' ', { flexShrink: 0, userSelect: 'none' }));
    }

    strip.hitRanges.forEach((range, rangeIdx) => {
      const isLeftMarker = hasLeft && rangeIdx === 0;
      const isRightMarker = hasRight && rangeIdx === strip.hitRanges.length - 1;
      if (!isLeftMarker && !isRightMarker) {
        const firstTabIdx = hasLeft ? 1 : 0;
        if (rangeIdx > firstTabIdx) {
          children.push(singleLine(this.separator, { flexShrink: 0, userSelect: 'none' }));
        }
      }
      const block = singleLine('', { flexShrink: 0, userSelect: 'none' });
      if (isLeftMarker || isRightMarker) {
        showText(block, isLeftMarker ? '< ' : ' >');
        block.style.color = themeColor(this.tone);
        this.buttons.set(`marker:${String(rangeIdx)}`, block, () => {
          if (!isSettlingClick(this.shownAt)) this.onSelect(range.index);
        });
      } else {
        const item = items[range.index];
        const budget = Math.max(1, range.end - range.start);
        const shownText = truncateToWidth(item?.text ?? '', budget, '…');
        if (range.index === activeIndex) {
          block.append(
            span(shownText, {
              backgroundColor: themeColor('primary'),
              color: themeColor('primaryForeground'),
              bold: true,
            }),
          );
        } else {
          showText(block, shownText);
          block.style.color = themeColor(item?.tone ?? this.tone);
          this.buttons.set(`tab:${String(range.index)}`, block, () => {
            if (!isSettlingClick(this.shownAt)) this.onSelect(range.index);
          });
        }
      }
      children.push(block);
    });

    this.box.replaceChildren(...children);
  }
}
