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
  renderElementToAnsiLines,
  Span,
  spansFromAnsi,
  TextBlock,
  themeColor,
  type DomComponent,
  type Element,
  type SpanStyle,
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
  blankRow,
  choiceLine,
  fadeUnlessFocused,
  indented,
  indentedLine,
  listView,
  ONE_ROW,
  PointerPressTracker,
  revealRow,
  RULED_FRAME_STYLE,
  showPointer,
  singleLine,
  span,
  wrapped,
  wrappedText,
} from './dialog-elements';
import { scrollingFrame } from './form-elements';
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
  private readonly pressTracker = new PointerPressTracker();
  private choiceRegions: readonly MouseRowRegion[] = [];
  private isFocused = false;
  private elements: PickerElements | undefined;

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
    if (this.elements === undefined) return;
    this.elements.hint = undefined;
    this.elements.notice.replaceChildren(...this.noticeElements());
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
    if (this.elements?.origin?.isConnected === true) return undefined;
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
        for (const wrapped of wrapWords(noticeLine.text, noticeWidth)) {
          lines.push(currentTheme.fg(noticeLine.tone, ` ${wrapped}`));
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
        for (const wrapped of wrapWords(noticeLine, noticeWidth)) {
          lines.push(currentTheme.fg(tone, ` ${wrapped}`));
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

  [DOM_ELEMENT](): Box {
    const elements = this.ensureElements();
    if (elements.root === undefined) {
      const root = scrollingFrame(RULED_FRAME_STYLE);
      root.append(...elements.head.children, ...elements.foot.children);
      this.pressTracker.watch(root);
      root.addEventListener('wheel', (event) => this.onDomWheel(event));
      elements.root = root;
      elements.origin = root;
      this.updateElements();
    }
    return elements.root;
  }

  headElement(origin: Box): Box {
    const elements = this.ensureElements();
    elements.origin = origin;
    return elements.head;
  }

  footElement(): Box {
    return this.ensureElements().foot;
  }

  private connectedSynced = false;

  consumeLayoutChange(): boolean {
    const elements = this.elements;
    const connected = elements?.root?.isConnected === true || elements?.head.isConnected === true;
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
    const elements = this.ensureElements();
    if (elements.hintSuffix === hintSuffix) return;
    elements.hintSuffix = hintSuffix;
    this.updateElements();
  }

  private onDomWheel(event: TuiWheelEvent): void {
    if (event.defaultPrevented || !this.isFocused || event.deltaY === 0) return;
    event.preventDefault();
    this.turnWheel(event.deltaY);
  }

  private ensureElements(): PickerElements {
    if (this.elements !== undefined) return this.elements;
    const searchHint = inlineHint(t(SEARCH_HINT), { color: themeColor('textMuted') });
    const title = singleLine('');
    title.append(span(this.opts.title, { color: themeColor('primary'), bold: true }), searchHint);
    const query = span('', { color: themeColor('text') });
    const search = singleLine('');
    search.append(span(t(SEARCH_LABEL), { color: themeColor('primary') }), query);
    const elements: PickerElements = {
      head: new Box(),
      foot: new Box(),
      hints: new Box(),
      notice: new Box(),
      rows: listView(),
      searchHint,
      search,
      query,
      noMatches: singleLine(t(NO_MATCHES), { color: themeColor('textMuted') }),
      page: new HintRow({ ...ONE_ROW, color: themeColor('textMuted') }, { paddingLeft: 1 }),
      options: [],
      root: undefined,
      origin: undefined,
      hint: undefined,
      hintSuffix: '',
      firstRow: 0,
    };
    this.pressTracker.watch(elements.head);
    const onWheel = (event: TuiWheelEvent): void => this.onDomWheel(event);
    elements.head.addEventListener('wheel', onWheel);
    elements.foot.addEventListener('wheel', onWheel);
    elements.notice.append(...this.noticeElements());
    elements.head.append(
      indented(1, title),
      elements.hints,
      elements.notice,
      blankRow(),
      indented(1, search),
      indented(3, elements.noMatches),
      elements.rows,
      blankRow(),
    );
    elements.foot.append(elements.page.element);
    this.elements = elements;
    this.updateElements();
    return elements;
  }

  private updateElements(): void {
    const elements = this.elements;
    if (elements === undefined) return;
    const { items, page, selectedIndex, query } = this.list.view();
    const searchable = this.opts.searchable === true;
    const hint = this.hintText(page.pageCount, elements.hintSuffix);
    if (hint !== elements.hint) {
      elements.hint = hint;
      elements.hints.replaceChildren(...this.hintElements(hint));
    }
    elements.searchHint.hidden = !searchable || query.length > 0;
    elements.search.hidden = !searchable || query.length === 0;
    elements.query.textContent = query;
    elements.noMatches.hidden = items.length > 0;
    elements.rows.hidden = !elements.noMatches.hidden;
    const shown = items.slice(page.start, page.end);
    if (elements.options.length !== shown.length || elements.options.some((row, offset) => row.option !== shown[offset])) {
      elements.options = shown.map((option) => this.optionRow(option));
      elements.rows.replaceChildren(...elements.options.map((row) => row.element));
    }
    elements.options.forEach((row, offset) => showSelected(row, page.start + offset === selectedIndex));
    revealRow(elements.options[selectedIndex - page.start]?.element);
    elements.firstRow = page.start;
    elements.page.element.hidden = page.pageCount <= 1;
    elements.page.text = pageLabel(page);
    if (elements.root !== undefined) fadeUnlessFocused(elements.root, this.isFocused);
  }

  private hintElements(hint: string): Box[] {
    return hint.split(/\r?\n/).map((line) => new KeyHints('textMuted', { paddingLeft: 1 }, line).element);
  }

  private noticeElements(): Box[] {
    const notice = this.opts.notice;
    if (notice === undefined) return [];
    if (typeof notice === 'object' && 'lines' in notice) {
      return [blankRow(), ...notice.lines.flatMap((line) => wrappedText(1, line.text, line.tone))];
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
      return [blankRow(), box];
    }
    const tone = this.opts.noticeTone ?? 'success';
    return [blankRow(), ...notice.split(/\r?\n/).flatMap((line) => wrappedText(1, line, tone))];
  }

  private selectOptionRow(row: OptionRow): void {
    const elements = this.elements;
    if (elements === undefined) return;
    const offset = elements.options.indexOf(row);
    if (offset < 0) return;
    const index = elements.firstRow + offset;
    if (this.list.view().selectedIndex === index) return;
    const before = this.selectedValue();
    this.list.moveTo(index);
    if (this.selectedValue() !== before) this.onSelectionChange?.();
    this.updateElements();
  }

  private optionRow(option: ChoiceOption): OptionRow {
    const { line, pointer, label } = choiceLine(option.label);
    if (option.value === this.opts.currentValue) {
      line.append(
        span(` ${t(CURRENT_MARK)}`, { color: themeColor('success'), userSelect: 'none' }),
      );
    }
    const element = new Box();
    element.append(line);
    const description = wrapped(option.description ?? '', 'textMuted');
    if (description !== undefined) element.append(indented(4, description));
    const row: OptionRow = { element, option, pointer, label, description };
    this.pressTracker.bind(element, {
      active: () => this.isFocused,
      shownAt: this.shownAt,
      select: () => this.selectOptionRow(row),
      activate: () => {
        this.opts.onSelect(option.value);
      },
    });
    return row;
  }
}

interface PickerElements {
  readonly head: Box;
  readonly foot: Box;
  readonly hints: Box;
  readonly notice: Box;
  readonly rows: Box;
  readonly searchHint: Span;
  readonly search: TextBlock;
  readonly query: Span;
  readonly noMatches: TextBlock;
  readonly page: HintRow;
  options: OptionRow[];
  root: Box | undefined;
  origin: Box | undefined;
  hint: string | undefined;
  hintSuffix: string;
  firstRow: number;
}

interface OptionRow {
  readonly element: Box;
  readonly option: ChoiceOption;
  readonly pointer: Span;
  readonly label: Span;
  readonly description: TextBlock | undefined;
}

function showSelected({ option, pointer, label, description }: OptionRow, selected: boolean): void {
  showPointer(pointer, selected);
  Object.assign(label.style, optionLabelSpanStyle(option, selected));
  if (description !== undefined) {
    const tone = selected && option.descriptionTone !== undefined ? option.descriptionTone : 'textMuted';
    description.style.color = themeColor(tone);
  }
}

function optionLabelSpanStyle(option: ChoiceOption, selected: boolean): SpanStyle {
  const color = themeColor(option.tone === 'danger' ? 'error' : selected ? 'primary' : 'text');
  return { color, bold: selected };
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
    Object.assign(part.style, { borderTopStyle: 'solid', borderColor: themeColor('primary') });
    part.append(
      this.picker.headElement(part),
      indentedLine(this.opts.previewLabel ?? t(PREVIEW_LABEL), { color: themeColor('textMuted') }),
      blankRow(),
    );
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
    Object.assign(part.style, { borderBottomStyle: 'solid', borderColor: themeColor('primary') });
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
  if (line.length === 0) return blankRow();
  const block = singleLine('');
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
