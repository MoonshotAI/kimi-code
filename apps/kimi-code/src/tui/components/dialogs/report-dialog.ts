import { Key, matchesKey, type TuiDomScreen } from '@moonshot-ai/pi-tui';
import {
  Box,
  Dialog,
  eventMap,
  ResizeObserver,
  ScrollView,
  Span,
  TextBlock,
  themeColor,
  TuiCustomEvent,
  type DialogEventMap,
  type Element,
  type TuiDocument,
  type TuiKeyboardEvent,
} from '@moonshot-ai/pi-tui/dom';

import { Toast } from '#/tui/components/chrome/toast';
import { CONTROL_ACTIVE_BG, CONTROL_HOVER_BG } from '#/tui/components/ui/styles';
import { BRAILLE_SPINNER_FRAMES } from '#/tui/constant/rendering';
import { t } from '#/tui/i18n';
import type { ColorToken } from '#/tui/theme';
import type { TUIState } from '#/tui/tui-state';
import { copySelection } from '#/tui/utils/copy-selection';
import { SpinnerTicker } from '#/tui/utils/spinner-ticker';

import { PointerPressTracker } from './dialog-elements';
import { openHostDialog } from './form-elements';

const FRAME_INSET = 2;
const MIN_WIDTH = 64;
const MAX_WIDTH = 96;
const TABBED_WIDTH = 64;
const TABBED_HEIGHT = 19;
const PADDING_X = 2;
const PADDING_Y = 1;
const COPY_FAILED_TOAST_MS = 5000;

export interface SpinnerGlyphOptions {
  tone?: ColorToken;
}

export class SpinnerGlyph extends Span {
  #tone: ColorToken = 'primary';

  constructor(options: SpinnerGlyphOptions = {}) {
    super(BRAILLE_SPINNER_FRAMES[0]);
    this.style.userSelect = 'none';
    this.style.pointerEvents = 'none';
    this.tone = options.tone ?? 'primary';
  }

  get tone(): ColorToken {
    return this.#tone;
  }

  set tone(value: ColorToken) {
    this.#tone = value;
    this.style.color = themeColor(value);
  }
}

export interface CopyTextOptions {
  text?: string;
  tone?: ColorToken;
  copy?: string;
}

export class CopyText extends TextBlock {
  #tone: ColorToken = 'text';
  #copy: string | undefined;

  constructor(options: CopyTextOptions = {}) {
    super();
    this.style['&:hover'] = { underline: true };
    this.text = options.text ?? '';
    this.tone = options.tone ?? 'text';
    this.#copy = options.copy;
  }

  get text(): string {
    return this.textContent;
  }

  set text(value: string) {
    this.textContent = value;
  }

  get tone(): ColorToken {
    return this.#tone;
  }

  set tone(value: ColorToken) {
    this.#tone = value;
    this.style.color = themeColor(value);
  }

  get copy(): string {
    return this.#copy ?? this.text;
  }

  set copy(value: string) {
    this.#copy = value;
  }
}

export interface ReportDialogOptions {
  title?: string;
  tabs?: readonly string[];
  selectedTab?: number;
  pages?: readonly (readonly Element[])[];
  actionLabel?: string;
}

export interface ReportDialogEventMap extends DialogEventMap {
  tabchange: TuiCustomEvent<{ readonly index: number }>;
  actioninvoke: TuiCustomEvent<undefined>;
}

const connectedReports = new WeakMap<TuiDocument, ReportDialog>();

export class ReportDialog extends Dialog {
  declare readonly [eventMap]: ReportDialogEventMap;

  readonly #view = new ScrollView();
  readonly #page = new Box();
  readonly #heading = new TextBlock();
  readonly #tabBar = new Box();
  readonly #closeButton = new TextBlock(' Esc ');
  readonly #scrollHint = new TextBlock();
  readonly #actionButton = new TextBlock();
  readonly #actionText = new Span('');
  readonly #press = new PointerPressTracker();
  readonly #ticker = new SpinnerTicker(() => {
    for (const glyph of this.#glyphs) glyph.textContent = this.#ticker.current;
  });
  #glyphs: readonly SpinnerGlyph[] = [];
  #sizeObserver: ResizeObserver | null = null;
  #document: TuiDocument | null = null;
  #title = '';
  #tabs: readonly string[] = [];
  #selectedTab = 0;
  #pages: readonly (readonly Element[])[] = [];
  #actionLabel = '';

  constructor(options: ReportDialogOptions = {}) {
    super();

    this.closeOnOutsideClick = true;
    this.style.minWidth = MIN_WIDTH;
    this.style.maxWidth = MAX_WIDTH;

    this.#view.style.flexGrow = 1;
    this.#view.style.borderStyle = 'rounded';
    this.#view.style.borderColor = themeColor('primary');
    this.#view.style.paddingTop = PADDING_Y;
    this.#view.style.paddingRight = PADDING_X;
    this.#view.style.paddingBottom = PADDING_Y;
    this.#view.style.paddingLeft = PADDING_X;
    this.#view.style.overscrollBehavior = 'contain';
    this.#page.style.gap = 1;
    this.#view.append(this.#page);

    this.#heading.style.position = 'absolute';
    this.#heading.style.top = 0;
    this.#heading.style.left = FRAME_INSET;
    this.#heading.style.color = themeColor('primary');
    this.#heading.style.bold = true;
    this.#heading.style.userSelect = 'none';

    this.#tabBar.style.position = 'absolute';
    this.#tabBar.style.top = 0;
    this.#tabBar.style.left = FRAME_INSET;
    this.#tabBar.style.flexDirection = 'row';
    this.#tabBar.style.gap = 1;
    this.#tabBar.style.userSelect = 'none';

    this.#closeButton.style.position = 'absolute';
    this.#closeButton.style.top = 0;
    this.#closeButton.style.right = FRAME_INSET;
    this.#closeButton.style.userSelect = 'none';
    styleFrameControl(this.#closeButton);

    this.#scrollHint.style.position = 'absolute';
    this.#scrollHint.style.bottom = 0;
    this.#scrollHint.style.left = FRAME_INSET;
    this.#scrollHint.style.color = themeColor('textMuted');
    this.#scrollHint.style.userSelect = 'none';

    const actionKey = new Span('R');
    actionKey.style.color = themeColor('primary');
    actionKey.style.bold = true;
    this.#actionText.style.color = themeColor('text');
    this.#actionButton.append(' ', actionKey, this.#actionText);
    this.#actionButton.style.position = 'absolute';
    this.#actionButton.style.bottom = 0;
    this.#actionButton.style.right = FRAME_INSET;
    this.#actionButton.style.userSelect = 'none';
    this.#actionButton.style['&:hover'] = { backgroundColor: CONTROL_HOVER_BG };
    this.#actionButton.style['&:active'] = { backgroundColor: CONTROL_ACTIVE_BG };

    this.append(
      this.#view,
      this.#heading,
      this.#tabBar,
      this.#closeButton,
      this.#scrollHint,
      this.#actionButton,
    );

    this.#press.watch(this.#view);
    this.#view.addEventListener('click', (event) => {
      if (
        event.target instanceof CopyText &&
        event.detail === 1 &&
        this.#press.isPlainClick(event)
      ) {
        void this.#copy(event.target.copy);
      }
    });
    this.#view.addEventListener('scroll', () => {
      this.#syncScrollHint();
    });
    this.#closeButton.addEventListener('click', () => {
      this.close();
    });
    this.#actionButton.addEventListener('click', () => {
      this.#invokeAction();
    });
    this.addEventListener('keydown', (event) => {
      if (!event.defaultPrevented && this.#handleKey(event)) event.preventDefault();
    });

    this.title = options.title ?? '';
    this.tabs = options.tabs ?? [];
    this.selectedTab = options.selectedTab ?? 0;
    this.pages = options.pages ?? [];
    this.actionLabel = options.actionLabel ?? '';
  }

  get title(): string {
    return this.#title;
  }

  set title(value: string) {
    this.#title = value;
    this.#heading.textContent = value === '' ? '' : ` ${value} `;
  }

  get tabs(): readonly string[] {
    return this.#tabs;
  }

  set tabs(value: readonly string[]) {
    this.#tabs = [...value];
    const tabbed = value.length > 0;
    this.style.width = tabbed ? TABBED_WIDTH : undefined;
    this.style.height = tabbed ? TABBED_HEIGHT : undefined;
    this.#heading.hidden = tabbed;
    this.#tabBar.hidden = !tabbed;
    this.#tabBar.replaceChildren(
      ...value.map((label, index) => {
        const tab = new TextBlock(` ${label} `);
        tab.addEventListener('click', () => {
          this.#requestTab(index);
        });
        return tab;
      }),
    );
    this.#styleTabs();
  }

  get selectedTab(): number {
    return this.#selectedTab;
  }

  set selectedTab(value: number) {
    if (value === this.#selectedTab) return;
    this.#selectedTab = value;
    this.#styleTabs();
    this.#page.replaceChildren(...(this.#pages[value] ?? []));
    this.#view.scrollTop = 0;
  }

  get pages(): readonly (readonly Element[])[] {
    return this.#pages;
  }

  set pages(value: readonly (readonly Element[])[]) {
    const { width } = this.getBoundingClientRect();
    this.style.minWidth = Math.max(this.style.minWidth ?? MIN_WIDTH, width);
    const shown = reuse([...this.#page.children], value[this.#selectedTab] ?? []);
    this.#pages = value.map((page, index) => (index === this.#selectedTab ? shown : page));
    reconcileChildren(this.#page, shown);
    this.#glyphs = this.#pages.flat().flatMap((element) => spinnerGlyphs(element));
    this.#syncTicker();
  }

  get actionLabel(): string {
    return this.#actionLabel;
  }

  set actionLabel(value: string) {
    this.#actionLabel = value;
    this.#actionButton.hidden = value === '';
    this.#actionText.textContent = ` ${value} `;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    const document = this.ownerDocument;
    if (document === null) return;
    connectedReports.get(document)?.close();
    connectedReports.set(document, this);
    this.#document = document;
    this.#sizeObserver = new ResizeObserver(() => {
      this.#syncScrollHint();
    });
    this.#sizeObserver.observe(this.#view);
    this.#sizeObserver.observe(this.#page);
    this.#syncTicker();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#ticker.stop();
    this.#sizeObserver?.disconnect();
    this.#sizeObserver = null;
    if (this.#document !== null && connectedReports.get(this.#document) === this) {
      connectedReports.delete(this.#document);
    }
    this.#document = null;
  }

  #handleKey(event: TuiKeyboardEvent): boolean {
    const { sequence } = event;
    if (matchesKey(sequence, Key.ctrl('c'))) {
      this.close();
      return true;
    }
    const modified = event.ctrlKey || event.altKey || event.metaKey;
    if (this.#actionLabel !== '' && !modified && event.key.toLowerCase() === 'r') {
      this.#invokeAction();
      return true;
    }
    const step = tabStep(sequence);
    if (step !== 0 && this.#tabs.length > 1) {
      this.#requestTab((this.#selectedTab + step + this.#tabs.length) % this.#tabs.length);
      return true;
    }
    const top = this.#scrollTarget(sequence);
    if (top === undefined) return false;
    this.#view.scrollTop = top;
    return true;
  }

  #scrollTarget(sequence: string): number | undefined {
    const view = this.#view;
    const page = Math.max(1, view.clientHeight - 2 * PADDING_Y - 1);
    if (matchesKey(sequence, Key.up)) return view.scrollTop - 1;
    if (matchesKey(sequence, Key.down)) return view.scrollTop + 1;
    if (matchesKey(sequence, Key.pageUp)) return view.scrollTop - page;
    if (matchesKey(sequence, Key.pageDown)) return view.scrollTop + page;
    if (matchesKey(sequence, Key.home)) return 0;
    if (matchesKey(sequence, Key.end)) return view.scrollHeight;
    return undefined;
  }

  #requestTab(index: number): void {
    if (index === this.#selectedTab) return;
    this.selectedTab = index;
    this.dispatchEvent(new TuiCustomEvent('tabchange', { detail: { index } }));
  }

  #invokeAction(): void {
    this.dispatchEvent(new TuiCustomEvent('actioninvoke', { detail: undefined }));
  }

  #styleTabs(): void {
    for (const [index, tab] of this.#tabBar.children.entries()) {
      if (tab instanceof TextBlock) styleFrameControl(tab, index === this.#selectedTab);
    }
  }

  #syncTicker(): void {
    if (this.isConnected && this.#glyphs.length > 0) this.#ticker.start();
    else this.#ticker.stop();
  }

  #syncScrollHint(): void {
    const { scrollHeight, clientHeight, scrollTop } = this.#view;
    const below = Math.max(0, scrollHeight - clientHeight - scrollTop);
    if (below > 0) {
      this.#scrollHint.textContent = t({
        en: ` ▼ ${below} more · ↑↓ scroll `,
        zh: ` ▼ 还有 ${below} 行 · ↑↓ 滚动 `,
      });
    } else if (scrollHeight > clientHeight) {
      this.#scrollHint.textContent = t({ en: ' ↑↓ scroll ', zh: ' ↑↓ 滚动 ' });
    } else {
      this.#scrollHint.textContent = '';
    }
  }

  async #copy(text: string): Promise<void> {
    const document = this.ownerDocument;
    const result = await copySelection(text);
    if (document === null) return;
    const toast =
      result === true
        ? new Toast({ message: t({ en: 'Copied!', zh: '已复制' }) })
        : new Toast({ message: result, duration: COPY_FAILED_TOAST_MS });
    document.root.append(toast);
    toast.show();
  }
}

export function openReportDialog(
  host: TuiDomScreen,
  state: Pick<TUIState, 'activeDialog'>,
  options: ReportDialogOptions = {},
): ReportDialog {
  const dialog = new ReportDialog(options);
  dialog.addEventListener('tabchange', () => {
    host.resetTextSelection();
  });
  openHostDialog(host, state, 'report', dialog);
  return dialog;
}

function styleFrameControl(control: TextBlock, selected = false): void {
  control.style.color = themeColor(selected ? 'primary' : 'textMuted');
  control.style.bold = selected;
  control.style['&:hover'] = selected ? undefined : { color: themeColor('text') };
  control.style['&:active'] = selected ? undefined : { color: themeColor('primary') };
}

function reconcileChildren(box: Box, desired: readonly Element[]): void {
  const kept = new Set(desired);
  for (const child of box.children.filter((child) => !kept.has(child))) child.remove();
  for (const [index, child] of desired.entries()) {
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
    reconcileChildren(old, reuse([...old.children], [...element.children]));
    return old;
  });
}

function sameTree(a: Element, b: Element): boolean {
  if (!sameNode(a, b) || a.children.length !== b.children.length) return false;
  if ((a instanceof TextBlock || a instanceof Span) && a.textContent !== (b as TextBlock | Span).textContent) return false;
  if (a instanceof Span && a.href !== (b as Span).href) return false;
  if (a instanceof CopyText && a.copy !== (b as CopyText).copy) return false;
  return a.children.every((child, index) => sameTree(child, b.children[index]!));
}

function sameNode(a: Element, b: Element): boolean {
  return a.constructor === b.constructor && a.hidden === b.hidden && JSON.stringify(a.style) === JSON.stringify(b.style);
}

function spinnerGlyphs(element: Element): SpinnerGlyph[] {
  if (element instanceof SpinnerGlyph) return [element];
  return element.children.flatMap((child) => spinnerGlyphs(child));
}

function tabStep(sequence: string): number {
  if (matchesKey(sequence, Key.tab) || matchesKey(sequence, Key.right)) return 1;
  if (matchesKey(sequence, Key.shift('tab')) || matchesKey(sequence, Key.left)) return -1;
  return 0;
}
