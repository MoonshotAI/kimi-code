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
  TextArea,
  TextBlock,
  TextControl,
  themeColor,
  withAlpha,
  type DomComponent,
  type Element,
  type ThemeColor,
  type TuiKeyboardEvent,
} from '@moonshot-ai/pi-tui/dom';

import {
  DockSection,
  mouseTarget,
  type DockLayout,
  type DockPart,
} from '#/tui/components/chrome/dock-section';
import { normalizeCapsLockedCtrl } from '#/tui/components/editor/custom-editor';
import { currentTheme, type ColorToken } from '#/tui/theme';
import { POINTER_TEXT_ALPHA } from '#/tui/theme/theme';
import { focusOnUnfocusedMouse } from '#/tui/utils/mouse-hit-test';
import { layoutStyledTabStrip } from '#/tui/utils/tab-strip';
import { isSettlingClick } from '#/tui/utils/terminal-focus';

import { blankRow, fadeUnlessFocused, showText, singleLine, span } from './dialog-elements';
import { ElementButtons } from './element-button';

export function tokenThemeColor(token: ColorToken | 'onPrimary'): ThemeColor {
  return themeColor(token);
}

export const HOVER_BG = withAlpha(tokenThemeColor('text'), POINTER_TEXT_ALPHA.hovered);
export const PRESS_BG = withAlpha(tokenThemeColor('text'), POINTER_TEXT_ALPHA.pressed);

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

const SHIFT_ENTER_LEGACY = '\u001B\r';
const SHIFT_ENTER_CSI = '\u001B[13;2~';

export function isLegacyShiftEnter(sequence: string): boolean {
  return sequence === SHIFT_ENTER_LEGACY || sequence === SHIFT_ENTER_CSI;
}

export function isMultilineNewlineKey(sequence: string): boolean {
  return (
    sequence === '\n' ||
    isLegacyShiftEnter(sequence) ||
    matchesKey(sequence, Key.ctrl('j')) ||
    matchesKey(sequence, 'shift+enter')
  );
}

export function isCancelKeySequence(data: string): boolean {
  return (
    matchesKey(data, Key.escape) ||
    matchesKey(data, Key.ctrl('c')) ||
    matchesKey(data, Key.ctrl('d'))
  );
}

export function isCancelKeyEvent(event: TuiKeyboardEvent): boolean {
  const { sequence, target } = event;
  const hasControlSelection =
    target instanceof TextControl && target.selectionStart < target.selectionEnd;
  if (hasControlSelection && (matchesKey(sequence, Key.ctrl('c')) || matchesKey(sequence, Key.escape))) {
    return false;
  }
  return isCancelKeySequence(sequence);
}

export function handleDockCommonKeyDown(
  event: TuiKeyboardEvent,
  options: {
    readonly onFocusUpdates?: () => boolean;
    readonly onCancel: () => void;
    readonly onToggleToolOutput?: () => void;
    readonly allowScroll?: boolean;
    readonly onScroll: (lines: number) => void;
  },
): boolean {
  if (
    matchesKey(normalizeCapsLockedCtrl(event.sequence), Key.ctrl('n')) &&
    options.onFocusUpdates?.() === true
  ) {
    event.preventDefault();
    return true;
  }
  if (isCancelKeyEvent(event)) {
    event.preventDefault();
    options.onCancel();
    return true;
  }
  if (matchesKey(event.sequence, Key.ctrl('o'))) {
    event.preventDefault();
    options.onToggleToolOutput?.();
    return true;
  }
  if (
    (options.allowScroll ?? true) &&
    (matchesKey(event.sequence, 'shift+up') || matchesKey(event.sequence, 'shift+down'))
  ) {
    event.preventDefault();
    options.onScroll(matchesKey(event.sequence, 'shift+up') ? -1 : 1);
    return true;
  }
  return false;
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
    if (target.isConnected && !target.isFocused) target.focus();
    return;
  }
  for (const entry of entries) {
    if (entry.element.isFocused) entry.element.blur();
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
    this.syncDomFocusCursor();
    this.onFocusStateChanged(focused);
    this.syncDom(false);
  }

  protected get isFocused(): boolean {
    return this.focusState;
  }

  protected syncDockSurface(focusedBorderToken: ColorToken, termFocused: boolean): void {
    const dom = this.dom;
    if (dom === undefined) return;
    const active = this.focusState && termFocused;
    const borderColor = tokenThemeColor(this.focusState ? focusedBorderToken : 'border');
    dom.head.style.borderColor = borderColor;
    dom.foot.style.borderColor = borderColor;
    fadeUnlessFocused(dom.head, active);
    fadeUnlessFocused(dom.body, active);
    fadeUnlessFocused(dom.foot, active);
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

export interface PromptedControl<TControl extends DomInput | TextArea> {
  readonly row: Box;
  readonly prompt: TextBlock;
  readonly control: TControl;
}

export function createPromptedControl<TControl extends DomInput | TextArea>(
  control: TControl,
  onPressRow?: () => void,
): PromptedControl<TControl> {
  const prompt = singleLine('> ', {
    color: tokenThemeColor('textDim'),
    flexShrink: 0,
    userSelect: 'none',
  });
  Object.assign(control.style, {
    flexGrow: 1,
    flexBasis: 0,
    minWidth: 1,
    color: tokenThemeColor('text'),
    placeholderColor: tokenThemeColor('textDim'),
  });
  const row = new Box();
  row.style.flexDirection = 'row';
  row.append(prompt, control);
  row.addEventListener('pointerdown', (event) => {
    if (event.button !== 'left') return;
    onPressRow?.();
    if (event.target !== control && control.isConnected) {
      control.focus();
    }
  });
  return { row, prompt, control };
}

export interface FormCardShell {
  readonly root: Box;
  readonly card: Box;
  readonly title: TextBlock;
  readonly subtitleBox: Box;
  readonly footer: TextBlock;
  shownSubtitles: string;
}

export function createFormCardShell(
  titleText: string,
  bodyChildren: readonly Element[],
): FormCardShell {
  const root = new Box();
  const card = new Box();
  Object.assign(card.style, {
    borderStyle: 'rounded',
    borderColor: tokenThemeColor('primary'),
    paddingTop: 1,
    paddingBottom: 1,
    paddingLeft: 2,
    paddingRight: 2,
  });
  const title = singleLine(titleText, { color: tokenThemeColor('textStrong'), bold: true });
  const subtitleBox = new Box();
  const footer = singleLine('', { color: tokenThemeColor('textDim'), userSelect: 'none' });
  card.append(
    title,
    blankRow(),
    subtitleBox,
    blankRow(),
    ...bodyChildren,
    blankRow(),
    footer,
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
    ...lines.map((line) => singleLine(line, { color: tokenThemeColor(tone) })),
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

export interface LegacyValueInput {
  focused: boolean;
  getValue(): string;
  setValue(value: string): void;
  handleInput(data: string): void;
  invalidate(): void;
}

export interface SingleFieldCardDom<TControl extends DomInput | TextArea> {
  readonly root: Box;
  readonly shell: FormCardShell;
  readonly field: PromptedControl<TControl>;
}

export abstract class SingleFieldCardDialog<
  TControl extends DomInput | TextArea,
> extends FormDialogContainer<SingleFieldCardDom<TControl>> {
  protected done = false;

  protected abstract legacyInput(): LegacyValueInput;
  protected abstract cardTitle(): string;
  protected abstract cardFooter(): string;
  protected abstract cardSubtitleState(): {
    readonly lines: readonly string[];
    readonly tone: ColorToken;
  };
  protected abstract clearHintState(): void;
  protected abstract cancelDialog(): void;
  protected abstract buildControl(): TControl;
  protected abstract bindDomEvents(control: TControl, shell: FormCardShell): void;

  handleInput(data: string): void {
    if (this.done) return;
    if (isCancelKeySequence(data)) {
      this.cancelDialog();
      this.syncDom(false);
      return;
    }
    this.clearHintState();
    const legacy = this.legacyInput();
    legacy.handleInput(data);
    if (this.dom !== undefined && this.dom.field.control.value !== legacy.getValue()) {
      this.dom.field.control.value = legacy.getValue();
    }
    this.syncDom(false);
  }

  override invalidate(): void {
    super.invalidate();
    this.legacyInput().invalidate();
    this.syncDom(false);
  }

  protected override createDom(): SingleFieldCardDom<TControl> {
    const control = this.buildControl();
    control.autoFocus = true;
    const initial = this.legacyInput().getValue();
    if (initial.length > 0) {
      control.value = initial;
    }
    const field = createPromptedControl(control);
    const shell = createFormCardShell(this.cardTitle(), [field.row]);
    showText(shell.footer, this.cardFooter());

    control.addEventListener('input', () => {
      this.clearHintState();
      this.legacyInput().setValue(control.value);
      this.syncDom(false);
    });

    this.bindDomEvents(control, shell);
    return { root: shell.root, shell, field };
  }

  protected override syncDom(moveFocus: boolean): void {
    const dom = this.dom;
    if (dom === undefined) return;
    const active = this.isFocused && !this.done;
    fadeUnlessFocused(dom.root, active);
    const sub = this.cardSubtitleState();
    syncCardSubtitles(dom.shell, sub.lines, sub.tone);
    syncControlFocus([{ element: dom.field.control, active: !this.done }], moveFocus && active);
  }
}

export interface TabStripItem {
  readonly text: string;
  readonly tone?: ColorToken;
}

export interface DomTabStripOptions {
  readonly separator?: string;
  readonly shownAt: number;
  readonly active: () => boolean;
  readonly onSelect: (index: number) => void;
  readonly onWheelStep?: (delta: 1 | -1) => void;
}

export class DomTabStrip {
  readonly box = new Box();
  private readonly buttons: ElementButtons;
  private readonly isActive: () => boolean;
  private readonly separator: string;
  private readonly shownAt: number;
  private readonly onSelect: (index: number) => void;
  private activeBlock: TextBlock | undefined;
  private renderedKey = '';

  constructor(options: DomTabStripOptions) {
    this.isActive = options.active;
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
        if (!options.active() || event.deltaY === 0) return;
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
      ...items.map((item) => `${item.text}:${item.tone ?? 'textDim'}`),
      ...strip.hitRanges.map((r) => `${String(r.index)}@${String(r.start)}-${String(r.end)}`),
    ].join('|');
    if (key === this.renderedKey) {
      this.buttons.refresh();
      if (this.activeBlock !== undefined) {
        this.activeBlock.style.cursor = this.isActive() ? 'pointer' : undefined;
      }
      return;
    }
    this.renderedKey = key;
    this.buttons.clear();
    this.activeBlock = undefined;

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
        block.style.color = tokenThemeColor('textDim');
        this.buttons.set(`marker:${String(rangeIdx)}`, block, () => {
          if (!isSettlingClick(this.shownAt)) this.onSelect(range.index);
        });
      } else {
        const item = items[range.index];
        const budget = Math.max(1, range.end - range.start);
        const shownText = truncateToWidth(item?.text ?? '', budget, '…');
        if (range.index === activeIndex) {
          block.style.cursor = this.isActive() ? 'pointer' : undefined;
          this.activeBlock = block;
          block.append(
            span(shownText, {
              backgroundColor: tokenThemeColor('primary'),
              color: tokenThemeColor('onPrimary'),
              bold: true,
            }),
          );
        } else {
          showText(block, shownText);
          block.style.color = tokenThemeColor(item?.tone ?? 'textDim');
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
