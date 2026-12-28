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
  eventMap,
  Input as DomInput,
  ScrollView,
  TextArea,
  TextBlock,
  TextControl,
  themeColor,
  TuiCustomEvent,
  withAlpha,
  type Dialog,
  type DomComponent,
  type Element,
  type ElementEventMap,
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

function createGapBox(): Box {
  const gap = new Box();
  gap.style.height = 1;
  return gap;
}

export interface FieldLabelOptions {
  text?: string;
  activeTone?: ColorToken;
  active?: boolean;
  hoverable?: boolean;
}

export class FieldLabel extends TextBlock {
  #activeTone: ColorToken = 'accent';
  #active = false;

  constructor(options: FieldLabelOptions = {}) {
    super();
    this.style.textWrap = 'nowrap';
    this.style.textOverflow = 'ellipsis';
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
  const prompt = new TextBlock('> ');
  prompt.style.textWrap = 'nowrap';
  prompt.style.textOverflow = 'ellipsis';
  prompt.style.position = 'absolute';
  prompt.style.top = 0;
  prompt.style.left = 0;
  prompt.style.userSelect = 'none';
  prompt.style.pointerEvents = 'none';
  const row = new Box();
  row.append(prompt, control);
  return row;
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
  readonly #title = new TextBlock();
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
    this.#title.style.textWrap = 'nowrap';
    this.#title.style.textOverflow = 'ellipsis';
    this.#title.style.color = themeColor('textStrong');
    this.#title.style.bold = true;
    this.append(createGapBox(), this.#frame, createGapBox());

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
      createGapBox(),
      this.#subtitleRows,
      createGapBox(),
      ...value,
      createGapBox(),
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
  tone?: ColorToken;
  separator?: string;
  shownAt?: number;
  disabled?: boolean;
  wheelSteppable?: boolean;
  items?: readonly TabStripItem[];
  activeIndex?: number;
  availableWidth?: number;
}

export interface DomTabStripEventMap extends ElementEventMap {
  tabselect: TuiCustomEvent<{ readonly index: number }>;
  wheelstep: TuiCustomEvent<{ readonly delta: 1 | -1 }>;
}

function isInOverflowingView(element: Element): boolean {
  for (let around = element.parentElement; around !== null; around = around.parentElement) {
    if (around instanceof ScrollView && around.scrollHeight > around.clientHeight) return true;
  }
  return false;
}

function createTabCell(text = ''): TextBlock {
  const cell = new TextBlock(text);
  cell.style.textWrap = 'nowrap';
  cell.style.textOverflow = 'ellipsis';
  cell.style.flexShrink = 0;
  cell.style.userSelect = 'none';
  return cell;
}

export class DomTabStrip extends Box {
  declare readonly [eventMap]: DomTabStripEventMap;

  #tone: ColorToken = 'textMuted';
  #separator = ' ';
  #shownAt = 0;
  #disabled = false;
  #wheelSteppable = false;
  #items: readonly TabStripItem[] = [];
  #activeIndex = 0;
  #availableWidth = 0;
  #shown = '';

  constructor(options: DomTabStripOptions = {}) {
    super();

    this.style.flexDirection = 'row';
    this.style.userSelect = 'none';
    this.addEventListener('wheel', (event) => {
      if (!this.#wheelSteppable || this.#disabled) return;
      if (event.deltaY === 0 || isInOverflowingView(this)) return;
      event.preventDefault();
      const delta: 1 | -1 = event.deltaY > 0 ? 1 : -1;
      this.dispatchEvent(new TuiCustomEvent('wheelstep', { detail: { delta } }));
    });

    this.tone = options.tone ?? 'textMuted';
    this.separator = options.separator ?? ' ';
    this.shownAt = options.shownAt ?? 0;
    this.disabled = options.disabled ?? false;
    this.wheelSteppable = options.wheelSteppable ?? false;
    this.items = options.items ?? [];
    this.activeIndex = options.activeIndex ?? 0;
    this.availableWidth = options.availableWidth ?? 0;
  }

  get tone(): ColorToken {
    return this.#tone;
  }

  set tone(value: ColorToken) {
    if (value === this.#tone) return;
    this.#tone = value;
    this.#render();
  }

  get separator(): string {
    return this.#separator;
  }

  set separator(value: string) {
    if (value === this.#separator) return;
    this.#separator = value;
    this.#render();
  }

  get shownAt(): number {
    return this.#shownAt;
  }

  set shownAt(value: number) {
    this.#shownAt = value;
  }

  get disabled(): boolean {
    return this.#disabled;
  }

  set disabled(value: boolean) {
    if (value === this.#disabled) return;
    this.#disabled = value;
    this.#render();
  }

  get wheelSteppable(): boolean {
    return this.#wheelSteppable;
  }

  set wheelSteppable(value: boolean) {
    this.#wheelSteppable = value;
  }

  get items(): readonly TabStripItem[] {
    return this.#items;
  }

  set items(value: readonly TabStripItem[]) {
    this.#items = value;
    this.#render();
  }

  get activeIndex(): number {
    return this.#activeIndex;
  }

  set activeIndex(value: number) {
    if (value === this.#activeIndex) return;
    this.#activeIndex = value;
    this.#render();
  }

  get availableWidth(): number {
    return this.#availableWidth;
  }

  set availableWidth(value: number) {
    if (value === this.#availableWidth) return;
    this.#availableWidth = value;
    this.#render();
  }

  sync(items: readonly TabStripItem[], activeIndex: number, availableWidth: number): void {
    this.#items = items;
    this.#activeIndex = activeIndex;
    this.#availableWidth = availableWidth;
    this.#render();
  }

  #render(): void {
    if (this.#items.length === 0) {
      if (this.#shown !== '') {
        this.#shown = '';
        this.replaceChildren();
      }
      return;
    }
    const width = this.#availableWidth > 0 ? this.#availableWidth : Number.MAX_SAFE_INTEGER;
    const { line, hitRanges } = layoutStyledTabStrip({
      segments: this.#items.map((item) => item.text),
      activeIndex: this.#activeIndex,
      width,
      separator: this.#separator,
      styleMarker: (text) => text,
    });
    const shown = JSON.stringify([
      this.#activeIndex,
      width,
      this.#tone,
      this.#separator,
      this.#disabled,
      this.#items,
      hitRanges,
    ]);
    if (shown === this.#shown) return;
    this.#shown = shown;

    const ranges = [...hitRanges];
    const left = line.startsWith('< ') ? ranges.shift() : undefined;
    const right = line.endsWith(' >') ? ranges.pop() : undefined;
    const cells = [
      left === undefined ? createTabCell(' ') : this.#createButton('< ', left.index),
    ];
    for (const [position, { index, start, end }] of ranges.entries()) {
      if (position > 0) cells.push(createTabCell(this.#separator));
      const item = this.#items[index];
      const text = truncateToWidth(item?.text ?? '', Math.max(1, end - start), '…');
      cells.push(
        index === this.#activeIndex
          ? createActiveTab(text)
          : this.#createButton(text, index, item?.tone),
      );
    }
    if (right !== undefined) cells.push(this.#createButton(' >', right.index));
    this.replaceChildren(...cells);
  }

  #createButton(text: string, index: number, tone = this.#tone): TextBlock {
    const button = createTabCell(text);
    button.style.color = themeColor(tone);
    if (!this.#disabled) {
      button.style['&:hover'] = { backgroundColor: HOVER_BG };
      button.style['&:active'] = { backgroundColor: PRESS_BG };
    }
    button.addEventListener('click', (event) => {
      if (this.#disabled) return;
      event.preventDefault();
      if (!isSettlingClick(this.#shownAt)) {
        this.dispatchEvent(new TuiCustomEvent('tabselect', { detail: { index } }));
      }
    });
    return button;
  }
}

function createActiveTab(text: string): TextBlock {
  const tab = createTabCell(text);
  tab.style.backgroundColor = themeColor('primary');
  tab.style.color = themeColor('primaryForeground');
  tab.style.bold = true;
  return tab;
}
