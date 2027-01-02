import {
  Box,
  HStack,
  Key,
  matchesKey,
  type Component,
  type Focusable,
  type Terminal,
  truncateToWidth,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  visibleWidth,
  VStack,
  wrapTextWithAnsi,
} from '@moonshot-ai/pi-tui';
import type {
  BackgroundTaskInfo,
  BackgroundTaskStatus,
  ModelAlias,
} from '@moonshot-ai/kimi-code-sdk';

import {
  createInteractiveChildView,
  OverflowScrollView,
} from '#/tui/components/chrome/dock-section';
import { SELECT_POINTER } from '#/tui/constant/symbols';
import { t } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import { stopReasonText } from '#/tui/utils/background-task-status';
import { thinkingEffortText } from '#/tui/utils/model-switch';
import {
  focusOnUnfocusedMouse,
  handleActionBarMouse,
  rowIndexAt,
  type MouseActionSpan,
  type MouseRowRegion,
} from '#/tui/utils/mouse-hit-test';
import { printableChar } from '#/tui/utils/printable-key';
import { formatRelativeTime } from '#/tui/utils/relative-time';
import { sanitizeShellOutput } from '#/tui/utils/shell-output';
import { isSettlingClick } from '#/tui/utils/terminal-focus';
import { padEndToWidth } from '#/tui/utils/text-width';
import {
  fitViewerLine as fitExactly,
  formatActionHint,
  ScrollFrameBox,
  type ActionHintState,
  type ViewerFooterItem,
} from './framed-scroll-viewer';
import { paintHoverRow } from './hover-row';
import { modelDisplayName } from './model-selector';
import { STATUS_LABEL, statusColor } from './task-output-viewer';

const ELLIPSIS = '…';

export type TasksFilter = 'all' | 'active';

export interface TasksBrowserProps {
  readonly tasks: readonly BackgroundTaskInfo[];
  readonly filter: TasksFilter;
  readonly selectedTaskId: string | undefined;
  readonly tailOutput: string | undefined;
  readonly tailLoading: boolean;
  readonly flashMessage: string | undefined;
  readonly availableModels: Record<string, ModelAlias>;
  readonly onSelect: (taskId: string) => void;
  readonly onToggleFilter: () => void;
  readonly onRefresh: () => void;
  readonly onCancel: () => void;
  readonly onStopConfirmed: (taskId: string) => void;
  readonly onOpenOutput: (taskId: string) => void;
  readonly onStopIgnored?: (taskId: string, reason: 'terminal') => void;
  readonly requestRender?: () => void;
}

const STOP_CONFIRM_TIMEOUT_MS = 5_000;

const MIN_WIDTH = 48;
const MIN_HEIGHT = 10;

const LIST_COL_MIN = 28;
const LIST_COL_MAX = 44;
const LIST_COL_RATIO = 0.32;

const DETAIL_CHROME_ROWS = 2;
const DETAIL_LABEL_WIDTH = 14;
const MIN_DETAIL_HEIGHT = 3;
const DETAIL_CAP_FLOOR = 10;
const MIN_PREVIEW_HEIGHT = 5;
const FALLBACK_MIN_PANE_HEIGHT = 3;
const DETAIL_MAX_RATIO = 0.4;

const paintPrimary = (text: string): string => currentTheme.fg('primary', text);

const listTitle = (filter: TasksFilter): string =>
  filter === 'all'
    ? t({ en: 'Tasks [all]', zh: '任务 [全部]' })
    : t({ en: 'Tasks [active]', zh: '任务 [运行中]' });

function formatFrameTitle(title: string, innerWidth?: number): string | undefined {
  const titleStyled = currentTheme.boldFg('textStrong', title);
  const segmentWidth = visibleWidth(`─ ${titleStyled} `);
  if (innerWidth !== undefined && (visibleWidth(titleStyled) === 0 || segmentWidth > innerWidth)) {
    return undefined;
  }
  return currentTheme.fg('primary', '─ ') + titleStyled + ' ';
}

function computeListWidth(width: number): number {
  return Math.max(LIST_COL_MIN, Math.min(LIST_COL_MAX, Math.floor(width * LIST_COL_RATIO)));
}

export function computeDetailHeight(bodyHeight: number, contentLines: number): number {
  const safeLines = Math.max(0, Math.floor(contentLines));
  const desiredHeight = Math.max(MIN_DETAIL_HEIGHT, safeLines + DETAIL_CHROME_ROWS);
  const ratioCap = Math.max(DETAIL_CAP_FLOOR, Math.floor(bodyHeight * DETAIL_MAX_RATIO));
  const maxDetailHeight = Math.min(
    Math.max(MIN_DETAIL_HEIGHT, Math.min(ratioCap, bodyHeight - MIN_PREVIEW_HEIGHT)),
    Math.max(FALLBACK_MIN_PANE_HEIGHT, bodyHeight - FALLBACK_MIN_PANE_HEIGHT),
  );
  return Math.min(desiredHeight, maxDetailHeight);
}

function isTerminal(status: BackgroundTaskStatus): boolean {
  return status !== 'running';
}

function singleLine(text: string): string {
  return text.replaceAll(/\s+/g, ' ').trim();
}

export function isVisibleTask(task: BackgroundTaskInfo, filter: TasksFilter): boolean {
  if (task.detached === false) return task.kind === 'agent' && !isTerminal(task.status);
  return filter === 'all' || !isTerminal(task.status);
}

function compareTasks(a: BackgroundTaskInfo, b: BackgroundTaskInfo): number {
  const aTerminal = isTerminal(a.status);
  const bTerminal = isTerminal(b.status);
  if (aTerminal !== bTerminal) return aTerminal ? 1 : -1;
  if (!aTerminal) return a.startedAt - b.startedAt;
  return (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt);
}

interface StatusCounts {
  running: number;
  completed: number;
  terminalFailed: number;
}

function countByStatus(tasks: readonly BackgroundTaskInfo[]): StatusCounts {
  const counts: StatusCounts = { running: 0, completed: 0, terminalFailed: 0 };
  for (const task of tasks) {
    switch (task.status) {
      case 'running':
        counts.running += 1;
        break;
      case 'completed':
        counts.completed += 1;
        break;
      case 'failed':
      case 'timed_out':
      case 'killed':
      case 'lost':
        counts.terminalFailed += 1;
        break;
    }
  }
  return counts;
}

class SplitRow extends HStack {
  setFirstBasis(basis: number): void {
    const first = this.entries[0];
    if (first !== undefined) first.basis = basis;
  }
}

class SplitColumn extends VStack {
  setFirstBasis(basis: number): void {
    const first = this.entries[0];
    if (first !== undefined) first.basis = basis;
  }
}

type TasksHoverTarget =
  | { readonly zone: 'none' }
  | { readonly zone: 'header'; readonly index: number }
  | { readonly zone: 'footer'; readonly index: number }
  | { readonly zone: 'list'; readonly index: number };

export class TasksBrowserApp extends VStack implements Focusable {
  focused = false;
  capturesViewportInput = true;

  private props: TasksBrowserProps;
  private readonly terminal: Terminal;
  private sortedVisible: BackgroundTaskInfo[];
  private selectedIndex = 0;
  private displayedTaskId: string | undefined;
  private pendingEnsureSelection = false;
  private listScroll = 0;
  private pendingStopTaskId: string | undefined;
  private pendingStopTimer: NodeJS.Timeout | undefined;
  private readonly shownAt = Date.now();
  private hover: TasksHoverTarget = { zone: 'none' };

  private readonly leftBox: ScrollFrameBox;
  private readonly detailBox: ScrollFrameBox;
  private readonly previewBox: ScrollFrameBox;
  private readonly listScrollView: OverflowScrollView;
  private readonly detailScrollView: OverflowScrollView;
  private readonly previewScrollView: OverflowScrollView;
  private readonly middleRow: SplitRow;
  private readonly rightStack: SplitColumn;

  private taskRegions: readonly MouseRowRegion[] = [];
  private headerSpans: readonly MouseActionSpan[] = [];
  private footerSpans: readonly MouseActionSpan[] = [];

  constructor(props: TasksBrowserProps, terminal: Terminal) {
    super();
    this.props = props;
    this.terminal = terminal;
    this.sortedVisible = props.tasks
      .filter((task) => isVisibleTask(task, props.filter))
      .toSorted(compareTasks);
    this.syncSelectionFromProps();
    this.displayedTaskId = this.sortedVisible[this.selectedIndex]?.taskId;
    this.pendingEnsureSelection = this.selectedIndex > 0;

    const isTooSmall = (vp: { width: number; height: number }): boolean =>
      vp.width < MIN_WIDTH || vp.height < MIN_HEIGHT;
    const isNormal = (vp: { width: number; height: number }): boolean => {
      if (isTooSmall(vp)) return false;
      this.syncSplitLayout(vp.width, vp.height);
      return true;
    };

    const tooSmallView: Component = {
      render: (width) => this.renderTooSmall(width, Math.max(1, this.terminal.rows)),
      invalidate: () => {},
    };

    const clearHover = (): boolean => this.setHover({ zone: 'none' });

    const headerView = createInteractiveChildView(
      this,
      (width) => {
        this.syncSplitLayout(width, Math.max(1, this.terminal.rows));
        return [this.renderHeader(width)];
      },
      (event) =>
        handleActionBarMouse({
          event,
          focused: this.focused,
          shownAt: this.shownAt,
          spans: this.headerSpans,
          onHover: (index) =>
            this.setHover(index === undefined ? { zone: 'none' } : { zone: 'header', index }),
        }),
    );

    const listBodyView = createInteractiveChildView(
      this,
      (innerWidth) => this.buildListLines(Math.max(1, innerWidth)),
      (event) => this.handleListMouse(event),
    );
    this.listScrollView = new OverflowScrollView(listBodyView, {
      onScroll: () => {
        this.pendingEnsureSelection = false;
      },
      onLayout: () => {
        if (!this.pendingEnsureSelection) return;
        this.pendingEnsureSelection = false;
        this.ensureSelectedTaskVisibleInScrollView();
      },
    });
    this.leftBox = new ScrollFrameBox(this.listScrollView, {
      borderColor: paintPrimary,
      title: formatFrameTitle(listTitle(props.filter)),
      onPointerEnter: clearHover,
    });

    const detailBodyView: Component = {
      render: (innerWidth) => {
        const safeWidth = Math.max(1, innerWidth);
        return this.buildDetailLines(safeWidth).map((line) => fitExactly(line, safeWidth));
      },
      invalidate: () => {},
    };
    this.detailScrollView = new OverflowScrollView(detailBodyView);
    this.detailBox = new ScrollFrameBox(this.detailScrollView, {
      borderColor: paintPrimary,
      title: formatFrameTitle(t({ en: 'Detail', zh: '详情' })),
      onPointerEnter: clearHover,
    });

    const previewBodyView: Component = {
      render: (innerWidth) =>
        this.buildPreviewLines().map((line) => fitExactly(line, Math.max(1, innerWidth))),
      invalidate: () => {},
    };
    this.previewScrollView = new OverflowScrollView(previewBodyView, { follow: 'end' });
    this.previewBox = new ScrollFrameBox(this.previewScrollView, {
      borderColor: paintPrimary,
      title: formatFrameTitle(t({ en: 'Preview Output', zh: '输出预览' })),
      onPointerEnter: clearHover,
    });

    this.rightStack = new SplitColumn();
    this.rightStack.addChild(this.detailBox, { basis: MIN_DETAIL_HEIGHT, shrink: 1, minSize: 3 });
    this.rightStack.addChild(this.previewBox, { basis: 0, grow: 1, shrink: 1, minSize: 3 });

    this.middleRow = new SplitRow();
    this.middleRow.addChild(this.leftBox, { basis: 38, shrink: 0 });
    this.middleRow.addChild(this.rightStack, { basis: 0, grow: 1, shrink: 1 });

    const footerView = createInteractiveChildView(
      this,
      (width) => [this.renderFooter(width)],
      (event) =>
        handleActionBarMouse({
          event,
          focused: this.focused,
          shownAt: this.shownAt,
          spans: this.footerSpans,
          onHover: (index) =>
            this.setHover(index === undefined ? { zone: 'none' } : { zone: 'footer', index }),
        }),
    );

    this.addChild(tooSmallView, { basis: 0, grow: 1, shrink: 1, visible: isTooSmall });
    this.addChild(headerView, { basis: 1, shrink: 0, visible: isNormal });
    this.addChild(this.middleRow, { basis: 0, grow: 1, shrink: 1, minSize: 4, visible: isNormal });
    this.addChild(footerView, { basis: 1, shrink: 0, visible: isNormal });
    this.syncSplitLayout(Math.max(1, this.terminal.columns), Math.max(1, this.terminal.rows));
  }

  setProps(next: TasksBrowserProps): void {
    const prevSelectedIndex = this.selectedIndex;
    const prevTaskId = this.displayedTaskId;
    const prevTail = this.props.tailOutput;
    this.props = next;
    this.sortedVisible = next.tasks
      .filter((task) => isVisibleTask(task, next.filter))
      .toSorted(compareTasks);
    this.syncSelectionFromProps();
    if (this.hover.zone === 'list' && this.hover.index >= this.sortedVisible.length) {
      this.hover = { zone: 'none' };
    }
    const nextTaskId = this.sortedVisible[this.selectedIndex]?.taskId;
    this.displayedTaskId = nextTaskId;
    if (nextTaskId !== prevTaskId) {
      this.detailScrollView.scrollToStart();
      this.previewScrollView.scrollToEnd();
    } else if (next.tailOutput !== prevTail && this.previewScrollView.isFollowingEnd) {
      this.previewScrollView.scrollToEnd();
    }
    if (nextTaskId !== prevTaskId || this.selectedIndex !== prevSelectedIndex) {
      this.pendingEnsureSelection = true;
      this.ensureSelectedTaskVisibleInScrollView();
    }
    if (this.pendingStopTaskId !== undefined) {
      const task = next.tasks.find((candidate) => candidate.taskId === this.pendingStopTaskId);
      if (task === undefined || isTerminal(task.status)) this.clearPendingStop();
    }
    this.invalidate();
  }

  private setHover(next: TasksHoverTarget): boolean {
    if (
      this.hover.zone === next.zone &&
      (next.zone === 'none' || (this.hover.zone !== 'none' && this.hover.index === next.index))
    ) {
      return false;
    }
    this.hover = next;
    this.invalidate();
    return true;
  }

  private syncSelectionFromProps(): void {
    if (this.sortedVisible.length === 0) {
      this.selectedIndex = 0;
      this.listScroll = 0;
      return;
    }
    if (this.props.selectedTaskId !== undefined) {
      const idx = this.sortedVisible.findIndex((task) => task.taskId === this.props.selectedTaskId);
      if (idx !== -1) {
        this.selectedIndex = idx;
        return;
      }
    }
    if (this.selectedIndex >= this.sortedVisible.length) {
      this.selectedIndex = this.sortedVisible.length - 1;
    }
  }

  private clearPendingStop(): void {
    this.pendingStopTaskId = undefined;
    if (this.hover.zone === 'footer' || this.hover.zone === 'header') {
      this.hover = { zone: 'none' };
    }
    if (this.pendingStopTimer !== undefined) {
      clearTimeout(this.pendingStopTimer);
      this.pendingStopTimer = undefined;
    }
  }

  private confirmPendingStop(): void {
    const taskId = this.pendingStopTaskId;
    if (taskId === undefined) return;
    this.clearPendingStop();
    this.props.onStopConfirmed(taskId);
    this.invalidate();
    this.props.requestRender?.();
  }

  private requestStopSelected(): void {
    const task = this.sortedVisible[this.selectedIndex];
    if (task === undefined || task.detached === false) return;
    if (isTerminal(task.status)) {
      this.props.onStopIgnored?.(task.taskId, 'terminal');
      return;
    }
    this.pendingStopTaskId = task.taskId;
    if (this.hover.zone === 'footer' || this.hover.zone === 'header') {
      this.hover = { zone: 'none' };
    }
    this.pendingStopTimer = setTimeout(() => {
      this.clearPendingStop();
      this.invalidate();
      this.props.requestRender?.();
    }, STOP_CONFIRM_TIMEOUT_MS);
    this.invalidate();
    this.props.requestRender?.();
  }

  private emitSelect(): void {
    const task = this.sortedVisible[this.selectedIndex];
    if (task) this.props.onSelect(task.taskId);
  }

  private ensureSelectedTaskVisibleInScrollView(): void {
    if (this.listScrollView.viewportHeight <= 0) return;
    const { starts, total } = this.taskLineStarts();
    const start = starts[this.selectedIndex] ?? 0;
    const end = starts[this.selectedIndex + 1] ?? total;
    if (start < this.listScrollView.scrollTop) {
      this.listScrollView.scrollTo(start);
    } else if (end > this.listScrollView.scrollTop + this.listScrollView.viewportHeight) {
      this.listScrollView.scrollTo(Math.max(0, end - this.listScrollView.viewportHeight));
    }
  }

  handleInput(data: string): void {
    const k = printableChar(data);

    if (this.pendingStopTaskId !== undefined) {
      if (k === 'y' || k === 'Y') {
        this.confirmPendingStop();
        return;
      }
      this.clearPendingStop();
      this.invalidate();
      return;
    }

    if (matchesKey(data, Key.escape) || k === 'q' || k === 'Q') {
      this.props.onCancel();
      return;
    }
    if (matchesKey(data, Key.up) || k === 'k') {
      this.stepSelection(-1);
      return;
    }
    if (matchesKey(data, Key.down) || k === 'j') {
      this.stepSelection(1);
      return;
    }
    if (matchesKey(data, Key.tab) || k === '\t') {
      this.props.onToggleFilter();
      return;
    }
    if (k === 'r' || k === 'R') {
      this.props.onRefresh();
      return;
    }
    if (k === 's' || k === 'S') {
      this.requestStopSelected();
      return;
    }
    if (k === 'o' || k === 'O' || matchesKey(data, Key.enter)) {
      const task = this.sortedVisible[this.selectedIndex];
      if (task) this.props.onOpenOutput(task.taskId);
    }
  }

  private stepSelection(delta: -1 | 1): void {
    if (this.sortedVisible.length === 0) return;
    const prevTaskId = this.sortedVisible[this.selectedIndex]?.taskId;
    this.selectedIndex = Math.max(
      0,
      Math.min(this.sortedVisible.length - 1, this.selectedIndex + delta),
    );
    const nextTaskId = this.sortedVisible[this.selectedIndex]?.taskId;
    if (nextTaskId !== prevTaskId) {
      this.displayedTaskId = nextTaskId;
      this.detailScrollView.scrollToStart();
      this.previewScrollView.scrollToEnd();
    }
    this.pendingEnsureSelection = true;
    this.ensureSelectedTaskVisibleInScrollView();
    this.emitSelect();
    this.invalidate();
  }

  private handleListMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (!this.focused) return focusOnUnfocusedMouse(event);
    if (event.type === 'wheel') return undefined;
    if (this.pendingStopTaskId !== undefined) {
      if (event.type === 'move') {
        return { handled: true, render: this.setHover({ zone: 'none' }) };
      }
      return undefined;
    }

    const index = rowIndexAt(this.taskRegions, event.y);
    if (event.type === 'move') {
      const next: TasksHoverTarget =
        index === undefined ? { zone: 'none' } : { zone: 'list', index };
      return { handled: true, render: this.setHover(next) };
    }
    if (event.button !== 'left' || index === undefined) return undefined;
    if (event.type === 'press') {
      return { handled: true, render: this.setHover({ zone: 'list', index }) };
    }
    if (event.type === 'click' && !isSettlingClick(this.shownAt)) {
      const task = this.sortedVisible[index];
      if (task === undefined) return { handled: true };
      const changedSelection = index !== this.selectedIndex || task.taskId !== this.displayedTaskId;
      this.selectedIndex = index;
      if (changedSelection) {
        this.displayedTaskId = task.taskId;
        this.detailScrollView.scrollToStart();
        this.previewScrollView.scrollToEnd();
        this.props.onSelect(task.taskId);
      }
      if ((event.clickCount ?? 1) >= 2) {
        this.props.onOpenOutput(task.taskId);
      }
      return { handled: true, render: true };
    }
    return { handled: true };
  }

  override render(width: number): string[] {
    const rows = Math.max(1, this.terminal.rows);
    if (width < MIN_WIDTH || rows < MIN_HEIGHT) {
      return this.renderTooSmall(width, rows);
    }

    const header = this.renderHeader(width);
    const footer = this.renderFooter(width);
    const bodyHeight = rows - 2;

    const listWidth = computeListWidth(width);
    const rightWidth = width - listWidth;

    const listFrame = this.renderListFrame(listWidth, bodyHeight);
    const rightFrames = this.renderRightStack(rightWidth, bodyHeight);

    const lines: string[] = [header];
    for (let i = 0; i < bodyHeight; i++) {
      lines.push(
        (listFrame[i] ?? ' '.repeat(listWidth)) + (rightFrames[i] ?? ' '.repeat(rightWidth)),
      );
    }
    lines.push(footer);
    return lines;
  }

  private renderHeader(width: number): string {
    const title = currentTheme.boldFg('primary', t({ en: ' TASK BROWSER ', zh: ' 任务面板 ' }));
    const filterLabel =
      this.props.filter === 'all'
        ? t({ en: 'filter=ALL', zh: '筛选：全部' })
        : t({ en: 'filter=ACTIVE', zh: '筛选：运行中' });
    const titleWidth = visibleWidth(title);
    const filterWidth = visibleWidth(` ${filterLabel} `);
    const filterInteractive = this.pendingStopTaskId === undefined && titleWidth < width;
    const filterHovered = filterInteractive && this.hover.zone === 'header' && this.hover.index === 0;
    const filterStyled = !filterInteractive
      ? currentTheme.fg('textMuted', filterLabel)
      : filterHovered
        ? currentTheme.underline(currentTheme.boldFg('textStrong', filterLabel))
        : currentTheme.fg('text', filterLabel);
    const filterText = ` ${filterStyled} `;
    this.headerSpans = filterInteractive
      ? [
          {
            start: titleWidth + 1,
            end: Math.min(width, titleWidth + filterWidth - 1),
            onClick: () => {
              this.props.onToggleFilter();
            },
          },
        ]
      : [];

    const visible = this.sortedVisible;
    const counts = countByStatus(visible);
    const countSegments: string[] = [];
    if (counts.running > 0)
      countSegments.push(
        currentTheme.fg(
          'success',
          t({
            en: ` ${String(counts.running)} running `,
            zh: ` ${String(counts.running)} 个运行中 `,
          }),
        ),
      );
    if (counts.completed > 0)
      countSegments.push(
        currentTheme.fg(
          'textDim',
          t({
            en: ` ${String(counts.completed)} completed `,
            zh: ` ${String(counts.completed)} 个已完成 `,
          }),
        ),
      );
    if (counts.terminalFailed > 0)
      countSegments.push(
        currentTheme.fg(
          'error',
          t({
            en: ` ${String(counts.terminalFailed)} interrupted `,
            zh: ` ${String(counts.terminalFailed)} 个已中断 `,
          }),
        ),
      );
    const totals = currentTheme.fg(
      'textMuted',
      t({ en: ` ${String(visible.length)} total `, zh: ` 共 ${String(visible.length)} 个 ` }),
    );

    const composed = title + filterText + countSegments.join('') + totals;
    return fitExactly(composed, width);
  }

  private renderFooter(width: number): string {
    const key = (text: string): string => currentTheme.boldFg('primary', text);
    const dim = (text: string): string => currentTheme.fg('textMuted', text);

    if (this.pendingStopTaskId !== undefined) {
      const warn = (text: string): string => currentTheme.boldFg('warning', text);
      const question = t({ en: '? ', zh: '？' });
      const prefix = ` ${warn(t({ en: 'Stop', zh: '停止' }))} ${currentTheme.fg('text', this.pendingStopTaskId)}${question}`;
      const prefixW = visibleWidth(prefix);
      const spans: MouseActionSpan[] = [];
      const confirmHovered = this.hover.zone === 'footer' && this.hover.index === 0;
      const confirmItem = formatActionHint(
        'Y',
        t({ en: 'confirm', zh: '确认' }),
        confirmHovered ? 'hovered' : 'clickable',
      );
      const confirmW = visibleWidth(confirmItem);
      if (prefixW < width) {
        spans.push({
          start: prefixW,
          end: Math.min(width, prefixW + confirmW),
          onClick: () => {
            this.confirmPendingStop();
          },
        });
      }
      const cancelStart = prefixW + confirmW + 2;
      const cancelHovered = this.hover.zone === 'footer' && this.hover.index === spans.length;
      const cancelLabel = t({ en: 'cancel', zh: '取消' });
      const cancelBase = `${key('N')}${dim('/')}${key('esc')} ${
        cancelHovered
          ? currentTheme.boldFg('textStrong', cancelLabel)
          : currentTheme.fg('text', cancelLabel)
      }`;
      const cancelItem = cancelHovered ? currentTheme.underline(cancelBase) : cancelBase;
      const cancelW = visibleWidth(cancelItem);
      if (cancelStart < width) {
        spans.push({
          start: cancelStart,
          end: Math.min(width, cancelStart + cancelW),
          onClick: () => {
            this.clearPendingStop();
            this.invalidate();
            this.props.requestRender?.();
          },
        });
      }
      this.footerSpans = spans;
      return fitExactly(`${prefix}${confirmItem}  ${cancelItem} `, width);
    }

    const items: ViewerFooterItem[] = [
      { keys: '↑↓', label: t({ en: 'select', zh: '移动' }) },
      {
        keys: 'Enter/O',
        label: t({ en: 'output', zh: '输出' }),
        onClick: () => {
          const selected = this.sortedVisible[this.selectedIndex];
          if (selected) this.props.onOpenOutput(selected.taskId);
        },
      },
      { keys: 'R', label: t({ en: 'refresh', zh: '刷新' }), onClick: () => this.props.onRefresh() },
      {
        keys: 'Tab',
        label: t({ en: 'filter', zh: '筛选' }),
        onClick: () => this.props.onToggleFilter(),
      },
      {
        keys: 'Q/Esc',
        label: t({ en: 'cancel', zh: '关闭' }),
        onClick: () => this.props.onCancel(),
      },
    ];
    const selectedTask = this.sortedVisible[this.selectedIndex];
    if (selectedTask !== undefined && selectedTask.detached !== false) {
      items.splice(2, 0, {
        keys: 'S',
        label: t({ en: 'stop', zh: '停止' }),
        onClick: () => this.requestStopSelected(),
      });
    }

    const spans: MouseActionSpan[] = [];
    let col = 1;
    const renderedParts: string[] = [];
    for (const item of items) {
      const spanIndex = spans.length;
      const state: ActionHintState =
        item.onClick === undefined
          ? 'passive'
          : this.hover.zone === 'footer' && this.hover.index === spanIndex
            ? 'hovered'
            : 'clickable';
      const text = formatActionHint(item.keys, item.label, state);
      const itemW = visibleWidth(text);
      if (item.onClick !== undefined && col < width) {
        spans.push({
          start: col,
          end: Math.min(width, col + itemW),
          onClick: item.onClick,
        });
      }
      renderedParts.push(text);
      col += itemW + 2;
    }
    this.footerSpans = spans;

    const left = ` ${renderedParts.join('  ')} `;
    const flash = this.props.flashMessage;
    if (flash !== undefined && flash.length > 0) {
      const flashStyled = currentTheme.fg('warning', ` ${flash} `);
      const total = visibleWidth(left) + visibleWidth(flashStyled);
      if (total <= width) {
        return left + ' '.repeat(width - total) + flashStyled;
      }
    }
    return fitExactly(left, width);
  }

  private renderFrame(
    title: string,
    content: readonly string[],
    width: number,
    height: number,
  ): string[] {
    if (height < 2 || width < 4) {
      const out: string[] = [];
      for (let i = 0; i < height; i++) out.push(' '.repeat(width));
      return out;
    }
    const innerWidth = width - 2;
    const innerHeight = height - 2;
    const paddedLines: string[] = [];
    for (let i = 0; i < innerHeight; i++) {
      paddedLines.push(fitExactly(content[i] ?? '', innerWidth));
    }
    const box = new Box({
      border: true,
      borderColor: paintPrimary,
      title: formatFrameTitle(title, innerWidth),
    });
    box.addChild({
      render: () => paddedLines,
      invalidate: () => {},
    });
    return [...box.render(width)];
  }

  private buildListLines(innerWidth: number): string[] {
    if (this.sortedVisible.length === 0) {
      this.taskRegions = [];
      const empty =
        this.props.filter === 'active'
          ? t({ en: 'No active tasks. Tab = show all.', zh: '没有运行中的任务，Tab 看全部。' })
          : t({ en: 'No tasks in this session.', zh: '这个会话还没有任务。' });
      return [fitExactly(currentTheme.fg('textMuted', empty), innerWidth)];
    }

    const allLines: string[] = [];
    const regions: MouseRowRegion[] = [];
    const hoverBg = this.focused ? currentTheme.hoverBackground() : undefined;
    for (const [index, task] of this.sortedVisible.entries()) {
      const startRow = allLines.length;
      const hovered = this.hover.zone === 'list' && this.hover.index === index;
      const rowLine = this.renderListRow(task, index === this.selectedIndex, hovered, innerWidth);
      allLines.push(
        hovered && hoverBg !== undefined ? paintHoverRow(rowLine, innerWidth, hoverBg) : rowLine,
      );
      const modelText = this.agentModelText(task);
      if (modelText !== undefined) {
        const modelLine = fitExactly(this.renderModelRow(modelText, innerWidth), innerWidth);
        allLines.push(
          hovered && hoverBg !== undefined
            ? paintHoverRow(modelLine, innerWidth, hoverBg)
            : modelLine,
        );
      }
      regions.push({ start: startRow, end: allLines.length, index });
    }
    this.taskRegions = regions;
    return allLines;
  }

  private renderListFrame(width: number, height: number): string[] {
    const title = listTitle(this.props.filter);
    const innerHeight = Math.max(0, height - 2);
    const innerWidth = Math.max(1, width - 2);
    const allLines = this.buildListLines(innerWidth);

    if (this.sortedVisible.length === 0) {
      return this.renderFrame(title, allLines, width, height);
    }

    this.adjustScroll(innerHeight);
    const lines = allLines.slice(this.listScroll, this.listScroll + innerHeight);
    return this.renderFrame(title, lines, width, height);
  }

  private renderListRow(
    task: BackgroundTaskInfo,
    selected: boolean,
    hovered: boolean,
    innerWidth: number,
  ): string {
    const pointer = selected ? `${SELECT_POINTER} ` : '  ';
    const pointerStyled = currentTheme.fg(selected ? 'primary' : 'textDim', pointer);

    const idColor = selected
      ? 'primary'
      : task.kind === 'agent'
        ? 'success'
        : task.kind === 'question'
          ? 'warning'
          : 'accent';
    const idText = selected
      ? currentTheme.boldFg(idColor, task.taskId)
      : hovered
        ? currentTheme.underline(currentTheme.boldFg(idColor, task.taskId))
        : currentTheme.fg(idColor, task.taskId);
    const idPad = ' '.repeat(Math.max(0, 17 - task.taskId.length));

    const status = t(STATUS_LABEL[task.status]);
    const statusBadge = currentTheme.fg(statusColor(task.status), status);

    const prefix = `${pointerStyled}${idText}${idPad} ${statusBadge}`;
    const prefixWidth = visibleWidth(prefix);
    const descBudget = Math.max(0, innerWidth - prefixWidth - 1);
    if (descBudget < 4) return fitExactly(prefix, innerWidth);

    const description =
      singleLine(task.description) ||
      (task.kind === 'process' ? singleLine(task.command) : '') ||
      t({ en: '(no description)', zh: '（无描述）' });
    const desc = truncateToWidth(description, descBudget, ELLIPSIS);
    return fitExactly(
      `${prefix} ${currentTheme.fg(hovered && !selected ? 'textStrong' : 'text', desc)}`,
      innerWidth,
    );
  }

  private agentModelText(task: BackgroundTaskInfo): string | undefined {
    if (task.kind !== 'agent' || task.model === undefined) return undefined;
    const name = modelDisplayName(task.model, this.props.availableModels[task.model]);
    return name.length === 0 ? undefined : name;
  }

  private renderModelRow(text: string, innerWidth: number): string {
    const indent = '  ';
    const clipped = truncateToWidth(text, Math.max(0, innerWidth - indent.length), ELLIPSIS);
    return indent + currentTheme.fg('textMuted', clipped);
  }

  private taskLineStarts(): { starts: number[]; total: number } {
    const starts: number[] = [];
    let total = 0;
    for (const task of this.sortedVisible) {
      starts.push(total);
      total += this.agentModelText(task) === undefined ? 1 : 2;
    }
    return { starts, total };
  }

  private adjustScroll(visibleRows: number): void {
    if (visibleRows <= 0) {
      this.listScroll = 0;
      return;
    }
    const { starts, total } = this.taskLineStarts();
    const selectedStart = starts[this.selectedIndex] ?? 0;
    const selectedEnd = (starts[this.selectedIndex + 1] ?? total) - 1;
    if (selectedStart < this.listScroll) {
      this.listScroll = selectedStart;
    } else if (selectedEnd >= this.listScroll + visibleRows) {
      this.listScroll = selectedEnd - visibleRows + 1;
    }
    const maxScroll = Math.max(0, total - visibleRows);
    if (this.listScroll < 0) this.listScroll = 0;
    if (this.listScroll > maxScroll) this.listScroll = maxScroll;
  }

  private detailContentWidth(rightWidth: number): number {
    return this.detailScrollView.getContentWidth(Math.max(1, rightWidth - DETAIL_CHROME_ROWS));
  }

  private syncSplitLayout(width: number, rows: number): void {
    const listWidth = computeListWidth(width);
    const rightWidth = Math.max(4, width - listWidth);
    const bodyHeight = Math.max(4, rows - 2);
    const detailLines = this.buildDetailLines(this.detailContentWidth(rightWidth));
    this.middleRow.setFirstBasis(listWidth);
    this.rightStack.setFirstBasis(computeDetailHeight(bodyHeight, detailLines.length));
    this.leftBox.setTitle(formatFrameTitle(listTitle(this.props.filter), listWidth - 2));
    this.detailBox.setTitle(formatFrameTitle(t({ en: 'Detail', zh: '详情' }), rightWidth - 2));
    this.previewBox.setTitle(
      formatFrameTitle(t({ en: 'Preview Output', zh: '输出预览' }), rightWidth - 2),
    );
  }

  private renderRightStack(width: number, height: number): string[] {
    const detailLines = this.buildDetailLines(this.detailContentWidth(width));
    const detailHeight = computeDetailHeight(height, detailLines.length);
    const previewHeight = height - detailHeight;
    return [
      ...this.renderDetailFrame(width, detailHeight, detailLines),
      ...this.renderPreviewFrame(width, previewHeight),
    ];
  }

  private buildDetailLines(innerWidth = Number.MAX_SAFE_INTEGER): string[] {
    const task = this.sortedVisible[this.selectedIndex];
    if (task === undefined) {
      return [
        currentTheme.fg(
          'textMuted',
          t({ en: 'Select a task from the list.', zh: '从列表中选择一个任务。' }),
        ),
      ];
    }

    const label = (text: string): string =>
      currentTheme.fg('textMuted', padEndToWidth(text, DETAIL_LABEL_WIDTH));
    const value = (text: string): string => currentTheme.fg('text', text);
    const indent = ' '.repeat(DETAIL_LABEL_WIDTH);
    const valueWidth = innerWidth - DETAIL_LABEL_WIDTH;
    const lines: string[] = [];
    const pushField = (fieldLabel: string, styledValue: string): void => {
      if (!Number.isFinite(valueWidth) || valueWidth <= 8 || visibleWidth(styledValue) <= valueWidth) {
        lines.push(`${label(fieldLabel)}${styledValue}`);
        return;
      }
      const wrapped = wrapTextWithAnsi(styledValue, valueWidth);
      lines.push(`${label(fieldLabel)}${wrapped[0] ?? ''}`);
      for (let i = 1; i < wrapped.length; i++) {
        lines.push(`${indent}${wrapped[i] ?? ''}`);
      }
    };

    pushField(t({ en: 'Task ID:', zh: '任务 ID：' }), value(task.taskId));
    pushField(
      t({ en: 'Status:', zh: '状态：' }),
      currentTheme.fg(statusColor(task.status), t(STATUS_LABEL[task.status])),
    );
    pushField(t({ en: 'Description:', zh: '描述：' }), value(singleLine(task.description) || '—'));
    if (task.detached === false) {
      pushField(t({ en: 'Mode:', zh: '运行方式：' }), value(t({ en: 'Foreground', zh: '前台' })));
    }
    if (task.kind === 'process' && task.command && task.command !== task.description) {
      pushField(t({ en: 'Command:', zh: '命令：' }), value(singleLine(task.command)));
    }
    if (task.kind === 'agent' && task.agentId !== undefined) {
      pushField(t({ en: 'Agent ID:', zh: '智能体 ID：' }), value(task.agentId));
    }
    if (task.kind === 'agent' && task.subagentType !== undefined) {
      pushField(t({ en: 'Agent type:', zh: '智能体类型：' }), value(task.subagentType));
    }
    if (task.kind === 'agent' && task.model !== undefined) {
      pushField(t({ en: 'Model:', zh: '模型：' }), value(this.agentModelText(task) ?? task.model));
    }
    if (task.kind === 'agent' && task.thinkingEffort !== undefined) {
      pushField(
        t({ en: 'Effort:', zh: '思考强度：' }),
        value(thinkingEffortText(task.thinkingEffort)),
      );
    }
    if (task.kind === 'question') {
      pushField(
        t({ en: 'Questions:', zh: '问题数：' }),
        currentTheme.fg('textMuted', String(task.questionCount)),
      );
      if (task.toolCallId !== undefined) {
        pushField(
          t({ en: 'Tool call:', zh: '工具调用 ID：' }),
          currentTheme.fg('textMuted', task.toolCallId),
        );
      }
    }
    const timing = formatRelativeTime(
      task.status === 'running' ? task.startedAt : (task.endedAt ?? undefined),
    );
    if (timing.length > 0) {
      pushField(
        t({ en: 'Time:', zh: task.status === 'running' ? '开始时间：' : '结束时间：' }),
        currentTheme.fg('textMuted', timing),
      );
    }
    if (task.kind === 'process' && task.pid > 0) {
      pushField(t({ en: 'Pid:', zh: '进程 ID：' }), currentTheme.fg('textMuted', String(task.pid)));
    }
    if (task.kind === 'process' && task.exitCode !== null) {
      pushField(
        t({ en: 'Exit code:', zh: '退出码：' }),
        currentTheme.fg('textMuted', String(task.exitCode)),
      );
    }
    if (task.stopReason !== undefined && task.stopReason.length > 0) {
      pushField(
        t({ en: 'Reason:', zh: '原因：' }),
        currentTheme.fg('textMuted', singleLine(stopReasonText(task.stopReason))),
      );
    }
    return lines;
  }

  private renderDetailFrame(
    width: number,
    height: number,
    detailLines: readonly string[],
  ): string[] {
    const innerHeight = Math.max(0, height - DETAIL_CHROME_ROWS);
    const maxScroll = Math.max(0, detailLines.length - innerHeight);
    const start = Math.max(0, Math.min(this.detailScrollView.scrollTop, maxScroll));
    return this.renderFrame(
      t({ en: 'Detail', zh: '详情' }),
      detailLines.slice(start, start + innerHeight),
      width,
      height,
    );
  }

  private buildPreviewLines(): string[] {
    const task = this.sortedVisible[this.selectedIndex];
    if (task === undefined) {
      return [currentTheme.fg('textMuted', t({ en: 'No task selected.', zh: '没有选中任务。' }))];
    }

    let body: string;
    if (this.props.tailLoading) body = t({ en: '[loading…]', zh: '[正在加载…]' });
    else if (this.props.tailOutput === undefined || this.props.tailOutput.length === 0)
      body = t({ en: '[no output captured]', zh: '[没有输出]' });
    else body = sanitizeShellOutput(this.props.tailOutput);

    return body.split('\n').map((line) => currentTheme.fg('textDim', line));
  }

  private renderPreviewFrame(width: number, height: number): string[] {
    const innerHeight = Math.max(0, height - 2);
    const allLines = this.buildPreviewLines();
    const tailLines = innerHeight > 0 ? allLines.slice(-innerHeight) : [];
    return this.renderFrame(t({ en: 'Preview Output', zh: '输出预览' }), tailLines, width, height);
  }

  private renderTooSmall(width: number, rows: number): string[] {
    const lines: string[] = [];
    const msg = currentTheme.fg(
      'error',
      t({
        en: `Terminal too small (need ≥ ${String(MIN_WIDTH)} × ${String(MIN_HEIGHT)})`,
        zh: `终端太小（至少需要 ${String(MIN_WIDTH)} × ${String(MIN_HEIGHT)}）`,
      }),
    );
    lines.push(fitExactly(msg, width));
    for (let i = 1; i < rows; i++) lines.push(' '.repeat(width));
    return lines;
  }
}
