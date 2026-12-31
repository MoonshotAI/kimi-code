import { relative, sep } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import type { Component } from '@moonshot-ai/pi-tui';
import { truncateToWidth, visibleWidth } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  Span,
  spansFromAnsi,
  TextBlock,
  themeColor,
  type DomComponent,
  type ThemeColor,
} from '@moonshot-ai/pi-tui/dom';
import chalk from 'chalk';
import { effectiveModelAlias } from '@moonshot-ai/kimi-code-sdk/lite';

import { bindPointerLook, POINTER_BACKGROUNDS } from '#/tui/components/messages/truncated-header-line';
import { WIDTH_BEFORE_LAYOUT } from '#/tui/constant/rendering';
import { ALL_TIPS, TRANSCRIPT_GROUPING_TIP, type ToolbarTip } from '#/tui/constant/tips';
import { transcriptGroupingActive } from '#/tui/config';
import {
  getRainbowDanceView,
  isRainbowDancing,
  renderDanceFooterModel,
} from '#/tui/easter-eggs/dance';
import { t, type LocalizedText } from '#/tui/i18n';
import { currentTheme, type ColorToken } from '#/tui/theme';
import type { ColorPalette } from '#/tui/theme/colors';
import type { PointerLook } from '#/tui/theme/theme';
import type { AppState, EnvironmentSlotState } from '#/tui/types';
import { PERMISSION_MODE_DISPLAY_NAMES } from '#/tui/utils/permission-mode';
import { sessionWorkDir, sessionWorktree } from '#/tui/utils/session-work-dir';
import { SpinnerTicker } from '#/tui/utils/spinner-ticker';
import {
  StatusLineCommandRunner,
  type StatusLinePayload,
} from '#/tui/utils/status-line-command';
import {
  createGitStatusCache,
  formatGitBadgeBase,
  formatPullRequestBadge,
  type GitStatus,
  type GitStatusCache,
  type GitStatusSource,
  type PullRequestInfo,
} from '#/utils/git/git-status';
import {
  formatTokenCount,
  usagePercent,
  usagePercentFromRatio,
} from '#/utils/usage/usage-format';

export type ToolOutputExpandHint = 'expand' | 'collapse';

type FooterSegment =
  | { readonly kind: 'plain'; readonly text: string; readonly copy?: string }
  | {
      readonly kind: 'styled';
      readonly text: string;
      readonly color: ColorToken;
      readonly bold?: boolean;
      readonly copy?: string;
    }
  | { readonly kind: 'ansi'; readonly ansi: string }
  | { readonly kind: 'pr-link'; readonly text: string; readonly pullRequest: PullRequestInfo };

interface LinePart {
  readonly key: string;
  readonly segments: readonly FooterSegment[];
}

type Line1Plan =
  | { readonly kind: 'custom'; readonly text: string }
  | {
      readonly kind: 'slots';
      readonly left: readonly LinePart[];
      readonly right: readonly FooterSegment[];
      readonly leftWidth: number;
      readonly rightWidth: number;
      readonly truncatedLeft: boolean;
    };

interface FooterDom {
  readonly root: Box;
  readonly line1: Box;
  readonly line1Parts: Map<string, FooterPart>;
  readonly line1Spacer: Box;
  readonly line1Right: FooterPart;
  readonly line2: Box;
  readonly line2Left: TextBlock;
  readonly line2Spacer: Box;
  readonly line2Right: TextBlock;
  lastWidth: number;
  lastExpandHint: ToolOutputExpandHint | null;
  lastTipIndex: number;
  lastDancePhase: number;
  lastCustomLine: string | null;
  line1Key: string;
  line2Key: string;
}

const DEFAULT_STATUS_LINE_ITEMS = ['mode', 'goal', 'model', 'tasks', 'environment', 'cwd', 'git'] as const;

const MAX_CWD_SEGMENTS = 3;
const MAX_ENVIRONMENT_REASON_WIDTH = 40;
const GOAL_TIMER_INTERVAL_MS = 1_000;

const TIP_ROTATE_INTERVAL_MS = 10_000;
const TIP_SEPARATOR = ' | ';

const EXPAND_SHORTCUTS: Readonly<Record<ToolOutputExpandHint, LocalizedText>> = {
  expand: { en: 'ctrl+o expand', zh: 'ctrl+o 展开' },
  collapse: { en: 'ctrl+o collapse', zh: 'ctrl+o 收起' },
};
const GOAL_STATUS_LABELS: Readonly<Record<'active' | 'paused' | 'blocked', LocalizedText>> = {
  active: { en: 'active', zh: '进行中' },
  paused: { en: 'paused', zh: '已暂停' },
  blocked: { en: 'blocked', zh: '已阻塞' },
};

export function buildWeightedTips<T extends { readonly text: unknown; readonly priority?: number }>(
  tips: readonly T[],
): readonly T[] {
  const items = tips.map((tip) => ({
    tip,
    weight: Math.max(1, Math.trunc(tip.priority ?? 1)),
    current: 0,
  }));
  const total = items.reduce((sum, it) => sum + it.weight, 0);
  const seq: T[] = [];
  for (let n = 0; n < total; n++) {
    let best = items[0]!;
    for (const it of items) {
      it.current += it.weight;
      if (it.current > best.current) best = it;
    }
    best.current -= total;
    seq.push(best.tip);
  }
  return seq;
}

const ROTATION: readonly ToolbarTip[] = buildWeightedTips(ALL_TIPS);
const GROUPING_ROTATION: readonly ToolbarTip[] = buildWeightedTips([
  ...ALL_TIPS,
  TRANSCRIPT_GROUPING_TIP,
]);

function currentTipIndex(): number {
  return Math.floor(Date.now() / TIP_ROTATE_INTERVAL_MS);
}

function showsGroupingTip(state: AppState, fullscreen: boolean): boolean {
  return transcriptGroupingActive({ ...state.transcript, fullscreen });
}

function tipsForIndex(
  index: number,
  groupingTip: boolean,
): { primary: string; pair: string | null } {
  const rotation = groupingTip ? GROUPING_ROTATION : ROTATION;
  const n = rotation.length;
  if (n === 0) return { primary: '', pair: null };
  const offset = ((index % n) + n) % n;
  const current = rotation[offset]!;
  const primary = t(current.text);
  if (n === 1 || current.solo) return { primary, pair: null };
  const next = rotation[(offset + 1) % n]!;
  if (next.solo || next.text === current.text) return { primary, pair: null };
  return { primary, pair: primary + TIP_SEPARATOR + t(next.text) };
}

function goalBadgeSegments(
  goal: AppState['goal'],
  wallClockMs?: number,
): FooterSegment[] | null {
  if (goal === null || goal === undefined) return null;
  if (goal.status !== 'active' && goal.status !== 'paused' && goal.status !== 'blocked') {
    return null;
  }
  const dotColor: ColorToken =
    goal.status === 'active'
      ? 'primary'
      : goal.status === 'blocked'
        ? 'warning'
        : 'textMuted';
  const turns =
    goal.budget.turnBudget !== null
      ? t({
          en: `${goal.turnsUsed}/${goal.budget.turnBudget} turns`,
          zh: `${goal.turnsUsed}/${goal.budget.turnBudget} 轮`,
        })
      : t({
          en: `${goal.turnsUsed} ${goal.turnsUsed === 1 ? 'turn' : 'turns'}`,
          zh: `${goal.turnsUsed} 轮`,
        });
  const label = `${t(GOAL_STATUS_LABELS[goal.status])} · ${formatBadgeElapsed(wallClockMs ?? goal.wallClockMs)} · ${turns}`;
  return [
    { kind: 'styled', text: t({ en: '[goal ', zh: '[目标 ' }), color: 'textMuted' },
    { kind: 'styled', text: '●', color: dotColor },
    { kind: 'styled', text: ` ${label}]`, color: 'textMuted' },
  ];
}

function formatBadgeElapsed(ms: number): string {
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h${minutes % 60}m`;
}

function modelDisplayName(state: AppState): string {
  const model = state.availableModels[state.model];
  const effective = model === undefined ? undefined : effectiveModelAlias(model);
  return effective?.displayName ?? effective?.model ?? state.model;
}

function isRemoteEnvironment(environment: AppState['environment']): environment is EnvironmentSlotState {
  return environment !== undefined && environment.environmentId !== 'local';
}

function shortenCwd(path: string, home: string | undefined): string {
  if (!path) return path;
  let work = path;
  if (home !== undefined && home.length > 0 && path === home) {
    return '~';
  }
  if (home !== undefined && home.length > 0 && path.startsWith(home + '/')) {
    work = '~' + path.slice(home.length);
  }

  const segments = work.split('/').filter((s) => s.length > 0);
  if (segments.length <= MAX_CWD_SEGMENTS) return work;
  const tail = segments.slice(-MAX_CWD_SEGMENTS).join('/');
  return `…/${tail}`;
}

function formatContextStatus(usage: number, tokens?: number, maxTokens?: number): string {
  if (maxTokens !== undefined && maxTokens > 0 && tokens !== undefined) {
    const pct = String(usagePercent(tokens, maxTokens));
    return t({
      en: `context: ${pct}% (${formatTokenCount(tokens)}/${formatTokenCount(maxTokens)})`,
      zh: `上下文：${pct}%（${formatTokenCount(tokens)}/${formatTokenCount(maxTokens)}）`,
    });
  }
  return t({
    en: `context: ${String(usagePercentFromRatio(usage))}%`,
    zh: `上下文：${String(usagePercentFromRatio(usage))}%`,
  });
}

function worktreeCwdSegments(
  worktree: NonNullable<AppState['worktree']>,
  cwd: string,
): FooterSegment[] {
  const subdir = relative(worktree.root, cwd);
  const segments: FooterSegment[] = [
    { kind: 'styled', text: t({ en: 'worktree', zh: '工作树' }), color: 'textDim', copy: cwd },
    { kind: 'plain', text: ' ', copy: cwd },
    { kind: 'styled', text: worktree.name, color: 'accent', copy: cwd },
  ];
  const outside = subdir === '' || subdir === '..' || subdir.startsWith('../') || subdir.startsWith('..\\');
  if (!outside) {
    segments.push({ kind: 'styled', text: `${sep}${subdir}`, color: 'textDim', copy: cwd });
  }
  return segments;
}

function gitBadgeSegments(status: GitStatus): FooterSegment[] {
  const baseText = formatGitBadgeBase(
    status.branch === '' ? { ...status, branch: t({ en: 'detached', zh: '分离头指针' }) } : status,
  );
  const base: FooterSegment = {
    kind: 'styled',
    text: baseText,
    color: 'textDim',
    copy: status.branch === '' ? undefined : status.branch,
  };
  if (status.pullRequest === null) return [base];
  return [
    base,
    { kind: 'plain', text: ' ' },
    {
      kind: 'pr-link',
      text: formatPullRequestBadge(status.pullRequest),
      pullRequest: status.pullRequest,
    },
  ];
}

function safePullRequestUrl(pullRequest: PullRequestInfo): string | undefined {
  const plain = formatPullRequestBadge(pullRequest);
  return formatPullRequestBadge(pullRequest, { linkPullRequest: true }) === plain
    ? undefined
    : pullRequest.url;
}

function segmentVisibleWidth(segment: FooterSegment): number {
  return visibleWidth(segment.kind === 'ansi' ? segment.ansi : segment.text);
}

function segmentsVisibleWidth(segments: readonly FooterSegment[]): number {
  let width = 0;
  for (const segment of segments) width += segmentVisibleWidth(segment);
  return width;
}

function renderSegmentAnsi(segment: FooterSegment, colors: ColorPalette): string {
  switch (segment.kind) {
    case 'plain':
      return segment.text;
    case 'styled': {
      const styled = chalk.hex(colors[segment.color]);
      return segment.bold === true ? styled.bold(segment.text) : styled(segment.text);
    }
    case 'ansi':
      return segment.ansi;
    case 'pr-link':
      return chalk.hex(colors.primary)(
        formatPullRequestBadge(segment.pullRequest, { linkPullRequest: true }),
      );
  }
}

function segmentsToAnsi(segments: readonly FooterSegment[], colors: ColorPalette): string {
  let output = '';
  for (const segment of segments) output += renderSegmentAnsi(segment, colors);
  return output;
}

const GAP: FooterSegment = { kind: 'plain', text: '  ' };

function lineSegments(parts: readonly LinePart[]): FooterSegment[] {
  return parts.flatMap((part) => part.segments);
}

function sliceSegment(segment: FooterSegment, width: number): FooterSegment | undefined {
  if (width <= 0) return undefined;
  if (segment.kind === 'ansi') {
    const ansi = truncateToWidth(segment.ansi, width, '');
    return visibleWidth(ansi) > 0 ? { kind: 'ansi', ansi } : undefined;
  }
  const text = stripVTControlCharacters(truncateToWidth(segment.text, width, ''));
  return text.length > 0 ? { ...segment, text } : undefined;
}

function cutParts(parts: readonly LinePart[], maxWidth: number): LinePart[] {
  const shown = parts.map(({ key }) => ({ key, segments: [] as FooterSegment[] }));
  const line = parts.flatMap((part, index) => part.segments.map((segment) => ({ segment, part: shown[index]! })));
  let last: { readonly segment: FooterSegment; readonly part: { segments: FooterSegment[] } } | undefined;
  let room = maxWidth - 1;
  for (const { segment, part } of line) {
    const width = segmentVisibleWidth(segment);
    const kept = width <= room ? segment : sliceSegment(segment, room);
    if (kept !== undefined) {
      part.segments.push(kept);
      last = { segment: kept, part };
    }
    if (width > room) break;
    room -= width;
  }
  const ellipsis: FooterSegment = { kind: 'plain', text: '…', copy: copyOf(last?.segment) };
  if (last === undefined || !sharePart(last.segment, ellipsis)) {
    return [...shown, { key: 'ellipsis', segments: [ellipsis] }];
  }
  last.part.segments.push(ellipsis);
  return shown;
}

function segmentKey(segment: FooterSegment): string {
  switch (segment.kind) {
    case 'plain':
      return `p:${segment.copy ?? ''}\u0000${segment.text}`;
    case 'styled':
      return `s:${segment.color}:${segment.bold === true ? '1' : '0'}:${segment.copy ?? ''}\u0000${segment.text}`;
    case 'ansi':
      return `a:${segment.ansi}`;
    case 'pr-link':
      return `l:${segment.text}:${segment.pullRequest.url}`;
  }
}

function segmentsKey(segments: readonly FooterSegment[]): string {
  return segments.map(segmentKey).join('\u0001');
}

function partsKey(parts: readonly LinePart[]): string {
  return parts.map((part) => `${part.key}\u0002${segmentsKey(part.segments)}`).join('\u0003');
}

function copyOf(segment: FooterSegment | undefined): string | undefined {
  return segment?.kind === 'plain' || segment?.kind === 'styled' ? segment.copy : undefined;
}

function sharePart(before: FooterSegment, segment: FooterSegment): boolean {
  return before.kind !== 'pr-link' && segment.kind !== 'pr-link' && copyOf(before) === copyOf(segment);
}

function partsOf(segments: readonly FooterSegment[]): FooterSegment[][] {
  const parts: FooterSegment[][] = [];
  let part: FooterSegment[] = [];
  for (const segment of segments) {
    const last = part.at(-1);
    if (last === undefined || !sharePart(last, segment)) {
      part = [];
      parts.push(part);
    }
    part.push(segment);
  }
  return parts;
}

class SegmentSpan extends Span {
  private ansi: string | undefined;

  show(segment: FooterSegment | undefined): void {
    this.hidden = segment === undefined;
    if (segment === undefined) return;
    if (segment.kind !== 'ansi') this.textContent = segment.text;
    else if (segment.ansi !== this.ansi) this.replaceChildren(...spansFromAnsi(segment.ansi));
    this.ansi = segment.kind === 'ansi' ? segment.ansi : undefined;
    this.style.color =
      segment.kind === 'styled'
        ? themeColor(segment.color)
        : segment.kind === 'pr-link'
          ? themeColor('primary')
          : undefined;
    this.style.bold = segment.kind === 'styled' && segment.bold === true ? true : undefined;
    this.href = segment.kind === 'pr-link' ? safePullRequestUrl(segment.pullRequest) : undefined;
  }
}

class FooterPart extends TextBlock {
  copyText: string | undefined;
  private link = false;
  private look: PointerLook | undefined;
  private readonly spans: SegmentSpan[] = [];

  constructor() {
    super('');
    Object.assign(this.style, { textWrap: 'nowrap', flexShrink: 0 });
    bindPointerLook(this, (look) => {
      this.look = look;
      this.paint();
    });
  }

  show(segments: readonly FooterSegment[], color?: ThemeColor): void {
    const [first] = segments;
    this.copyText = copyOf(first);
    this.link = first?.kind === 'pr-link';
    this.hidden = segments.length === 0;
    this.style.color = color;
    this.style.cursor = this.copyText === undefined ? undefined : 'pointer';
    while (this.spans.length < segments.length) {
      const span = new SegmentSpan();
      this.spans.push(span);
      this.append(span);
    }
    for (const [index, span] of this.spans.entries()) span.show(segments[index]);
    this.paint();
  }

  private paint(): void {
    const [first] = this.spans;
    const link = this.link ? first : undefined;
    const look = this.copyText !== undefined || link?.href !== undefined ? this.look : undefined;
    this.style.backgroundColor = look === undefined ? undefined : POINTER_BACKGROUNDS[look];
    if (first !== undefined) first.style.underline = link === undefined || look === undefined ? undefined : true;
  }
}

export function formatFooterGitBadge(status: GitStatus, colors: ColorPalette): string {
  return segmentsToAnsi(gitBadgeSegments(status), colors);
}

export interface FooterGitBinding {
  readonly key: string;
  readonly source: GitStatusSource;
}

export class FooterComponent implements Component, DomComponent {
  private state: AppState;
  private readonly onRefresh: () => void;
  private runningFullscreen: boolean;
  private readonly copy: (text: string) => void;
  private gitBinding: ((state: AppState) => FooterGitBinding | null) | null = null;
  private gitCache: GitStatusCache | null = null;
  private gitCacheKey: string | null = null;
  private transientHint: string | null = null;
  private transientHintSpinning = false;
  private readonly handleRefresh = (): void => {
    this.syncDomIfMounted();
    this.onRefresh();
  };
  private readonly transientSpinner = new SpinnerTicker(this.handleRefresh);
  private warningHint: string | null = null;
  private surveyDismissHint: string | null = null;
  private expandHintProvider: (() => ToolOutputExpandHint | null) | null = null;
  private goalSnapshotKey: string | null = null;
  private goalObservedAtMs = Date.now();
  private goalTimer: ReturnType<typeof setInterval> | null = null;
  private readonly environmentSpinner = new SpinnerTicker(this.handleRefresh);
  private statusLineRunner: StatusLineCommandRunner | null = null;
  private backgroundBashTaskCount = 0;
  private backgroundAgentCount = 0;
  private dom: FooterDom | undefined;

  constructor(
    state: AppState,
    onRefresh: () => void = () => {},
    runningFullscreen = false,
    copy: (text: string) => void = () => {},
  ) {
    this.state = state;
    this.onRefresh = onRefresh;
    this.runningFullscreen = runningFullscreen;
    this.copy = copy;
    this.syncGoalClock(state.goal);
    this.syncGoalTimer(state.goal);
    this.syncEnvironmentSpinner(state.environment);
    this.syncStatusLineRunner(state);
  }

  setState(state: AppState): void {
    this.syncGitCache(state);
    if (state.environment?.status === 'ready' && this.state.environment?.status !== 'ready') {
      this.gitCache?.refresh();
    }
    this.syncGoalClock(state.goal);
    this.syncGoalTimer(state.goal);
    this.syncEnvironmentSpinner(state.environment);
    this.syncStatusLineRunner(state);
    this.state = state;
    this.syncDomIfMounted();
  }

  setRunningFullscreen(runningFullscreen: boolean): void {
    if (this.runningFullscreen === runningFullscreen) return;
    this.runningFullscreen = runningFullscreen;
    this.invalidate();
  }

  setGitBinding(resolve: (state: AppState) => FooterGitBinding | null): void {
    this.gitBinding = resolve;
    this.syncGitCache(this.state);
    this.syncDomIfMounted();
  }

  private syncGitCache(state: AppState): void {
    const binding = this.gitBinding?.(state) ?? null;
    const key = binding?.key ?? null;
    if (key === this.gitCacheKey) return;
    this.gitCache?.dispose();
    this.gitCacheKey = key;
    this.gitCache =
      binding === null ? null : createGitStatusCache(binding.source, { onChange: this.handleRefresh });
  }

  private syncStatusLineRunner(state: AppState): void {
    const command = state.statusLine?.command ?? null;
    if (command === null) {
      this.statusLineRunner?.dispose();
      this.statusLineRunner = null;
      return;
    }
    if (this.statusLineRunner?.command !== command) {
      this.statusLineRunner?.dispose();
      this.statusLineRunner = new StatusLineCommandRunner(command, this.handleRefresh);
    }
  }

  setTransientHint(hint: string | null, options?: { readonly spinning?: boolean }): void {
    this.transientHint = hint;
    const spinning = hint !== null && hint.length > 0 && options?.spinning === true;
    this.transientHintSpinning = spinning;
    if (spinning) {
      this.transientSpinner.start();
    } else {
      this.transientSpinner.stop();
    }
    this.syncDomIfMounted();
  }

  getTransientHint(): string | null {
    return this.transientHint;
  }

  setWarningHint(hint: string | null): void {
    this.warningHint = hint;
    this.syncDomIfMounted();
  }

  setSurveyDismissHint(hint: string | null): void {
    this.surveyDismissHint = hint;
    this.syncDomIfMounted();
  }

  setExpandHintProvider(provider: () => ToolOutputExpandHint | null): void {
    this.expandHintProvider = provider;
    this.syncDomIfMounted();
  }

  setBackgroundCounts(counts: { bashTasks: number; agentTasks: number }): void {
    this.backgroundBashTaskCount = Math.max(0, counts.bashTasks);
    this.backgroundAgentCount = Math.max(0, counts.agentTasks);
    this.syncDomIfMounted();
  }

  refreshGitStatus(): void {
    this.gitCache?.refresh();
  }

  invalidate(): void {
    this.syncDomIfMounted();
  }

  consumeLayoutChange(): boolean {
    const { dom } = this;
    if (dom?.root.isConnected !== true) return false;
    const width = dom.root.getBoundingClientRect().width;
    if (width <= 0) return false;
    const expandHint = this.expandHintProvider?.() ?? null;
    const tipIndex = currentTipIndex();
    const dance = getRainbowDanceView();
    const dancePhase = dance?.colored === true ? dance.phase : -1;
    const customLine = this.refreshCustomStatusLine();
    if (
      width === dom.lastWidth &&
      expandHint === dom.lastExpandHint &&
      tipIndex === dom.lastTipIndex &&
      dancePhase === dom.lastDancePhase &&
      customLine === dom.lastCustomLine
    ) {
      return false;
    }
    return this.syncDom(width, customLine);
  }

  [DOM_ELEMENT](): Box {
    if (this.dom !== undefined) return this.dom.root;
    const root = new Box();
    root.style.userSelect = 'none';

    const line1Spacer = new Box();
    Object.assign(line1Spacer.style, { flexGrow: 1, flexBasis: 0, minWidth: 0 });
    line1Spacer.hidden = true;
    const line1Right = new FooterPart();
    line1Right.hidden = true;
    const line1 = new Box();
    Object.assign(line1.style, { flexDirection: 'row', height: 1, flexShrink: 0 });
    line1.append(line1Spacer, line1Right);

    const line2Left = new TextBlock('');
    Object.assign(line2Left.style, {
      textWrap: 'nowrap',
      textOverflow: 'ellipsis',
      flexShrink: 1,
      minWidth: 0,
    });
    line2Left.hidden = true;
    const line2Spacer = new Box();
    Object.assign(line2Spacer.style, { flexGrow: 1, flexBasis: 0, minWidth: 0 });
    const line2Right = new TextBlock('');
    Object.assign(line2Right.style, {
      color: themeColor('text'),
      textWrap: 'nowrap',
      textOverflow: 'ellipsis',
      flexShrink: 1,
      minWidth: 0,
    });
    const line2 = new Box();
    Object.assign(line2.style, { flexDirection: 'row', height: 1, flexShrink: 0 });
    line2.append(line2Left, line2Spacer, line2Right);

    root.append(line1, line2);
    const dom: FooterDom = {
      root,
      line1,
      line1Parts: new Map(),
      line1Spacer,
      line1Right,
      line2,
      line2Left,
      line2Spacer,
      line2Right,
      lastWidth: 0,
      lastExpandHint: null,
      lastTipIndex: -1,
      lastDancePhase: -1,
      lastCustomLine: null,
      line1Key: '',
      line2Key: '',
    };
    this.dom = dom;
    this.syncDom(WIDTH_BEFORE_LAYOUT);
    return root;
  }

  render(width: number): string[] {
    const colors = currentTheme.palette;
    const state = this.state;
    const customLine = this.refreshCustomStatusLine();
    const plan = this.buildLine1Plan(width, customLine);

    let line1: string;
    if (plan.kind === 'custom') {
      line1 = chalk.hex(colors.text)(plan.text);
    } else if (plan.right.length > 0) {
      const leftLine = segmentsToAnsi(lineSegments(plan.left), colors);
      const rightText = segmentsToAnsi(plan.right, colors);
      const pad = width - plan.leftWidth - plan.rightWidth;
      line1 = leftLine + ' '.repeat(Math.max(0, pad)) + rightText;
    } else if (!plan.truncatedLeft) {
      line1 = segmentsToAnsi(lineSegments(plan.left), colors);
    } else {
      line1 = truncateToWidth(segmentsToAnsi(lineSegments(plan.left), colors), width, '…');
    }

    const contextText = formatContextStatus(
      state.contextUsage,
      state.contextTokens,
      state.maxContextTokens,
    );
    const contextWidth = visibleWidth(contextText);
    let line2: string;
    const hint = this.activeLine2Hint();
    if (hint) {
      const maxHintWidth = Math.max(0, width - contextWidth - 1);
      const shownHint =
        visibleWidth(hint) <= maxHintWidth ? hint : truncateToWidth(hint, maxHintWidth, '…');
      const hintWidth = visibleWidth(shownHint);
      const pad = Math.max(0, width - hintWidth - contextWidth);
      line2 =
        chalk.hex(colors.warning).bold(shownHint) +
        ' '.repeat(pad) +
        chalk.hex(colors.text)(contextText);
    } else {
      const shortcut = customLine !== null ? this.expandShortcut() : null;
      const left =
        shortcut !== null && visibleWidth(shortcut) + 1 + contextWidth <= width
          ? chalk.hex(colors.textDim)(shortcut)
          : '';
      const leftPad = Math.max(0, width - visibleWidth(left) - contextWidth);
      line2 = left + ' '.repeat(leftPad) + chalk.hex(colors.text)(contextText);
    }

    return [truncateToWidth(line1, width), truncateToWidth(line2, width)];
  }

  private syncDomIfMounted(): void {
    if (this.dom !== undefined && this.dom.lastWidth > 0) {
      this.syncDom(this.dom.lastWidth);
    }
  }

  private syncDom(width: number, preloadedCustomLine?: string | null): boolean {
    const { dom } = this;
    if (dom === undefined) return false;
    const safeWidth = Math.max(1, width);
    const customLine =
      preloadedCustomLine === undefined ? this.refreshCustomStatusLine() : preloadedCustomLine;
    const dance = getRainbowDanceView();
    dom.lastWidth = safeWidth;
    dom.lastExpandHint = this.expandHintProvider?.() ?? null;
    dom.lastTipIndex = currentTipIndex();
    dom.lastDancePhase = dance?.colored === true ? dance.phase : -1;
    dom.lastCustomLine = customLine;
    let changed = false;

    const plan = this.buildLine1Plan(safeWidth, customLine);
    const line1Key =
      plan.kind === 'custom'
        ? `custom\u0000${String(safeWidth)}\u0000${plan.text}`
        : `slots\u0000${plan.truncatedLeft ? String(safeWidth) : '0'}\u0000${partsKey(plan.left)}\u0000${segmentsKey(plan.right)}`;
    if (line1Key !== dom.line1Key) {
      dom.line1Key = line1Key;
      this.applyLine1Dom(dom, plan, safeWidth);
      changed = true;
    }

    const state = this.state;
    const contextText = formatContextStatus(
      state.contextUsage,
      state.contextTokens,
      state.maxContextTokens,
    );
    const contextWidth = visibleWidth(contextText);
    const hint = this.activeLine2Hint();
    let leftText = '';
    let leftTone: 'warning' | 'textDim' | null = null;
    let leftMaxWidth: number | undefined;
    if (hint) {
      const maxHintWidth = Math.max(0, safeWidth - contextWidth - 1);
      if (maxHintWidth > 0) {
        leftText = hint;
        leftTone = 'warning';
        leftMaxWidth = maxHintWidth;
      }
    } else {
      const shortcut = customLine !== null ? this.expandShortcut() : null;
      if (shortcut !== null && visibleWidth(shortcut) + 1 + contextWidth <= safeWidth) {
        leftText = shortcut;
        leftTone = 'textDim';
      }
    }
    const line2Key = `${String(safeWidth)}\u0000${leftTone ?? ''}\u0000${leftMaxWidth === undefined ? '' : String(leftMaxWidth)}\u0000${leftText}\u0000${contextText}`;
    if (line2Key !== dom.line2Key) {
      dom.line2Key = line2Key;
      dom.line2Left.hidden = leftTone === null;
      if (leftTone !== null) {
        dom.line2Left.style.color = themeColor(leftTone);
        dom.line2Left.style.bold = leftTone === 'warning';
        dom.line2Left.style.maxWidth = leftMaxWidth;
        if (dom.line2Left.textContent !== leftText) dom.line2Left.textContent = leftText;
      }
      dom.line2Right.style.maxWidth = safeWidth;
      if (dom.line2Right.textContent !== contextText) dom.line2Right.textContent = contextText;
      changed = true;
    }
    return changed;
  }

  private applyLine1Dom(dom: FooterDom, plan: Line1Plan, width: number): void {
    if (plan.kind === 'custom') {
      const fitted = truncateToWidth(plan.text, width);
      const custom: LinePart = { key: 'custom', segments: [{ kind: 'ansi', ansi: fitted }] };
      this.showLine1Parts(dom, [custom], themeColor('text'));
      dom.line1Spacer.hidden = true;
      dom.line1Right.show([]);
      return;
    }

    this.showLine1Parts(dom, plan.truncatedLeft ? cutParts(plan.left, width) : plan.left);
    dom.line1Spacer.hidden = plan.right.length === 0;
    dom.line1Right.show(plan.right);
  }

  private showLine1Parts(dom: FooterDom, parts: readonly LinePart[], color?: ThemeColor): void {
    const gone = new Set(dom.line1Parts.keys());
    for (const [index, { key, segments }] of parts.entries()) {
      gone.delete(key);
      let part = dom.line1Parts.get(key);
      if (part === undefined) {
        const created = new FooterPart();
        created.addEventListener('click', () => {
          if (created.copyText !== undefined) this.copy(created.copyText);
        });
        dom.line1Parts.set(key, created);
        part = created;
      }
      const at = dom.line1.children[index]!;
      if (at !== part) dom.line1.insertBefore(part, at);
      part.show(segments, color);
    }
    for (const key of gone) {
      dom.line1Parts.get(key)!.remove();
      dom.line1Parts.delete(key);
    }
  }

  private refreshCustomStatusLine(): string | null {
    if (this.statusLineRunner === null) return null;
    this.statusLineRunner.maybeRefresh(this.statusLinePayload());
    return this.statusLineRunner.current();
  }

  private activeLine2Hint(): string | null {
    if (this.transientHint !== null && this.transientHint.length > 0) {
      return this.transientHintSpinning
        ? `${this.transientSpinner.current} ${this.transientHint}`
        : this.transientHint;
    }
    return this.warningHint ?? this.surveyDismissHint;
  }

  private buildLine1Plan(width: number, customLine: string | null): Line1Plan {
    if (customLine !== null) return { kind: 'custom', text: customLine };
    const state = this.state;
    const slots = this.buildSlotSegments();
    const configured = state.statusLine?.items ?? null;
    const order: readonly string[] = configured ?? DEFAULT_STATUS_LINE_ITEMS;
    const composeLeft = (withTips: boolean): LinePart[] => {
      const left: LinePart[] = [];
      let pieces = 0;
      for (const [at, slot] of order.entries()) {
        if (!withTips && slot === 'tips') continue;
        for (const [index, piece] of (slots[slot] ?? []).entries()) {
          const key = `${slot}:${String(at)}:${String(index)}`;
          if (pieces++ > 0) left.push({ key: `${key}:gap`, segments: [GAP] });
          for (const [run, segments] of partsOf(piece).entries()) {
            left.push({ key: `${key}:${String(run)}`, segments });
          }
        }
      }
      return left;
    };
    let left = composeLeft(true);
    let leftWidth = segmentsVisibleWidth(lineSegments(left));

    const tipsInline = order.includes('tips');
    const shortcut = this.expandShortcut();
    if (tipsInline && shortcut !== null && leftWidth + 2 + visibleWidth(shortcut) > width) {
      left = composeLeft(false);
      leftWidth = segmentsVisibleWidth(lineSegments(left));
    }
    const showTips = !tipsInline && (configured === null || configured.includes('tips'));
    const tipCandidates: string[] = [];
    if (showTips) {
      const { primary, pair } = tipsForIndex(
        currentTipIndex(),
        showsGroupingTip(state, this.runningFullscreen),
      );
      if (pair) tipCandidates.push(pair);
      if (primary) tipCandidates.push(primary);
    }
    const remaining = Math.max(0, width - leftWidth - 2);
    const right = this.buildRightSegments(tipCandidates, remaining);
    const rightWidth = segmentsVisibleWidth(right);
    return {
      kind: 'slots',
      left,
      right,
      leftWidth,
      rightWidth,
      truncatedLeft: right.length === 0 && leftWidth > width,
    };
  }

  private expandShortcut(): string | null {
    const hint = this.expandHintProvider?.() ?? null;
    return hint === null ? null : t(EXPAND_SHORTCUTS[hint]);
  }

  private buildRightSegments(tips: readonly string[], remaining: number): FooterSegment[] {
    const shortcut = this.expandShortcut();
    if (shortcut === null) {
      const tip = tips.find((candidate) => visibleWidth(candidate) <= remaining);
      return tip === undefined ? [] : [{ kind: 'styled', text: tip, color: 'textMuted' }];
    }
    for (const tip of tips) {
      if (visibleWidth(`${shortcut}${TIP_SEPARATOR}${tip}`) <= remaining) {
        return [
          { kind: 'styled', text: shortcut, color: 'textDim' },
          { kind: 'styled', text: `${TIP_SEPARATOR}${tip}`, color: 'textMuted' },
        ];
      }
    }
    return visibleWidth(shortcut) <= remaining
      ? [{ kind: 'styled', text: shortcut, color: 'textDim' }]
      : [];
  }

  private buildSlotSegments(): Record<string, FooterSegment[][]> {
    const state = this.state;
    const slots: Record<string, FooterSegment[][]> = {
      mode: [],
      goal: [],
      model: [],
      tasks: [],
      environment: [],
      cwd: [],
      git: [],
      tips: [],
    };

    {
      const { primary, pair } = tipsForIndex(
        currentTipIndex(),
        showsGroupingTip(state, this.runningFullscreen),
      );
      const tip = pair ?? primary;
      if (tip) slots['tips'] = [[{ kind: 'styled', text: tip, color: 'textMuted' }]];
    }

    const modes: FooterSegment[] = [];
    const pushMode = (text: string, color: ColorToken): void => {
      if (modes.length > 0) modes.push({ kind: 'plain', text: ' ' });
      modes.push({ kind: 'styled', text, color, bold: true });
    };
    if (state.permissionMode === 'auto') pushMode(t(PERMISSION_MODE_DISPLAY_NAMES.auto), 'warning');
    if (state.permissionMode === 'yolo') pushMode(t(PERMISSION_MODE_DISPLAY_NAMES.yolo), 'warning');
    if (state.planMode) pushMode(t({ en: 'plan', zh: '计划模式' }), 'primary');
    if (state.swarmMode) pushMode(t({ en: 'swarm', zh: 'Swarm 模式' }), 'accent');
    if (state.towerMode) pushMode(t({ en: 'tower', zh: 'Tower 模式' }), 'accent');
    if (modes.length > 0) slots['mode'] = [modes];

    const goalBadge = goalBadgeSegments(state.goal, this.goalWallClockMs(state.goal));
    if (goalBadge !== null) slots['goal'] = [goalBadge];

    const model = modelDisplayName(state);
    if (model) {
      const effort = state.thinkingEffort;
      const rawCurrentModel = state.availableModels[state.model];
      const currentModel =
        rawCurrentModel === undefined ? undefined : effectiveModelAlias(rawCurrentModel);
      const hasEfforts = (currentModel?.supportEfforts?.length ?? 0) > 0;
      const thinkingLabel =
        effort !== 'off'
          ? hasEfforts && effort !== 'on'
            ? t({ en: ` thinking: ${effort}`, zh: ` 思考：${effort}` })
            : t({ en: ' thinking', zh: ' 思考' })
          : '';
      const modelLabel = `${model}${thinkingLabel}`;
      slots['model'] = [
        isRainbowDancing()
          ? [{ kind: 'ansi', ansi: renderDanceFooterModel(modelLabel) }]
          : [{ kind: 'styled', text: modelLabel, color: 'text' }],
      ];
    }

    const taskBadges: FooterSegment[][] = [];
    if (this.backgroundBashTaskCount > 0) {
      const noun = this.backgroundBashTaskCount === 1 ? 'task' : 'tasks';
      const text = t({
        en: `[${String(this.backgroundBashTaskCount)} ${noun} running]`,
        zh: `[${String(this.backgroundBashTaskCount)} 个任务运行中]`,
      });
      taskBadges.push([{ kind: 'styled', text, color: 'primary' }]);
    }
    if (this.backgroundAgentCount > 0) {
      const noun = this.backgroundAgentCount === 1 ? 'agent' : 'agents';
      const text = t({
        en: `[${String(this.backgroundAgentCount)} ${noun} running]`,
        zh: `[${String(this.backgroundAgentCount)} 个智能体运行中]`,
      });
      taskBadges.push([{ kind: 'styled', text, color: 'primary' }]);
    }
    slots['tasks'] = taskBadges;

    const environment = state.environment;
    const remote = isRemoteEnvironment(environment);
    if (remote) {
      const tone: ColorToken =
        environment.status === 'disconnected'
          ? 'error'
          : environment.status === 'ready' || environment.status === 'pending'
            ? 'textDim'
            : 'warning';
      const label = environment.environmentId;
      const reason =
        environment.status === 'disconnected' && environment.connectError !== undefined
          ? environment.connectError.split('\n', 1)[0]
          : undefined;
      const spinner =
        environment.status === 'connecting' ? `${this.environmentSpinner.current} ` : '';
      const text =
        reason === undefined
          ? `${spinner}${label}`
          : `${spinner}${label} (${truncateToWidth(reason, MAX_ENVIRONMENT_REASON_WIDTH, '…')})`;
      slots['environment'] = [[{ kind: 'styled', text, color: tone }]];
    }

    const worktree = sessionWorktree(state);
    const workDir = sessionWorkDir(state);
    const cwd = shortenCwd(
      workDir,
      remote && environment.cwd !== undefined ? undefined : process.env['HOME'],
    );
    if (worktree !== undefined) slots['cwd'] = [worktreeCwdSegments(worktree, state.workDir)];
    else if (cwd) slots['cwd'] = [[{ kind: 'styled', text: cwd, color: 'textDim', copy: workDir }]];

    const git = this.gitCache?.getStatus() ?? null;
    if (git !== null && (git.branch !== '' || worktree !== undefined)) {
      slots['git'] = [gitBadgeSegments(git)];
    }

    return slots;
  }

  private statusLinePayload(): StatusLinePayload {
    const state = this.state;
    const gitBranch = this.gitCache?.getStatus()?.branch;
    return {
      model: modelDisplayName(state),
      cwd: sessionWorkDir(state),
      gitBranch: gitBranch === undefined || gitBranch === '' ? null : gitBranch,
      permissionMode: state.permissionMode,
      planMode: state.planMode,
      contextUsage: state.contextUsage,
      contextTokens: state.contextTokens,
      maxContextTokens: state.maxContextTokens,
      sessionId: state.sessionId,
      version: state.version,
    };
  }

  private syncGoalClock(goal: AppState['goal']): void {
    const key = goalSnapshotKey(goal);
    if (key === this.goalSnapshotKey) return;
    this.goalSnapshotKey = key;
    this.goalObservedAtMs = Date.now();
  }

  private syncGoalTimer(goal: AppState['goal']): void {
    if (goal?.status === 'active') {
      if (this.goalTimer !== null) return;
      this.goalTimer = setInterval(this.handleRefresh, GOAL_TIMER_INTERVAL_MS);
      this.goalTimer.unref?.();
      return;
    }

    if (this.goalTimer !== null) {
      clearInterval(this.goalTimer);
      this.goalTimer = null;
    }
  }

  private syncEnvironmentSpinner(environment: AppState['environment']): void {
    const connecting =
      environment !== undefined &&
      environment.environmentId !== 'local' &&
      environment.status === 'connecting';
    if (connecting) {
      this.environmentSpinner.start();
    } else {
      this.environmentSpinner.stop();
    }
  }

  dispose(): void {
    this.gitCache?.dispose();
    if (this.goalTimer !== null) {
      clearInterval(this.goalTimer);
      this.goalTimer = null;
    }
    this.environmentSpinner.dispose();
    this.transientSpinner.dispose();
  }

  private goalWallClockMs(goal: AppState['goal']): number | undefined {
    if (goal === null || goal === undefined) return undefined;
    if (goal.status !== 'active') return goal.wallClockMs;
    return goal.wallClockMs + Math.max(0, Date.now() - this.goalObservedAtMs);
  }
}

function goalSnapshotKey(goal: AppState['goal']): string | null {
  if (goal === null || goal === undefined) return null;
  return [
    goal.goalId,
    goal.status,
    goal.terminalReason ?? '',
    String(goal.turnsUsed),
    String(goal.tokensUsed),
    String(goal.wallClockMs),
    String(goal.budget.tokenBudget),
    String(goal.budget.turnBudget),
    String(goal.budget.wallClockBudgetMs),
  ].join('\u0000');
}
