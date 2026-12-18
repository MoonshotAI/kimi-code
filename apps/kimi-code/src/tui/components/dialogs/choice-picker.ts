import {
  matchesKey,
  Key,
  truncateToWidth,
  visibleWidth,
  type Focusable,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  Span,
  spansFromAnsi,
  TextBlock,
  themeColor,
  type DomComponent,
  type SpanStyle,
  type TextBlockStyle,
} from '@moonshot-ai/pi-tui/dom';
import {
  DockSection,
  finishDialogLines,
  type DockLayout,
  type DockPart,
} from '#/tui/components/chrome/dock-section';
import { CURRENT_MARK, SELECT_POINTER } from '#/tui/constant/symbols';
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
import { printableChar } from '#/tui/utils/printable-key';
import { SearchableList } from '#/tui/utils/searchable-list';

const UNFOCUSED_OPACITY = 0.55;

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
  readonly formatHint?: (text: string) => string;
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

function wrapDescription(text: string, width: number): string[] {
  const maxWidth = Math.max(1, width);
  const words = text
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 0);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current.length === 0 ? word : `${current} ${word}`;
    if (visibleWidth(candidate) <= maxWidth) {
      current = candidate;
      continue;
    }
    if (current.length > 0) lines.push(current);
    current = visibleWidth(word) <= maxWidth ? word : truncateToWidth(word, maxWidth, '…');
  }

  if (current.length > 0) lines.push(current);
  return lines;
}

export class ChoicePickerComponent implements DomComponent, Focusable {
  private readonly opts: ChoicePickerOptions;
  private readonly list: SearchableList<ChoiceOption>;
  private readonly shownAt = Date.now();
  private choiceRegions: readonly MouseRowRegion[] = [];
  private isFocused = false;
  private elements: PickerElements | undefined;

  constructor(opts: ChoicePickerOptions) {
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
    this.applyInput(data);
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

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (!this.focused) return focusOnUnfocusedMouse(event);
    const elements = this.elements;
    const result =
      event.type === 'wheel'
        ? handleSearchableListWheel(this.list, event)
        : handleSearchableListMouse(this.list, {
            event,
            focused: this.focused,
            shownAt: this.shownAt,
            regions:
              elements?.origin?.isConnected === true ? elementRegions(elements, elements.origin) : this.choiceRegions,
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
      searchable && view.query.length === 0 ? currentTheme.fg('textMuted', '  (type to search)') : '';
    const hintLines = hint.split(/\r?\n/);
    const lines: string[] = [
      currentTheme.fg('primary', '─'.repeat(width)),
      currentTheme.boldFg('primary', ` ${this.opts.title}`) + titleSuffix,
    ];
    for (const hintLine of hintLines) {
      lines.push(
        this.opts.formatHint === undefined
          ? currentTheme.fg('textMuted', ` ${hintLine}`)
          : this.opts.formatHint(` ${hintLine}`),
      );
    }
    const notice = this.opts.notice;
    if (typeof notice === 'object' && 'lines' in notice) {
      const noticeWidth = Math.max(1, width - 1);
      lines.push('');
      for (const noticeLine of notice.lines) {
        for (const wrapped of wrapDescription(noticeLine.text, noticeWidth)) {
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
        for (const wrapped of wrapDescription(noticeLine, noticeWidth)) {
          lines.push(currentTheme.fg(tone, ` ${wrapped}`));
        }
      }
    }
    lines.push('');
    if (searchable && view.query.length > 0) {
      lines.push(currentTheme.fg('primary', ` Search: `) + currentTheme.fg('text', view.query));
    }

    if (options.length === 0) {
      lines.push(currentTheme.fg('textMuted', '   No matches'));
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
        line += ' ' + currentTheme.fg('success', CURRENT_MARK);
      }
      lines.push(line);
      if (opt.description !== undefined && opt.description.length > 0) {
        const descriptionWidth = Math.max(1, width - 4);
        const descriptionColor =
          isSelected && opt.descriptionTone !== undefined ? opt.descriptionTone : 'textMuted';
        for (const descLine of wrapDescription(opt.description, descriptionWidth)) {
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
      lines.push(currentTheme.fg('textMuted', ` Page ${String(page.page + 1)}/${String(page.pageCount)}`));
    }
    lines.push(currentTheme.fg('primary', '─'.repeat(width)));
    return this.finishLines(lines, width);
  }

  private finishLines(lines: readonly string[], width: number): string[] {
    return finishDialogLines(lines, width, this.focused);
  }

  private hintText(pageCount: number, hintSuffix: string): string {
    const navParts = ['↑↓ navigate'];
    if (pageCount > 1) navParts.push('←→ page');
    navParts.push('Enter select', 'Esc cancel');
    return (this.opts.hint ?? navParts.join(' · ')) + hintSuffix;
  }

  [DOM_ELEMENT](): Box {
    const elements = this.ensureElements();
    if (elements.root === undefined) {
      const root = new Box();
      Object.assign(root.style, {
        borderTopStyle: 'solid',
        borderBottomStyle: 'solid',
        borderColor: themeColor('primary'),
        flexShrink: 0,
      });
      root.append(elements.head, elements.foot);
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

  setHintSuffix(hintSuffix: string): void {
    const elements = this.ensureElements();
    if (elements.hintSuffix === hintSuffix) return;
    elements.hintSuffix = hintSuffix;
    this.updateElements();
  }

  private ensureElements(): PickerElements {
    if (this.elements !== undefined) return this.elements;
    const searchHint = span('  (type to search)', { color: themeColor('textMuted') });
    const title = singleLine('');
    title.append(span(this.opts.title, { color: themeColor('primary'), bold: true }), searchHint);
    const query = span('', { color: themeColor('text') });
    const search = singleLine('');
    search.append(span('Search: ', { color: themeColor('primary') }), query);
    const elements: PickerElements = {
      head: new Box(),
      foot: new Box(),
      hints: new Box(),
      notice: new Box(),
      rows: new Box(),
      searchHint,
      search,
      query,
      noMatches: singleLine('No matches', { color: themeColor('textMuted') }),
      page: singleLine('', { color: themeColor('textMuted') }),
      options: [],
      root: undefined,
      origin: undefined,
      hint: undefined,
      hintSuffix: '',
      firstRow: 0,
    };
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
    elements.foot.append(indented(1, elements.page));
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
    const shown = items.slice(page.start, page.end);
    if (elements.options.length !== shown.length || elements.options.some((row, offset) => row.option !== shown[offset])) {
      elements.options = shown.map((option) => this.optionRow(option));
      elements.rows.replaceChildren(...elements.options.map((row) => row.element));
    }
    elements.options.forEach((row, offset) => showSelected(row, page.start + offset === selectedIndex));
    elements.firstRow = page.start;
    elements.page.hidden = page.pageCount <= 1;
    elements.page.textContent = `Page ${String(page.page + 1)}/${String(page.pageCount)}`;
    if (elements.root !== undefined) elements.root.style.opacity = this.isFocused ? undefined : UNFOCUSED_OPACITY;
  }

  private hintElements(hint: string): Box[] {
    const format = this.opts.formatHint;
    return hint.split(/\r?\n/).map((line) => {
      if (format === undefined) return indented(1, singleLine(line, { color: themeColor('textMuted') }));
      const block = singleLine('');
      block.append(...spansFromAnsi(format(line)));
      return indented(1, block);
    });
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

  private optionRow(option: ChoiceOption): OptionRow {
    const pointer = span('', { userSelect: 'none' });
    const label = new Span(option.label);
    const line = singleLine('');
    line.append(pointer, label);
    if (option.value === this.opts.currentValue) {
      line.append(span(` ${CURRENT_MARK}`, { color: themeColor('success'), userSelect: 'none' }));
    }
    const element = new Box();
    element.append(line);
    const description = wrapped(option.description ?? '', 'textMuted');
    if (description !== undefined) element.append(indented(4, description));
    return { element, option, pointer, label, description };
  }
}

function elementRegions({ rows, firstRow }: PickerElements, origin: Box): MouseRowRegion[] {
  const top = origin.getBoundingClientRect().y;
  return rows.children.map((row, offset) => {
    const rect = row.getBoundingClientRect();
    return { start: rect.y - top, end: rect.y + rect.height - top, index: firstRow + offset };
  });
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
  readonly page: TextBlock;
  options: OptionRow[];
  root: Box | undefined;
  origin: Box | undefined;
  hint: string | undefined;
  hintSuffix: string;
  firstRow: number;
}

function previewLabelElement(text: string): Box {
  const label = text.trimStart();
  return indented(text.length - label.length, singleLine(label, { color: themeColor('textMuted') }));
}

function span(text: string, style: SpanStyle): Span {
  const node = new Span(text);
  Object.assign(node.style, style);
  return node;
}

function singleLine(text: string, style: Partial<TextBlockStyle> = {}): TextBlock {
  const block = new TextBlock(text);
  Object.assign(block.style, { textWrap: 'nowrap', textOverflow: 'ellipsis' }, style);
  return block;
}

function blankRow(): Box {
  const box = new Box();
  box.style.height = 1;
  return box;
}

function wrappedText(indent: number, text: string, tone: ColorToken): Box[] {
  const block = wrapped(text, tone);
  return block === undefined ? [] : [indented(indent, block)];
}

function wrapped(text: string, tone: ColorToken): TextBlock | undefined {
  const words = text.trim().split(/\s+/).join(' ');
  if (words.length === 0) return undefined;
  const block = new TextBlock(words);
  block.style.color = themeColor(tone);
  return block;
}

function indented(indent: number, block: TextBlock): Box {
  const box = new Box();
  box.style.paddingLeft = indent;
  box.append(block);
  return box;
}

interface OptionRow {
  readonly element: Box;
  readonly option: ChoiceOption;
  readonly pointer: Span;
  readonly label: Span;
  readonly description: TextBlock | undefined;
}

function showSelected({ option, pointer, label, description }: OptionRow, selected: boolean): void {
  const mark = `  ${selected ? SELECT_POINTER : ' '} `;
  if (pointer.textContent !== mark) pointer.textContent = mark;
  pointer.style.color = themeColor(selected ? 'primary' : 'textDim');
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
  invalidate(): void;
  dispose(): void;
}

export interface PreviewChoicePickerOptions extends ChoicePickerOptions {
  readonly preview: ChoicePreview;
  readonly layout?: DockLayout;
  readonly previewLabel?: string;
  readonly onPreviewScroll?: (direction: -1 | 1) => void;
}

const PREVIEW_LABEL = [' Preview', ''] as const;

export class PreviewChoicePickerComponent extends DockSection implements Focusable {
  private readonly picker: ChoicePickerComponent;
  private headPart: Box | undefined;
  private footPart: Box | undefined;

  constructor(private readonly opts: PreviewChoicePickerOptions) {
    super(opts.layout);
    this.picker = new ChoicePickerComponent(opts);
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
        return;
      }
      if (matchesKey(data, Key.pageDown) || matchesKey(data, Key.right)) {
        scrollPreview(1);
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
  }

  override consumeOverflowChange(): boolean {
    const changed = super.consumeOverflowChange();
    if (changed && this.headPart?.isConnected === true) {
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
            [this.opts.previewLabel ?? PREVIEW_LABEL[0], ''].map((line) =>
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
    if (part === 'head') return () => this.headPartElement();
    if (part === 'foot') return () => this.footPartElement();
    return undefined;
  }

  private headPartElement(): Box {
    const part = new Box();
    Object.assign(part.style, { borderTopStyle: 'solid', borderColor: themeColor('primary') });
    part.append(
      this.picker.headElement(part),
      previewLabelElement(this.opts.previewLabel ?? PREVIEW_LABEL[0]),
      blankRow(),
    );
    this.headPart = part;
    this.picker.setHintSuffix(this.hintSuffix(undefined));
    this.fadeParts();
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

  private fadeParts(): void {
    const opacity = this.focused ? undefined : UNFOCUSED_OPACITY;
    if (this.headPart !== undefined) this.headPart.style.opacity = opacity;
    if (this.footPart !== undefined) this.footPart.style.opacity = opacity;
  }

  private hintSuffix(width: number | undefined): string {
    const hints = [
      width !== undefined && this.bodyOverflows(width) ? 'shift+↑/↓ scroll' : undefined,
      this.opts.onPreviewScroll === undefined ? undefined : '←→ page',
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
    if (this.picker.selectedValue() !== shown) this.scrollBodyToTop();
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
