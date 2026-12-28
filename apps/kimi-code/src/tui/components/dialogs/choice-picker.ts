import {
  matchesKey,
  Key,
  truncateToWidth,
  type Focusable,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  eventMap,
  renderElementToAnsiLines,
  ScrollView,
  Span,
  spansFromAnsi,
  TextBlock,
  themeColor,
  TuiCustomEvent,
  type DomComponent,
  type Element,
  type ElementEventMap,
  type TuiWheelEvent,
} from '@moonshot-ai/pi-tui/dom';
import {
  DockSection,
  finishDialogLines,
  type DockLayout,
  type DockPart,
} from '#/tui/components/chrome/dock-section';
import { CURRENT_MARK, SELECT_POINTER } from '#/tui/constant/symbols';
import { t, type LocalizedText } from '#/tui/i18n';
import { currentTheme, type ColorToken } from '#/tui/theme';
import { createMarkdownTheme } from '#/tui/theme/pi-tui-theme';
import { createMarkdownOptions } from '#/tui/utils/markdown-options';
import { Markdown } from '#/tui/components/markdown/markdown';
import {
  focusOnUnfocusedMouse,
  handleSearchableListMouse,
  handleSearchableListWheel,
  type MouseRowRegion,
} from '#/tui/utils/mouse-hit-test';
import type { PageView } from '#/tui/utils/paging';
import { printableChar } from '#/tui/utils/printable-key';
import { SearchableList } from '#/tui/utils/searchable-list';
import { wrapWords } from '#/tui/utils/text-width';

import {
  choiceLine,
  fadeUnlessFocused,
  FocusedPressBox,
  type FocusedPressBoxOptions,
  listView,
  ONE_ROW,
  PointerPressTracker,
  revealRow,
  showPointer,
} from './dialog-elements';
import { HintRow, inlineHint, KeyHints } from './key-hints';

export interface ChoiceOption {
  readonly value: string;
  readonly label: string;
  readonly tone?: 'danger';
  readonly description?: string | undefined;
  readonly descriptionTone?: ColorToken;
}

export interface ChoiceNoticeLine {
  readonly text: string;
  readonly tone: ColorToken;
}

export interface ChoicePickerOptions {
  readonly title: string;
  readonly hint?: string;
  readonly notice?: string | { readonly markdown: string } | { readonly lines: readonly ChoiceNoticeLine[] };
  readonly noticeTone?: 'success' | 'warning' | 'text';
  readonly options: readonly ChoiceOption[];
  readonly currentValue?: string;
  readonly initialValue?: string;
  readonly searchable?: boolean;
  readonly spaceSelect?: boolean;
  readonly pageSize?: number;
  readonly onSelect: (value: string) => void;
  readonly onSessionOnlySelect?: (value: string) => void;
  readonly onCancel: () => void;
  readonly onExitKey?: () => void;
}

const SEARCH_HINT: LocalizedText = { en: '  (type to search)', zh: '  （输入即可搜索）' };
const SEARCH_LABEL: LocalizedText = { en: 'Search: ', zh: '搜索：' };
const NO_MATCHES: LocalizedText = { en: 'No matches', zh: '没有匹配项' };

function pageLabel(page: PageView): string {
  return t({
    en: `Page ${String(page.page + 1)}/${String(page.pageCount)}`,
    zh: `第 ${String(page.page + 1)}/${String(page.pageCount)} 页`,
  });
}

export class ChoicePickerComponent implements DomComponent, Focusable {
  private readonly opts: ChoicePickerOptions;
  private readonly list: SearchableList<ChoiceOption>;
  private readonly shownAt = Date.now();
  private choiceRegions: readonly MouseRowRegion[] = [];
  private isFocused = false;
  private view: ChoicePickerView | undefined;
  private headPart: ChoicePickerHeadView | undefined;
  private footPart: ChoicePickerFootView | undefined;
  private hintSuffix = '';

  constructor(
    opts: ChoicePickerOptions,
    private readonly onSelectionChange?: () => void,
  ) {
    this.opts = opts;
    const initialIdx = opts.options.findIndex(
      (o) => o.value === (opts.initialValue ?? opts.currentValue),
    );
    this.list = new SearchableList({
      items: opts.options,
      toSearchText: (o) => `${o.label} ${o.description ?? ''}`,
      pageSize: opts.pageSize,
      initialIndex: Math.max(initialIdx, 0),
      searchable: opts.searchable === true,
    });
  }

  get focused(): boolean {
    return this.isFocused;
  }

  set focused(focused: boolean) {
    this.isFocused = focused;
    this.updateElements();
  }

  invalidate(): void {
    this.view?.refreshNotice();
    this.headPart?.refreshNotice();
    this.updateElements();
  }

  handleInput(data: string): void {
    const before = this.selectedValue();
    this.applyInput(data);
    if (this.selectedValue() !== before) this.onSelectionChange?.();
    this.updateElements();
  }

  private applyInput(data: string): void {
    if (matchesKey(data, Key.escape)) {
      if (this.list.clearQuery()) return;
      this.opts.onCancel();
      return;
    }
    if (this.opts.onExitKey !== undefined && (matchesKey(data, Key.ctrl('c')) || matchesKey(data, Key.ctrl('d')))) {
      this.opts.onExitKey();
      return;
    }
    if (matchesKey(data, Key.alt('s')) && this.opts.onSessionOnlySelect !== undefined) {
      const chosen = this.list.selected();
      if (chosen !== undefined) this.opts.onSessionOnlySelect(chosen.value);
      return;
    }
    if (matchesKey(data, Key.left)) {
      this.list.pageUp();
      return;
    }
    if (matchesKey(data, Key.right)) {
      this.list.pageDown();
      return;
    }
    const isSpace = matchesKey(data, Key.space) || printableChar(data) === ' ';
    if (
      matchesKey(data, Key.enter) ||
      (isSpace && this.opts.searchable !== true && this.opts.spaceSelect !== false)
    ) {
      const chosen = this.list.selected();
      if (chosen !== undefined) this.opts.onSelect(chosen.value);
      return;
    }
    this.list.handleKey(data);
  }

  turnWheel(deltaY: number): void {
    const view = this.list.view();
    if (view.page.pageCount > 1 && deltaY !== 0) {
      const before = this.selectedValue();
      if (deltaY < 0) this.list.pageUp();
      else this.list.pageDown();
      if (this.selectedValue() !== before) this.onSelectionChange?.();
      this.updateElements();
    }
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (!this.focused) return focusOnUnfocusedMouse(event);
    if (this.view?.isConnected === true || this.headPart?.isConnected === true) return undefined;
    const result =
      event.type === 'wheel'
        ? handleSearchableListWheel(this.list, event)
        : handleSearchableListMouse(this.list, {
            event,
            focused: this.focused,
            shownAt: this.shownAt,
            regions: this.choiceRegions,
            activate: (chosen) => {
              this.opts.onSelect(chosen.value);
            },
          });
    this.updateElements();
    return result;
  }

  selectedValue(): string | undefined {
    return this.list.selected()?.value;
  }

  render(width: number): string[] {
    return [...this.renderHead(width), ...this.renderFoot(width)];
  }

  renderHead(width: number, hintSuffix = ''): string[] {
    const searchable = this.opts.searchable === true;
    const view = this.list.view();
    const options = view.items;
    const hint = this.hintText(view.page.pageCount, hintSuffix);

    const titleSuffix =
      searchable && view.query.length === 0 ? currentTheme.fg('textMuted', t(SEARCH_HINT)) : '';
    const hintLines = hint.split(/\r?\n/);
    const lines: string[] = [
      currentTheme.fg('primary', '─'.repeat(width)),
      currentTheme.boldFg('primary', ` ${this.opts.title}`) + titleSuffix,
    ];
    for (const hintLine of hintLines) {
      lines.push(currentTheme.fg('textMuted', ` ${hintLine}`));
    }
    const notice = this.opts.notice;
    if (typeof notice === 'object' && 'lines' in notice) {
      const noticeWidth = Math.max(1, width - 1);
      lines.push('');
      for (const noticeLine of notice.lines) {
        for (const line of wrapWords(noticeLine.text, noticeWidth)) {
          lines.push(currentTheme.fg(noticeLine.tone, ` ${line}`));
        }
      }
    } else if (typeof notice === 'object') {
      const markdown = new Markdown(
        notice.markdown,
        0,
        0,
        createMarkdownTheme(),
        undefined,
        createMarkdownOptions(),
      );
      lines.push('');
      lines.push(...markdown.render(Math.max(1, width - 1)).map((line) => ` ${line}`));
    } else if (notice !== undefined) {
      const tone = this.opts.noticeTone ?? 'success';
      const noticeWidth = Math.max(1, width - 1);
      lines.push('');
      for (const noticeLine of notice.split(/\r?\n/)) {
        for (const line of wrapWords(noticeLine, noticeWidth)) {
          lines.push(currentTheme.fg(tone, ` ${line}`));
        }
      }
    }
    lines.push('');
    if (searchable && view.query.length > 0) {
      lines.push(
        currentTheme.fg('primary', ` ${t(SEARCH_LABEL)}`) + currentTheme.fg('text', view.query),
      );
    }

    if (options.length === 0) {
      lines.push(currentTheme.fg('textMuted', `   ${t(NO_MATCHES)}`));
    }
    const choiceRegions: MouseRowRegion[] = [];
    for (let i = view.page.start; i < view.page.end; i++) {
      const start = lines.length;
      const opt = options[i]!;
      const isSelected = i === view.selectedIndex;
      const isCurrent = opt.value === this.opts.currentValue;
      const pointer = isSelected ? SELECT_POINTER : ' ';
      const labelStyle = optionLabelStyle(opt, isSelected);
      let line = currentTheme.fg(isSelected ? 'primary' : 'textDim', `  ${pointer} `);
      line += labelStyle(opt.label);
      if (isCurrent) {
        line += ' ' + currentTheme.fg('success', t(CURRENT_MARK));
      }
      lines.push(line);
      if (opt.description !== undefined && opt.description.length > 0) {
        const descriptionWidth = Math.max(1, width - 4);
        const descriptionColor =
          isSelected && opt.descriptionTone !== undefined ? opt.descriptionTone : 'textMuted';
        for (const descLine of wrapWords(opt.description, descriptionWidth)) {
          lines.push(currentTheme.fg(descriptionColor, `    ${descLine}`));
        }
      }
      choiceRegions.push({ start, end: lines.length, index: i });
    }
    this.choiceRegions = choiceRegions;

    lines.push('');
    return this.finishLines(lines, width);
  }

  renderFoot(width: number): string[] {
    const { page } = this.list.view();
    const lines: string[] = [];
    if (page.pageCount > 1) {
      lines.push(currentTheme.fg('textMuted', ` ${pageLabel(page)}`));
    }
    lines.push(currentTheme.fg('primary', '─'.repeat(width)));
    return this.finishLines(lines, width);
  }

  private finishLines(lines: readonly string[], width: number): string[] {
    return finishDialogLines(lines, width, this.focused);
  }

  private hintText(pageCount: number, hintSuffix: string): string {
    const navParts = [t({ en: '↑↓ navigate', zh: '↑↓ 移动' })];
    if (pageCount > 1) navParts.push(t({ en: '←→ page', zh: '←→ 翻页' }));
    navParts.push(
      t({ en: 'Enter select', zh: 'Enter 确认' }),
      t({ en: 'Esc cancel', zh: 'Esc 取消' }),
    );
    return (this.opts.hint ?? navParts.join(' · ')) + hintSuffix;
  }

  [DOM_ELEMENT](): ChoicePickerView {
    if (this.view === undefined) {
      this.view = new ChoicePickerView({
        title: this.opts.title,
        searchable: this.opts.searchable === true,
        notice: this.opts.notice,
        noticeTone: this.opts.noticeTone,
        currentValue: this.opts.currentValue,
        shownAt: this.shownAt,
      });
      this.bindViewEvents(this.view);
      this.updateElements();
    }
    return this.view;
  }

  headElement(): ChoicePickerHeadView {
    if (this.headPart === undefined) {
      this.headPart = new ChoicePickerHeadView({
        title: this.opts.title,
        searchable: this.opts.searchable === true,
        notice: this.opts.notice,
        noticeTone: this.opts.noticeTone,
        currentValue: this.opts.currentValue,
        shownAt: this.shownAt,
      });
      this.bindViewEvents(this.headPart);
      this.updateElements();
    }
    return this.headPart;
  }

  footElement(): ChoicePickerFootView {
    if (this.footPart === undefined) {
      this.footPart = new ChoicePickerFootView();
      this.footPart.addEventListener('pagewheel', ({ detail }) => {
        this.turnWheel(detail.deltaY);
      });
      this.updateElements();
    }
    return this.footPart;
  }

  private connectedSynced = false;

  consumeLayoutChange(): boolean {
    const connected = this.view?.isConnected === true || this.headPart?.isConnected === true;
    if (!connected) {
      this.connectedSynced = false;
      return false;
    }
    if (this.connectedSynced) return false;
    this.connectedSynced = true;
    this.updateElements();
    return true;
  }

  setHintSuffix(hintSuffix: string): void {
    if (this.hintSuffix === hintSuffix) return;
    this.hintSuffix = hintSuffix;
    this.updateElements();
  }

  private bindViewEvents(target: ChoicePickerView | ChoicePickerHeadView): void {
    target.addEventListener('itemselect', ({ detail }) => {
      if (this.list.view().selectedIndex === detail.index) return;
      const before = this.selectedValue();
      this.list.moveTo(detail.index);
      if (this.selectedValue() !== before) this.onSelectionChange?.();
      this.updateElements();
    });
    target.addEventListener('itemactivate', ({ detail }) => {
      this.opts.onSelect(detail.value);
    });
    target.addEventListener('pagewheel', ({ detail }) => {
      this.turnWheel(detail.deltaY);
    });
  }

  private updateElements(): void {
    if (this.view === undefined && this.headPart === undefined && this.footPart === undefined) return;
    const { items, page, selectedIndex, query } = this.list.view();
    const state: ChoicePickerViewState = {
      hint: this.hintText(page.pageCount, this.hintSuffix),
      query,
      items: items.slice(page.start, page.end),
      pageStart: page.start,
      selectedIndex,
      pageText: page.pageCount > 1 ? pageLabel(page) : '',
    };
    if (this.view !== undefined) {
      this.view.state = state;
      this.view.focused = this.isFocused;
    }
    if (this.headPart !== undefined) {
      this.headPart.state = state;
      this.headPart.focused = this.isFocused;
    }
    if (this.footPart !== undefined) {
      this.footPart.pageText = state.pageText ?? '';
      this.footPart.focused = this.isFocused;
    }
  }
}

export interface DialogTitleRowOptions {
  title?: string;
  note?: string;
  searchable?: boolean;
  hasQuery?: boolean;
  indent?: number;
}

export class DialogTitleRow extends Box {
  readonly #title = new Span('');
  readonly #note = new Span('');
  readonly #searchHint = inlineHint(t(SEARCH_HINT), { color: themeColor('textMuted') });
  #searchable = false;
  #hasQuery = false;

  constructor(options: DialogTitleRowOptions = {}) {
    super();

    this.#title.style.color = themeColor('primary');
    this.#title.style.bold = true;
    this.#note.style.color = themeColor('textMuted');

    const line = new TextBlock('');
    line.style.textWrap = 'nowrap';
    line.style.textOverflow = 'ellipsis';
    line.append(this.#title, this.#note, this.#searchHint);
    this.append(line);

    this.indent = options.indent ?? 1;
    this.title = options.title ?? '';
    this.note = options.note;
    this.#searchable = options.searchable ?? false;
    this.#hasQuery = options.hasQuery ?? false;
    this.#syncHint();
  }

  get indent(): number {
    return this.style.paddingLeft ?? 0;
  }

  set indent(value: number) {
    this.style.paddingLeft = value > 0 ? value : undefined;
  }

  get title(): string {
    return this.#title.textContent;
  }

  set title(value: string) {
    this.#title.textContent = value;
  }

  get note(): string | undefined {
    return this.#note.hidden ? undefined : this.#note.textContent.slice(2);
  }

  set note(value: string | undefined) {
    this.#note.textContent = value === undefined ? '' : `  ${value}`;
    this.#note.hidden = value === undefined;
  }

  get searchable(): boolean {
    return this.#searchable;
  }

  set searchable(value: boolean) {
    this.#searchable = value;
    this.#syncHint();
  }

  get hasQuery(): boolean {
    return this.#hasQuery;
  }

  set hasQuery(value: boolean) {
    this.#hasQuery = value;
    this.#syncHint();
  }

  #syncHint(): void {
    const show = this.#searchable && !this.#hasQuery;
    this.#searchHint.textContent = show ? t(SEARCH_HINT) : '';
    this.#searchHint.hidden = !show;
  }
}

export type RuledScrollDialogViewOptions = FocusedPressBoxOptions;

export class RuledScrollDialogView extends FocusedPressBox {
  constructor(options: RuledScrollDialogViewOptions = {}) {
    super(options);

    this.style.borderTopStyle = 'solid';
    this.style.borderBottomStyle = 'solid';
    this.style.borderColor = themeColor('primary');
  }

  protected bindRow(element: Element, select: () => void, activate: () => void): void {
    this.press.bind(element, {
      active: () => this.focused,
      shownAt: () => this.shownAt,
      select,
      activate,
    });
  }

  protected forwardFocusedWheel(handler: (deltaY: number) => void): void {
    this.addEventListener('wheel', (event: TuiWheelEvent) => {
      if (event.defaultPrevented || !this.focused || event.deltaY === 0) return;
      event.preventDefault();
      handler(event.deltaY);
    });
  }
}

export interface TitledRuledDialogViewOptions extends RuledScrollDialogViewOptions {
  title?: string;
  hint?: string;
}

export class TitledRuledDialogView extends RuledScrollDialogView {
  protected readonly titleRow = new DialogTitleRow();
  protected readonly hintRow = new KeyHints('textMuted', { paddingLeft: 1 });

  constructor(options: TitledRuledDialogViewOptions = {}) {
    super(options);
    this.title = options.title ?? '';
    this.hint = options.hint ?? '';
  }

  get title(): string {
    return this.titleRow.title;
  }

  set title(value: string) {
    this.titleRow.title = value;
  }

  get hint(): string {
    return this.hintRow.text;
  }

  set hint(value: string) {
    this.hintRow.text = value;
  }
}

export interface SearchQueryRowOptions {
  query?: string;
  indent?: number;
}

export class SearchQueryRow extends Box {
  readonly #query = new Span('');
  #value = '';

  constructor(options: SearchQueryRowOptions = {}) {
    super();

    const label = new Span(t(SEARCH_LABEL));
    label.style.color = themeColor('primary');
    this.#query.style.color = themeColor('text');
    const line = new TextBlock('');
    line.style.textWrap = 'nowrap';
    line.style.textOverflow = 'ellipsis';
    line.append(label, this.#query);
    this.append(line);

    this.indent = options.indent ?? 1;
    this.query = options.query ?? '';
  }

  get indent(): number {
    return this.style.paddingLeft ?? 0;
  }

  set indent(value: number) {
    this.style.paddingLeft = value > 0 ? value : undefined;
  }

  get query(): string {
    return this.#value;
  }

  set query(value: string) {
    this.#value = value;
    this.hidden = value.length === 0;
    this.#query.textContent = value;
  }
}

export interface ChoicePickerViewState {
  readonly hint: string;
  readonly query: string;
  readonly items: readonly ChoiceOption[];
  readonly pageStart: number;
  readonly selectedIndex: number;
  readonly pageText?: string;
}

export interface ChoicePickerViewOptions {
  title?: string;
  searchable?: boolean;
  notice?: ChoicePickerOptions['notice'];
  noticeTone?: ChoicePickerOptions['noticeTone'];
  currentValue?: string;
  state?: ChoicePickerViewState;
  focused?: boolean;
  shownAt?: number;
}

export interface ChoicePickerViewEventMap extends ElementEventMap {
  itemselect: TuiCustomEvent<{ readonly index: number }>;
  itemactivate: TuiCustomEvent<{ readonly value: string }>;
  pagewheel: TuiCustomEvent<{ readonly deltaY: number }>;
}

const EMPTY_PICKER_STATE: ChoicePickerViewState = {
  hint: '',
  query: '',
  items: [],
  pageStart: 0,
  selectedIndex: 0,
  pageText: '',
};

interface OptionRow {
  readonly element: Box;
  readonly option: ChoiceOption;
  readonly pointer: Span;
  readonly label: Span;
  readonly description: TextBlock | undefined;
}

class ChoicePickerSection {
  readonly #titleRow: DialogTitleRow;
  readonly #hints = new Box();
  readonly #notice = new Box();
  readonly #searchRow = new SearchQueryRow();
  readonly #noMatches = new Box();
  readonly #rows = listView();
  readonly #press = new PointerPressTracker();
  #options: OptionRow[] = [];
  #searchable: boolean;
  #noticeData: ChoicePickerOptions['notice'];
  #noticeTone: ChoicePickerOptions['noticeTone'];
  #currentValue: string | undefined;
  #shownHint: string | undefined;
  #state: ChoicePickerViewState = EMPTY_PICKER_STATE;
  #focused: boolean;
  #shownAt: number;

  constructor(
    private readonly host: ChoicePickerHeadView,
    options: ChoicePickerViewOptions,
  ) {
    this.#searchable = options.searchable ?? false;
    this.#noticeData = options.notice;
    this.#noticeTone = options.noticeTone;
    this.#currentValue = options.currentValue;
    this.#focused = options.focused ?? false;
    this.#shownAt = options.shownAt ?? Date.now();
    this.#titleRow = new DialogTitleRow({
      title: options.title ?? '',
      searchable: this.#searchable,
    });

    const emptyText = new TextBlock(t(NO_MATCHES));
    emptyText.style.textWrap = 'nowrap';
    emptyText.style.textOverflow = 'ellipsis';
    emptyText.style.color = themeColor('textMuted');
    this.#noMatches.style.paddingLeft = 3;
    this.#noMatches.append(emptyText);

    const beforeRowsSpacer = new Box();
    beforeRowsSpacer.style.height = 1;
    const afterRowsSpacer = new Box();
    afterRowsSpacer.style.height = 1;

    this.#press.watch(host);
    host.addEventListener('wheel', (event: TuiWheelEvent) => {
      if (event.defaultPrevented || !this.#focused || event.deltaY === 0) return;
      event.preventDefault();
      host.dispatchEvent(new TuiCustomEvent('pagewheel', { detail: { deltaY: event.deltaY } }));
    });
    host.append(
      this.#titleRow,
      this.#hints,
      this.#notice,
      beforeRowsSpacer,
      this.#searchRow,
      this.#noMatches,
      this.#rows,
      afterRowsSpacer,
    );

    this.refreshNotice();
    this.state = options.state ?? EMPTY_PICKER_STATE;
  }

  get state(): ChoicePickerViewState {
    return this.#state;
  }

  set state(next: ChoicePickerViewState) {
    this.#state = next;
    if (next.hint !== this.#shownHint) {
      this.#shownHint = next.hint;
      this.#hints.replaceChildren(
        ...next.hint
          .split(/\r?\n/)
          .map((line) => new KeyHints('textMuted', { paddingLeft: 1 }, line).element),
      );
    }
    this.#titleRow.hasQuery = next.query.length > 0;
    this.#searchRow.query = this.#searchable ? next.query : '';
    this.#noMatches.hidden = next.items.length > 0;
    this.#rows.hidden = next.items.length === 0;
    if (
      this.#options.length !== next.items.length ||
      this.#options.some((row, offset) => row.option !== next.items[offset])
    ) {
      this.#rebuildOptions();
    }
    this.#options.forEach((row, offset) => {
      showSelected(row, next.pageStart + offset === next.selectedIndex);
    });
    revealRow(this.#options[next.selectedIndex - next.pageStart]?.element);
  }

  get title(): string {
    return this.#titleRow.title;
  }

  set title(value: string) {
    this.#titleRow.title = value;
  }

  get searchable(): boolean {
    return this.#searchable;
  }

  set searchable(value: boolean) {
    this.#searchable = value;
    this.#titleRow.searchable = value;
    this.#searchRow.query = value ? this.#state.query : '';
  }

  get notice(): ChoicePickerOptions['notice'] {
    return this.#noticeData;
  }

  set notice(value: ChoicePickerOptions['notice']) {
    this.#noticeData = value;
    this.refreshNotice();
  }

  get noticeTone(): ChoicePickerOptions['noticeTone'] {
    return this.#noticeTone;
  }

  set noticeTone(value: ChoicePickerOptions['noticeTone']) {
    this.#noticeTone = value;
    this.refreshNotice();
  }

  get currentValue(): string | undefined {
    return this.#currentValue;
  }

  set currentValue(value: string | undefined) {
    if (value === this.#currentValue) return;
    this.#currentValue = value;
    this.#rebuildOptions();
    this.#options.forEach((row, offset) => {
      showSelected(row, this.#state.pageStart + offset === this.#state.selectedIndex);
    });
  }

  get shownAt(): number {
    return this.#shownAt;
  }

  set shownAt(value: number) {
    this.#shownAt = value;
  }

  get focused(): boolean {
    return this.#focused;
  }

  set focused(value: boolean) {
    this.#focused = value;
  }

  refreshNotice(): void {
    this.#shownHint = undefined;
    this.#notice.replaceChildren(...buildNoticeElements(this.#noticeData, this.#noticeTone));
  }

  #rebuildOptions(): void {
    this.#options = this.#state.items.map((option) => this.#buildOptionRow(option));
    this.#rows.replaceChildren(...this.#options.map((row) => row.element));
  }

  #buildOptionRow(option: ChoiceOption): OptionRow {
    const { line, pointer, label } = choiceLine(option.label);
    if (option.value === this.#currentValue) {
      const mark = new Span(` ${t(CURRENT_MARK)}`);
      mark.style.color = themeColor('success');
      mark.style.userSelect = 'none';
      line.append(mark);
    }
    const element = new Box();
    element.append(line);
    const words = (option.description ?? '').trim().split(/\s+/).join(' ');
    let description: TextBlock | undefined;
    if (words.length > 0) {
      description = new TextBlock(words);
      description.style.color = themeColor('textMuted');
      const descRow = new Box();
      descRow.style.paddingLeft = 4;
      descRow.append(description);
      element.append(descRow);
    }
    const row: OptionRow = { element, option, pointer, label, description };
    this.#press.bind(element, {
      active: () => this.#focused,
      shownAt: () => this.#shownAt,
      select: () => {
        const offset = this.#options.indexOf(row);
        if (offset < 0) return;
        this.host.dispatchEvent(
          new TuiCustomEvent('itemselect', { detail: { index: this.#state.pageStart + offset } }),
        );
      },
      activate: () => {
        this.host.dispatchEvent(
          new TuiCustomEvent('itemactivate', { detail: { value: option.value } }),
        );
      },
    });
    return row;
  }
}

export class ChoicePickerHeadView extends ScrollView {
  declare readonly [eventMap]: ChoicePickerViewEventMap;

  protected readonly section: ChoicePickerSection;

  constructor(options: ChoicePickerViewOptions = {}) {
    super();
    this.section = new ChoicePickerSection(this, options);
  }

  get title(): string {
    return this.section.title;
  }

  set title(value: string) {
    this.section.title = value;
  }

  get searchable(): boolean {
    return this.section.searchable;
  }

  set searchable(value: boolean) {
    this.section.searchable = value;
  }

  get notice(): ChoicePickerOptions['notice'] {
    return this.section.notice;
  }

  set notice(value: ChoicePickerOptions['notice']) {
    this.section.notice = value;
  }

  get noticeTone(): ChoicePickerOptions['noticeTone'] {
    return this.section.noticeTone;
  }

  set noticeTone(value: ChoicePickerOptions['noticeTone']) {
    this.section.noticeTone = value;
  }

  get currentValue(): string | undefined {
    return this.section.currentValue;
  }

  set currentValue(value: string | undefined) {
    this.section.currentValue = value;
  }

  get shownAt(): number {
    return this.section.shownAt;
  }

  set shownAt(value: number) {
    this.section.shownAt = value;
  }

  get state(): ChoicePickerViewState {
    return this.section.state;
  }

  set state(value: ChoicePickerViewState) {
    this.section.state = value;
  }

  get focused(): boolean {
    return this.section.focused;
  }

  set focused(value: boolean) {
    this.section.focused = value;
  }

  refreshNotice(): void {
    this.section.refreshNotice();
  }
}

export class ChoicePickerView extends ChoicePickerHeadView {
  readonly #page = new HintRow({ ...ONE_ROW, color: themeColor('textMuted') }, { paddingLeft: 1 });

  constructor(options: ChoicePickerViewOptions = {}) {
    super(options);

    this.style.borderTopStyle = 'solid';
    this.style.borderBottomStyle = 'solid';
    this.style.borderColor = themeColor('primary');

    this.append(this.#page.element);
    this.#syncPage(this.section.state.pageText ?? '');
    fadeUnlessFocused(this, this.section.focused);
  }

  override get state(): ChoicePickerViewState {
    return super.state;
  }

  override set state(value: ChoicePickerViewState) {
    super.state = value;
    this.#syncPage(value.pageText ?? '');
  }

  override get focused(): boolean {
    return super.focused;
  }

  override set focused(value: boolean) {
    super.focused = value;
    fadeUnlessFocused(this, value);
  }

  #syncPage(text: string): void {
    this.#page.element.hidden = text === '';
    this.#page.text = text;
  }
}

export interface ChoicePickerFootViewEventMap extends ElementEventMap {
  pagewheel: TuiCustomEvent<{ readonly deltaY: number }>;
}

export class ChoicePickerFootView extends Box {
  declare readonly [eventMap]: ChoicePickerFootViewEventMap;

  readonly #page = new HintRow({ ...ONE_ROW, color: themeColor('textMuted') }, { paddingLeft: 1 });
  #focused = false;

  constructor(options: { pageText?: string; focused?: boolean } = {}) {
    super();
    this.append(this.#page.element);
    this.addEventListener('wheel', (event: TuiWheelEvent) => {
      if (event.defaultPrevented || !this.#focused || event.deltaY === 0) return;
      event.preventDefault();
      this.dispatchEvent(new TuiCustomEvent('pagewheel', { detail: { deltaY: event.deltaY } }));
    });
    this.pageText = options.pageText ?? '';
    this.#focused = options.focused ?? false;
  }

  get pageText(): string {
    return this.#page.text;
  }

  set pageText(value: string) {
    this.#page.element.hidden = value === '';
    this.#page.text = value;
  }

  get focused(): boolean {
    return this.#focused;
  }

  set focused(value: boolean) {
    this.#focused = value;
  }
}

function buildWrappedLine(text: string, tone: ColorToken): Box[] {
  const words = text.trim().split(/\s+/).join(' ');
  if (words.length === 0) return [];
  const block = new TextBlock(words);
  block.style.color = themeColor(tone);
  const row = new Box();
  row.style.paddingLeft = 1;
  row.append(block);
  return [row];
}

function buildNoticeElements(
  notice: ChoicePickerOptions['notice'],
  noticeTone: ChoicePickerOptions['noticeTone'],
): Box[] {
  if (notice === undefined) return [];
  const spacer = new Box();
  spacer.style.height = 1;
  if (typeof notice === 'object' && 'lines' in notice) {
    return [spacer, ...notice.lines.flatMap((line) => buildWrappedLine(line.text, line.tone))];
  }
  if (typeof notice === 'object') {
    const markdown = new Markdown(
      notice.markdown,
      0,
      0,
      createMarkdownTheme(),
      undefined,
      createMarkdownOptions(),
    );
    const box = new Box();
    box.style.paddingLeft = 1;
    box.append(markdown[DOM_ELEMENT]());
    return [spacer, box];
  }
  const tone = noticeTone ?? 'success';
  return [spacer, ...notice.split(/\r?\n/).flatMap((line) => buildWrappedLine(line, tone))];
}

function showSelected({ option, pointer, label, description }: OptionRow, selected: boolean): void {
  showPointer(pointer, selected);
  label.style.color = themeColor(option.tone === 'danger' ? 'error' : selected ? 'primary' : 'text');
  label.style.bold = selected;
  if (description !== undefined) {
    const tone = selected && option.descriptionTone !== undefined ? option.descriptionTone : 'textMuted';
    description.style.color = themeColor(tone);
  }
}

export interface ChoicePreview {
  render(value: string, width: number): readonly string[];
  elements?(value: string, width: number): readonly Element[];
  invalidate(): void;
  dispose(): void;
}

export interface PreviewChoicePickerOptions extends ChoicePickerOptions {
  readonly preview: ChoicePreview;
  readonly layout?: DockLayout;
  readonly previewLabel?: string;
  readonly onPreviewScroll?: (direction: -1 | 1) => void;
}

const PREVIEW_LABEL: LocalizedText = { en: ' Preview', zh: ' 预览' };
const DEFAULT_PREVIEW_WIDTH = 80;

export class PreviewChoicePickerComponent extends DockSection implements Focusable {
  private readonly picker: ChoicePickerComponent;
  private headPart: Box | undefined;
  private bodyPart: Box | undefined;
  private footPart: Box | undefined;
  private bodyKey = '';
  private bodyGeneration = 0;
  private bodyPalette = currentTheme.palette;

  constructor(private readonly opts: PreviewChoicePickerOptions) {
    super(opts.layout);
    this.picker = new ChoicePickerComponent(opts, () => {
      this.scrollBodyToTop();
      this.syncBody();
    });
  }

  get focused(): boolean {
    return this.picker.focused;
  }

  set focused(focused: boolean) {
    this.picker.focused = focused;
    this.fadeParts();
  }

  handleInput(data: string): void {
    const scrollPreview = this.opts.onPreviewScroll;
    if (scrollPreview !== undefined) {
      if (matchesKey(data, Key.pageUp) || matchesKey(data, Key.left)) {
        scrollPreview(-1);
        this.bodyGeneration += 1;
        this.syncBody();
        return;
      }
      if (matchesKey(data, Key.pageDown) || matchesKey(data, Key.right)) {
        scrollPreview(1);
        this.bodyGeneration += 1;
        this.syncBody();
        return;
      }
    }
    if (this.layout !== undefined && (matchesKey(data, 'shift+up') || matchesKey(data, 'shift+down'))) {
      this.scrollBody(matchesKey(data, 'shift+up') ? -1 : 1);
      return;
    }
    this.showingNewChoiceFromTop(() => {
      this.picker.handleInput(data);
    });
  }

  override invalidate(): void {
    super.invalidate();
    this.picker.invalidate();
    this.opts.preview.invalidate();
    this.bodyGeneration += 1;
    this.syncBody();
  }

  override consumeOverflowChange(): boolean {
    let changed = super.consumeOverflowChange();
    if (this.bodyPalette !== currentTheme.palette) {
      this.bodyPalette = currentTheme.palette;
      this.opts.preview.invalidate();
      this.bodyGeneration += 1;
    }
    if (this.syncBody()) changed = true;
    if (this.headPart?.isConnected === true) {
      this.picker.setHintSuffix(this.hintSuffix(this.headPart.getBoundingClientRect().width));
    }
    return changed;
  }

  dispose(): void {
    this.opts.preview.dispose();
  }

  protected renderPart(part: DockPart, width: number): string[] {
    switch (part) {
      case 'head': {
        return [
          ...this.picker.renderHead(width, this.hintSuffix(width)),
          ...this.finishLines(
            [this.opts.previewLabel ?? t(PREVIEW_LABEL), ''].map((line) =>
              currentTheme.fg('textMuted', line),
            ),
            width,
          ),
        ];
      }
      case 'body':
        return this.finishLines(this.previewLines(width), width);
      case 'foot':
        return this.picker.renderFoot(width);
    }
  }

  protected override partElement(part: DockPart): (() => Box) | undefined {
    switch (part) {
      case 'head':
        return () => this.headPartElement();
      case 'body':
        return () => this.bodyPartElement();
      case 'foot':
        return () => this.footPartElement();
    }
  }

  private headPartElement(): Box {
    const part = new Box();
    part.style.borderTopStyle = 'solid';
    part.style.borderColor = themeColor('primary');
    const labelText = this.opts.previewLabel ?? t(PREVIEW_LABEL);
    const shownLabel = labelText.trimStart();
    const labelBlock = new TextBlock(shownLabel);
    labelBlock.style.textWrap = 'nowrap';
    labelBlock.style.textOverflow = 'ellipsis';
    labelBlock.style.color = themeColor('textMuted');
    const labelRow = new Box();
    labelRow.style.paddingLeft = labelText.length - shownLabel.length;
    labelRow.append(labelBlock);
    const spacer = new Box();
    spacer.style.height = 1;
    part.append(this.picker.headElement(), labelRow, spacer);
    part.addEventListener('wheel', (event) => {
      if (event.defaultPrevented || !this.focused || event.deltaY === 0) return;
      event.preventDefault();
      this.picker.turnWheel(event.deltaY);
    });
    this.headPart = part;
    this.picker.setHintSuffix(this.hintSuffix(undefined));
    this.fadeParts();
    return part;
  }

  private bodyPartElement(): Box {
    const part = new Box();
    part.style.paddingBottom = 1;
    this.bodyPart = part;
    this.bodyKey = '';
    this.fadeParts();
    this.syncBody();
    return part;
  }

  private footPartElement(): Box {
    const part = new Box();
    part.style.borderBottomStyle = 'solid';
    part.style.borderColor = themeColor('primary');
    part.append(this.picker.footElement());
    this.footPart = part;
    this.fadeParts();
    return part;
  }

  private syncBody(): boolean {
    const part = this.bodyPart;
    if (part === undefined) return false;
    const laidOutWidth = part.getBoundingClientRect().width;
    const width = laidOutWidth > 0 ? laidOutWidth : DEFAULT_PREVIEW_WIDTH;
    const value = this.picker.selectedValue();
    const key = `${String(this.bodyGeneration)}\t${String(laidOutWidth)}\t${value ?? ''}`;
    if (key === this.bodyKey) return false;
    this.bodyKey = key;
    const { preview, options } = this.opts;
    let shownElements: readonly Element[] = [];
    let tallestRows = 0;
    for (const option of options) {
      if (option.value === value) {
        shownElements = renderPreviewElements(preview, option.value, width);
        tallestRows = Math.max(tallestRows, measureElementsHeight(shownElements, width));
      } else if (preview.elements !== undefined) {
        tallestRows = Math.max(
          tallestRows,
          measureElementsHeight(preview.elements(option.value, width), width),
        );
      } else {
        tallestRows = Math.max(tallestRows, preview.render(option.value, width).length);
      }
    }
    if (value !== undefined && shownElements.length === 0 && !options.some((opt) => opt.value === value)) {
      shownElements = renderPreviewElements(preview, value, width);
      tallestRows = Math.max(tallestRows, measureElementsHeight(shownElements, width));
    }
    part.style.minHeight = tallestRows + 1;
    part.replaceChildren(...shownElements);
    return true;
  }

  private fadeParts(): void {
    if (this.headPart !== undefined) fadeUnlessFocused(this.headPart, this.focused);
    if (this.bodyPart !== undefined) fadeUnlessFocused(this.bodyPart, this.focused);
    if (this.footPart !== undefined) fadeUnlessFocused(this.footPart, this.focused);
  }

  private hintSuffix(width: number | undefined): string {
    const hints = [
      width !== undefined && this.bodyOverflows(width)
        ? t({ en: 'shift+↑/↓ scroll', zh: 'shift+↑/↓ 滚动' })
        : undefined,
      this.opts.onPreviewScroll === undefined ? undefined : t({ en: '←→ page', zh: '←→ 翻页' }),
    ].filter((part) => part !== undefined);
    return hints.length > 0 ? ` · ${hints.join(' · ')}` : '';
  }

  protected override handlePartMouse(part: DockPart, event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type === 'wheel' && part === 'body') return undefined;
    if (event.type === 'wheel' || part === 'head') {
      return this.showingNewChoiceFromTop(() => this.picker.handleMouse(event));
    }
    if (this.focused) return undefined;
    if (event.type === 'press') return { handled: true };
    if (event.type === 'click') return { handled: true, focus: true };
    return undefined;
  }

  private showingNewChoiceFromTop<T>(action: () => T): T {
    const shown = this.picker.selectedValue();
    const result = action();
    if (this.picker.selectedValue() !== shown) {
      this.scrollBodyToTop();
      this.syncBody();
    }
    return result;
  }

  private previewLines(width: number): string[] {
    const { preview, options } = this.opts;
    const tallestRows = Math.max(0, ...options.map((option) => preview.render(option.value, width).length));
    const value = this.picker.selectedValue();
    const shown = value === undefined ? [] : preview.render(value, width);
    return [...shown, ...Array.from({ length: tallestRows - shown.length }, () => ''), ''];
  }

  private finishLines(lines: readonly string[], width: number): string[] {
    const finished = lines.map((line) => truncateToWidth(line, width));
    return this.focused ? finished : finished.map((line) => currentTheme.fade(line));
  }
}

function renderPreviewElements(
  preview: ChoicePreview,
  value: string,
  width: number,
): readonly Element[] {
  if (preview.elements !== undefined) return preview.elements(value, width);
  return preview.render(value, width).map(fallbackPreviewLineElement);
}

function fallbackPreviewLineElement(line: string): Element {
  if (line.length === 0) {
    const empty = new Box();
    empty.style.height = 1;
    return empty;
  }
  const block = new TextBlock('');
  block.style.textWrap = 'nowrap';
  block.style.textOverflow = 'ellipsis';
  block.append(...spansFromAnsi(line));
  return block;
}

function measureElementsHeight(elements: readonly Element[], width: number): number {
  if (elements.length === 0) return 0;
  const box = new Box();
  box.append(...elements);
  return renderElementToAnsiLines(box, width).length;
}

function optionLabelStyle(
  option: ChoiceOption,
  selected: boolean,
): (text: string) => string {
  if (option.tone === 'danger') {
    return selected
      ? (text) => currentTheme.boldFg('error', text)
      : (text) => currentTheme.fg('error', text);
  }
  return selected
    ? (text) => currentTheme.boldFg('primary', text)
    : (text) => currentTheme.fg('text', text);
}
