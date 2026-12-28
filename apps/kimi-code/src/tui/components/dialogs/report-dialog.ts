import {
  Key,
  matchesKey,
  visibleWidth,
  type TuiDomScreen,
} from '@moonshot-ai/pi-tui';
import {
  Box,
  Dialog,
  ScrollView,
  Span,
  TextBlock,
  themeColor,
  withAlpha,
  type Element,
  type TextBlockStyle,
  type TuiKeyboardEvent,
} from '@moonshot-ai/pi-tui/dom';

import { DECORATION } from '#/tui/components/dialogs/dialog-elements';
import { BRAILLE_SPINNER_FRAMES } from '#/tui/constant/rendering';
import { t } from '#/tui/i18n';
import type { ColorToken } from '#/tui/theme';
import { POINTER_TEXT_ALPHA } from '#/tui/theme/theme';
import type { TUIState } from '#/tui/tui-state';
import { copySelectionWithToast } from '#/tui/utils/copy-selection';
import { SpinnerTicker } from '#/tui/utils/spinner-ticker';

const TITLE_LEFT = 2;
const TAB_GAP = 1;
const MIN_WIDTH = 64;
const MAX_WIDTH = 96;
const TABBED_SIZE = { width: MIN_WIDTH, height: 19 };
const PADDING_X = 2;
const PADDING_Y = 1;
const HOVER_BACKGROUND = withAlpha(themeColor('text'), POINTER_TEXT_ALPHA.hovered);
const PRESSED_BACKGROUND = withAlpha(themeColor('text'), POINTER_TEXT_ALPHA.pressed);

const CONTROL: Partial<TextBlockStyle> = { color: themeColor('textMuted'), bold: false };
const CONTROL_HOVERED: Partial<TextBlockStyle> = { color: themeColor('text') };
const CONTROL_PRESSED: Partial<TextBlockStyle> = { color: themeColor('primary') };
const TAB_SELECTED: Partial<TextBlockStyle> = { color: themeColor('primary'), bold: true };

export interface ReportAction {
  readonly label: string;
  readonly run: () => void;
}

export class SpinnerGlyph extends Span {
  constructor(tone: ColorToken) {
    super(BRAILLE_SPINNER_FRAMES[0]);
    Object.assign(this.style, { color: themeColor(tone), ...DECORATION });
  }
}

export class CopyText extends TextBlock {
  readonly copy: string;
  private readonly tone: ColorToken;

  constructor(text: string, tone: ColorToken, copy = text) {
    super(text);
    this.copy = copy;
    this.tone = tone;
    this.style.color = themeColor(tone);
    this.addEventListener('pointerenter', () => this.hover(true));
    this.addEventListener('pointerleave', () => this.hover(false));
  }

  hover(hovered: boolean): void {
    this.style.underline = hovered || undefined;
  }

  sameAs(other: Element): boolean {
    return (
      other instanceof CopyText &&
      other.textContent === this.textContent &&
      other.copy === this.copy &&
      other.tone === this.tone
    );
  }
}

const shownReports = new WeakMap<TuiDomScreen, ReportDialog>();

export class ReportDialog {
  private readonly host: TuiDomScreen;
  private readonly state: Pick<TUIState, 'activeDialog'>;
  private readonly dialog = new Dialog();
  private readonly view = new ScrollView();
  private readonly heading = new TextBlock('');
  private readonly tabs: readonly TextBlock[];
  private readonly tabListeners: (() => void)[] = [];
  private selected: number;
  private pages: readonly (readonly Element[])[] = [];
  private readonly footer = new TextBlock('');
  private readonly closeButton = new TextBlock(' Esc ');
  private readonly actionButton = new TextBlock();
  private readonly actionLabel = new Span('');
  private readonly ticker = new SpinnerTicker(() => this.tick());
  private glyphs: readonly SpinnerGlyph[] = [];
  private action: ReportAction | undefined;
  private disposeEffect: (() => void) | undefined;
  private closed = false;

  constructor(
    host: TuiDomScreen,
    state: Pick<TUIState, 'activeDialog'>,
    title: string | readonly string[],
    selected = 0,
  ) {
    this.host = host;
    this.state = state;
    this.tabs = typeof title === 'string' ? [] : title.map((label) => new TextBlock(` ${label} `));
    this.selected = selected;
    Object.assign(this.dialog.style, { minWidth: MIN_WIDTH, maxWidth: MAX_WIDTH });
    if (this.tabs.length > 0) Object.assign(this.dialog.style, TABBED_SIZE);
    this.dialog.closeOnOutsideClick = true;
    Object.assign(this.view.style, {
      flexGrow: 1,
      gap: 1,
      borderStyle: 'rounded',
      borderColor: themeColor('primary'),
      paddingTop: PADDING_Y,
      paddingRight: PADDING_X,
      paddingBottom: PADDING_Y,
      paddingLeft: PADDING_X,
      overscrollBehavior: 'contain',
    });
    Object.assign(this.heading.style, {
      position: 'absolute',
      top: 0,
      left: TITLE_LEFT,
      color: themeColor('primary'),
      bold: true,
      userSelect: 'none',
    });
    if (typeof title === 'string') this.setTitle(title);
    let left = TITLE_LEFT;
    for (const tab of this.tabs) {
      Object.assign(tab.style, { position: 'absolute', top: 0, left, userSelect: 'none' });
      left += visibleWidth(tab.textContent) + TAB_GAP;
    }
    this.styleTabs();
    Object.assign(this.closeButton.style, {
      position: 'absolute',
      top: 0,
      right: 2,
      userSelect: 'none',
      ...CONTROL,
    });
    Object.assign(this.footer.style, {
      position: 'absolute',
      bottom: 0,
      left: 2,
      color: themeColor('textMuted'),
      userSelect: 'none',
    });
    const key = new Span('R');
    Object.assign(key.style, { color: themeColor('primary'), bold: true });
    this.actionLabel.style.color = themeColor('text');
    this.actionButton.append(' ', key, this.actionLabel);
    Object.assign(this.actionButton.style, {
      position: 'absolute',
      bottom: 0,
      right: 2,
      userSelect: 'none',
    });
    this.actionButton.hidden = true;
    const titles = this.tabs.length > 0 ? this.tabs : [this.heading];
    this.dialog.append(this.view, ...titles, this.closeButton, this.footer, this.actionButton);
    this.listen();
  }

  get isOpen(): boolean {
    return !this.closed;
  }

  get selectedTab(): number {
    return this.selected;
  }

  setTitle(title: string): void {
    const text = ` ${title} `;
    if (this.heading.textContent === text) return;
    this.heading.textContent = text;
    this.host.requestRender();
  }

  show(pages: readonly (readonly Element[])[]): void {
    const { width } = this.dialog.getBoundingClientRect();
    this.dialog.style.minWidth = Math.max(this.dialog.style.minWidth ?? MIN_WIDTH, width);
    const shown = reuse([...this.view.children], pages[this.selected] ?? []);
    this.pages = pages.map((page, index) => (index === this.selected ? shown : page));
    reconcileBoxChildren(this.view, shown);
    this.glyphs = this.pages.flat().flatMap((element) => instancesOf(SpinnerGlyph, element));
    if (this.glyphs.length > 0 && !this.closed) this.ticker.start();
    else this.ticker.stop();
    this.host.requestRender();
  }

  setAction(action: ReportAction | undefined): void {
    this.action = action;
    const label = action === undefined ? '' : ` ${action.label} `;
    if (this.actionButton.hidden === (action === undefined) && this.actionLabel.textContent === label) return;
    this.actionButton.hidden = action === undefined;
    this.actionButton.style.backgroundColor = undefined;
    this.actionLabel.textContent = label;
    this.host.requestRender();
  }

  addEventListener(type: 'close' | 'tabchange', listener: () => void): void {
    if (type === 'tabchange') this.tabListeners.push(listener);
    else this.dialog.addEventListener(type, listener);
  }

  open(): void {
    const { host, state } = this;
    shownReports.get(host)?.dialog.close();
    shownReports.set(host, this);
    host.resetTextSelection();
    if (state.activeDialog === null) state.activeDialog = 'report';
    host.document.root.append(this.dialog);
    this.dialog.showModal();
    this.disposeEffect = host.addLayoutEffect(() => this.afterLayout());
  }

  close(): void {
    this.dialog.close();
  }

  private listen(): void {
    const close = this.closeButton;
    close.addEventListener('pointerenter', () => Object.assign(close.style, CONTROL_HOVERED));
    close.addEventListener('pointerleave', () => Object.assign(close.style, CONTROL));
    close.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      Object.assign(close.style, CONTROL_PRESSED);
    });
    close.addEventListener('pointerup', () => Object.assign(close.style, CONTROL_HOVERED));
    close.addEventListener('click', () => this.dialog.close());
    const action = this.actionButton;
    action.addEventListener('pointerenter', () => {
      action.style.backgroundColor = HOVER_BACKGROUND;
    });
    action.addEventListener('pointerleave', () => {
      action.style.backgroundColor = undefined;
    });
    action.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      action.style.backgroundColor = PRESSED_BACKGROUND;
    });
    action.addEventListener('pointerup', () => {
      action.style.backgroundColor = HOVER_BACKGROUND;
    });
    action.addEventListener('click', () => this.action?.run());
    this.tabs.forEach((tab, index) => {
      const idle = (): boolean => index !== this.selected;
      tab.addEventListener('pointerenter', () => {
        if (idle()) Object.assign(tab.style, CONTROL_HOVERED);
      });
      tab.addEventListener('pointerleave', () => {
        if (idle()) Object.assign(tab.style, CONTROL);
      });
      tab.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        if (idle()) Object.assign(tab.style, CONTROL_PRESSED);
      });
      tab.addEventListener('click', () => this.selectTab(index));
    });
    this.view.addEventListener('click', ({ target }) => {
      if (target instanceof CopyText && !this.host.hasActiveSelection()) {
        void copySelectionWithToast(this.host, target.copy);
      }
    });
    this.dialog.addEventListener('keydown', (event) => this.handleKeyDown(event));
    this.dialog.addEventListener('close', () => this.dispose());
  }

  private handleKeyDown(event: TuiKeyboardEvent): void {
    const { sequence } = event;
    if (matchesKey(sequence, Key.ctrl('c'))) {
      event.preventDefault();
      if (this.host.hasActiveSelection()) {
        void this.host.copyActiveSelectionToClipboard();
        this.host.resetTextSelection();
        this.host.requestRender();
        return;
      }
      this.dialog.close();
      return;
    }
    if (
      this.action !== undefined &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.metaKey &&
      event.key.toLowerCase() === 'r'
    ) {
      event.preventDefault();
      this.action.run();
      return;
    }
    const step = tabStep(sequence);
    if (step !== 0 && this.tabs.length > 1) {
      event.preventDefault();
      this.selectTab((this.selected + step + this.tabs.length) % this.tabs.length);
      return;
    }
    const { view } = this;
    const page = Math.max(1, view.clientHeight - 2 * PADDING_Y - 1);
    if (matchesKey(sequence, Key.up)) {
      event.preventDefault();
      view.scrollTop -= 1;
    } else if (matchesKey(sequence, Key.down)) {
      event.preventDefault();
      view.scrollTop += 1;
    } else if (matchesKey(sequence, Key.pageUp)) {
      event.preventDefault();
      view.scrollTop -= page;
    } else if (matchesKey(sequence, Key.pageDown)) {
      event.preventDefault();
      view.scrollTop += page;
    } else if (matchesKey(sequence, Key.home)) {
      event.preventDefault();
      view.scrollTop = 0;
    } else if (matchesKey(sequence, Key.end)) {
      event.preventDefault();
      view.scrollTop = view.scrollHeight;
    }
  }

  private selectTab(index: number): void {
    if (index === this.selected) return;
    const hidden = this.pages[this.selected] ?? [];
    for (const text of hidden.flatMap((element) => instancesOf(CopyText, element))) text.hover(false);
    this.selected = index;
    this.styleTabs();
    this.host.resetTextSelection();
    this.view.replaceChildren(...(this.pages[index] ?? []));
    this.view.scrollTop = 0;
    for (const listener of this.tabListeners) listener();
    this.host.requestRender();
  }

  private styleTabs(): void {
    this.tabs.forEach((tab, index) => Object.assign(tab.style, index === this.selected ? TAB_SELECTED : CONTROL));
  }

  private tick(): void {
    const frame = this.ticker.current;
    for (const glyph of this.glyphs) glyph.textContent = frame;
    this.host.requestRender();
  }

  private afterLayout(): void {
    const { view } = this;
    const hidden = Math.max(0, view.scrollHeight - view.clientHeight - view.scrollTop);
    let footer = '';
    if (hidden > 0) {
      footer = t({ en: ` ▼ ${hidden} more · ↑↓ scroll `, zh: ` ▼ 还有 ${hidden} 行 · ↑↓ 滚动 ` });
    } else if (view.scrollHeight > view.clientHeight) {
      footer = t({ en: ' ↑↓ scroll ', zh: ' ↑↓ 滚动 ' });
    }
    if (this.footer.textContent !== footer) {
      this.footer.textContent = footer;
      this.host.requestRender();
    }
  }

  private dispose(): void {
    this.closed = true;
    this.ticker.dispose();
    this.disposeEffect?.();
    this.disposeEffect = undefined;
    if (shownReports.get(this.host) === this) shownReports.delete(this.host);
    if (this.state.activeDialog === 'report') this.state.activeDialog = null;
    this.dialog.remove();
    this.host.requestRender();
  }
}

function reconcileBoxChildren(box: Box, desired: readonly Element[]): void {
  const desiredSet = new Set(desired);
  for (const child of box.children.slice()) {
    if (!desiredSet.has(child)) child.remove();
  }
  for (let index = 0; index < desired.length; index++) {
    const child = desired[index]!;
    const current = box.children[index];
    if (current !== child) box.insertBefore(child, current ?? null);
  }
}

function reuse(current: readonly Element[], next: readonly Element[]): Element[] {
  const kept = new Set<Element>();
  const equal = next.map((element, index) => {
    const old = [current[index], ...current].find(
      (candidate) => candidate !== undefined && !kept.has(candidate) && sameTree(candidate, element),
    );
    if (old !== undefined) kept.add(old);
    return old;
  });
  return next.map((element, index) => {
    const same = equal[index];
    if (same !== undefined) return same;
    const old = current[index];
    if (old === undefined || kept.has(old) || !(old instanceof Box) || !sameNode(old, element)) return element;
    kept.add(old);
    reconcileBoxChildren(old, reuse([...old.children], [...element.children]));
    return old;
  });
}

function sameTree(a: Element, b: Element): boolean {
  if (a instanceof CopyText) return a.sameAs(b);
  if (!sameNode(a, b) || a.children.length !== b.children.length) return false;
  if ((a instanceof TextBlock || a instanceof Span) && a.textContent !== (b as TextBlock | Span).textContent) return false;
  if (a instanceof Span && a.href !== (b as Span).href) return false;
  return a.children.every((child, index) => sameTree(child, b.children[index]!));
}

function sameNode(a: Element, b: Element): boolean {
  return a.constructor === b.constructor && a.hidden === b.hidden && JSON.stringify(a.style) === JSON.stringify(b.style);
}

function instancesOf<T extends Element>(type: abstract new (...args: never[]) => T, element: Element): T[] {
  return element instanceof type ? [element] : element.children.flatMap((child) => instancesOf(type, child));
}

function tabStep(data: string): number {
  if (matchesKey(data, Key.tab) || matchesKey(data, Key.right)) return 1;
  if (matchesKey(data, Key.shift('tab')) || matchesKey(data, Key.left)) return -1;
  return 0;
}
