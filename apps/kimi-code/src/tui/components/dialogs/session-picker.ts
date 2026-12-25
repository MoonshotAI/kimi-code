import { stripVTControlCharacters } from 'node:util';

import {
  matchesKey,
  Key,
  sliceByColumn,
  truncateToWidth,
  visibleWidth,
  type Focusable,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import { Box, Span, TextBlock, themeColor } from '@moonshot-ai/pi-tui/dom';
import { formatSessionLabel } from '#/migration/index';
import { DockSection, type DockLayout, type DockPart } from '#/tui/components/chrome/dock-section';
import { CURRENT_MARK, SELECT_POINTER } from '#/tui/constant/symbols';
import { t, type LocalizedText } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import {
  focusOnUnfocusedMouse,
  handleSelectableListMouse,
  type MouseRowRegion,
} from '#/tui/utils/mouse-hit-test';
import { printableChar } from '#/tui/utils/printable-key';
import { formatRelativeTime } from '#/tui/utils/relative-time';
import { SearchableList } from '#/tui/utils/searchable-list';
import { SpinnerTicker } from '#/tui/utils/spinner-ticker';
import { layoutStyledTabStrip, layoutTabStrip, type TabStripHitRange } from '#/tui/utils/tab-strip';
import { isSettlingClick } from '#/tui/utils/terminal-focus';
import { abbreviateHome } from '#/utils/paths';

import {
  blankRow,
  indented,
  ONE_ROW,
  PointerPressTracker,
  showText,
  singleLine as singleLineBlock,
  span,
} from './dialog-elements';
import { ElementButtons } from './element-button';
import { HintRow, inlineHint, KeyHints, lineWithHints } from './key-hints';

export type SessionsScope = 'cwd' | 'project' | 'all';

export interface SessionRow {
  readonly id: string;
  readonly title: string | null;
  readonly last_prompt?: string | null;
  readonly work_dir: string;
  readonly project_work_dir?: string;
  readonly worktree?: string;
  readonly missing?: boolean;
  readonly updated_at: number;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
}

const ELLIPSIS = '…';
const DELETE_CONFIRM_COLOR = themeColor('warning');
const DELETING_COLOR = themeColor('textMuted');
const PRIMARY_COLOR = themeColor('primary');
const TEXT_COLOR = themeColor('text');
const TEXT_DIM_COLOR = themeColor('textDim');
const SESSION_TABS: readonly { readonly scope: SessionsScope; readonly label: LocalizedText }[] = [
  { scope: 'cwd', label: { en: 'Cwd', zh: '当前目录' } },
  { scope: 'project', label: { en: 'Project', zh: '当前项目' } },
  { scope: 'all', label: { en: 'All', zh: '全部' } },
];

export function truncatePathLeft(path: string, maxWidth: number): string {
  if (maxWidth <= 0) return '';
  if (visibleWidth(path) <= maxWidth) return path;
  if (maxWidth === 1) return ELLIPSIS;
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const segments = [...segmenter.segment(path)].map((s) => s.segment);
  let used = 0;
  const budget = maxWidth - 1;
  let i = segments.length - 1;
  while (i >= 0) {
    const seg = segments[i];
    if (seg === undefined) break;
    const w = visibleWidth(seg);
    if (used + w > budget) break;
    used += w;
    i--;
  }
  return ELLIPSIS + segments.slice(i + 1).join('');
}

function singleLine(text: string): string {
  return text.replaceAll(/\s+/g, ' ').trim();
}

function sessionSearchText(session: SessionRow): string {
  return singleLine((session.title ?? session.id).trim() || session.id);
}

export class SessionPickerComponent extends DockSection implements Focusable {
  private sessions: SessionRow[];
  private currentSessionId: string;
  private onSelect: (session: SessionRow) => void | Promise<void>;
  private onCancel: () => void;
  private onToggleScope?: (selectedSessionId: string) => void;
  private onSelectScope?: (scope: SessionsScope, selectedSessionId: string) => void;
  private requestRender?: () => void;
  private maxVisibleSessions: number;
  private pageSize: number;
  private visibleCount: number;
  private scope: SessionsScope;
  private readonly showTabs: boolean;
  private loading: boolean;
  private hasMore: boolean;
  private loadingMore: boolean;
  private list: SearchableList<SessionRow>;
  private deleteState?: { session: SessionRow; phase: 'confirm' | 'deleting' };
  private selectInFlight = false;
  private readonly shownAt = Date.now();
  private cardRegions: readonly MouseRowRegion[] = [];
  private tabStripRow: number | undefined;
  private tabHitRanges: readonly TabStripHitRange[] = [];
  private lastVisibleRange: { readonly start: number; readonly count: number } = { start: 0, count: 0 };
  private readonly buttons = new ElementButtons({
    active: () => this.focused && this.deleteState === undefined && !this.selectInFlight,
    onAct: () => this.updateElements(),
  });
  private readonly press = new PointerPressTracker();
  private elements: SessionPickerElements | undefined;
  private readonly spinner = new SpinnerTicker(() => {
    this.invalidate();
    this.requestRender?.();
  });

  focused = false;

  constructor(opts: {
    sessions: SessionRow[];
    loading: boolean;
    currentSessionId: string;
    scope?: SessionsScope;
    showTabs?: boolean;
    layout?: DockLayout;
    initialSelectedSessionId?: string;
    pageSize?: number;
    onSelect: (session: SessionRow) => void | Promise<void>;
    onCancel: () => void;
    onCtrlC?: () => void;
    onCtrlD?: () => void;
    onToggleScope?: (selectedSessionId: string) => void;
    onSelectScope?: (scope: SessionsScope, selectedSessionId: string) => void;
    requestRender?: () => void;
    maxVisibleSessions?: number;
    hasMore?: boolean;
    loadingMore?: boolean;
    onLoadMore?: () => void;
    onSearchDrain?: () => void;
    onDeleteRequest?: (session: SessionRow) => Promise<void>;
  }) {
    super(opts.layout);
    this.sessions = opts.sessions;
    this.loading = opts.loading;
    this.currentSessionId = opts.currentSessionId;
    this.scope = opts.scope ?? 'cwd';
    this.showTabs = opts.showTabs === true;
    this.onSelect = opts.onSelect;
    this.onCancel = opts.onCancel;
    this.onToggleScope = opts.onToggleScope;
    this.onSelectScope = opts.onSelectScope;
    this.requestRender = opts.requestRender;
    this.maxVisibleSessions = opts.maxVisibleSessions ?? 4;
    this.pageSize = Math.max(1, opts.pageSize ?? 50);
    this.hasMore = opts.hasMore ?? false;
    this.loadingMore = opts.loadingMore ?? false;
    this.onLoadMore = opts.onLoadMore;
    this.onSearchDrain = opts.onSearchDrain;
    const initialIndex = this.resolveInitialSelectedIndex(opts.initialSelectedSessionId);
    this.list = new SearchableList({
      items: this.sessions,
      toSearchText: sessionSearchText,
      pageSize: this.pageSize,
      initialIndex,
      searchable: true,
    });
    const initialLoadedPages = Math.ceil((initialIndex + 1) / this.pageSize);
    this.visibleCount = Math.min(this.sessions.length, initialLoadedPages * this.pageSize);
    this.onCtrlC = opts.onCtrlC;
    this.onCtrlD = opts.onCtrlD;
    this.onDeleteRequest = opts.onDeleteRequest;
  }

  private readonly onCtrlC?: () => void;
  private readonly onCtrlD?: () => void;
  private readonly onLoadMore?: () => void;
  private readonly onSearchDrain?: () => void;
  private readonly onDeleteRequest?: (session: SessionRow) => Promise<void>;

  appendSessions(rows: SessionRow[]): void {
    this.sessions = [...this.sessions, ...rows];
    this.list.setItems(this.sessions);
    const filteredCount = this.list.view().items.length;
    this.visibleCount =
      this.layout === undefined
        ? Math.max(this.visibleCount, Math.min(filteredCount, this.pageSize))
        : filteredCount;
    this.updateElements();
  }

  setPaging(hasMore: boolean, loadingMore: boolean): void {
    this.hasMore = hasMore;
    this.loadingMore = loadingMore;
    this.updateElements();
  }

  private resolveInitialSelectedIndex(initialSelectedSessionId: string | undefined): number {
    if (initialSelectedSessionId === undefined) return 0;
    const index = this.sessions.findIndex((session) => session.id === initialSelectedSessionId);
    return Math.max(index, 0);
  }

  private filteredSessions(): readonly SessionRow[] {
    return this.list.view().items;
  }

  private loadedSessions(sessions: readonly SessionRow[] = this.filteredSessions()): SessionRow[] {
    return sessions.slice(0, Math.min(sessions.length, this.visibleCount));
  }

  private syncVisibleCount(previousQuery: string): void {
    const view = this.list.view();
    if (view.query !== previousQuery) {
      this.visibleCount = Math.min(view.items.length, this.pageSize);
      this.scrollBodyToTop();
      if (view.query.length > 0 && previousQuery.length === 0 && this.hasMore) {
        this.onSearchDrain?.();
      }
      return;
    }

    const loadedCount = Math.min(view.items.length, this.visibleCount);
    if (view.selectedIndex >= loadedCount - 1 && loadedCount < view.items.length) {
      this.visibleCount = Math.min(view.items.length, this.visibleCount + this.pageSize);
    }
    if (
      this.hasMore &&
      !this.loadingMore &&
      view.items.length > 0 &&
      view.selectedIndex >= view.items.length - 1
    ) {
      this.onLoadMore?.();
    }
  }

  private pendingScope: SessionsScope | undefined;

  clearPendingScope(): void {
    this.pendingScope = undefined;
  }

  private activeScope(): SessionsScope {
    return this.pendingScope ?? this.scope;
  }

  private switchScope(scope: SessionsScope): void {
    if (scope === this.activeScope()) return;
    this.pendingScope = scope;
    const selectedId = this.list.selected()?.id ?? this.currentSessionId;
    if (this.onSelectScope !== undefined) {
      this.onSelectScope(scope, selectedId);
    } else {
      this.onToggleScope?.(selectedId);
    }
  }

  private cycleTab(delta: -1 | 1): void {
    const currentIndex = SESSION_TABS.findIndex((tab) => tab.scope === this.activeScope());
    const nextIndex = (Math.max(0, currentIndex) + delta + SESSION_TABS.length) % SESSION_TABS.length;
    const nextTab = SESSION_TABS[nextIndex];
    if (nextTab !== undefined) this.switchScope(nextTab.scope);
  }

  handleInput(data: string): void {
    this.press.clearWheelSync();
    if (this.deleteState !== undefined) {
      this.handleDeleteInput(data);
      return;
    }
    if (this.selectInFlight) return;
    if (this.list.isPasting()) {
      const previousQuery = this.list.view().query;
      if (this.list.handleKey(data)) {
        this.syncVisibleCount(previousQuery);
        this.ensureSelectedVisible();
        this.updateElements();
      }
      return;
    }
    if (matchesKey(data, Key.ctrl('c'))) {
      this.onCtrlC?.();
      return;
    }
    if (matchesKey(data, Key.ctrl('d'))) {
      this.onCtrlD?.();
      return;
    }
    if (this.showTabs && matchesKey(data, Key.tab)) {
      this.cycleTab(1);
      return;
    }
    if (this.showTabs && matchesKey(data, Key.shift('tab'))) {
      this.cycleTab(-1);
      return;
    }
    if (matchesKey(data, Key.ctrl('a'))) {
      this.switchScope(this.activeScope() === 'all' ? 'cwd' : 'all');
      return;
    }
    if (matchesKey(data, Key.ctrl('x'))) {
      const selected = this.list.selected();
      if (selected !== undefined && this.onDeleteRequest !== undefined) {
        this.deleteState = { session: selected, phase: 'confirm' };
        this.invalidate();
      }
      return;
    }
    if (matchesKey(data, Key.escape)) {
      if (this.list.clearQuery()) {
        this.visibleCount = Math.min(this.filteredSessions().length, this.pageSize);
        this.scrollBodyToTop();
        this.updateElements();
        return;
      }
      this.onCancel();
      return;
    }
    if (matchesKey(data, Key.enter)) {
      const session = this.list.selected();
      if (session !== undefined) this.triggerSelect(session);
      return;
    }

    const previousQuery = this.list.view().query;
    if (this.list.handleKey(data)) {
      this.syncVisibleCount(previousQuery);
      this.ensureSelectedVisible();
      this.updateElements();
    }
  }

  private triggerSelect(session: SessionRow): void {
    const selection = this.onSelect(session);
    if (selection === undefined) return;
    this.selectInFlight = true;
    this.spinner.start();
    this.invalidate();
    this.requestRender?.();
    const clear = (): void => {
      this.selectInFlight = false;
      this.spinner.stop();
      this.invalidate();
      this.requestRender?.();
    };
    void selection.then(clear, clear);
  }

  private handleDeleteInput(data: string): void {
    const state = this.deleteState;
    if (state === undefined || state.phase === 'deleting') return;
    const k = printableChar(data);
    if (matchesKey(data, Key.escape) || k === 'n' || k === 'N') {
      this.deleteState = undefined;
      this.invalidate();
      return;
    }
    if (k === 'y' || k === 'Y') {
      this.deleteState = { session: state.session, phase: 'deleting' };
      this.invalidate();
      const sessionId = state.session.id;
      const clear = (): void => {
        if (this.deleteState?.session.id !== sessionId) return;
        this.deleteState = undefined;
        this.invalidate();
      };
      void this.onDeleteRequest?.(state.session).then(clear, clear);
    }
  }

  private renderDeleteStateLine(width: number): string {
    const state = this.deleteState;
    if (state === undefined) return '';
    const text = this.deleteStateText(width);
    const styled =
      state.phase === 'confirm'
        ? currentTheme.boldFg('warning', text)
        : currentTheme.fg('textMuted', text);
    return truncateToWidth(styled, width, ELLIPSIS);
  }

  private deleteStateText(width: number): string {
    const state = this.deleteState;
    if (state === undefined) return '';
    const rawTitle = (state.session.title ?? state.session.id).trim() || state.session.id;
    const label = singleLine(
      formatSessionLabel({ title: rawTitle, metadata: state.session.metadata }),
    );
    const prefix =
      state.phase === 'confirm'
        ? t({ en: 'Delete session "', zh: '删除会话「' })
        : t({ en: 'Deleting session "', zh: '正在删除会话「' });
    const suffix =
      state.phase === 'confirm'
        ? t({ en: '"? [y/N]', zh: '」？[y/N]' })
        : t({ en: '"…', zh: '」…' });
    const labelBudget = Math.max(0, width - visibleWidth(prefix) - visibleWidth(suffix));
    const shown = truncateToWidth(label, labelBudget, ELLIPSIS);
    const head = truncateToWidth(
      prefix + shown,
      Math.max(0, width - visibleWidth(suffix)),
      ELLIPSIS,
    );
    return head + suffix;
  }

  dispose(): void {
    this.spinner.dispose();
  }

  override invalidate(): void {
    super.invalidate();
    this.updateElements();
  }

  override consumeOverflowChange(): boolean {
    let changed = super.consumeOverflowChange();
    const bodyWidth = this.elements?.body.getBoundingClientRect().width ?? 0;
    if (this.elements !== undefined && bodyWidth > 0 && bodyWidth !== this.elements.bodyWidth) {
      this.elements.bodyWidth = bodyWidth;
      changed = true;
    }
    this.updateElements();
    return changed;
  }

  protected override partElement(part: DockPart): (() => Box) | undefined {
    if (this.layout === undefined) return undefined;
    return () => {
      const elements = this.ensureElements();
      return part === 'head' ? elements.head : part === 'body' ? elements.body : elements.foot;
    };
  }

  private ensureElements(): SessionPickerElements {
    if (this.elements !== undefined) return this.elements;
    const head = new Box();
    Object.assign(head.style, { borderTopStyle: 'solid', borderColor: themeColor('primary') });
    const titleText = span('', { color: themeColor('primary'), bold: true });
    const searchHint = inlineHint(t({ en: '  (type to search)', zh: '  （输入即可搜索）' }), {
      color: themeColor('textMuted'),
    });
    const title = singleLineBlock('');
    title.append(titleText, searchHint);
    const tabs = new Box();
    Object.assign(tabs.style, { flexDirection: 'row', userSelect: 'none' });
    const spinner = span('', { userSelect: 'none' });
    const resuming = singleLineBlock('', { color: themeColor('textMuted') });
    resuming.append(spinner, t({ en: 'Resuming session…', zh: '正在恢复会话…' }));
    const query = span('', { color: themeColor('text') });
    const search = singleLineBlock('');
    search.append(
      span(t({ en: 'Search: ', zh: '搜索：' }), { color: themeColor('primary') }),
      query,
    );
    const body = new Box();
    body.style.gap = 1;
    this.press.watch(body);
    const foot = new Box();
    Object.assign(foot.style, { borderBottomStyle: 'solid', borderColor: themeColor('primary') });
    const elements: SessionPickerElements = {
      head,
      titleText,
      searchHint,
      tabs,
      hint: new KeyHints('textMuted', {}),
      resuming,
      spinner,
      gap: blankRow(),
      search,
      query,
      body,
      bodyMessage: singleLineBlock('', { color: themeColor('textMuted') }),
      cards: [],
      bodyMode: 'none',
      shownCards: 0,
      bodyWidth: 0,
      foot,
      countGap: blankRow(),
      count: new HintRow({ ...ONE_ROW, color: themeColor('textMuted') }),
      deleteGap: blankRow(),
      deleteLine: singleLineBlock(''),
      tabsKey: undefined,
    };
    head.append(lineWithHints(title), tabs, elements.hint.element, resuming, elements.gap, search);
    foot.append(elements.countGap, elements.count.element, elements.deleteGap, elements.deleteLine);
    this.elements = elements;
    this.updateElements();
    return elements;
  }

  private createCardElements(): SessionCardElements {
    const pointer = singleLineBlock('', { flexShrink: 0, userSelect: 'none' });
    const title = singleLineBlock('');
    const time = span('', { color: themeColor('textDim') });
    const badge = span('', { color: themeColor('success'), userSelect: 'none' });
    const trailing = singleLineBlock('', { flexShrink: 0 });
    trailing.append(time, badge);
    const header = new Box();
    header.style.flexDirection = 'row';
    header.append(pointer, title, trailing);

    const idSpan = span('', { color: themeColor('textMuted') });
    const dirGapSpan = span('', { color: themeColor('textDim') });
    const dirInlineSpan = span('', { color: themeColor('textMuted') });
    const inlineTagGap = span('', {});
    const inlineWorktree = span('', { color: themeColor('accent') });
    const inlineMissingGap = span('', {});
    const inlineMissing = span('', { color: themeColor('warning') });
    const metaFirstLine = singleLineBlock('');
    metaFirstLine.append(
      idSpan,
      dirGapSpan,
      dirInlineSpan,
      inlineTagGap,
      inlineWorktree,
      inlineMissingGap,
      inlineMissing,
    );

    const dirWrapSpan = span('', { color: themeColor('textMuted') });
    const wrapTagGap = span('', {});
    const wrapWorktree = span('', { color: themeColor('accent') });
    const wrapMissingGap = span('', {});
    const wrapMissing = span('', { color: themeColor('warning') });
    const metaSecondLine = singleLineBlock('');
    metaSecondLine.append(dirWrapSpan, wrapTagGap, wrapWorktree, wrapMissingGap, wrapMissing);
    const metaSecond = indented(2, metaSecondLine);

    const promptText = span('', { color: themeColor('textDim') });
    const promptLine = singleLineBlock('');
    promptLine.append(span('› ', { color: themeColor('textDim'), userSelect: 'none' }), promptText);
    const promptBox = indented(2, promptLine);

    const box = new Box();
    box.append(header, indented(2, metaFirstLine), metaSecond, promptBox);
    const card: SessionCardElements = {
      box,
      pointer,
      title,
      trailing,
      time,
      badge,
      idSpan,
      dirGapSpan,
      dirInlineSpan,
      inlineTagGap,
      inlineWorktree,
      inlineMissingGap,
      inlineMissing,
      metaSecond,
      dirWrapSpan,
      wrapTagGap,
      wrapWorktree,
      wrapMissingGap,
      wrapMissing,
      promptBox,
      promptText,
      index: 0,
    };
    this.press.bind(box, {
      active: () => this.focused && this.deleteState === undefined && !this.selectInFlight,
      shownAt: this.shownAt,
      select: () => {
        if (this.selectIndex(card.index)) this.updateElements();
      },
      activate: () => {
        const session = this.list.view().items[card.index];
        if (session !== undefined) this.triggerSelect(session);
      },
    });
    return card;
  }

  private updateElements(): void {
    const elements = this.elements;
    if (elements === undefined) return;
    const loading = this.loading;
    const empty = !loading && this.sessions.length === 0;
    const view = this.list.view();
    const scopeHint = this.scopeHint();
    elements.titleText.textContent = this.scopeTitle();
    elements.searchHint.hidden = loading || empty || view.query.length > 0;
    elements.tabs.hidden = !this.showTabs;
    if (this.showTabs) this.showTabStrip(elements, elements.head.getBoundingClientRect().width);
    elements.hint.element.hidden = loading;
    const hintParts = empty
      ? [
          this.showTabs ? t({ en: 'Tab switch', zh: 'Tab 切换' }) : undefined,
          scopeHint,
          t({ en: 'Esc cancel', zh: 'Esc 取消' }),
        ]
      : [
          ...(view.query.length > 0 ? [t({ en: 'Backspace clear', zh: 'Backspace 清空' })] : []),
          t({ en: '↑↓ navigate', zh: '↑↓ 移动' }),
          this.showTabs ? t({ en: 'Tab switch', zh: 'Tab 切换' }) : undefined,
          scopeHint,
          ...(this.onDeleteRequest !== undefined
            ? [t({ en: 'Ctrl+X delete', zh: 'Ctrl+X 删除' })]
            : []),
          t({ en: 'Enter select', zh: 'Enter 确认' }),
          t({ en: 'Esc cancel', zh: 'Esc 取消' }),
        ];
    elements.hint.text = hintParts.filter((item): item is string => item !== undefined).join(' · ');
    elements.resuming.hidden = loading || empty || !this.selectInFlight;
    elements.spinner.textContent = `${this.spinner.current} `;
    elements.gap.hidden = loading;
    elements.search.hidden = loading || empty || view.query.length === 0;
    elements.query.textContent = view.query;

    const loadedSessions = this.loadedSessions(view.items);
    this.syncBodyElements(elements, view.selectedIndex, loadedSessions);
    const ruleOnly = loading || this.sessions.length === 0 || loadedSessions.length === 0;
    const footer = ruleOnly ? undefined : this.footerText(view.query, view.items.length, loadedSessions.length);
    elements.countGap.hidden = footer === undefined;
    elements.count.element.hidden = footer === undefined;
    elements.count.text = footer ?? '';
    const deleteState = ruleOnly ? undefined : this.deleteState;
    elements.deleteGap.hidden = deleteState === undefined;
    elements.deleteLine.hidden = deleteState === undefined;
    if (deleteState !== undefined) {
      const width = elements.foot.getBoundingClientRect().width;
      elements.deleteLine.textContent = stripVTControlCharacters(
        this.deleteStateText(width > 0 ? width : Number.MAX_SAFE_INTEGER),
      );
      Object.assign(elements.deleteLine.style, {
        color: deleteState.phase === 'confirm' ? DELETE_CONFIRM_COLOR : DELETING_COLOR,
        bold: deleteState.phase === 'confirm',
      });
    }
  }

  private syncBodyElements(
    elements: SessionPickerElements,
    selectedIndex: number,
    loadedSessions: readonly SessionRow[],
  ): void {
    const emptyMessage = this.loading
      ? t({ en: 'Loading sessions…', zh: '正在加载会话…' })
      : this.sessions.length === 0
        ? t({ en: 'No sessions found.', zh: '没有找到会话。' })
        : loadedSessions.length === 0
          ? t({ en: 'No matches', zh: '没有匹配项' })
          : undefined;
    if (emptyMessage !== undefined) {
      if (!this.loading && this.sessions.length > 0) {
        this.lastVisibleRange = { start: 0, count: 0 };
      }
      showText(elements.bodyMessage, emptyMessage);
      if (elements.bodyMode !== 'message') {
        elements.bodyMode = 'message';
        elements.shownCards = 0;
        elements.body.replaceChildren(elements.bodyMessage);
      }
      return;
    }

    this.lastVisibleRange = { start: 0, count: loadedSessions.length };
    while (elements.cards.length < loadedSessions.length) {
      elements.cards.push(this.createCardElements());
    }
    const measured = elements.bodyWidth > 0 ? elements.bodyWidth : elements.body.getBoundingClientRect().width;
    const width = measured > 0 ? measured : Number.MAX_SAFE_INTEGER;
    loadedSessions.forEach((session, index) => {
      const card = elements.cards[index]!;
      card.index = index;
      const isSelected = index === selectedIndex;
      const isCurrent = session.id === this.currentSessionId;
      const time = formatRelativeTime(session.updated_at);
      const badge = isCurrent ? t(CURRENT_MARK) : '';
      const rawTitle = (session.title ?? session.id).trim() || session.id;
      const titleSource = formatSessionLabel({ title: rawTitle, metadata: session.metadata });

      showText(card.pointer, isSelected ? `${SELECT_POINTER} ` : '  ');
      card.pointer.style.color = isSelected ? PRIMARY_COLOR : TEXT_DIM_COLOR;
      showText(card.title, singleLine(titleSource));
      Object.assign(card.title.style, {
        color: isSelected ? PRIMARY_COLOR : TEXT_COLOR,
        bold: isSelected,
      });
      showText(card.time, time.length > 0 ? `  ${time}` : '');
      showText(card.badge, badge.length > 0 ? `  ${badge}` : '');
      card.trailing.style.userSelect = time.length > 0 ? 'text' : 'none';

      const fullId = session.id;
      const idWidth = visibleWidth(fullId);
      const aliasedDir = abbreviateHome(session.work_dir);
      const dirWidth = visibleWidth(aliasedDir);
      const worktreeTag = session.worktree === undefined ? '' : `worktree ${session.worktree}`;
      const missingTag = session.missing === true ? t({ en: 'missing', zh: '目录不存在' }) : '';
      const tagJoin = worktreeTag !== '' && missingTag !== '' ? ' ' : '';
      const hasTags = worktreeTag !== '' || missingTag !== '';
      const tagWidth = hasTags
        ? 3 + visibleWidth(worktreeTag) + visibleWidth(tagJoin) + visibleWidth(missingTag)
        : 0;
      const inlineMeta = 2 + idWidth + 3 + dirWidth + tagWidth <= width;

      if (inlineMeta) {
        showText(card.idSpan, fullId);
        showText(card.dirGapSpan, '   ');
        showText(card.dirInlineSpan, aliasedDir);
        showText(card.inlineTagGap, hasTags ? '   ' : '');
        showText(card.inlineWorktree, worktreeTag);
        showText(card.inlineMissingGap, tagJoin);
        showText(card.inlineMissing, missingTag);
        card.metaSecond.hidden = true;
      } else {
        showText(card.idSpan, fullId);
        showText(card.dirGapSpan, '');
        showText(card.dirInlineSpan, '');
        showText(card.inlineTagGap, '');
        showText(card.inlineWorktree, '');
        showText(card.inlineMissingGap, '');
        showText(card.inlineMissing, '');
        card.metaSecond.hidden = false;
        showText(card.dirWrapSpan, truncatePathLeft(aliasedDir, Math.max(8, width - 2 - tagWidth)));
        showText(card.wrapTagGap, hasTags ? '   ' : '');
        showText(card.wrapWorktree, worktreeTag);
        showText(card.wrapMissingGap, tagJoin);
        showText(card.wrapMissing, missingTag);
      }

      const rawPrompt = session.last_prompt?.trim();
      if (rawPrompt && rawPrompt.length > 0) {
        card.promptBox.hidden = false;
        showText(card.promptText, singleLine(rawPrompt));
      } else {
        card.promptBox.hidden = true;
      }
    });

    if (elements.bodyMode !== 'cards' || elements.shownCards !== loadedSessions.length) {
      elements.bodyMode = 'cards';
      elements.shownCards = loadedSessions.length;
      elements.body.replaceChildren(
        ...elements.cards.slice(0, loadedSessions.length).map((card) => card.box),
      );
    }
  }

  private showTabStrip(elements: SessionPickerElements, width: number): void {
    const activeIndex = Math.max(0, SESSION_TABS.findIndex((tab) => tab.scope === this.scope));
    const strip = layoutStyledTabStrip({
      segments: SESSION_TABS.map((tab) => ` ${t(tab.label)} `),
      activeIndex,
      width: width > 0 ? width : Number.MAX_SAFE_INTEGER,
      styleMarker: (text) => text,
    });
    const line = stripVTControlCharacters(strip.line);
    const key = `${line}\n${strip.hitRanges.map((range) => `${String(range.index)}:${String(range.start)}`).join(' ')}`;
    if (key !== elements.tabsKey) {
      elements.tabsKey = key;
      this.buttons.clear();
      const blocks: TextBlock[] = [];
      let column = 0;
      for (const range of strip.hitRanges) {
        if (range.start > column)
          blocks.push(tabStripText(sliceByColumn(line, column, range.start - column)));
        const text = sliceByColumn(line, range.start, range.end - range.start);
        const block = tabStripText('');
        const tab = SESSION_TABS[range.index];
        const label = ` ${tab === undefined ? '' : t(tab.label)} `;
        if (text.trim() === '<' || text.trim() === '>') {
          block.textContent = text;
          block.style.color = themeColor('textMuted');
        } else {
          const cut = text !== label && text.endsWith('...');
          const shown = span(cut ? text.slice(0, -3) : text, { color: themeColor('textMuted') });
          if (range.index === activeIndex) {
            Object.assign(shown.style, {
              color: themeColor('primaryForeground'),
              backgroundColor: themeColor('primary'),
              bold: true,
            });
          }
          block.append(shown, cut ? '...' : '');
        }
        const scope = SESSION_TABS[range.index]?.scope;
        this.buttons.set(`${String(range.index)}:${String(range.start)}`, block, () => {
          if (scope !== undefined && !isSettlingClick(this.shownAt)) this.switchScope(scope);
        });
        blocks.push(block);
        column = range.end;
      }
      const lineWidth = visibleWidth(line);
      if (column < lineWidth)
        blocks.push(tabStripText(sliceByColumn(line, column, lineWidth - column)));
      elements.tabs.replaceChildren(...blocks);
    }
  }

  protected override onBodyScrolled(): void {
    if (!this.isBodyScrolledNearEnd()) return;
    const filteredCount = this.list.view().items.length;
    if (this.visibleCount < filteredCount) {
      this.visibleCount = Math.min(filteredCount, this.visibleCount + this.pageSize);
      this.updateElements();
      this.invalidate();
      this.requestRender?.();
    }
    if (this.hasMore && !this.loadingMore) {
      this.onLoadMore?.();
    }
  }

  protected override handlePartMouse(part: DockPart, event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (this.deleteState !== undefined || this.selectInFlight) return undefined;
    if (!this.focused) return focusOnUnfocusedMouse(event);
    if (this.elements?.head.isConnected === true) return undefined;
    if (part === 'head') {
      if (!this.showTabs || this.tabStripRow === undefined || event.y !== this.tabStripRow) return undefined;
      if (event.button !== 'left') return undefined;
      const hit = this.tabHitRanges.find((range) => event.x >= range.start && event.x < range.end);
      if (hit === undefined) return undefined;
      if (event.type === 'press') return { handled: true };
      if (event.type === 'click' && !isSettlingClick(this.shownAt)) {
        const target = SESSION_TABS[hit.index];
        if (target !== undefined) this.switchScope(target.scope);
        return { handled: true, render: true };
      }
      return undefined;
    }
    if (part !== 'body') return undefined;
    return handleSelectableListMouse({
      event,
      focused: this.focused,
      shownAt: this.shownAt,
      regions: this.cardRegions,
      select: (index) => this.selectIndex(index),
      activate: (index) => {
        const session = this.list.view().items[index];
        if (session !== undefined) this.triggerSelect(session);
      },
    });
  }

  private selectIndex(index: number): boolean {
    const changed = this.list.view().selectedIndex !== index;
    this.list.moveTo(index);
    return changed;
  }

  private ensureSelectedVisible(): void {
    if (this.layout === undefined) return;
    const selected = this.list.view().selectedIndex;
    if (this.elements?.body.isConnected === true) {
      this.updateElements();
      const card = this.elements.cards[selected];
      if (card !== undefined && selected < this.elements.shownCards) {
        this.ensureBodyElementVisible(card.box);
        return;
      }
    }
    const region = this.cardRegions.find((item) => item.index === selected);
    if (region !== undefined) {
      this.ensureBodyVisible(region.start, region.end);
    }
  }

  private scopeTitle(): string {
    if (this.scope === 'all') return t({ en: 'All sessions', zh: '全部会话' });
    if (this.scope === 'project') return t({ en: 'Project sessions', zh: '项目会话' });
    return t({ en: 'Sessions', zh: '会话' });
  }

  private scopeHint(): string | undefined {
    if (this.onSelectScope === undefined && this.onToggleScope === undefined) return undefined;
    return this.scope === 'all'
      ? t({ en: 'Ctrl+A current cwd', zh: 'Ctrl+A 当前目录' })
      : t({ en: 'Ctrl+A all', zh: 'Ctrl+A 全部' });
  }

  protected override renderPart(part: DockPart, width: number): string[] {
    switch (part) {
      case 'head':
        return this.renderHead(width).map((line) => truncateToWidth(line, width, ELLIPSIS));
      case 'body':
        return this.renderBody(width).map((line) => truncateToWidth(line, width, ELLIPSIS));
      case 'foot':
        return this.renderFoot(width).map((line) => truncateToWidth(line, width, ELLIPSIS));
    }
  }

  private renderHead(width: number): string[] {
    const lines: string[] = [currentTheme.fg('primary', '─'.repeat(width))];
    const title = this.scopeTitle();
    const scopeHint = this.scopeHint();
    this.tabStripRow = undefined;
    this.tabHitRanges = [];

    if (this.loading) {
      lines.push(currentTheme.boldFg('primary', truncateToWidth(title, width, ELLIPSIS)));
      if (this.showTabs) this.pushTabStrip(lines, width);
      return lines;
    }

    if (this.sessions.length === 0) {
      const hintParts = [
        this.showTabs ? t({ en: 'Tab switch', zh: 'Tab 切换' }) : undefined,
        scopeHint,
        t({ en: 'Esc cancel', zh: 'Esc 取消' }),
      ].filter((item): item is string => item !== undefined);
      lines.push(currentTheme.boldFg('primary', truncateToWidth(title, width, ELLIPSIS)));
      if (this.showTabs) this.pushTabStrip(lines, width);
      lines.push(currentTheme.fg('textMuted', truncateToWidth(hintParts.join(' · '), width, ELLIPSIS)));
      lines.push('');
      return lines;
    }

    const view = this.list.view();
    const titleSuffix =
      view.query.length === 0
        ? currentTheme.fg('textMuted', t({ en: '  (type to search)', zh: '  （输入即可搜索）' }))
        : '';
    const hintParts = [
      ...(view.query.length > 0 ? [t({ en: 'Backspace clear', zh: 'Backspace 清空' })] : []),
      t({ en: '↑↓ navigate', zh: '↑↓ 移动' }),
      this.showTabs ? t({ en: 'Tab switch', zh: 'Tab 切换' }) : undefined,
      scopeHint,
      ...(this.onDeleteRequest !== undefined
        ? [t({ en: 'Ctrl+X delete', zh: 'Ctrl+X 删除' })]
        : []),
      t({ en: 'Enter select', zh: 'Enter 确认' }),
      t({ en: 'Esc cancel', zh: 'Esc 取消' }),
    ].filter((item): item is string => item !== undefined);

    lines.push(currentTheme.boldFg('primary', title) + titleSuffix);
    if (this.showTabs) this.pushTabStrip(lines, width);
    lines.push(currentTheme.fg('textMuted', hintParts.join(' · ')));
    if (this.selectInFlight) {
      lines.push(
        currentTheme.fg(
          'textMuted',
          t({
            en: `${this.spinner.current} Resuming session…`,
            zh: `${this.spinner.current} 正在恢复会话…`,
          }),
        ),
      );
    }
    lines.push('');

    if (view.query.length > 0) {
      lines.push(
        currentTheme.fg('primary', t({ en: 'Search: ', zh: '搜索：' })) +
          currentTheme.fg('text', view.query),
      );
    }
    return lines;
  }

  private pushTabStrip(lines: string[], width: number): void {
    const activeIndex = Math.max(0, SESSION_TABS.findIndex((tab) => tab.scope === this.scope));
    const strip = layoutTabStrip({
      labels: SESSION_TABS.map((tab) => t(tab.label)),
      activeIndex,
      width,
      colors: currentTheme.palette,
    });
    this.tabStripRow = lines.length;
    this.tabHitRanges = strip.hitRanges;
    lines.push(strip.line);
  }

  private renderBody(width: number): string[] {
    this.cardRegions = [];
    if (this.loading) {
      return [
        currentTheme.fg(
          'textMuted',
          truncateToWidth(t({ en: 'Loading sessions…', zh: '正在加载会话…' }), width, ELLIPSIS),
        ),
      ];
    }
    if (this.sessions.length === 0) {
      return [
        currentTheme.fg(
          'textMuted',
          truncateToWidth(t({ en: 'No sessions found.', zh: '没有找到会话。' }), width, ELLIPSIS),
        ),
      ];
    }

    const view = this.list.view();
    const loadedSessions = this.loadedSessions(view.items);
    if (loadedSessions.length === 0) {
      this.lastVisibleRange = { start: 0, count: 0 };
      return [
        currentTheme.fg(
          'textMuted',
          truncateToWidth(t({ en: 'No matches', zh: '没有匹配项' }), width, ELLIPSIS),
        ),
      ];
    }

    const selectedIndex = view.selectedIndex;
    const visibleStart =
      this.layout === undefined
        ? Math.max(
            0,
            Math.min(
              selectedIndex - Math.floor(this.maxVisibleSessions / 2),
              Math.max(0, loadedSessions.length - this.maxVisibleSessions),
            ),
          )
        : 0;
    const visibleSessions =
      this.layout === undefined
        ? loadedSessions.slice(visibleStart, visibleStart + this.maxVisibleSessions)
        : loadedSessions;
    this.lastVisibleRange = { start: visibleStart, count: visibleSessions.length };

    const lines: string[] = [];
    const regions: MouseRowRegion[] = [];
    for (const [vi, session] of visibleSessions.entries()) {
      const index = visibleStart + vi;
      const isSelected = index === selectedIndex;
      const isCurrent = session.id === this.currentSessionId;
      const start = lines.length;
      const card = this.renderSessionCard(width, session, isSelected, isCurrent);
      lines.push(...card);
      regions.push({ start, end: lines.length, index });
      if (vi < visibleSessions.length - 1) lines.push('');
    }
    this.cardRegions = regions;
    return lines;
  }

  private renderFoot(width: number): string[] {
    if (this.loading || this.sessions.length === 0) {
      return [currentTheme.fg('primary', '─'.repeat(width))];
    }
    const view = this.list.view();
    const loadedSessions = this.loadedSessions(view.items);
    if (loadedSessions.length === 0) {
      return [currentTheme.fg('primary', '─'.repeat(width))];
    }
    const lines: string[] = [];
    const footer = this.footerText(view.query, view.items.length, loadedSessions.length);
    if (footer !== undefined) {
      lines.push('');
      lines.push(currentTheme.fg('textMuted', truncateToWidth(footer, width, ELLIPSIS)));
    }

    if (this.deleteState !== undefined) {
      lines.push('');
      lines.push(this.renderDeleteStateLine(width));
    }

    lines.push(currentTheme.fg('primary', '─'.repeat(width)));
    return lines;
  }

  private footerText(query: string, filteredCount: number, loadedCount: number): string | undefined {
    const { start: visibleStart, count: visibleCount } = this.lastVisibleRange;
    if (!(loadedCount > visibleCount || query.length > 0 || this.hasMore || this.loadingMore)) return undefined;
    const moreSuffix = this.loadingMore
      ? t({ en: ' · loading more…', zh: ' · 正在加载更多…' })
      : this.hasMore
        ? query.length > 0
          ? t({ en: ' · searching all…', zh: ' · 正在搜索全部会话…' })
          : t({ en: ' · scroll for more', zh: ' · 滚动加载更多' })
        : '';
    const totalSuffix =
      query.length > 0
        ? t({
            en: `${String(loadedCount)} loaded / ${String(filteredCount)} matches`,
            zh: `已加载 ${String(loadedCount)} 个，匹配 ${String(filteredCount)} 个`,
          })
        : this.hasMore || this.loadingMore
          ? t({ en: `${String(loadedCount)} loaded`, zh: `已加载 ${String(loadedCount)} 个` })
          : loadedCount === this.sessions.length
            ? t({ en: `${String(loadedCount)} sessions`, zh: `共 ${String(loadedCount)} 个会话` })
            : t({
                en: `${String(loadedCount)} loaded / ${String(this.sessions.length)} sessions`,
                zh: `已加载 ${String(loadedCount)} 个，共 ${String(this.sessions.length)} 个会话`,
              });
    return this.layout !== undefined
      ? `${totalSuffix}${moreSuffix}`
      : t({
          en: `Showing ${String(visibleStart + 1)}-${String(visibleStart + visibleCount)} of ${totalSuffix}${moreSuffix}`,
          zh: `第 ${String(visibleStart + 1)}-${String(visibleStart + visibleCount)} 个，${totalSuffix}${moreSuffix}`,
        });
  }

  private renderSessionCard(
    width: number,
    session: SessionRow,
    isSelected: boolean,
    isCurrent: boolean,
  ): string[] {
    const pointer = isSelected ? SELECT_POINTER : ' ';
    const indent = '  ';
    const indentWidth = visibleWidth(indent);
    const titleColor: 'primary' | 'text' = isSelected ? 'primary' : 'text';
    const titleStyle = (text: string) =>
      isSelected ? currentTheme.boldFg(titleColor, text) : currentTheme.fg(titleColor, text);

    const time = formatRelativeTime(session.updated_at);
    const badge = isCurrent ? t(CURRENT_MARK) : '';
    const rawTitle = (session.title ?? session.id).trim() || session.id;
    const titleSource = formatSessionLabel({ title: rawTitle, metadata: session.metadata });

    const trailingParts = [time, badge].filter((p) => p.length > 0);
    const trailingText = trailingParts.length > 0 ? '  ' + trailingParts.join('  ') : '';
    const trailingWidth = visibleWidth(trailingText);
    const headerPrefixWidth = visibleWidth(pointer) + 1;
    const titleBudget = Math.max(8, width - headerPrefixWidth - trailingWidth);
    const shownTitle = truncateToWidth(singleLine(titleSource), titleBudget, ELLIPSIS);

    let header = currentTheme.fg(isSelected ? 'primary' : 'textDim', pointer + ' ');
    header += titleStyle(shownTitle);
    if (time.length > 0) header += '  ' + currentTheme.fg('textDim', time);
    if (badge.length > 0) header += '  ' + currentTheme.fg('success', badge);
    const card: string[] = [header];

    const fullId = session.id;
    const idWidth = visibleWidth(fullId);
    const metaGap = '   ';
    const metaGapWidth = visibleWidth(metaGap);
    const idLineWidth = indentWidth + idWidth;
    const aliasedDir = abbreviateHome(session.work_dir);
    const dirWidth = visibleWidth(aliasedDir);
    const tags = [
      session.worktree === undefined ? '' : currentTheme.fg('accent', `worktree ${session.worktree}`),
      session.missing === true ? currentTheme.fg('warning', t({ en: 'missing', zh: '目录不存在' })) : '',
    ].filter((tag) => tag.length > 0);
    const tagText = tags.length === 0 ? '' : metaGap + tags.join(' ');
    const tagWidth = visibleWidth(tagText);

    if (idLineWidth + metaGapWidth + dirWidth + tagWidth <= width) {
      card.push(
        indent +
          currentTheme.fg('textMuted', fullId) +
          currentTheme.fg('textDim', metaGap) +
          currentTheme.fg('textMuted', aliasedDir) +
          tagText,
      );
    } else {
      card.push(
        indent +
          currentTheme.fg(
            'textMuted',
            truncateToWidth(fullId, Math.max(idWidth, width - indentWidth), ELLIPSIS),
          ),
      );
      const dirBudget = Math.max(8, width - indentWidth - tagWidth);
      const dir = truncatePathLeft(aliasedDir, dirBudget);
      card.push(indent + currentTheme.fg('textMuted', dir) + tagText);
    }

    const rawPrompt = session.last_prompt?.trim();
    if (rawPrompt && rawPrompt.length > 0) {
      const promptMarker = '› ';
      const promptMarkerWidth = visibleWidth(promptMarker);
      const promptBudget = Math.max(8, width - indentWidth - promptMarkerWidth);
      const promptText = truncateToWidth(singleLine(rawPrompt), promptBudget, ELLIPSIS);
      const promptLine = indent + currentTheme.fg('textDim', promptMarker + promptText);
      card.push(promptLine);
    }

    return card;
  }
}

interface SessionCardElements {
  readonly box: Box;
  readonly pointer: TextBlock;
  readonly title: TextBlock;
  readonly trailing: TextBlock;
  readonly time: Span;
  readonly badge: Span;
  readonly idSpan: Span;
  readonly dirGapSpan: Span;
  readonly dirInlineSpan: Span;
  readonly inlineTagGap: Span;
  readonly inlineWorktree: Span;
  readonly inlineMissingGap: Span;
  readonly inlineMissing: Span;
  readonly metaSecond: Box;
  readonly dirWrapSpan: Span;
  readonly wrapTagGap: Span;
  readonly wrapWorktree: Span;
  readonly wrapMissingGap: Span;
  readonly wrapMissing: Span;
  readonly promptBox: Box;
  readonly promptText: Span;
  index: number;
}

interface SessionPickerElements {
  readonly head: Box;
  readonly titleText: Span;
  readonly searchHint: Span;
  readonly tabs: Box;
  readonly hint: KeyHints;
  readonly resuming: TextBlock;
  readonly spinner: Span;
  readonly gap: Box;
  readonly search: TextBlock;
  readonly query: Span;
  readonly body: Box;
  readonly bodyMessage: TextBlock;
  readonly cards: SessionCardElements[];
  bodyMode: 'none' | 'message' | 'cards';
  shownCards: number;
  bodyWidth: number;
  readonly foot: Box;
  readonly countGap: Box;
  readonly count: HintRow;
  readonly deleteGap: Box;
  readonly deleteLine: TextBlock;
  tabsKey: string | undefined;
}

function tabStripText(text: string): TextBlock {
  const block = new TextBlock(text);
  Object.assign(block.style, { textWrap: 'nowrap', flexShrink: 0 });
  return block;
}
