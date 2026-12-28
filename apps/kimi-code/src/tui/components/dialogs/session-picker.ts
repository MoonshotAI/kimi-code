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
import {
  Box,
  eventMap,
  Span,
  TextBlock,
  themeColor,
  TuiCustomEvent,
  type ElementEventMap,
} from '@moonshot-ai/pi-tui/dom';
import { formatSessionLabel } from '#/migration/index';
import { DockSection, type DockLayout, type DockPart } from '#/tui/components/chrome/dock-section';
import { CONTROL_ACTIVE_BG, CONTROL_HOVER_BG } from '#/tui/components/ui/styles';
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

import { DialogTitleRow, SearchQueryRow } from './choice-picker';
import { DECORATION, ONE_ROW, PointerPressTracker, showText } from './dialog-elements';
import { HintRow, KeyHints } from './key-hints';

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
  { scope: 'cwd', label: { en: 'Cwd', zh: '当前工作目录' } },
  { scope: 'project', label: { en: 'Project', zh: '当前工作区' } },
  { scope: 'all', label: { en: 'All', zh: '全部' } },
];

function sessionTitle(session: SessionRow): string {
  const title = (session.title ?? session.id).trim() || session.id;
  return formatSessionLabel({ title, metadata: session.metadata });
}

function worktreeLabel({ worktree }: SessionRow): string {
  if (worktree === undefined) return '';
  return t({ en: `worktree ${worktree}`, zh: `工作树 ${worktree}` });
}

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

function collapseWhitespace(text: string): string {
  return text.replaceAll(/\s+/g, ' ').trim();
}

function sessionSearchText(session: SessionRow): string {
  return collapseWhitespace((session.title ?? session.id).trim() || session.id);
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
  private isFocused = false;
  private elements: SessionPickerViews | undefined;
  private readonly spinner = new SpinnerTicker(() => {
    this.invalidate();
    this.requestRender?.();
  });

  get focused(): boolean {
    return this.isFocused;
  }

  set focused(focused: boolean) {
    this.isFocused = focused;
    this.updateElements();
  }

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
    this.elements?.body.clearWheelSync();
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
    if (this.elements === undefined || this.elements.head.isConnected) {
      this.spinner.start();
    }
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
    const label = collapseWhitespace(sessionTitle(state.session));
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
    if (this.elements !== undefined && bodyWidth > 0 && bodyWidth !== this.elements.body.measuredWidth) {
      this.elements.body.measuredWidth = bodyWidth;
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

  private ensureElements(): SessionPickerViews {
    if (this.elements !== undefined) return this.elements;
    const head = new SessionPickerHeadView({ shownAt: this.shownAt });
    head.addEventListener('scopeselect', ({ detail }) => {
      this.switchScope(detail.scope);
      this.updateElements();
    });
    head.addEventListener('connectionchange', ({ detail }) => {
      if (detail.connected && this.selectInFlight) this.spinner.start();
      else this.spinner.stop();
    });
    const body = new SessionPickerBodyView({ shownAt: this.shownAt });
    body.addEventListener('cardselect', ({ detail }) => {
      if (this.selectIndex(detail.index)) this.updateElements();
    });
    body.addEventListener('cardactivate', ({ detail }) => {
      const session = this.list.view().items[detail.index];
      if (session !== undefined) this.triggerSelect(session);
    });
    const foot = new SessionPickerFootView();
    this.elements = { head, body, foot };
    this.updateElements();
    return this.elements;
  }

  private updateElements(): void {
    const elements = this.elements;
    if (elements === undefined) return;
    const loading = this.loading;
    const empty = !loading && this.sessions.length === 0;
    const view = this.list.view();
    const interactive = this.focused && this.deleteState === undefined && !this.selectInFlight;

    elements.head.title = this.scopeTitle();
    elements.head.showSearchHint = !loading && !empty && view.query.length === 0;
    elements.head.showTabs = this.showTabs;
    elements.head.scope = this.scope;
    elements.head.interactive = interactive;
    if (this.showTabs) elements.head.syncTabs();
    elements.head.showHint = !loading;
    elements.head.hintText = this.hint();
    elements.head.showResuming = !loading && !empty && this.selectInFlight;
    elements.head.spinnerText = `${this.spinner.current} `;
    elements.head.showGap = !loading;
    elements.head.query = loading || empty ? '' : view.query;

    const loadedSessions = this.loadedSessions(view.items);
    const emptyMessage = loading
      ? t({ en: 'Loading sessions…', zh: '正在加载会话…' })
      : empty
        ? t({ en: 'No sessions found.', zh: '没有找到会话。' })
        : loadedSessions.length === 0
          ? t({ en: 'No matches', zh: '没有匹配项' })
          : undefined;
    if (emptyMessage !== undefined) {
      if (!loading && this.sessions.length > 0) {
        this.lastVisibleRange = { start: 0, count: 0 };
      }
      elements.body.showMessage(emptyMessage);
    } else {
      this.lastVisibleRange = { start: 0, count: loadedSessions.length };
      elements.body.interactive = interactive;
      elements.body.showSessions(loadedSessions, view.selectedIndex, this.currentSessionId);
    }

    const ruleOnly = loading || empty || loadedSessions.length === 0;
    const footer = ruleOnly
      ? undefined
      : this.footerText(view.query, view.items.length, loadedSessions.length);
    elements.foot.footerText = footer;
    const deleteState = ruleOnly ? undefined : this.deleteState;
    if (deleteState === undefined) {
      elements.foot.deleteLine = undefined;
    } else {
      const width = elements.foot.getBoundingClientRect().width;
      elements.foot.deleteLine = {
        text: stripVTControlCharacters(
          this.deleteStateText(width > 0 ? width : Number.MAX_SAFE_INTEGER),
        ),
        phase: deleteState.phase,
      };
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
      const cardBox = this.elements.body.cardElementAt(selected);
      if (cardBox !== undefined) {
        this.ensureBodyElementVisible(cardBox);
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
    if (this.scope === 'project') return t({ en: 'Project sessions', zh: '工作区会话' });
    return t({ en: 'Sessions', zh: '会话' });
  }

  private scopeHint(): string | undefined {
    if (this.onSelectScope === undefined && this.onToggleScope === undefined) return undefined;
    return this.scope === 'all'
      ? t({ en: 'Ctrl+A current cwd', zh: 'Ctrl+A 当前工作目录' })
      : t({ en: 'Ctrl+A all', zh: 'Ctrl+A 全部' });
  }

  private hint(): string {
    const parts =
      this.sessions.length === 0
        ? [this.showTabs ? t({ en: 'Tab switch', zh: 'Tab 切换' }) : undefined, this.scopeHint()]
        : [
            this.list.view().query.length > 0
              ? t({ en: 'Backspace clear', zh: 'Backspace 清空' })
              : undefined,
            t({ en: '↑↓ navigate', zh: '↑↓ 移动' }),
            this.showTabs ? t({ en: 'Tab switch', zh: 'Tab 切换' }) : undefined,
            this.scopeHint(),
            this.onDeleteRequest !== undefined
              ? t({ en: 'Ctrl+X delete', zh: 'Ctrl+X 删除' })
              : undefined,
            t({ en: 'Enter select', zh: 'Enter 确认' }),
          ];
    return [...parts, t({ en: 'Esc cancel', zh: 'Esc 取消' })]
      .filter((part) => part !== undefined)
      .join(' · ');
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
    this.tabStripRow = undefined;
    this.tabHitRanges = [];

    if (this.loading) {
      lines.push(currentTheme.boldFg('primary', truncateToWidth(title, width, ELLIPSIS)));
      if (this.showTabs) this.pushTabStrip(lines, width);
      return lines;
    }

    if (this.sessions.length === 0) {
      lines.push(currentTheme.boldFg('primary', truncateToWidth(title, width, ELLIPSIS)));
      if (this.showTabs) this.pushTabStrip(lines, width);
      lines.push(currentTheme.fg('textMuted', truncateToWidth(this.hint(), width, ELLIPSIS)));
      lines.push('');
      return lines;
    }

    const view = this.list.view();
    const titleSuffix =
      view.query.length === 0
        ? currentTheme.fg('textMuted', t({ en: '  (type to search)', zh: '  （输入即可搜索）' }))
        : '';

    lines.push(currentTheme.boldFg('primary', title) + titleSuffix);
    if (this.showTabs) this.pushTabStrip(lines, width);
    lines.push(currentTheme.fg('textMuted', this.hint()));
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
          ? t({ en: ' · searching all…', zh: ' · 正在搜索其余会话…' })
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
    const titleSource = sessionTitle(session);

    const trailingParts = [time, badge].filter((p) => p.length > 0);
    const trailingText = trailingParts.length > 0 ? '  ' + trailingParts.join('  ') : '';
    const trailingWidth = visibleWidth(trailingText);
    const headerPrefixWidth = visibleWidth(pointer) + 1;
    const titleBudget = Math.max(8, width - headerPrefixWidth - trailingWidth);
    const shownTitle = truncateToWidth(collapseWhitespace(titleSource), titleBudget, ELLIPSIS);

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
      session.worktree === undefined ? '' : currentTheme.fg('accent', worktreeLabel(session)),
      session.missing === true
        ? currentTheme.fg('warning', t({ en: 'missing', zh: '目录不存在' }))
        : '',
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
      const promptText = truncateToWidth(collapseWhitespace(rawPrompt), promptBudget, ELLIPSIS);
      const promptLine = indent + currentTheme.fg('textDim', promptMarker + promptText);
      card.push(promptLine);
    }

    return card;
  }
}

interface SessionTabChipEventMap extends ElementEventMap {
  tabactivate: TuiCustomEvent<{ readonly scope: SessionsScope }>;
}

class SessionTabChip extends TextBlock {
  declare readonly [eventMap]: SessionTabChipEventMap;

  #scope: SessionsScope | undefined;
  #active = false;
  #disabled = false;
  #armed = false;
  #leftWhilePressed = false;

  constructor(options: { scope?: SessionsScope; active?: boolean; disabled?: boolean } = {}) {
    super('');

    this.style.textWrap = 'nowrap';
    this.style.flexShrink = 0;
    this.style.userSelect = 'none';

    this.addEventListener('pointerenter', () => {
      this.#leftWhilePressed = false;
      this.#syncState();
    });
    this.addEventListener('pointerleave', () => {
      this.#leftWhilePressed = true;
      this.#syncState();
    });
    this.addEventListener('pointerdown', (event) => {
      if (!this.#clickable() || event.button !== 'left') {
        this.#armed = false;
        return;
      }
      this.#armed = true;
      this.#leftWhilePressed = false;
      event.preventDefault();
    });
    this.addEventListener('click', (event) => {
      const armed = this.#armed;
      this.#armed = false;
      if (!armed || !this.#clickable() || event.button !== 'left' || this.#scope === undefined) {
        return;
      }
      event.preventDefault();
      this.dispatchEvent(new TuiCustomEvent('tabactivate', { detail: { scope: this.#scope } }));
    });

    this.scope = options.scope;
    this.active = options.active ?? false;
    this.disabled = options.disabled ?? false;
  }

  get scope(): SessionsScope | undefined {
    return this.#scope;
  }

  set scope(value: SessionsScope | undefined) {
    this.#scope = value;
    this.#syncState();
  }

  get active(): boolean {
    return this.#active;
  }

  set active(value: boolean) {
    this.#active = value;
    this.#syncState();
  }

  get disabled(): boolean {
    return this.#disabled;
  }

  set disabled(value: boolean) {
    this.#disabled = value;
    this.#syncState();
  }

  #clickable(): boolean {
    return !this.#active && !this.#disabled && this.#scope !== undefined;
  }

  #syncState(): void {
    const clickable = this.#clickable();
    this.style['&:hover'] = clickable ? { backgroundColor: CONTROL_HOVER_BG } : undefined;
    this.style['&:active'] =
      clickable && !this.#leftWhilePressed ? { backgroundColor: CONTROL_ACTIVE_BG } : undefined;
    if (!clickable) this.#armed = false;
  }
}

export interface SessionPickerHeadViewEventMap extends ElementEventMap {
  scopeselect: TuiCustomEvent<{ readonly scope: SessionsScope }>;
  connectionchange: TuiCustomEvent<{ readonly connected: boolean }>;
}

export class SessionPickerHeadView extends Box {
  declare readonly [eventMap]: SessionPickerHeadViewEventMap;

  readonly #titleRow = new DialogTitleRow({ indent: 0, searchable: true });
  readonly #tabs = new Box();
  readonly #hint = new KeyHints('textMuted', {});
  readonly #resuming = new TextBlock('');
  readonly #spinner = new Span('');
  readonly #gap = new Box();
  readonly #searchRow = new SearchQueryRow({ indent: 0 });
  #chips: SessionTabChip[] = [];
  #scope: SessionsScope = 'cwd';
  #interactive = false;
  #shownAt = 0;
  #tabsKey: string | undefined;

  constructor(options: { shownAt?: number } = {}) {
    super();

    this.style.borderTopStyle = 'solid';
    this.style.borderColor = themeColor('primary');

    this.#tabs.style.flexDirection = 'row';
    this.#tabs.style.userSelect = 'none';

    this.#spinner.style.userSelect = DECORATION.userSelect;
    this.#spinner.style.pointerEvents = DECORATION.pointerEvents;
    this.#resuming.style.textWrap = 'nowrap';
    this.#resuming.style.textOverflow = 'ellipsis';
    this.#resuming.style.color = themeColor('textMuted');
    this.#resuming.append(this.#spinner, t({ en: 'Resuming session…', zh: '正在恢复会话…' }));

    this.#gap.style.height = 1;

    this.append(
      this.#titleRow,
      this.#tabs,
      this.#hint.element,
      this.#resuming,
      this.#gap,
      this.#searchRow,
    );
    this.shownAt = options.shownAt ?? Date.now();
  }

  override connectedCallback(): void {
    this.dispatchEvent(new TuiCustomEvent('connectionchange', { detail: { connected: true } }));
  }

  override disconnectedCallback(): void {
    this.dispatchEvent(new TuiCustomEvent('connectionchange', { detail: { connected: false } }));
  }

  get shownAt(): number {
    return this.#shownAt;
  }

  set shownAt(value: number) {
    this.#shownAt = value;
  }

  get title(): string {
    return this.#titleRow.title;
  }

  set title(value: string) {
    this.#titleRow.title = value;
  }

  get showSearchHint(): boolean {
    return this.#titleRow.searchable && !this.#titleRow.hasQuery;
  }

  set showSearchHint(value: boolean) {
    this.#titleRow.searchable = value;
    this.#titleRow.hasQuery = !value;
  }

  get showTabs(): boolean {
    return !this.#tabs.hidden;
  }

  set showTabs(value: boolean) {
    this.#tabs.hidden = !value;
  }

  get scope(): SessionsScope {
    return this.#scope;
  }

  set scope(value: SessionsScope) {
    this.#scope = value;
  }

  get showHint(): boolean {
    return !this.#hint.element.hidden;
  }

  set showHint(value: boolean) {
    this.#hint.element.hidden = !value;
  }

  get hintText(): string {
    return this.#hint.text;
  }

  set hintText(value: string) {
    this.#hint.text = value;
  }

  get showResuming(): boolean {
    return !this.#resuming.hidden;
  }

  set showResuming(value: boolean) {
    this.#resuming.hidden = !value;
  }

  get spinnerText(): string {
    return this.#spinner.textContent;
  }

  set spinnerText(value: string) {
    this.#spinner.textContent = value;
  }

  get showGap(): boolean {
    return !this.#gap.hidden;
  }

  set showGap(value: boolean) {
    this.#gap.hidden = !value;
  }

  get query(): string {
    return this.#searchRow.query;
  }

  set query(value: string) {
    this.#searchRow.query = value;
  }

  get interactive(): boolean {
    return this.#interactive;
  }

  set interactive(value: boolean) {
    this.#interactive = value;
    for (const chip of this.#chips) chip.disabled = !value;
  }

  syncTabs(): void {
    const width = this.getBoundingClientRect().width;
    const activeIndex = Math.max(0, SESSION_TABS.findIndex((tab) => tab.scope === this.#scope));
    const strip = layoutStyledTabStrip({
      segments: SESSION_TABS.map((tab) => ` ${t(tab.label)} `),
      activeIndex,
      width: width > 0 ? width : Number.MAX_SAFE_INTEGER,
      styleMarker: (text) => text,
    });
    const line = stripVTControlCharacters(strip.line);
    const key = `${line}\n${strip.hitRanges.map((range) => `${String(range.index)}:${String(range.start)}`).join(' ')}`;
    if (key === this.#tabsKey) return;
    this.#tabsKey = key;
    this.#chips = [];
    const blocks: TextBlock[] = [];
    let column = 0;
    for (const range of strip.hitRanges) {
      if (range.start > column) {
        blocks.push(tabStripText(sliceByColumn(line, column, range.start - column)));
      }
      const text = sliceByColumn(line, range.start, range.end - range.start);
      const tab = SESSION_TABS[range.index];
      const isMarker = text.trim() === '<' || text.trim() === '>';
      const chip = new SessionTabChip({
        scope: tab?.scope,
        active: !isMarker && range.index === activeIndex,
        disabled: !this.#interactive,
      });
      if (isMarker) {
        chip.textContent = text;
        chip.style.color = themeColor('textMuted');
      } else {
        const label = ` ${tab === undefined ? '' : t(tab.label)} `;
        const cut = text !== label && text.endsWith('...');
        const shown = new Span(cut ? text.slice(0, -3) : text);
        shown.style.color = themeColor('textMuted');
        if (range.index === activeIndex) {
          shown.style.color = themeColor('primaryForeground');
          shown.style.backgroundColor = themeColor('primary');
          shown.style.bold = true;
        }
        chip.append(shown, cut ? '...' : '');
      }
      chip.addEventListener('tabactivate', ({ detail }) => {
        if (!isSettlingClick(this.#shownAt)) {
          this.dispatchEvent(new TuiCustomEvent('scopeselect', { detail: { scope: detail.scope } }));
        }
      });
      this.#chips.push(chip);
      blocks.push(chip);
      column = range.end;
    }
    const lineWidth = visibleWidth(line);
    if (column < lineWidth) {
      blocks.push(tabStripText(sliceByColumn(line, column, lineWidth - column)));
    }
    this.#tabs.replaceChildren(...blocks);
  }
}

export interface SessionPickerBodyViewEventMap extends ElementEventMap {
  cardselect: TuiCustomEvent<{ readonly index: number }>;
  cardactivate: TuiCustomEvent<{ readonly index: number }>;
}

export class SessionPickerBodyView extends Box {
  declare readonly [eventMap]: SessionPickerBodyViewEventMap;

  readonly #message = new TextBlock('');
  readonly #cards: SessionCardElements[] = [];
  readonly #press = new PointerPressTracker();
  #mode: 'none' | 'message' | 'cards' = 'none';
  #shownCards = 0;
  #measuredWidth = 0;
  #interactive = false;
  #shownAt = 0;

  constructor(options: { shownAt?: number } = {}) {
    super();

    this.style.gap = 1;
    this.#message.style.textWrap = 'nowrap';
    this.#message.style.textOverflow = 'ellipsis';
    this.#message.style.color = themeColor('textMuted');
    this.#press.watch(this);
    this.shownAt = options.shownAt ?? Date.now();
  }

  get shownAt(): number {
    return this.#shownAt;
  }

  set shownAt(value: number) {
    this.#shownAt = value;
  }

  get measuredWidth(): number {
    return this.#measuredWidth;
  }

  set measuredWidth(value: number) {
    this.#measuredWidth = value;
  }

  get interactive(): boolean {
    return this.#interactive;
  }

  set interactive(value: boolean) {
    this.#interactive = value;
  }

  clearWheelSync(): void {
    this.#press.clearWheelSync();
  }

  cardElementAt(index: number): Box | undefined {
    const card = this.#cards[index];
    return card !== undefined && index < this.#shownCards ? card.box : undefined;
  }

  showMessage(text: string): void {
    showText(this.#message, text);
    if (this.#mode !== 'message') {
      this.#mode = 'message';
      this.#shownCards = 0;
      this.replaceChildren(this.#message);
    }
  }

  showSessions(
    loadedSessions: readonly SessionRow[],
    selectedIndex: number,
    currentSessionId: string,
  ): void {
    while (this.#cards.length < loadedSessions.length) {
      this.#cards.push(this.#createCardElements());
    }
    const measured =
      this.#measuredWidth > 0 ? this.#measuredWidth : this.getBoundingClientRect().width;
    const width = measured > 0 ? measured : Number.MAX_SAFE_INTEGER;
    loadedSessions.forEach((session, index) => {
      const card = this.#cards[index]!;
      card.index = index;
      const isSelected = index === selectedIndex;
      const isCurrent = session.id === currentSessionId;
      const time = formatRelativeTime(session.updated_at);
      const badge = isCurrent ? t(CURRENT_MARK) : '';
      const titleSource = sessionTitle(session);

      showText(card.pointer, isSelected ? `${SELECT_POINTER} ` : '  ');
      card.pointer.style.color = isSelected ? PRIMARY_COLOR : TEXT_DIM_COLOR;
      showText(card.title, collapseWhitespace(titleSource));
      card.title.style.color = isSelected ? PRIMARY_COLOR : TEXT_COLOR;
      card.title.style.bold = isSelected;
      showText(card.time, time.length > 0 ? `  ${time}` : '');
      showText(card.badge, badge.length > 0 ? `  ${badge}` : '');
      card.trailing.style.userSelect = time.length > 0 ? 'text' : 'none';

      const fullId = session.id;
      const idWidth = visibleWidth(fullId);
      const aliasedDir = abbreviateHome(session.work_dir);
      const dirWidth = visibleWidth(aliasedDir);
      const worktreeTag = worktreeLabel(session);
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
        showText(card.promptText, collapseWhitespace(rawPrompt));
      } else {
        card.promptBox.hidden = true;
      }
    });

    if (this.#mode !== 'cards' || this.#shownCards !== loadedSessions.length) {
      this.#mode = 'cards';
      this.#shownCards = loadedSessions.length;
      this.replaceChildren(...this.#cards.slice(0, loadedSessions.length).map((card) => card.box));
    }
  }

  #createCardElements(): SessionCardElements {
    const pointer = new TextBlock('');
    pointer.style.textWrap = 'nowrap';
    pointer.style.textOverflow = 'ellipsis';
    pointer.style.flexShrink = 0;
    pointer.style.userSelect = DECORATION.userSelect;
    pointer.style.pointerEvents = DECORATION.pointerEvents;

    const title = new TextBlock('');
    title.style.textWrap = 'nowrap';
    title.style.textOverflow = 'ellipsis';

    const time = new Span('');
    time.style.color = themeColor('textDim');
    const badge = new Span('');
    badge.style.color = themeColor('success');
    badge.style.userSelect = 'none';
    const trailing = new TextBlock('');
    trailing.style.textWrap = 'nowrap';
    trailing.style.textOverflow = 'ellipsis';
    trailing.style.flexShrink = 0;
    trailing.append(time, badge);

    const header = new Box();
    header.style.flexDirection = 'row';
    header.append(pointer, title, trailing);

    const idSpan = new Span('');
    idSpan.style.color = themeColor('textMuted');
    const dirGapSpan = new Span('');
    dirGapSpan.style.color = themeColor('textDim');
    const dirInlineSpan = new Span('');
    dirInlineSpan.style.color = themeColor('textMuted');
    const inlineTagGap = new Span('');
    const inlineWorktree = new Span('');
    inlineWorktree.style.color = themeColor('accent');
    const inlineMissingGap = new Span('');
    const inlineMissing = new Span('');
    inlineMissing.style.color = themeColor('warning');
    const metaFirstLine = new TextBlock('');
    metaFirstLine.style.textWrap = 'nowrap';
    metaFirstLine.style.textOverflow = 'ellipsis';
    metaFirstLine.append(
      idSpan,
      dirGapSpan,
      dirInlineSpan,
      inlineTagGap,
      inlineWorktree,
      inlineMissingGap,
      inlineMissing,
    );
    const metaFirst = new Box();
    metaFirst.style.paddingLeft = 2;
    metaFirst.append(metaFirstLine);

    const dirWrapSpan = new Span('');
    dirWrapSpan.style.color = themeColor('textMuted');
    const wrapTagGap = new Span('');
    const wrapWorktree = new Span('');
    wrapWorktree.style.color = themeColor('accent');
    const wrapMissingGap = new Span('');
    const wrapMissing = new Span('');
    wrapMissing.style.color = themeColor('warning');
    const metaSecondLine = new TextBlock('');
    metaSecondLine.style.textWrap = 'nowrap';
    metaSecondLine.style.textOverflow = 'ellipsis';
    metaSecondLine.append(dirWrapSpan, wrapTagGap, wrapWorktree, wrapMissingGap, wrapMissing);
    const metaSecond = new Box();
    metaSecond.style.paddingLeft = 2;
    metaSecond.append(metaSecondLine);

    const promptMarker = new Span('› ');
    promptMarker.style.color = themeColor('textDim');
    promptMarker.style.userSelect = DECORATION.userSelect;
    promptMarker.style.pointerEvents = DECORATION.pointerEvents;
    const promptText = new Span('');
    promptText.style.color = themeColor('textDim');
    const promptLine = new TextBlock('');
    promptLine.style.textWrap = 'nowrap';
    promptLine.style.textOverflow = 'ellipsis';
    promptLine.append(promptMarker, promptText);
    const promptBox = new Box();
    promptBox.style.paddingLeft = 2;
    promptBox.append(promptLine);

    const box = new Box();
    box.append(header, metaFirst, metaSecond, promptBox);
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
    this.#press.bind(box, {
      active: () => this.#interactive,
      shownAt: () => this.#shownAt,
      select: () => {
        this.dispatchEvent(new TuiCustomEvent('cardselect', { detail: { index: card.index } }));
      },
      activate: () => {
        this.dispatchEvent(new TuiCustomEvent('cardactivate', { detail: { index: card.index } }));
      },
    });
    return card;
  }
}

export class SessionPickerFootView extends Box {
  readonly #countGap = new Box();
  readonly #count = new HintRow({ ...ONE_ROW, color: themeColor('textMuted') });
  readonly #deleteGap = new Box();
  readonly #deleteLine = new TextBlock('');
  #footerText: string | undefined;
  #deleteLineData: { readonly text: string; readonly phase: 'confirm' | 'deleting' } | undefined;

  constructor() {
    super();

    this.style.borderBottomStyle = 'solid';
    this.style.borderColor = themeColor('primary');
    this.#countGap.style.height = 1;
    this.#deleteGap.style.height = 1;
    this.#deleteLine.style.textWrap = 'nowrap';
    this.#deleteLine.style.textOverflow = 'ellipsis';
    this.append(this.#countGap, this.#count.element, this.#deleteGap, this.#deleteLine);
  }

  get footerText(): string | undefined {
    return this.#footerText;
  }

  set footerText(value: string | undefined) {
    this.#footerText = value;
    this.#countGap.hidden = value === undefined;
    this.#count.element.hidden = value === undefined;
    this.#count.text = value ?? '';
  }

  get deleteLine(): { readonly text: string; readonly phase: 'confirm' | 'deleting' } | undefined {
    return this.#deleteLineData;
  }

  set deleteLine(
    value: { readonly text: string; readonly phase: 'confirm' | 'deleting' } | undefined,
  ) {
    this.#deleteLineData = value;
    this.#deleteGap.hidden = value === undefined;
    this.#deleteLine.hidden = value === undefined;
    if (value !== undefined) {
      this.#deleteLine.textContent = value.text;
      this.#deleteLine.style.color =
        value.phase === 'confirm' ? DELETE_CONFIRM_COLOR : DELETING_COLOR;
      this.#deleteLine.style.bold = value.phase === 'confirm';
    }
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

interface SessionPickerViews {
  readonly head: SessionPickerHeadView;
  readonly body: SessionPickerBodyView;
  readonly foot: SessionPickerFootView;
}

function tabStripText(text: string): TextBlock {
  const block = new TextBlock(text);
  block.style.textWrap = 'nowrap';
  block.style.flexShrink = 0;
  return block;
}
