import {
  Key,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  type Focusable,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import {
  AnsiComponentElement,
  Box,
  eventMap,
  Span,
  TextBlock,
  themeColor,
  TuiCustomEvent,
  type Element,
  type ElementEventMap,
} from '@moonshot-ai/pi-tui/dom';
import type { KimiWorktree } from '@moonshot-ai/kimi-code-sdk';

import { WORKTREE_SHORT_SHA_LENGTH } from '#/constant/worktree';
import {
  DockSection,
  finishDialogLines,
  type DockLayout,
  type DockPart,
} from '#/tui/components/chrome/dock-section';
import { CURRENT_MARK, SELECT_POINTER } from '#/tui/constant/symbols';
import { searchWords, t, type LocalizedText } from '#/tui/i18n';
import { currentTheme, type ColorToken } from '#/tui/theme';
import {
  focusOnUnfocusedMouse,
  handleSelectableListMouse,
  type MouseRowRegion,
} from '#/tui/utils/mouse-hit-test';
import { SearchableList } from '#/tui/utils/searchable-list';
import { abbreviateHome } from '#/utils/paths';

import { DialogTitleRow, SearchQueryRow } from './choice-picker';
import {
  choiceLine,
  DECORATION,
  fadeUnlessFocused,
  ONE_ROW,
  PointerPressTracker,
  showChoice,
  showText,
} from './dialog-elements';
import { HintRow, inlineHint, KeyHints } from './key-hints';
import { truncatePathLeft } from './session-picker';

export type WorktreePanelRow =
  | {
      readonly kind: 'source';
      readonly path: string;
      readonly branch?: string;
      readonly head?: string;
      readonly current: boolean;
    }
  | { readonly kind: 'worktree'; readonly worktree: KimiWorktree; readonly current: boolean };

export type WorktreeRow = Extract<WorktreePanelRow, { readonly kind: 'worktree' }>;

export interface WorktreePanelNotice {
  readonly text: string;
  readonly tone: ColorToken;
  readonly hint?: string;
}

export interface WorktreePanelOptions {
  readonly repoName: string;
  readonly rows: readonly WorktreePanelRow[];
  readonly pageSize?: number;
  readonly layout?: DockLayout;
  readonly onOpen: (row: WorktreePanelRow) => void;
  readonly onNew: (initialName?: string) => void;
  readonly onDelete: (row: WorktreeRow) => void;
  readonly onCancel: () => void;
}

const HINT: LocalizedText = {
  en: '↑↓ navigate · Enter open · Ctrl+N new · Ctrl+X delete · Esc cancel',
  zh: '↑↓ 移动 · Enter 打开 · Ctrl+N 新建 · Ctrl+X 删除 · Esc 取消',
};
const SEARCH_HINT: LocalizedText = { en: '  (type to search)', zh: '  （输入即可搜索）' };
const SEARCH_LABEL: LocalizedText = { en: 'Search: ', zh: '搜索：' };
const MISSING_TAG: LocalizedText = { en: 'missing', zh: '目录不存在' };
const DETACHED_TAG: LocalizedText = { en: 'detached', zh: '分离头指针' };
const missingNotice = (): WorktreePanelNotice => ({
  text: t({ en: "This worktree's directory is missing.", zh: '这个工作树的目录不存在。' }),
  tone: 'warning',
  hint: t({ en: ' Press Ctrl+X to remove the git record.', zh: '按 Ctrl+X 移除 git 记录。' }),
});
const SOURCE_DELETE_NOTICE: LocalizedText = {
  en: "You can't delete the source checkout.",
  zh: '不能删除主仓库。',
};
const CURRENT_DELETE_NOTICE: LocalizedText = {
  en: "You're in this worktree. Leave it first, or exit Kimi Code to clean it up.",
  zh: '你正在这个工作树中。先离开它，或在退出 Kimi Code 时清理。',
};
const CURRENT_EXTERNAL_DELETE_NOTICE: LocalizedText = {
  en: "You're in this worktree. Switch to another checkout first.",
  zh: '你正在这个工作树中。先切换到其他工作树或主仓库。',
};
const MIN_NAME_WIDTH = 8;
const MAX_SUGGESTED_WORKTREE_NAME = 64;
const WINDOWS_DEVICE_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/;

export function suggestWorktreeName(query: string): string | undefined {
  const sanitized = query
    .trim()
    .toLowerCase()
    .replaceAll(/[/\\\s]+/g, '-')
    .replaceAll(/[^a-z0-9._-]+/g, '-')
    .replaceAll(/\.{2,}/g, '-')
    .replaceAll(/-{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, MAX_SUGGESTED_WORKTREE_NAME)
    .replace(/[-.]+$/g, '');
  if (sanitized.length === 0 || WINDOWS_DEVICE_NAME.test(sanitized)) return undefined;
  return sanitized;
}

interface BodyRowElements {
  readonly element: Box;
  readonly nameCell: TextBlock;
  readonly pointer: Span;
  readonly label: Span;
  readonly sideCell: TextBlock;
  readonly tagSpan: Span;
  readonly currentSpan: Span;
  index: number;
}

export class WorktreeHeadView extends Box {
  readonly #titleRow = new DialogTitleRow({
    title: t({ en: 'Worktrees', zh: '工作树' }),
    searchable: true,
  });
  readonly #hint = new KeyHints('textMuted', { paddingLeft: 1 });
  readonly #notice = new Box();
  readonly #searchRow = new SearchQueryRow();
  #shownNotice: WorktreePanelNotice | undefined;
  #focused = false;

  constructor(options: { repoName?: string } = {}) {
    super();

    this.style.borderTopStyle = 'solid';
    this.style.borderColor = themeColor('primary');

    const spacer = new Box();
    spacer.style.height = 1;

    this.append(this.#titleRow, this.#hint.element, this.#notice, spacer, this.#searchRow);
    this.repoName = options.repoName ?? '';
  }

  get repoName(): string {
    return this.#titleRow.note ?? '';
  }

  set repoName(value: string) {
    this.#titleRow.note = value;
  }

  get query(): string {
    return this.#searchRow.query;
  }

  set query(value: string) {
    this.#titleRow.hasQuery = value.length > 0;
    this.#searchRow.query = value;
  }

  get hint(): string {
    return this.#hint.text;
  }

  set hint(value: string) {
    this.#hint.text = value;
  }

  get notice(): WorktreePanelNotice | undefined {
    return this.#shownNotice;
  }

  set notice(value: WorktreePanelNotice | undefined) {
    if (this.#shownNotice === value) return;
    this.#shownNotice = value;
    this.#notice.replaceChildren(...noticeRows(value));
  }

  get focused(): boolean {
    return this.#focused;
  }

  set focused(value: boolean) {
    this.#focused = value;
    fadeUnlessFocused(this, value);
  }
}

export interface WorktreeBodyViewEventMap extends ElementEventMap {
  itemselect: TuiCustomEvent<{ readonly index: number }>;
  itemactivate: TuiCustomEvent<{ readonly index: number }>;
  createactivate: TuiCustomEvent<null>;
}

export class WorktreeBodyView extends Box {
  declare readonly [eventMap]: WorktreeBodyViewEventMap;

  readonly #emptyNodes: readonly Box[];
  readonly #emptyHeading = new TextBlock('');
  readonly #createCta = new Span('');
  readonly #rows: BodyRowElements[] = [];
  readonly #press = new PointerPressTracker();
  #mode: 'none' | 'empty' | 'rows' = 'none';
  #shownCount = 0;
  #focused = false;
  #shownAt = 0;
  #measuredWidth = 0;

  constructor(options: { shownAt?: number } = {}) {
    super();

    this.#press.watch(this);

    this.#emptyHeading.style.textWrap = 'nowrap';
    this.#emptyHeading.style.textOverflow = 'ellipsis';
    this.#emptyHeading.style.color = themeColor('textMuted');
    const emptyHeadingRow = new Box();
    emptyHeadingRow.style.paddingLeft = 2;
    emptyHeadingRow.append(this.#emptyHeading);

    const pointerSpan = new Span(`  ${SELECT_POINTER} `);
    pointerSpan.style.color = themeColor('primary');
    pointerSpan.style.userSelect = DECORATION.userSelect;
    pointerSpan.style.pointerEvents = DECORATION.pointerEvents;
    this.#createCta.style.color = themeColor('primary');
    this.#createCta.style.bold = true;
    const fromHead = new Span(t({ en: '  from HEAD', zh: '  基于 HEAD' }));
    fromHead.style.color = themeColor('textMuted');
    const createRow = new TextBlock('');
    createRow.style.textWrap = 'nowrap';
    createRow.style.textOverflow = 'ellipsis';
    createRow.append(pointerSpan, this.#createCta, fromHead);

    this.#shownAt = options.shownAt ?? Date.now();
    this.#press.bind(createRow, {
      active: () => this.#focused,
      selectOnHover: () => false,
      shownAt: this.#shownAt,
      select: () => {},
      activate: () => {
        this.dispatchEvent(new TuiCustomEvent('createactivate', { detail: null }));
      },
    });
    const createBox = new Box();
    createBox.append(createRow);
    const emptySpacer = new Box();
    emptySpacer.style.height = 1;
    this.#emptyNodes = [emptyHeadingRow, emptySpacer, createBox];
  }

  get focused(): boolean {
    return this.#focused;
  }

  set focused(value: boolean) {
    this.#focused = value;
    fadeUnlessFocused(this, value);
  }

  get measuredWidth(): number {
    return this.#measuredWidth;
  }

  set measuredWidth(value: number) {
    this.#measuredWidth = value;
  }

  clearWheelSync(): void {
    this.#press.clearWheelSync();
  }

  rowElementForIndex(selected: number): Element | undefined {
    if (this.#mode !== 'rows') return undefined;
    return this.#rows.slice(0, this.#shownCount).find((entry) => entry.index === selected)?.element;
  }

  showRows(
    rows: readonly WorktreePanelRow[],
    repoName: string,
    startIndex: number,
    selectedIndex: number,
    query: string,
  ): void {
    if (rows.length === 0) {
      showText(
        this.#emptyHeading,
        query.trim().length > 0
          ? t({ en: 'No matches', zh: '没有匹配项' })
          : t({ en: 'No worktrees yet.', zh: '还没有工作树。' }),
      );
      const suggested = suggestWorktreeName(query);
      showText(
        this.#createCta,
        suggested === undefined
          ? t({ en: '+ Create new worktree', zh: '+ 新建工作树' })
          : t({ en: `+ Create "${suggested}"`, zh: `+ 新建「${suggested}」` }),
      );
      if (this.#mode !== 'empty') {
        this.#mode = 'empty';
        this.#shownCount = 0;
        this.replaceChildren(...this.#emptyNodes);
      }
      return;
    }

    while (this.#rows.length < rows.length) this.#rows.push(this.#createBodyRow());
    const measuredWidth =
      this.#measuredWidth > 0 ? this.#measuredWidth : this.getBoundingClientRect().width;
    const nameWidth = measureNameWidth(
      rows,
      repoName,
      measuredWidth > 0 ? measuredWidth : Number.MAX_SAFE_INTEGER,
    );
    rows.forEach((row, offset) => {
      const item = this.#rows[offset]!;
      const index = startIndex + offset;
      const selected = index === selectedIndex;
      item.index = index;
      item.nameCell.style.width = 4 + nameWidth;
      showText(item.label, rowName(row, repoName));
      showChoice(item.pointer, item.label, selected);
      const tag = rowSideTag(row);
      showText(item.tagSpan, tag?.text ?? '');
      if (tag !== undefined) item.tagSpan.style.color = themeColor(tag.tone);
      showText(
        item.currentSpan,
        row.current ? (tag === undefined ? t(CURRENT_MARK) : ` ${t(CURRENT_MARK)}`) : '',
      );
      item.sideCell.hidden = tag === undefined && !row.current;
      item.sideCell.style.userSelect = tag === undefined ? 'none' : undefined;
    });
    if (this.#mode !== 'rows' || this.#shownCount !== rows.length) {
      this.#mode = 'rows';
      this.#shownCount = rows.length;
      this.replaceChildren(...this.#rows.slice(0, rows.length).map((item) => item.element));
    }
  }

  #createBodyRow(): BodyRowElements {
    const { line: nameCell, pointer, label } = choiceLine('');
    nameCell.style.flexShrink = 0;
    const tagSpan = new Span('');
    const currentSpan = new Span('');
    currentSpan.style.color = themeColor('success');
    currentSpan.style.userSelect = 'none';
    const sideCell = new TextBlock('');
    sideCell.style.textWrap = 'nowrap';
    sideCell.style.textOverflow = 'ellipsis';
    sideCell.style.flexBasis = 0;
    sideCell.style.flexGrow = 1;
    sideCell.append(tagSpan, currentSpan);
    const element = new Box();
    element.style.flexDirection = 'row';
    element.style.gap = 2;
    element.append(nameCell, sideCell);
    const item: BodyRowElements = {
      element,
      nameCell,
      pointer,
      label,
      sideCell,
      tagSpan,
      currentSpan,
      index: 0,
    };
    this.#press.bind(element, {
      active: () => this.#focused,
      shownAt: this.#shownAt,
      select: () => {
        this.dispatchEvent(new TuiCustomEvent('itemselect', { detail: { index: item.index } }));
      },
      activate: () => {
        this.dispatchEvent(new TuiCustomEvent('itemactivate', { detail: { index: item.index } }));
      },
    });
    return item;
  }
}

export class WorktreeFootView extends Box {
  readonly #status = new Box();
  readonly #pathSlot = new Box();
  readonly #count = new HintRow({ ...ONE_ROW, color: themeColor('textMuted') }, { flexShrink: 0 });
  #focused = false;

  constructor() {
    super();

    this.style.borderBottomStyle = 'solid';
    this.style.borderColor = themeColor('primary');

    this.#pathSlot.style.flexBasis = 0;
    this.#pathSlot.style.flexGrow = 1;
    this.#status.style.flexDirection = 'row';
    this.#status.style.gap = 2;
    this.#status.style.paddingLeft = 1;
    this.#status.style.paddingRight = 1;
    this.#status.append(this.#pathSlot, this.#count.element);

    const spacer = new Box();
    spacer.style.height = 1;
    this.append(spacer, this.#status);
  }

  get pathNode(): Element | undefined {
    return this.#pathSlot.children[0];
  }

  set pathNode(value: Element | undefined) {
    if (value === undefined) this.#pathSlot.replaceChildren();
    else this.#pathSlot.replaceChildren(value);
  }

  get focused(): boolean {
    return this.#focused;
  }

  set focused(value: boolean) {
    this.#focused = value;
    fadeUnlessFocused(this, value);
  }

  syncStatus(count: string, hasSelection: boolean): void {
    this.#count.text = count;
    this.#count.element.hidden = count === '';
    this.#status.hidden = count === '' && !hasSelection;
  }
}

export class WorktreePanelComponent extends DockSection implements Focusable {
  private readonly list: SearchableList<WorktreePanelRow>;
  private readonly shownAt = Date.now();
  private totalRows: number;
  private notice: WorktreePanelNotice | undefined;
  private rowRegions: readonly MouseRowRegion[] = [];
  private emptyCreateRow: MouseRowRegion | undefined;
  private isFocused = false;
  private head: WorktreeHeadView | undefined;
  private body: WorktreeBodyView | undefined;
  private foot: WorktreeFootView | undefined;

  constructor(private readonly opts: WorktreePanelOptions) {
    super(opts.layout);
    this.totalRows = opts.rows.length;
    this.list = new SearchableList({
      items: opts.rows,
      toSearchText: (row) => rowSearchText(row, opts.repoName),
      pageSize: opts.layout === undefined ? opts.pageSize : opts.layout.maxBodyRows,
      initialIndex: Math.max(0, opts.rows.findIndex((row) => row.current)),
      searchable: true,
    });
  }

  get focused(): boolean {
    return this.isFocused;
  }

  set focused(focused: boolean) {
    this.isFocused = focused;
    this.updateParts();
  }

  setRows(rows: readonly WorktreePanelRow[]): void {
    this.totalRows = rows.length;
    this.list.setItems(rows);
    this.updateParts();
  }

  setNotice(notice: WorktreePanelNotice | undefined): void {
    this.notice = notice;
    this.updateParts();
  }

  handleInput(data: string): void {
    this.body?.clearWheelSync();
    this.applyInput(data);
    this.updateParts();
  }

  private applyInput(data: string): void {
    if (this.list.isPasting()) {
      const previousQuery = this.list.view().query;
      if (this.list.handleKey(data)) {
        this.notice = undefined;
        if (this.list.view().query !== previousQuery) this.scrollBodyToTop();
        this.ensureSelectedVisible();
      }
      return;
    }
    if (matchesKey(data, Key.ctrl('c')) || matchesKey(data, Key.ctrl('d'))) {
      this.opts.onCancel();
      return;
    }
    if (matchesKey(data, Key.escape)) {
      if (this.list.clearQuery()) {
        this.notice = undefined;
        this.scrollBodyToTop();
        return;
      }
      this.opts.onCancel();
      return;
    }
    const row = this.list.selected();
    if (matchesKey(data, Key.enter)) {
      if (row !== undefined) {
        this.open(row);
      } else {
        this.opts.onNew(suggestWorktreeName(this.list.view().query));
      }
      return;
    }
    if (matchesKey(data, Key.ctrl('n'))) {
      this.opts.onNew(suggestWorktreeName(this.list.view().query));
      return;
    }
    if (matchesKey(data, Key.ctrl('x'))) {
      if (row !== undefined) this.delete(row);
      return;
    }
    const previousQuery = this.list.view().query;
    if (this.list.handleKey(data)) {
      this.notice = undefined;
      if (this.list.view().query !== previousQuery) this.scrollBodyToTop();
      this.ensureSelectedVisible();
    }
  }

  protected override renderPart(part: DockPart, width: number): string[] {
    switch (part) {
      case 'head':
        return this.finishLines(this.renderHead(width), width);
      case 'body':
        return this.finishLines(this.renderBody(width), width);
      case 'foot':
        return this.finishLines(this.renderFoot(width), width);
    }
  }

  override consumeOverflowChange(): boolean {
    let changed = super.consumeOverflowChange();
    const width = this.body?.getBoundingClientRect().width ?? 0;
    if (this.body !== undefined && width > 0 && width !== this.body.measuredWidth) {
      this.body.measuredWidth = width;
      this.updateParts();
      changed = true;
    }
    return changed;
  }

  protected override partElement(part: DockPart): (() => Box) | undefined {
    if (part === 'head') return () => this.headElement();
    if (part === 'body') return () => this.bodyElement();
    return () => this.footElement();
  }

  protected override handlePartMouse(part: DockPart, event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const result = this.partMouse(part, event);
    this.updateParts();
    return result;
  }

  private partMouse(part: DockPart, event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (!this.focused) return focusOnUnfocusedMouse(event);
    if (this.body?.isConnected === true) return undefined;
    if (part !== 'body') return undefined;
    if (this.emptyCreateRow !== undefined) {
      return handleSelectableListMouse({
        event,
        focused: this.focused,
        shownAt: this.shownAt,
        regions: [this.emptyCreateRow],
        select: () => false,
        activate: () => {
          this.opts.onNew(suggestWorktreeName(this.list.view().query));
        },
      });
    }
    return handleSelectableListMouse({
      event,
      focused: this.focused,
      shownAt: this.shownAt,
      regions: this.rowRegions,
      select: (index) => this.selectIndex(index),
      activate: (index) => {
        const row = this.list.view().items[index];
        if (row !== undefined) this.open(row);
      },
    });
  }

  private headElement(): WorktreeHeadView {
    const head = new WorktreeHeadView({ repoName: this.opts.repoName });
    this.head = head;
    this.updateParts();
    return head;
  }

  private bodyElement(): WorktreeBodyView {
    const body = new WorktreeBodyView({ shownAt: this.shownAt });
    body.addEventListener('itemselect', ({ detail }) => {
      if (this.selectIndex(detail.index)) this.updateParts();
    });
    body.addEventListener('itemactivate', ({ detail }) => {
      const row = this.list.view().items[detail.index];
      if (row !== undefined) {
        this.open(row);
        this.updateParts();
      }
    });
    body.addEventListener('createactivate', () => {
      this.opts.onNew(suggestWorktreeName(this.list.view().query));
      this.updateParts();
    });
    this.body = body;
    this.updateParts();
    return body;
  }

  private footElement(): WorktreeFootView {
    const foot = new WorktreeFootView();
    const path = new AnsiComponentElement({
      render: (width) => [this.selectedPathLine(width)],
      invalidate: () => {},
    });
    foot.pathNode = path;
    this.foot = foot;
    this.updateParts();
    return foot;
  }

  private updateParts(): void {
    const { head, body, foot } = this;
    if (head === undefined && body === undefined && foot === undefined) return;
    const view = this.list.view();
    if (head !== undefined) {
      head.query = view.query;
      head.hint = hintText(view.query);
      head.notice = this.notice;
      head.focused = this.focused;
    }
    if (body !== undefined) {
      const startIndex = this.layout === undefined ? view.page.start : 0;
      const rows =
        this.layout === undefined ? view.items.slice(view.page.start, view.page.end) : view.items;
      body.showRows(rows, this.opts.repoName, startIndex, view.selectedIndex, view.query);
      body.focused = this.focused;
    }
    if (foot !== undefined) {
      foot.syncStatus(this.counterText(view), view.items[view.selectedIndex] !== undefined);
      foot.focused = this.focused;
    }
  }

  private selectedPathLine(width: number): string {
    const view = this.list.view();
    const selected = view.items[view.selectedIndex];
    if (selected === undefined) return '';
    const line = currentTheme.fg('textMuted', truncatePathLeft(abbreviateHome(rowPath(selected)), width));
    return this.focused ? line : currentTheme.fade(line);
  }

  private renderHead(width: number): string[] {
    const view = this.list.view();
    const titleSuffix = view.query.length === 0 ? t(SEARCH_HINT) : '';
    const hint = hintText(view.query);
    const lines = [
      currentTheme.fg('primary', '─'.repeat(width)),
      currentTheme.boldFg('primary', t({ en: ' Worktrees', zh: ' 工作树' })) +
        currentTheme.fg('textMuted', `  ${this.opts.repoName}${titleSuffix}`),
      currentTheme.fg('textMuted', ` ${hint}`),
    ];
    if (this.notice !== undefined) {
      for (const line of noticeText(this.notice).split('\n')) {
        lines.push(currentTheme.fg(this.notice.tone, ` ${line}`));
      }
    }
    lines.push('');
    if (view.query.length > 0) {
      lines.push(
        currentTheme.fg('primary', ` ${t(SEARCH_LABEL)}`) + currentTheme.fg('text', view.query),
      );
    }
    return lines;
  }

  private renderBody(width: number): string[] {
    const view = this.list.view();
    const startIndex = this.layout === undefined ? view.page.start : 0;
    const rows = this.layout === undefined ? view.items.slice(view.page.start, view.page.end) : view.items;
    if (rows.length === 0) {
      this.rowRegions = [];
      const suggested = suggestWorktreeName(view.query);
      const heading =
        view.query.trim().length > 0
          ? t({ en: '  No matches', zh: '  没有匹配项' })
          : t({ en: '  No worktrees yet.', zh: '  还没有工作树。' });
      const cta =
        suggested === undefined
          ? t({ en: '+ Create new worktree', zh: '+ 新建工作树' })
          : t({ en: `+ Create "${suggested}"`, zh: `+ 新建「${suggested}」` });
      this.emptyCreateRow = { start: 2, end: 3, index: 0 };
      return [
        currentTheme.fg('textMuted', heading),
        '',
        currentTheme.fg('primary', `  ${SELECT_POINTER} `) +
          currentTheme.boldFg('primary', cta) +
          currentTheme.fg('textMuted', t({ en: '  from HEAD', zh: '  基于 HEAD' })),
      ];
    }
    this.emptyCreateRow = undefined;
    const nameWidth = measureNameWidth(rows, this.opts.repoName, width);
    const regions: MouseRowRegion[] = [];
    const lines: string[] = [];
    rows.forEach((row, offset) => {
      const index = startIndex + offset;
      const start = lines.length;
      lines.push(renderRow(row, this.opts.repoName, index === view.selectedIndex, nameWidth));
      regions.push({ start, end: lines.length, index });
    });
    this.rowRegions = regions;
    return lines;
  }

  private renderFoot(width: number): string[] {
    const view = this.list.view();
    const lines = [''];
    const selected = view.items[view.selectedIndex];
    const count = this.counterText(view);
    if (selected !== undefined) {
      const rightPlain = count === '' ? '' : `${count} `;
      const rightWidth = visibleWidth(rightPlain);
      const leftBudget = Math.max(1, width - 1 - (rightWidth > 0 ? rightWidth + 2 : 1));
      const path = truncatePathLeft(abbreviateHome(rowPath(selected)), leftBudget);
      const leftStyled = ` ${currentTheme.fg('textMuted', path)}`;
      if (rightWidth === 0) {
        lines.push(leftStyled);
      } else {
        const gap = Math.max(1, width - (1 + visibleWidth(path)) - rightWidth);
        lines.push(`${leftStyled}${' '.repeat(gap)}${currentTheme.fg('textMuted', rightPlain)}`);
      }
    } else if (count !== '') {
      const rightPlain = `${count} `;
      const pad = Math.max(1, width - visibleWidth(rightPlain));
      lines.push(`${' '.repeat(pad)}${currentTheme.fg('textMuted', rightPlain)}`);
    }
    lines.push(currentTheme.fg('primary', '─'.repeat(width)));
    return lines;
  }

  private counterText(view: ReturnType<SearchableList<WorktreePanelRow>['view']>): string {
    if (view.query.length > 0) return `${String(view.items.length)} / ${String(this.totalRows)}`;
    if (this.layout === undefined) {
      const visibleCount = view.page.end - view.page.start;
      if (view.items.length > visibleCount) {
        return `${String(view.page.start + 1)}–${String(view.page.end)} / ${String(view.items.length)}`;
      }
      return '';
    }
    if (view.items.length > this.layout.maxBodyRows) {
      return `${String(view.selectedIndex + 1)} / ${String(view.items.length)}`;
    }
    return '';
  }

  private finishLines(lines: readonly string[], width: number): string[] {
    return finishDialogLines(lines, width, this.focused);
  }

  private selectIndex(index: number): boolean {
    const changed = this.list.view().selectedIndex !== index;
    if (changed) this.notice = undefined;
    this.list.moveTo(index);
    return changed;
  }

  private ensureSelectedVisible(): void {
    if (this.layout === undefined) return;
    const selected = this.list.view().selectedIndex;
    if (this.body?.isConnected === true) {
      this.updateParts();
      const item = this.body.rowElementForIndex(selected);
      if (item !== undefined) {
        this.ensureBodyElementVisible(item);
        return;
      }
    }
    const region = this.rowRegions.find((item) => item.index === selected);
    if (region !== undefined) {
      this.ensureBodyVisible(region.start, region.end);
    } else {
      this.ensureBodyVisible(selected, selected + 1);
    }
  }

  private open(row: WorktreePanelRow): void {
    if (row.current) {
      this.opts.onCancel();
    } else if (row.kind === 'worktree' && row.worktree.missing) {
      this.notice = missingNotice();
    } else {
      this.opts.onOpen(row);
    }
  }

  private delete(row: WorktreePanelRow): void {
    if (row.kind === 'source') {
      this.notice = { text: t(SOURCE_DELETE_NOTICE), tone: 'warning' };
    } else if (row.current) {
      this.notice = {
        text: t(row.worktree.managed ? CURRENT_DELETE_NOTICE : CURRENT_EXTERNAL_DELETE_NOTICE),
        tone: 'warning',
      };
    } else {
      this.opts.onDelete(row);
    }
  }
}

function hintText(query: string): string {
  return query.length > 0
    ? `${t({ en: 'Backspace clear', zh: 'Backspace 清空' })} · ${t(HINT)}`
    : t(HINT);
}

function noticeText({ text, hint }: WorktreePanelNotice): string {
  return hint === undefined ? text : `${text}${hint}`;
}

function noticeRows(notice: WorktreePanelNotice | undefined): Box[] {
  if (notice === undefined) return [];
  const lines = notice.text.split('\n');
  return lines.map((line, index) => {
    const row = new Box();
    if (line === '') {
      row.style.height = 1;
      return row;
    }
    const block = new TextBlock(line);
    block.style.color = themeColor(notice.tone);
    if (notice.hint !== undefined && index === lines.length - 1) {
      block.append(inlineHint(notice.hint));
    }
    row.style.paddingLeft = 1;
    row.append(block);
    return row;
  });
}

function rowName(row: WorktreePanelRow, repoName: string): string {
  return row.kind === 'source' ? repoName : row.worktree.name;
}

function rowPath(row: WorktreePanelRow): string {
  return row.kind === 'source' ? row.path : row.worktree.path;
}

function rowSearchText(row: WorktreePanelRow, repoName: string): string {
  if (row.kind === 'source') {
    const ref =
      row.branch ?? (row.head !== undefined && row.head.length > 0 ? searchWords(DETACHED_TAG) : '');
    return ref === ''
      ? `${repoName} ${abbreviateHome(row.path)} ${row.path}`
      : `${repoName} ${abbreviateHome(row.path)} ${row.path} ${ref}`;
  }
  const branch = row.worktree.branch ?? searchWords(DETACHED_TAG);
  const status = row.worktree.missing ? `${searchWords(MISSING_TAG)} ${branch}` : branch;
  return `${row.worktree.name} ${abbreviateHome(row.worktree.path)} ${row.worktree.path} ${status}`;
}

function measureNameWidth(rows: readonly WorktreePanelRow[], repoName: string, width: number): number {
  const cap = Math.max(MIN_NAME_WIDTH, Math.floor(width * 0.45));
  let measured = MIN_NAME_WIDTH;
  for (const row of rows) {
    const w = visibleWidth(rowName(row, repoName));
    if (w >= cap) return cap;
    if (w > measured) measured = w;
  }
  return measured;
}

function rowSideTag(row: WorktreePanelRow): { readonly text: string; readonly tone: ColorToken } | undefined {
  if (row.kind === 'worktree' && row.worktree.missing) return { text: t(MISSING_TAG), tone: 'warning' };
  const branch = row.kind === 'source' ? row.branch : row.worktree.branch;
  if (branch !== undefined) return { text: branch, tone: 'textMuted' };
  const head = row.kind === 'source' ? row.head : row.worktree.head;
  if (head !== undefined && head.length > 0) {
    return {
      text: `${t(DETACHED_TAG)} ${head.slice(0, WORKTREE_SHORT_SHA_LENGTH)}`,
      tone: 'textMuted',
    };
  }
  return undefined;
}

function renderRow(row: WorktreePanelRow, repoName: string, selected: boolean, nameWidth: number): string {
  const pointer = currentTheme.fg(selected ? 'primary' : 'textDim', `  ${selected ? SELECT_POINTER : ' '} `);
  const name = truncateToWidth(rowName(row, repoName), nameWidth, '…');
  const label = selected ? currentTheme.boldFg('primary', name) : currentTheme.fg('text', name);
  const tag = rowSideTag(row);
  const side = tag === undefined ? '' : currentTheme.fg(tag.tone, tag.text);
  const current = row.current
    ? (side === '' ? '' : ' ') + currentTheme.fg('success', t(CURRENT_MARK))
    : '';
  const tail =
    side === '' && current === ''
      ? ''
      : `${' '.repeat(Math.max(0, nameWidth - visibleWidth(name)))}  ${side}${current}`;
  return pointer + label + tail;
}
