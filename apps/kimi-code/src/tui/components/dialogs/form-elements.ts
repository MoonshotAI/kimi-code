import {
  Container,
  Key,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  type Component,
  type Focusable,
  type TuiDomScreen,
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
  type Dialog,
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
import type { TUIState } from '#/tui/tui-state';
import { focusOnUnfocusedMouse } from '#/tui/utils/mouse-hit-test';
import { layoutStyledTabStrip } from '#/tui/utils/tab-strip';
import { isSettlingClick } from '#/tui/utils/terminal-focus';

import { KeyHints } from './key-hints';
import type { LegacyTextInput, TextField } from './text-field';

export const HOVER_BG = withAlpha(themeColor('text'), POINTER_TEXT_ALPHA.hovered);
export const PRESS_BG = withAlpha(themeColor('text'), POINTER_TEXT_ALPHA.pressed);

export class PanelLine extends TextBlock {
  constructor(text = '') {
    super(text);
    this.style.textWrap = 'nowrap';
    this.style.textOverflow = 'ellipsis';
  }
}

export class PanelGap extends Box {
  constructor() {
    super();
    this.style.height = 1;
  }
}

export interface PanelInsetOptions {
  left?: number;
}

export class PanelInset extends Box {
  constructor(options: PanelInsetOptions = {}) {
    super();
    this.left = options.left ?? 0;
  }

  get left(): number {
    return this.style.paddingLeft ?? 0;
  }

  set left(value: number) {
    this.style.paddingLeft = value;
  }
}

export interface FieldLabelOptions {
  text?: string;
  activeTone?: ColorToken;
  active?: boolean;
  hoverable?: boolean;
}

export class FieldLabel extends PanelLine {
  #activeTone: ColorToken = 'accent';
  #active = false;

  constructor(options: FieldLabelOptions = {}) {
    super();
    this.style.userSelect = 'none';
    this.text = options.text ?? '';
    this.activeTone = options.activeTone ?? 'accent';
    this.active = options.active ?? false;
    this.hoverable = options.hoverable ?? false;
  }

  get text(): string {
    return this.textContent;
  }

  set text(value: string) {
    this.textContent = value;
  }

  get activeTone(): ColorToken {
    return this.#activeTone;
  }

  set activeTone(value: ColorToken) {
    this.#activeTone = value;
    this.#paint();
  }

  get active(): boolean {
    return this.#active;
  }

  set active(value: boolean) {
    this.#active = value;
    this.#paint();
  }

  get hoverable(): boolean {
    return this.style['&:hover'] !== undefined;
  }

  set hoverable(value: boolean) {
    this.style['&:hover'] = value ? { backgroundColor: HOVER_BG } : undefined;
  }

  #paint(): void {
    this.style.color = themeColor(this.#active ? this.#activeTone : 'textDim');
    this.style.bold = this.#active;
  }
}

export function openHostDialog(
  host: TuiDomScreen,
  state: Pick<TUIState, 'activeDialog'>,
  name: NonNullable<TUIState['activeDialog']>,
  dialog: Dialog,
): void {
  host.resetTextSelection();
  dialog.addEventListener(
    'keydown',
    (event) => {
      if (!matchesKey(event.sequence, Key.ctrl('c')) || copiesSelectedText(event)) return;
      if (!host.hasActiveSelection()) return;
      event.preventDefault();
      void host.copyActiveSelectionToClipboard();
      host.resetTextSelection();
    },
    { capture: true },
  );
  dialog.addEventListener('close', () => {
    if (state.activeDialog === name) state.activeDialog = null;
    dialog.remove();
  });
  host.document.root.append(dialog);
  state.activeDialog ??= name;
  dialog.showModal();
}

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
    if (event.defaultPrevented) return;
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
  control.style.paddingLeft = 2;
  control.style.color = themeColor('text');
  control.style.placeholderColor = themeColor('textDim');
  const prompt = new PanelLine('> ');
  prompt.style.position = 'absolute';
  prompt.style.top = 0;
  prompt.style.left = 0;
  prompt.style.userSelect = 'none';
  prompt.style.pointerEvents = 'none';
  const row = new Box();
  row.append(prompt, control);
  return row;
}

export function scrollingFrame(style: ScrollStyle): ScrollView {
  const frame = new ScrollView();
  Object.assign(frame.style, style);
  return frame;
}

export interface FormCardOptions {
  title?: string;
  subtitles?: readonly string[];
  subtitleTone?: ColorToken;
  fields?: readonly Element[];
  hint?: string;
}

export class FormCard extends Box {
  readonly #frame = new ScrollView();
  readonly #title = new PanelLine();
  readonly #subtitleRows = new Box();
  readonly #hint = new KeyHints('textDim', { flexShrink: 0 });
  #subtitles: readonly string[] = [];
  #subtitleTone: ColorToken = 'textDim';
  #fields: readonly Element[] = [];

  constructor(options: FormCardOptions = {}) {
    super();

    this.#frame.style.borderStyle = 'rounded';
    this.#frame.style.borderColor = themeColor('primary');
    this.#frame.style.paddingTop = 1;
    this.#frame.style.paddingBottom = 1;
    this.#frame.style.paddingLeft = 2;
    this.#title.style.color = themeColor('textStrong');
    this.#title.style.bold = true;
    this.append(new PanelGap(), this.#frame, new PanelGap());

    this.title = options.title ?? '';
    this.subtitleTone = options.subtitleTone ?? 'textDim';
    this.subtitles = options.subtitles ?? [];
    this.fields = options.fields ?? [];
    this.hint = options.hint ?? '';
  }

  get title(): string {
    return this.#title.textContent;
  }

  set title(value: string) {
    this.#title.textContent = value;
  }

  get subtitles(): readonly string[] {
    return this.#subtitles;
  }

  set subtitles(value: readonly string[]) {
    if (value.join('\n') === this.#subtitles.join('\n')) return;
    this.#subtitles = value;
    this.#showSubtitles();
  }

  get subtitleTone(): ColorToken {
    return this.#subtitleTone;
  }

  set subtitleTone(value: ColorToken) {
    if (value === this.#subtitleTone) return;
    this.#subtitleTone = value;
    this.#showSubtitles();
  }

  get fields(): readonly Element[] {
    return this.#fields;
  }

  set fields(value: readonly Element[]) {
    this.#fields = value;
    this.#frame.replaceChildren(
      this.#title,
      new PanelGap(),
      this.#subtitleRows,
      new PanelGap(),
      ...value,
      new PanelGap(),
      this.#hint.element,
    );
  }

  get hint(): string {
    return this.#hint.text;
  }

  set hint(value: string) {
    this.#hint.text = value;
  }

  #showSubtitles(): void {
    this.#subtitleRows.replaceChildren(
      ...this.#subtitles.map((line) => {
        const row = new TextBlock(line);
        row.style.color = themeColor(this.#subtitleTone);
        return row;
      }),
    );
  }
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
  readonly root: FormCard;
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
    const root = new FormCard({
      title: this.cardTitle(),
      fields: [promptedRow(control)],
      hint: this.cardFooter(),
    });
    control.addEventListener('input', () => {
      this.clearHint();
      this.syncDom(false);
    });
    bindPanelKeys(
      root,
      (data) => !this.done && (this.handleCancelKey(data) || this.handleSubmitKey(data)),
    );
    return { root };
  }

  protected override syncDom(moveFocus: boolean): void {
    const dom = this.dom;
    if (dom === undefined) return;

    const { lines, tone } = this.cardSubtitleState();
    dom.root.subtitleTone = tone;
    dom.root.subtitles = lines;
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

class TabStripCell extends PanelLine {
  constructor(text = '') {
    super(text);
    this.style.flexShrink = 0;
    this.style.userSelect = 'none';
  }
}

export class DomTabStrip extends Box {
  readonly #options: DomTabStripOptions;
  readonly #separator: string;
  #shown = '';

  constructor(options: DomTabStripOptions) {
    super();

    this.#options = options;
    this.#separator = options.separator ?? ' ';
    this.style.flexDirection = 'row';
    this.style.userSelect = 'none';
    this.addEventListener('wheel', (event) => {
      const { active, onWheelStep } = this.#options;
      if (onWheelStep === undefined || !active()) return;
      if (event.deltaY === 0 || isInOverflowingView(this)) return;
      event.preventDefault();
      onWheelStep(event.deltaY > 0 ? 1 : -1);
    });
  }

  get box(): this {
    return this;
  }

  sync(items: readonly TabStripItem[], activeIndex: number, availableWidth: number): void {
    const width = availableWidth > 0 ? availableWidth : Number.MAX_SAFE_INTEGER;
    const { line, hitRanges } = layoutStyledTabStrip({
      segments: items.map((item) => item.text),
      activeIndex,
      width,
      separator: this.#separator,
      styleMarker: (text) => text,
    });
    const shown = JSON.stringify([activeIndex, width, items, hitRanges]);
    if (shown === this.#shown) return;
    this.#shown = shown;

    const ranges = [...hitRanges];
    const left = line.startsWith('< ') ? ranges.shift() : undefined;
    const right = line.endsWith(' >') ? ranges.pop() : undefined;
    const cells = [
      left === undefined ? new TabStripCell(' ') : this.#createButton('< ', left.index),
    ];
    for (const [position, { index, start, end }] of ranges.entries()) {
      if (position > 0) cells.push(new TabStripCell(this.#separator));
      const item = items[index];
      const text = truncateToWidth(item?.text ?? '', Math.max(1, end - start), '…');
      cells.push(
        index === activeIndex ? createActiveTab(text) : this.#createButton(text, index, item?.tone),
      );
    }
    if (right !== undefined) cells.push(this.#createButton(' >', right.index));
    this.replaceChildren(...cells);
  }

  #createButton(text: string, index: number, tone = this.#options.tone): TabStripCell {
    const button = new TabStripCell(text);
    button.style.color = themeColor(tone);
    button.style['&:hover'] = { backgroundColor: HOVER_BG };
    button.style['&:active'] = { backgroundColor: PRESS_BG };
    button.addEventListener('click', (event) => {
      const { active, shownAt, onSelect } = this.#options;
      if (!active()) return;
      event.preventDefault();
      if (!isSettlingClick(shownAt)) onSelect(index);
    });
    return button;
  }
}

function createActiveTab(text: string): TabStripCell {
  const tab = new TabStripCell(text);
  tab.style.backgroundColor = themeColor('primary');
  tab.style.color = themeColor('primaryForeground');
  tab.style.bold = true;
  return tab;
}
