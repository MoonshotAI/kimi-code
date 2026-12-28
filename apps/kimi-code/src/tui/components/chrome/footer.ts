import { relative, sep } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import type { Component } from '@moonshot-ai/pi-tui';
import { truncateToWidth, visibleWidth } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  eventMap,
  Span,
  spansFromAnsi,
  TextBlock,
  themeColor,
  TuiCustomEvent,
  type DomComponent,
  type ElementEventMap,
} from '@moonshot-ai/pi-tui/dom';
import { effectiveModelAlias } from '@moonshot-ai/kimi-code-sdk/lite';

import { CONTROL_ACTIVE_BG, CONTROL_HOVER_BG } from '#/tui/components/ui/styles';
import { WIDTH_BEFORE_LAYOUT } from '#/tui/constant/rendering';
import { ALL_TIPS, TRANSCRIPT_GROUPING_TIP, type ToolbarTip } from '#/tui/constant/tips';
import { transcriptGroupingActive } from '#/tui/config';
import {
  getRainbowDanceView,
  isRainbowDancing,
  renderDanceFooterModel,
} from '#/tui/easter-eggs/dance';
import { t, type LocalizedText } from '#/tui/i18n';
import { currentTheme, fgHex, type ColorToken } from '#/tui/theme';
import type { ColorPalette } from '#/tui/theme/colors';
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

interface FooterHint {
  readonly text: string;
  readonly tone: 'warning' | 'textDim';
  readonly maxWidth: number | undefined;
}

interface FooterContent {
  readonly width: number;
  readonly line1: Line1Plan;
  readonly hint: FooterHint | null;
  readonly context: string;
}

interface FooterInputs {
  readonly width: number;
  readonly expandHint: ToolOutputExpandHint | null;
  readonly tipIndex: number;
  readonly dancePhase: number;
  readonly customLine: string | null;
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
      const styled = fgHex(colors[segment.color]);
      return segment.bold === true ? styled.bold(segment.text) : styled(segment.text);
    }
    case 'ansi':
      return segment.ansi;
    case 'pr-link':
      return fgHex(colors.primary)(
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
  #segment: FooterSegment | undefined;
  #shownAnsi: string | undefined;

  get segment(): FooterSegment | undefined {
    return this.#segment;
  }

  set segment(value: FooterSegment | undefined) {
    this.#segment = value;
    this.hidden = value === undefined;
    if (value === undefined) return;
    const ansi = value.kind === 'ansi' ? value.ansi : undefined;
    if (value.kind !== 'ansi') this.textContent = value.text;
    else if (ansi !== this.#shownAnsi) this.replaceChildren(...spansFromAnsi(value.ansi));
    this.#shownAnsi = ansi;
    this.style.color =
      value.kind === 'styled'
        ? themeColor(value.color)
        : value.kind === 'pr-link'
          ? themeColor('primary')
          : undefined;
    this.style.bold = value.kind === 'styled' && value.bold === true ? true : undefined;
    this.href = value.kind === 'pr-link' ? safePullRequestUrl(value.pullRequest) : undefined;
    const linkLook = this.href === undefined ? undefined : { underline: true };
    this.style['&:hover'] = linkLook;
    this.style['&:active'] = linkLook;
  }
}

class FooterPart extends TextBlock {
  readonly #spans: SegmentSpan[] = [];
  #segments: readonly FooterSegment[] = [];

  constructor() {
    super();
    this.style.textWrap = 'nowrap';
    this.style.flexShrink = 0;
    this.hidden = true;
  }

  get copyText(): string | undefined {
    return copyOf(this.#segments[0]);
  }

  get segments(): readonly FooterSegment[] {
    return this.#segments;
  }

  set segments(value: readonly FooterSegment[]) {
    this.#segments = value;
    this.hidden = value.length === 0;
    while (this.#spans.length < value.length) {
      const span = new SegmentSpan();
      this.#spans.push(span);
      this.append(span);
    }
    for (const [index, span] of this.#spans.entries()) span.segment = value[index];
    const copies = this.copyText !== undefined;
    const clickable = copies || (value.length > 0 && this.#spans[0]?.href !== undefined);
    this.style.cursor = copies ? 'pointer' : undefined;
    this.style['&:hover'] = clickable ? { backgroundColor: CONTROL_HOVER_BG } : undefined;
    this.style['&:active'] = clickable ? { backgroundColor: CONTROL_ACTIVE_BG } : undefined;
  }
}

class FooterClock {
  readonly environmentSpinner: SpinnerTicker;
  readonly hintSpinner: SpinnerTicker;
  private goalTimer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private disposed = false;
  private goalActive = false;
  private environmentConnecting = false;
  private hintSpinning = false;

  constructor(private readonly onTick: () => void) {
    this.environmentSpinner = new SpinnerTicker(onTick);
    this.hintSpinner = new SpinnerTicker(onTick);
  }

  setGoalActive(active: boolean): void {
    this.goalActive = active;
    this.sync();
  }

  setEnvironmentConnecting(connecting: boolean): void {
    this.environmentConnecting = connecting;
    this.sync();
  }

  setHintSpinning(spinning: boolean): void {
    this.hintSpinning = spinning;
    this.sync();
  }

  start(): void {
    this.running = !this.disposed;
    this.sync();
  }

  stop(): void {
    this.running = false;
    this.sync();
  }

  dispose(): void {
    this.disposed = true;
    this.stop();
  }

  private sync(): void {
    if (this.running && this.environmentConnecting) this.environmentSpinner.start();
    else this.environmentSpinner.stop();
    if (this.running && this.hintSpinning) this.hintSpinner.start();
    else this.hintSpinner.stop();
    if (this.running && this.goalActive) {
      if (this.goalTimer !== null) return;
      this.goalTimer = setInterval(this.onTick, GOAL_TIMER_INTERVAL_MS);
      this.goalTimer.unref?.();
    } else if (this.goalTimer !== null) {
      clearInterval(this.goalTimer);
      this.goalTimer = null;
    }
  }
}

interface FooterViewOptions {
  content?: FooterContent | null;
  clock?: FooterClock | null;
}

interface FooterViewEventMap extends ElementEventMap {
  copytext: TuiCustomEvent<{ readonly text: string }>;
}

class FooterView extends Box {
  declare readonly [eventMap]: FooterViewEventMap;

  readonly #line1 = new Box();
  readonly #line1Parts = new Map<string, FooterPart>();
  readonly #line1Spacer = new Box();
  readonly #line1Right = new FooterPart();
  readonly #hint = new TextBlock();
  readonly #context = new TextBlock();
  #line1Key = '';
  #content: FooterContent | null = null;
  #clock: FooterClock | null = null;

  constructor(options: FooterViewOptions = {}) {
    super();

    this.style.userSelect = 'none';
    this.#line1Spacer.style.flexGrow = 1;
    this.#line1Spacer.style.flexBasis = 0;
    this.#line1Spacer.style.minWidth = 0;
    this.#line1Spacer.hidden = true;
    this.#line1.style.flexDirection = 'row';
    this.#line1.style.height = 1;
    this.#line1.style.flexShrink = 0;
    this.#line1.append(this.#line1Spacer, this.#line1Right);

    this.#hint.style.textWrap = 'nowrap';
    this.#hint.style.textOverflow = 'ellipsis';
    this.#hint.style.flexShrink = 1;
    this.#hint.style.minWidth = 0;
    this.#hint.hidden = true;
    this.#context.style.color = themeColor('text');
    this.#context.style.textWrap = 'nowrap';
    this.#context.style.textOverflow = 'ellipsis';
    this.#context.style.flexShrink = 1;
    this.#context.style.minWidth = 0;
    const line2Spacer = new Box();
    line2Spacer.style.flexGrow = 1;
    line2Spacer.style.flexBasis = 0;
    line2Spacer.style.minWidth = 0;
    const line2 = new Box();
    line2.style.flexDirection = 'row';
    line2.style.height = 1;
    line2.style.flexShrink = 0;
    line2.append(this.#hint, line2Spacer, this.#context);
    this.append(this.#line1, line2);

    this.clock = options.clock ?? null;
    this.content = options.content ?? null;
  }

  get content(): FooterContent | null {
    return this.#content;
  }

  set content(value: FooterContent | null) {
    this.#content = value;
    if (value === null) return;
    const line1Key = line1KeyOf(value.line1, value.width);
    if (line1Key !== this.#line1Key) {
      this.#line1Key = line1Key;
      this.#showLine1(value.line1, value.width);
    }
    const { hint } = value;
    this.#hint.hidden = hint === null;
    if (hint !== null) {
      this.#hint.style.color = themeColor(hint.tone);
      this.#hint.style.bold = hint.tone === 'warning';
      this.#hint.style.maxWidth = hint.maxWidth;
      if (this.#hint.textContent !== hint.text) this.#hint.textContent = hint.text;
    }
    this.#context.style.maxWidth = value.width;
    if (this.#context.textContent !== value.context) this.#context.textContent = value.context;
  }

  get clock(): FooterClock | null {
    return this.#clock;
  }

  set clock(value: FooterClock | null) {
    if (value === this.#clock) return;
    this.#clock?.stop();
    this.#clock = value;
    if (this.isConnected) value?.start();
    else value?.stop();
  }

  override connectedCallback(): void {
    this.#clock?.start();
  }

  override disconnectedCallback(): void {
    this.#clock?.stop();
  }

  #showLine1(plan: Line1Plan, width: number): void {
    if (plan.kind === 'custom') {
      const ansi = truncateToWidth(plan.text, width);
      this.#showLine1Parts([{ key: 'custom', segments: [{ kind: 'ansi', ansi }] }]);
      this.#line1Spacer.hidden = true;
      this.#line1Right.segments = [];
      return;
    }
    this.#showLine1Parts(plan.truncatedLeft ? cutParts(plan.left, width) : plan.left);
    this.#line1Spacer.hidden = plan.right.length === 0;
    this.#line1Right.segments = plan.right;
  }

  #showLine1Parts(parts: readonly LinePart[]): void {
    const gone = new Set(this.#line1Parts.keys());
    for (const [index, { key, segments }] of parts.entries()) {
      gone.delete(key);
      const part = this.#line1Parts.get(key) ?? this.#createLine1Part(key);
      const at = this.#line1.children[index]!;
      if (at !== part) this.#line1.insertBefore(part, at);
      part.segments = segments;
    }
    for (const key of gone) {
      this.#line1Parts.get(key)!.remove();
      this.#line1Parts.delete(key);
    }
  }

  #createLine1Part(key: string): FooterPart {
    const part = new FooterPart();
    if (key === 'custom') part.style.color = themeColor('text');
    part.addEventListener('click', () => {
      const text = part.copyText;
      if (text !== undefined) {
        this.dispatchEvent(new TuiCustomEvent('copytext', { detail: { text } }));
      }
    });
    this.#line1Parts.set(key, part);
    return part;
  }
}

function line1KeyOf(plan: Line1Plan, width: number): string {
  return plan.kind === 'custom'
    ? `custom\u0000${String(width)}\u0000${plan.text}`
    : `slots\u0000${plan.truncatedLeft ? String(width) : '0'}\u0000${partsKey(plan.left)}\u0000${segmentsKey(plan.right)}`;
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
    this.syncViewIfCreated();
    this.onRefresh();
  };
  private readonly clock = new FooterClock(this.handleRefresh);
  private warningHint: string | null = null;
  private expandHintProvider: (() => ToolOutputExpandHint | null) | null = null;
  private goalSnapshotKey: string | null = null;
  private goalObservedAtMs = Date.now();
  private statusLineRunner: StatusLineCommandRunner | null = null;
  private backgroundBashTaskCount = 0;
  private backgroundAgentCount = 0;
  private view: FooterView | undefined;
  private shownInputs: FooterInputs | undefined;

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
    this.syncClock(state);
    this.clock.start();
    this.syncStatusLineRunner(state);
  }

  setState(state: AppState): void {
    this.syncGitCache(state);
    if (state.environment?.status === 'ready' && this.state.environment?.status !== 'ready') {
      this.gitCache?.refresh();
    }
    this.syncGoalClock(state.goal);
    this.syncClock(state);
    this.syncStatusLineRunner(state);
    this.state = state;
    this.syncViewIfCreated();
  }

  setRunningFullscreen(runningFullscreen: boolean): void {
    if (this.runningFullscreen === runningFullscreen) return;
    this.runningFullscreen = runningFullscreen;
    this.invalidate();
  }

  setGitBinding(resolve: (state: AppState) => FooterGitBinding | null): void {
    this.gitBinding = resolve;
    this.syncGitCache(this.state);
    this.syncViewIfCreated();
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
    this.clock.setHintSpinning(spinning);
    this.syncViewIfCreated();
  }

  getTransientHint(): string | null {
    return this.transientHint;
  }

  setWarningHint(hint: string | null): void {
    this.warningHint = hint;
    this.syncViewIfCreated();
  }

  setExpandHintProvider(provider: () => ToolOutputExpandHint | null): void {
    this.expandHintProvider = provider;
    this.syncViewIfCreated();
  }

  setBackgroundCounts(counts: { bashTasks: number; agentTasks: number }): void {
    this.backgroundBashTaskCount = Math.max(0, counts.bashTasks);
    this.backgroundAgentCount = Math.max(0, counts.agentTasks);
    this.syncViewIfCreated();
  }

  refreshGitStatus(): void {
    this.gitCache?.refresh();
  }

  invalidate(): void {
    this.syncViewIfCreated();
  }

  consumeLayoutChange(): boolean {
    if (this.view?.isConnected !== true) return false;
    const { width } = this.view.getBoundingClientRect();
    if (width <= 0) return false;
    const inputs = this.currentInputs(width);
    const shown = this.shownInputs;
    if (
      inputs.width === shown?.width &&
      inputs.expandHint === shown.expandHint &&
      inputs.tipIndex === shown.tipIndex &&
      inputs.dancePhase === shown.dancePhase &&
      inputs.customLine === shown.customLine
    ) {
      return false;
    }
    this.syncView(this.view, inputs);
    return true;
  }

  [DOM_ELEMENT](): Box {
    if (this.view === undefined) {
      this.view = new FooterView({ clock: this.clock });
      this.view.addEventListener('copytext', ({ detail }) => this.copy(detail.text));
      this.syncView(this.view, this.currentInputs(WIDTH_BEFORE_LAYOUT));
    }
    return this.view;
  }

  render(width: number): string[] {
    if (this.view?.isConnected !== true) this.clock.start();
    const colors = currentTheme.palette;
    const state = this.state;
    const customLine = this.refreshCustomStatusLine();
    const plan = this.buildLine1Plan(width, customLine);

    let line1: string;
    if (plan.kind === 'custom') {
      line1 = fgHex(colors.text)(plan.text);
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
        fgHex(colors.warning).bold(shownHint) +
        ' '.repeat(pad) +
        fgHex(colors.text)(contextText);
    } else {
      const shortcut = customLine !== null ? this.expandShortcut() : null;
      const left =
        shortcut !== null && visibleWidth(shortcut) + 1 + contextWidth <= width
          ? fgHex(colors.textDim)(shortcut)
          : '';
      const leftPad = Math.max(0, width - visibleWidth(left) - contextWidth);
      line2 = left + ' '.repeat(leftPad) + fgHex(colors.text)(contextText);
    }

    return [truncateToWidth(line1, width), truncateToWidth(line2, width)];
  }

  private syncViewIfCreated(): void {
    if (this.view === undefined) return;
    this.syncView(this.view, this.currentInputs(this.shownInputs?.width ?? WIDTH_BEFORE_LAYOUT));
  }

  private currentInputs(width: number): FooterInputs {
    const dance = getRainbowDanceView();
    return {
      width,
      expandHint: this.expandHintProvider?.() ?? null,
      tipIndex: currentTipIndex(),
      dancePhase: dance?.colored === true ? dance.phase : -1,
      customLine: this.refreshCustomStatusLine(),
    };
  }

  private syncView(view: FooterView, inputs: FooterInputs): void {
    this.shownInputs = inputs;
    const { width, customLine } = inputs;
    const { contextUsage, contextTokens, maxContextTokens } = this.state;
    const context = formatContextStatus(contextUsage, contextTokens, maxContextTokens);
    view.content = {
      width,
      line1: this.buildLine1Plan(width, customLine),
      hint: this.fittingHint(width - visibleWidth(context) - 1, customLine),
      context,
    };
  }

  private fittingHint(maxWidth: number, customLine: string | null): FooterHint | null {
    const text = this.activeLine2Hint();
    if (text) return maxWidth > 0 ? { text, tone: 'warning', maxWidth } : null;
    const shortcut = customLine === null ? null : this.expandShortcut();
    if (shortcut === null || visibleWidth(shortcut) > maxWidth) return null;
    return { text: shortcut, tone: 'textDim', maxWidth: undefined };
  }

  private refreshCustomStatusLine(): string | null {
    if (this.statusLineRunner === null) return null;
    this.statusLineRunner.maybeRefresh(this.statusLinePayload());
    return this.statusLineRunner.current();
  }

  private activeLine2Hint(): string | null {
    return this.transientHint !== null && this.transientHint.length > 0 && this.transientHintSpinning
      ? `${this.clock.hintSpinner.current} ${this.transientHint}`
      : (this.transientHint ?? this.warningHint);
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
        environment.status === 'connecting' ? `${this.clock.environmentSpinner.current} ` : '';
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

  private syncClock({ goal, environment }: AppState): void {
    this.clock.setGoalActive(goal?.status === 'active');
    this.clock.setEnvironmentConnecting(
      isRemoteEnvironment(environment) && environment.status === 'connecting',
    );
  }

  dispose(): void {
    this.gitCache?.dispose();
    this.clock.dispose();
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
