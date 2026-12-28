import {
  parseColor,
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
  type TUI,
} from '@moonshot-ai/pi-tui';
import {
  Box,
  colorMix,
  DOM_ELEMENT,
  ResizeObserver,
  ScrollView,
  Span,
  TextBlock,
  themeColor,
  type DomComponent,
  type Element,
  type ResizeObserverEntry,
  type StyleColor,
} from '@moonshot-ai/pi-tui/dom';

import {
  AgentSwarmProgressEstimator,
  type AgentSwarmProgressEstimate,
  type AgentSwarmProgressEstimatorPhase,
} from '#/tui/components/messages/agent-swarm-progress-estimator';
import {
  MAX_FINAL_OUTPUT_LABEL_CHARS,
  MAX_FINAL_OUTPUT_LABEL_CODE_UNITS,
  WIDTH_BEFORE_LAYOUT,
} from '#/tui/constant/rendering';
import { FAILURE_MARK, SUCCESS_MARK } from '#/tui/constant/symbols';
import { t, type LocalizedText } from '#/tui/i18n';
import { currentTheme, fgHex, type ColorToken } from '#/tui/theme';
import type { ColorPalette } from '#/tui/theme/colors';
import { gradientText } from '#/tui/theme/gradient-text';
import { isRenderCacheEnabled } from '#/tui/utils/render-cache';

const TEXT_CELL_PREFERRED_WIDTH = 30;
const CELL_GAP = '  ';
const FRAME_INTERVAL_MS = 80;
const TEXT_BRAILLE_BAR_MIN_WIDTH = 6;
const BRAILLE_BAR_MAX_WIDTH = 8;
const BRAILLE_EMPTY = '⣀';
const BRAILLE_RIGHT_COLUMN_FULL = '⢸';
const BRAILLE_LEVELS = ['⣀', '⣄', '⣤', '⣦', '⣶', '⣷', '⣿'] as const;
const PHASE_LABEL_WIDTH = 'Completed'.length;
const MIN_LABEL_WIDTH = PHASE_LABEL_WIDTH;
const MAX_LATEST_MODEL_CHARS = 2_000;
const COMPLETE_FILL_MS = 360;
const FAILED_PLACEHOLDER_RED_FACTOR = 0.75;
const FAILED_PLACEHOLDER_NON_RED_FACTOR = 0.25;
const STATUS_BAR_CHAR = '━';
const CANCELLED_MARK = '⊘ ';
const TOTAL_STATUS_BAR_GAP = 2;
const PROMPTING_TEXT_TRAILING_GAP = 1;
const ACTIVITY_SPINNER_PLACEHOLDER = '  ';
const AGENT_SWARM_LEFT_INDENT = ' ';
const AGENT_SWARM_RIGHT_GAP = 1;
const AGENT_SWARM_NON_GRID_LINES = 6;
const COMPACT_TERMINAL_MARK_WIDTH = 1;
const ORCHESTRATING_LABEL: LocalizedText = { en: 'Orchestrating…', zh: '正在编排…' };
const PROMPTING_LABEL: LocalizedText = { en: 'Prompting…', zh: '正在编写提示词…' };
const WORKING_LABEL: LocalizedText = { en: 'Working…', zh: '工作中…' };
const COMPLETED_LABEL: LocalizedText = { en: 'Completed.', zh: '已完成。' };
const FAILED_LABEL: LocalizedText = { en: 'Failed.', zh: '失败。' };
const ABORTED_LABEL: LocalizedText = { en: 'Aborted.', zh: '已中止。' };
const CANCELLED_LABEL: LocalizedText = { en: 'Cancelled.', zh: '已取消。' };
const QUEUED_LABEL: LocalizedText = { en: 'Queued…', zh: '排队中…' };
const SUSPENDED_LABEL: LocalizedText = { en: 'Rate limited…', zh: '限流中…' };
const RESUMED_ITEM_LABEL: LocalizedText = { en: '(resumed)', zh: '（已恢复）' };
const CANCELLED_LABEL_DARKEN_FACTOR = 0.72;
const AGENT_SWARM_TITLE = 'Agent Swarm';
const AGENT_SWARM_TITLE_ACCENT_BIAS = 1.3;
const HEADER_RULE = '─';
const HEADER_LEAD = `${HEADER_RULE} `;
const HEADER_SEPARATOR = ` ${HEADER_RULE} `;

const STATUS_BAR_ORDER = [
  'completed',
  'working',
  'suspended',
  'queued',
  'cancelled',
  'failed',
] as const;

type AgentSwarmPhase = AgentSwarmProgressEstimatorPhase;
type StatusBarPhase = typeof STATUS_BAR_ORDER[number];
type TotalStatus = 'working' | 'completed' | 'suspended' | 'failed' | 'aborted';
type ClearableMemberKey =
  | 'completedAtMs'
  | 'completedText'
  | 'failedAtMs'
  | 'failureText'
  | 'cancelledLabelText'
  | 'cancelledLabelColor'
  | 'cancelledMarkColor'
  | 'cancelledBarColor'
  | 'suspendedReason';

const COMPLETED_CLEAR_KEYS = [
  'failedAtMs',
  'failureText',
  'cancelledLabelText',
  'cancelledLabelColor',
  'cancelledMarkColor',
  'cancelledBarColor',
  'suspendedReason',
] as const satisfies readonly ClearableMemberKey[];
const FAILED_CLEAR_KEYS = [
  'completedAtMs',
  'completedText',
  'cancelledLabelText',
  'cancelledLabelColor',
  'cancelledMarkColor',
  'cancelledBarColor',
  'suspendedReason',
] as const satisfies readonly ClearableMemberKey[];
const TERMINAL_CLEAR_KEYS = [
  'completedAtMs',
  'completedText',
  'failedAtMs',
  'failureText',
  'cancelledLabelText',
  'cancelledLabelColor',
  'cancelledMarkColor',
  'cancelledBarColor',
  'suspendedReason',
] as const satisfies readonly ClearableMemberKey[];
const CANCELLED_CLEAR_KEYS = [
  'completedAtMs',
  'completedText',
  'failedAtMs',
  'failureText',
  'suspendedReason',
] as const satisfies readonly ClearableMemberKey[];

interface AgentSwarmMember {
  readonly id: string;
  agentId?: string;
  phase: AgentSwarmPhase;
  ticks: number;
  itemText: string;
  latestModelText: string;
  completedText?: string;
  failureText?: string;
  cancelledLabelText?: CellText;
  cancelledLabelColor?: string;
  cancelledMarkColor?: string;
  cancelledBarColor?: string;
  suspendedReason?: string;
  completedAtMs?: number;
  failedAtMs?: number;
  cellCache?: AgentSwarmCellCache;
}

type AgentSwarmCellCacheKey = readonly (CellText | number | boolean | ColorPalette | undefined)[];

interface AgentSwarmCellCache {
  readonly key: AgentSwarmCellCacheKey;
  readonly value: string;
}

interface AgentSwarmSnapshot {
  readonly phase: AgentSwarmPhase;
  readonly ticks: number;
  readonly latestModelText: string;
  readonly phaseElapsedMs: number;
}

interface AgentSwarmResultStatus {
  readonly index: number;
  readonly status: 'completed' | 'failed' | 'cancelled';
  readonly completedText?: string;
  readonly failureText?: string;
}

export interface AgentSwarmResultSummary {
  readonly completed: number;
  readonly failed: number;
  readonly aborted: number;
  readonly parsed: boolean;
}

interface AgentSwarmSummary {
  readonly active: number;
  readonly completed: number;
  readonly failed: number;
  readonly cancelled: number;
}

interface AgentSwarmRenderCache {
  readonly outerWidth: number;
  readonly version: number;
  readonly palette: ColorPalette;
  readonly gridHeight: number | undefined;
  readonly lines: string[];
}

export interface AgentSwarmGridLayoutInput {
  readonly width: number;
  readonly height: number;
  readonly count: number;
}

export interface AgentSwarmGridLayout {
  readonly renderText: boolean;
  readonly barCells: number;
  readonly columns: number;
  readonly rows: number;
  readonly cellWidth: number;
  readonly columnGap: number;
  readonly leftPadding: number;
}

type FrameHost = Pick<TUI, 'requestAnimationFrame' | 'cancelAnimationFrame'>;

export interface AgentSwarmProgressOptions {
  readonly description: string;
  readonly requestRender?: () => void;
  readonly availableGridHeight?: () => number | undefined;
  readonly ui?: FrameHost;
}

type Paint = ColorToken | { readonly literal: string };

interface Glyph {
  readonly char: string;
  readonly paint: Paint;
}

type CellText = string | LocalizedText;

interface CellLabel {
  readonly mark: string;
  readonly markPaint?: Paint;
  readonly text: CellText;
  readonly paint: Paint;
}

type CellView =
  | { readonly kind: 'label'; readonly label: CellLabel }
  | { readonly kind: 'compact'; readonly bar: readonly Glyph[]; readonly mark: Glyph | undefined }
  | { readonly kind: 'text'; readonly bar: readonly Glyph[]; readonly label: CellLabel };

interface StatusSegment {
  readonly width: number;
  readonly paint: ColorToken;
}

interface StatusContent {
  readonly label: string;
  readonly labelPaint: ColorToken;
  readonly pips: readonly StatusSegment[];
  readonly promptGap: number;
  readonly prompt: string;
}

interface AgentSwarmElements {
  readonly observer: ResizeObserver;
  readonly lead: TextBlock;
  readonly descriptionGap: Span;
  readonly description: Span;
  readonly modelGap: Span;
  readonly model: Span;
  readonly title: TextBlock;
  readonly rule: TextBlock;
  readonly grid: Box;
  readonly cells: AgentSwarmCell[];
  readonly prefix: Span;
  readonly prefixMark: Span;
  readonly labelGap: Span;
  readonly label: Span;
  readonly pipsGap: Span;
  readonly pips: readonly Span[];
  readonly promptGap: Span;
  readonly prompt: Span;
}

const PHASE_LABELS: Record<AgentSwarmPhase, LocalizedText> = {
  pending: QUEUED_LABEL,
  queued: QUEUED_LABEL,
  suspended: SUSPENDED_LABEL,
  running: { en: 'Running', zh: '运行中' },
  completed: { en: 'Completed', zh: '已完成' },
  failed: { en: 'Failed', zh: '失败' },
  cancelled: ABORTED_LABEL,
};
const TOTAL_STATUS_MARKS: Record<TotalStatus, string> = {
  completed: SUCCESS_MARK.trimEnd(),
  failed: FAILURE_MARK.trimEnd(),
  aborted: CANCELLED_MARK.trimEnd(),
  working: '',
  suspended: '',
};

export class AgentSwarmProgressComponent extends Box implements DomComponent {
  private members: AgentSwarmMember[];
  private readonly membersByAgentId = new Map<string, AgentSwarmMember>();
  private readonly progressEstimator = new AgentSwarmProgressEstimator();
  private description: string;
  private readonly requestRender: (() => void) | undefined;
  private readonly availableGridHeight: (() => number | undefined) | undefined;
  private modelDisplay = '';
  private effortDisplay = '';
  private inputComplete = false;
  private failed = false;
  private aborted = false;
  private itemsStarted = false;
  private toolCallActive = true;
  private promptTemplateText = '';
  private activitySpinnerText: (() => string) | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private renderVersion = 0;
  private projectionVersion = 0;
  private renderCache: AgentSwarmRenderCache | undefined;
  private readonly ui: FrameHost | undefined;
  private dom: AgentSwarmElements | undefined;
  private frameRequest: number | undefined;
  private disposed = false;
  private contentWidth = WIDTH_BEFORE_LAYOUT;
  private gridHeight: number | undefined;
  private scroller: ScrollView | undefined;

  constructor(options: AgentSwarmProgressOptions) {
    super();
    this.description = options.description;
    this.requestRender = options.requestRender;
    this.availableGridHeight = options.availableGridHeight;
    this.ui = options.ui;
    this.members = [];
  }

  private get colors(): ColorPalette {
    return currentTheme.palette;
  }

  dispose(): void {
    this.disposed = true;
    this.watchScroller(undefined);
    this.dom?.observer.disconnect();
    this.stopAnimation();
  }

  override connectedCallback(): void {
    if (this.dom !== undefined) {
      this.dom.observer.observe(this);
      this.watchScroller(scrollViewAround(this));
    }
    this.startAnimationIfNeeded();
  }

  override disconnectedCallback(): void {
    this.watchScroller(undefined);
    this.dom?.observer.disconnect();
    this.stopAnimation();
  }

  invalidate(): void {
    this.renderCache = undefined;
    for (const member of this.members) delete member.cellCache;
    this.syncElement();
  }

  private markDirty(batched = false): void {
    this.renderVersion += 1;
    if (this.dom === undefined) return;
    if (!batched || this.frameRequest === undefined) this.syncElement();
    this.startAnimationIfNeeded();
  }

  setActivitySpinnerText(provider: (() => string) | undefined): void {
    if (!this.toolCallActive) return;
    this.activitySpinnerText = provider;
    this.markDirty();
  }

  setModelDisplay(modelDisplay: string): void {
    if (this.modelDisplay.length > 0 || modelDisplay.length === 0) return;
    this.modelDisplay = modelDisplay;
    this.markDirty(true);
  }

  setEffortDisplay(effortDisplay: string): void {
    if (this.effortDisplay.length > 0 || effortDisplay.length === 0) return;
    this.effortDisplay = effortDisplay;
    this.markDirty(true);
  }

  markToolCallEnded(): void {
    this.toolCallActive = false;
    this.projectionVersion += 1;
    this.activitySpinnerText = undefined;
    this.markDirty();
  }

  isToolCallActive(): boolean {
    return this.toolCallActive;
  }

  get transcriptProjectionVersion(): number {
    return this.projectionVersion;
  }

  isRequestStreaming(): boolean {
    return !this.inputComplete;
  }

  hasSubagents(): boolean {
    return this.membersByAgentId.size > 0;
  }

  updateArgs(
    args: Record<string, unknown>,
    options: { readonly streamingArguments?: string | undefined } = {},
  ): void {
    const streamingArguments = options.streamingArguments;
    const description = agentSwarmDescriptionFromArgs(args);
    if (description.length > 0 || this.description.length === 0) {
      this.description = description;
    }
    const fullRows = [...agentSwarmResumeItemsFromArgs(args), ...agentSwarmItemsFromArgs(args)];
    const partialRows = streamingArguments === undefined
      ? []
      : [
          ...agentSwarmPartialResumeItemsFromArguments(streamingArguments),
          ...agentSwarmPartialItemsFromArguments(streamingArguments),
        ];
    if (
      fullRows.length > 0 ||
      partialRows.length > 0 ||
      (streamingArguments !== undefined && agentSwarmWorkItemsStartedFromArguments(streamingArguments))
    ) {
      this.itemsStarted = true;
    }
    const fullPromptTemplate = agentSwarmPromptTemplateFromArgs(args);
    const partialPromptTemplate =
      streamingArguments === undefined
        ? ''
        : agentSwarmPartialPromptTemplateFromArguments(streamingArguments);
    const promptTemplate =
      fullPromptTemplate.length > 0 ? fullPromptTemplate : partialPromptTemplate;
    if (promptTemplate.length > 0 || this.promptTemplateText.length === 0) {
      this.promptTemplateText = promptTemplate;
    }

    const itemCount = Math.max(fullRows.length, partialRows.length);
    if (itemCount > 0) this.ensureMemberCount(itemCount);
    this.updateItemTexts(fullRows, partialRows);
    this.markDirty();
  }

  markInputComplete(): void {
    if (!this.inputComplete) {
      this.inputComplete = true;
      this.projectionVersion += 1;
      for (const member of this.members) {
        if (member.phase === 'pending') member.phase = 'queued';
      }
      this.markDirty();
    }
    this.startAnimationIfNeeded();
  }

  registerSubagent(input: {
    readonly agentId: string;
    readonly swarmIndex?: number;
    readonly description?: string | undefined;
  }): void {
    const member = this.findMemberForSubagent(input.agentId, input.swarmIndex);
    if (member === undefined) return;
    this.assignMemberAgentId(member, input.agentId);
    if (member.phase === 'pending') {
      member.phase = 'queued';
      this.projectionVersion += 1;
    }
    this.markDirty();
    this.startAnimationIfNeeded();
  }

  markStarted(agentId: string): void {
    const member = this.findMemberByAgentId(agentId);
    if (member === undefined) return;
    const nowMs = Date.now();
    this.progressEstimator.markStarted(member.id, nowMs);
    member.ticks = Math.max(member.ticks, 1);
    this.promoteToRunning(member, nowMs);
    this.markDirty();
    this.startAnimationIfNeeded();
  }

  recordToolCall(input: {
    readonly agentId: string;
    readonly toolCallId: string;
  }): void {
    const member = this.findMemberByAgentId(input.agentId);
    if (member === undefined) return;
    const result = this.progressEstimator.recordToolCall({
      memberKey: member.id,
      toolCallId: input.toolCallId,
      nowMs: Date.now(),
    });
    if (!result.accepted) return;
    member.ticks = result.rawTicks;
    this.promoteToRunning(member);
    this.markDirty(true);
    this.startAnimationIfNeeded();
  }

  appendModelDelta(input: {
    readonly agentId: string;
    readonly delta: string;
  }): void {
    const member = this.findMemberByAgentId(input.agentId);
    if (member === undefined || input.delta.length === 0) return;
    member.latestModelText = `${member.latestModelText}${input.delta}`.slice(
      -MAX_LATEST_MODEL_CHARS,
    );
    this.promoteToRunning(member, Date.now(), true);
    this.markDirty(true);
    this.startAnimationIfNeeded();
  }

  markCompleted(agentId: string, completedText?: string): void {
    const member = this.findMemberByAgentId(agentId);
    if (member === undefined || member.phase === 'failed' || member.phase === 'cancelled') return;
    const nowMs = Date.now();
    this.completeMember(member, nowMs, completedText);
    this.markDirty();
    this.startAnimationIfNeeded();
  }

  markSuspended(input: {
    readonly agentId: string;
    readonly reason: string;
    readonly swarmIndex?: number;
    readonly description?: string | undefined;
  }): void {
    const member = this.findMemberByAgentId(input.agentId) ??
      this.findMemberForSubagent(input.agentId, input.swarmIndex);
    if (member === undefined || member.phase === 'completed' || member.phase === 'cancelled') return;
    this.assignMemberAgentId(member, input.agentId);
    this.progressEstimator.markQueued(member.id, Date.now());
    member.phase = 'suspended';
    this.projectionVersion += 1;
    clearMemberState(member, ...TERMINAL_CLEAR_KEYS);
    this.markDirty();
    this.startAnimationIfNeeded();
  }

  markFailed(agentId: string, failureText?: string): void {
    const member = this.findMemberByAgentId(agentId);
    if (member === undefined) return;
    const nowMs = Date.now();
    this.failMember(member, nowMs, failureText);
    this.markDirty();
    this.startAnimationIfNeeded();
  }

  markSwarmFailed(failureText?: string): void {
    this.failed = true;
    this.projectionVersion += 1;
    this.aborted = false;
    const nowMs = Date.now();
    for (const member of this.members) {
      if (isTerminalPhase(member.phase)) continue;
      this.failMember(member, nowMs, failureText);
    }
    this.markDirty();
    this.startAnimationIfNeeded();
  }

  markCancelled(agentId: string): void {
    const member = this.findMemberByAgentId(agentId);
    if (member === undefined || isTerminalPhase(member.phase)) return;
    this.cancelMember(member, Date.now());
    this.markDirty();
  }

  markActiveCancelled(): void {
    this.aborted = true;
    this.projectionVersion += 1;
    const nowMs = Date.now();
    for (const member of this.members) {
      if (isTerminalPhase(member.phase)) continue;
      this.cancelMember(member, nowMs);
    }
    this.markDirty();
    this.startAnimationIfNeeded();
  }

  applyResult(output: string): boolean {
    const statuses = parseAgentSwarmResultStatuses(output);
    if (statuses.length === 0) return false;
    this.aborted = false;
    const nowMs = Date.now();
    for (const entry of statuses) {
      this.ensureMemberCount(entry.index);
      const member = this.members[entry.index - 1];
      if (member === undefined) continue;
      if (entry.status === 'completed') {
        this.completeMember(member, nowMs, entry.completedText);
      } else if (entry.status === 'failed') {
        this.failMember(member, nowMs, entry.failureText);
      } else {
        this.cancelMember(member, nowMs);
      }
    }
    this.markDirty();
    this.startAnimationIfNeeded();
    return true;
  }

  render(width: number): string[] {
    const outerWidth = Math.max(1, width);
    const innerWidth = Math.max(
      1,
      outerWidth - visibleWidth(AGENT_SWARM_LEFT_INDENT) - AGENT_SWARM_RIGHT_GAP,
    );
    const palette = currentTheme.palette;
    const gridHeight = this.members.length === 0 ? undefined : this.availableGridHeight?.();
    const cache = this.renderCache;
    if (
      isRenderCacheEnabled() &&
      cache !== undefined &&
      cache.outerWidth === outerWidth &&
      cache.version === this.renderVersion &&
      cache.palette === palette &&
      cache.gridHeight === gridHeight
    ) {
      return cache.lines;
    }

    let lines: string[];
    if (this.members.length === 0) {
      lines = this.indentLines(
        [
          '',
          this.renderHeader(innerWidth, undefined),
          '',
          this.renderStatusLine(innerWidth),
          '',
        ],
        outerWidth,
      );
    } else {
      const nowMs = Date.now();
      const snapshots = this.members.map((member) => snapshotOf(member, nowMs));
      const summary = summarizeSnapshots(snapshots);
      lines = this.indentLines(
        [
          '',
          this.renderHeader(innerWidth, summary),
          '',
          ...this.renderGrid(
            innerWidth,
            gridHeight,
            snapshots,
            nowMs,
          ),
          '',
          this.renderStatusLine(innerWidth),
          '',
        ],
        outerWidth,
      );
      this.startTimerIfNeeded();
    }
    if (isRenderCacheEnabled() && !this.hasTimeDependentRender()) {
      this.renderCache = { outerWidth, version: this.renderVersion, palette, gridHeight, lines };
    }
    return lines;
  }

  private hasTimeDependentRender(): boolean {
    if (this.toolCallActive && this.activitySpinnerText !== undefined) return true;
    return this.hasAnimatedMembers();
  }

  private indentLines(lines: readonly string[], width: number): string[] {
    const contentWidth = Math.max(
      0,
      width - visibleWidth(AGENT_SWARM_LEFT_INDENT) - AGENT_SWARM_RIGHT_GAP,
    );
    return lines.map((line) =>
      truncateToWidth(
        AGENT_SWARM_LEFT_INDENT + truncateToWidth(line, contentWidth),
        width,
      )
    );
  }

  private renderHeader(width: number, _summary: AgentSwarmSummary | undefined): string {
    if (width <= 3) return fgHex(this.colors.primary)(HEADER_RULE.repeat(width));

    const title = gradientText(AGENT_SWARM_TITLE, this.colors.primary, this.colors.accent, AGENT_SWARM_TITLE_ACCENT_BIAS);
    const description =
      this.description.length > 0
        ? fgHex(this.colors.primary)(HEADER_SEPARATOR) + fgHex(this.colors.text)(this.description)
        : '';
    const modelText = this.modelText();
    const model =
      modelText.length > 0
        ? fgHex(this.colors.primary)(HEADER_SEPARATOR) + fgHex(this.colors.textDim)(modelText)
        : '';
    const prefixText = HEADER_LEAD;
    const labelWidth = Math.max(1, width - visibleWidth(prefixText) - 1);
    const label = truncateToWidth(title + description + model, labelWidth);
    const suffixWidth = Math.max(0, width - visibleWidth(prefixText) - visibleWidth(label));
    const suffix = suffixWidth === 0 ? '' : ` ${HEADER_RULE.repeat(Math.max(0, suffixWidth - 1))}`;
    return fgHex(this.colors.primary)(prefixText) + label + fgHex(this.colors.primary)(suffix);
  }

  private modelText(): string {
    return this.effortDisplay.length > 0
      ? `${this.modelDisplay} · ${this.effortDisplay}`
      : this.modelDisplay;
  }

  private renderStatusLine(width: number): string {
    const status = totalStatus(this.members, {
      failed: this.failed,
      aborted: this.aborted,
    });
    const prefix = this.renderActivityPrefix(status);
    if (prefix.length > 0) {
      const contentWidth = Math.max(0, width - visibleWidth(prefix));
      if (contentWidth <= 0) return truncateToWidth(prefix, width);
      return truncateToWidth(`${prefix}${this.renderStatusLineContent(contentWidth, status)}`, width);
    }
    return this.renderStatusLineContent(width, status);
  }

  private renderActivityPrefix(status: TotalStatus): string {
    if (this.toolCallActive) return this.activitySpinnerText?.() ?? '';
    return activityPrefixForTotalStatus(status, this.colors);
  }

  private renderStatusLineContent(width: number, status: TotalStatus): string {
    if (status !== 'working') return this.renderProgressStatusLine(width, status);

    if (!this.inputComplete) {
      return this.renderOrchestratingStatusLine(width);
    }

    return this.renderProgressStatusLine(width, status);
  }

  private renderProgressStatusLine(width: number, status: TotalStatus): string {
    const label = renderStatusLabel(
      totalStatusLabel(status),
      this.colors[totalStatusLabelColor(status, this.members)],
    );
    if (this.members.length === 0) return truncateToWidth(label, width);
    const barWidth = Math.max(0, width - visibleWidth(label) - TOTAL_STATUS_BAR_GAP);
    if (barWidth <= 0) return truncateToWidth(label, width);
    return truncateToWidth(
      `${label}${' '.repeat(TOTAL_STATUS_BAR_GAP)}${renderStatusPipBar(this.members, barWidth, this.colors)}`,
      width,
    );
  }

  private renderOrchestratingStatusLine(width: number): string {
    if (this.itemsStarted) {
      return truncateToWidth(
        renderStatusLabel(t(ORCHESTRATING_LABEL), this.colors.primary),
        width,
      );
    }

    const promptTemplate = collapseWhitespace(this.promptTemplateText);
    const label = renderStatusLabel(
      t(promptTemplate.length > 0 ? PROMPTING_LABEL : ORCHESTRATING_LABEL),
      this.colors.primary,
    );
    if (promptTemplate.length === 0) return truncateToWidth(label, width);

    const availablePromptWidth = Math.max(
      0,
      width - visibleWidth(label) - PROMPTING_TEXT_TRAILING_GAP,
    );
    const separator = visibleWidth(promptTemplate) <= availablePromptWidth - 1 ? ' ' : '  ';
    const promptWidth = Math.max(0, availablePromptWidth - visibleWidth(separator));
    if (promptWidth <= 0) return truncateToWidth(label, width);
    const prompt = fgHex(this.colors.textDim)(truncateStartToWidth(promptTemplate, promptWidth));
    return truncateToWidth(`${label}${separator}${prompt}`, width);
  }

  private renderGrid(
    width: number,
    height: number | undefined,
    snapshots: readonly AgentSwarmSnapshot[],
    nowMs: number,
  ): string[] {
    const layout = calculateAgentSwarmGridLayout({
      width,
      height: height ?? Number.POSITIVE_INFINITY,
      count: this.members.length,
    });
    const columns = Math.max(1, layout.columns);
    const rows = layout.rows;
    const cellGap = ' '.repeat(layout.columnGap);
    const leftPadding = ' '.repeat(layout.leftPadding);
    const lines: string[] = [];

    for (let row = 0; row < rows; row += 1) {
      const cells: string[] = [];
      for (let col = 0; col < columns; col += 1) {
        const index = row * columns + col;
        const member = this.members[index];
        const snapshot = snapshots[index];
        if (member === undefined || snapshot === undefined) continue;
        cells.push(this.renderCell(member, snapshot, layout, nowMs));
      }
      lines.push(leftPadding + cells.join(cellGap));
    }
    return lines;
  }

  private estimateFor(
    member: AgentSwarmMember,
    snapshot: AgentSwarmSnapshot,
    layout: AgentSwarmGridLayout,
    nowMs: number,
  ): AgentSwarmProgressEstimate | undefined {
    const needsEstimate = !(
      snapshot.phase === 'pending' ||
      (snapshot.phase === 'cancelled' && snapshot.ticks <= 0) ||
      (layout.renderText && snapshot.phase === 'queued' && snapshot.ticks <= 0)
    );
    return needsEstimate
      ? this.progressEstimator.estimate({
          memberKey: member.id,
          phase: snapshot.phase,
          capacityTicks: layout.barCells * BRAILLE_LEVELS.length,
          nowMs,
        })
      : undefined;
  }

  private renderCell(
    member: AgentSwarmMember,
    snapshot: AgentSwarmSnapshot,
    layout: AgentSwarmGridLayout,
    nowMs: number,
  ): string {
    const estimate = this.estimateFor(member, snapshot, layout, nowMs);
    const displayTicks = estimate === undefined ? member.ticks : estimate.displayTicks;
    const key: AgentSwarmCellCacheKey = [
      currentTheme.palette,
      snapshot.phase,
      member.ticks,
      member.latestModelText,
      member.itemText,
      member.completedText,
      member.failureText,
      member.cancelledLabelText,
      member.cancelledLabelColor,
      member.cancelledMarkColor,
      member.cancelledBarColor,
      layout.renderText,
      layout.cellWidth,
      layout.barCells,
      displayTicks,
      Math.min(snapshot.phaseElapsedMs, COMPLETE_FILL_MS),
    ];
    const cached = member.cellCache;
    if (isRenderCacheEnabled() && cached !== undefined && cellCacheKeyEquals(cached.key, key)) {
      return cached.value;
    }
    const value = padAnsi(
      this.renderCellContent(member, cellView(member, snapshot, layout, displayTicks, this.colors), layout),
      layout.cellWidth,
    );
    if (isRenderCacheEnabled()) member.cellCache = { key, value };
    return value;
  }

  private renderCellContent(
    member: AgentSwarmMember,
    view: CellView,
    layout: AgentSwarmGridLayout,
  ): string {
    const colors = this.colors;
    const id = fgHex(colors.primary)(member.id);
    if (view.kind === 'compact') {
      const mark = view.mark === undefined ? '' : fgHex(hexOf(view.mark.paint, colors))(view.mark.char);
      return `${id} ${bracketBar(chalkRuns(view.bar, colors), colors)}${mark}`;
    }
    const prefix = view.kind === 'text' ? `${id} ${bracketBar(chalkRuns(view.bar, colors), colors)} ` : `${id} `;
    const labelWidth = Math.max(1, layout.cellWidth - visibleWidth(prefix));
    return prefix + renderCellLabel(view.label, labelWidth, colors);
  }

  private findMemberForSubagent(
    agentId: string,
    swarmIndex: number | undefined,
  ): AgentSwarmMember | undefined {
    const existing = this.findMemberByAgentId(agentId);
    if (existing !== undefined) return existing;

    if (swarmIndex !== undefined && Number.isInteger(swarmIndex) && swarmIndex > 0) {
      this.ensureMemberCount(swarmIndex);
      const byIndex = this.members[swarmIndex - 1];
      if (byIndex !== undefined) return byIndex;
    }

    const unassigned = this.members.find((member) => member.agentId === undefined);
    if (unassigned !== undefined) return unassigned;

    this.ensureMemberCount(this.members.length + 1);
    return this.members.at(-1);
  }

  private findMemberByAgentId(agentId: string): AgentSwarmMember | undefined {
    return this.membersByAgentId.get(agentId);
  }

  private assignMemberAgentId(member: AgentSwarmMember, agentId: string): void {
    if (member.agentId !== undefined && member.agentId !== agentId) {
      this.membersByAgentId.delete(member.agentId);
    }
    member.agentId = agentId;
    this.membersByAgentId.set(agentId, member);
  }

  private ensureMemberCount(count: number): void {
    if (count <= this.members.length) return;
    const previousLength = this.members.length;
    this.members = [
      ...this.members,
      ...createMembers(count, this.inputComplete ? 'queued' : 'pending').slice(this.members.length),
    ];
    this.projectionVersion += 1;
    const nowMs = Date.now();
    for (let index = previousLength; index < this.members.length; index += 1) {
      const member = this.members[index];
      if (member !== undefined) this.progressEstimator.ensureMember(member.id, nowMs);
    }
  }

  private updateItemTexts(fullItems: readonly string[], partialItems: readonly string[]): void {
    const count = Math.max(fullItems.length, partialItems.length, this.members.length);
    for (let index = 0; index < count; index += 1) {
      const member = this.members[index];
      if (member === undefined) continue;
      const itemText = fullItems[index] ?? partialItems[index];
      if (itemText !== undefined) member.itemText = itemText;
    }
  }

  private startAnimationIfNeeded(): void {
    if (this.disposed) return;
    const ui = this.frameHost();
    if (ui === undefined) {
      if (this.dom === undefined) this.startTimerIfNeeded();
      return;
    }
    this.stopTimer();
    if (this.hasTimeDependentRender()) this.frameRequest ??= ui.requestAnimationFrame(this.onFrame);
  }

  private startTimerIfNeeded(): void {
    if (this.disposed || this.frameHost() !== undefined) return;
    if (this.requestRender === undefined || this.timer !== undefined) return;
    if (!this.hasAnimatedMembers()) return;
    const requestRender = this.requestRender;
    this.timer = setInterval(() => {
      if (this.frameHost() !== undefined) {
        this.startAnimationIfNeeded();
        return;
      }
      requestRender();
      if (!this.hasAnimatedMembers()) this.stopTimer();
    }, FRAME_INTERVAL_MS);
    if (typeof this.timer === 'object' && 'unref' in this.timer) {
      this.timer.unref();
    }
  }

  private stopTimer(): void {
    if (this.timer === undefined) return;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private stopAnimation(): void {
    this.stopTimer();
    if (this.frameRequest === undefined) return;
    this.ui?.cancelAnimationFrame(this.frameRequest);
    this.frameRequest = undefined;
  }

  private frameHost(): FrameHost | undefined {
    return this.dom !== undefined && this.isConnected ? this.ui : undefined;
  }

  private readonly onFrame = (): void => {
    this.frameRequest = undefined;
    this.syncElement();
    this.startAnimationIfNeeded();
  };

  [DOM_ELEMENT](): Box {
    if (this.dom === undefined) {
      this.dom = this.buildElement();
      this.syncElement();
    }
    return this;
  }

  private buildElement(): AgentSwarmElements {
    Object.assign(this.style, {
      rowGap: 1,
      paddingTop: 1,
      paddingRight: AGENT_SWARM_RIGHT_GAP,
      paddingBottom: 1,
      paddingLeft: visibleWidth(AGENT_SWARM_LEFT_INDENT),
      userSelect: 'none',
    });
    const lead = new TextBlock();
    Object.assign(lead.style, { flexShrink: 0, textWrap: 'nowrap', color: themeColor('primary') });
    const descriptionGap = new Span();
    const description = new Span();
    const modelGap = new Span();
    const model = new Span();
    descriptionGap.style.color = themeColor('primary');
    descriptionGap.style.userSelect = 'none';
    descriptionGap.style.pointerEvents = 'none';
    description.style.color = themeColor('text');
    modelGap.style.color = themeColor('primary');
    modelGap.style.userSelect = 'none';
    modelGap.style.pointerEvents = 'none';
    Object.assign(model.style, { color: themeColor('textDim'), userSelect: 'none' });
    const title = new TextBlock();
    Object.assign(title.style, { textWrap: 'nowrap', textOverflow: 'ellipsis' });
    title.append(...titleGlyphs(), descriptionGap, description, modelGap, model);
    const rule = new TextBlock();
    Object.assign(rule.style, {
      flexGrow: 1,
      flexShrink: 0,
      flexBasis: 1,
      textWrap: 'nowrap',
      color: themeColor('primary'),
    });
    const header = new Box();
    header.style.flexDirection = 'row';
    header.append(lead, title, rule);

    const grid = new Box();
    Object.assign(grid.style, { flexDirection: 'row', flexWrap: 'wrap' });

    const prefix = new Span();
    const prefixMark = new Span();
    const labelGap = new Span();
    const label = new Span();
    const pipsGap = new Span();
    const pips = STATUS_BAR_ORDER.map(() => new Span());
    const promptGap = new Span();
    const prompt = new Span();
    prompt.style.color = themeColor('textDim');
    const status = new TextBlock();
    Object.assign(status.style, { textWrap: 'nowrap', textOverflow: 'ellipsis' });
    status.append(prefix, prefixMark, labelGap, label, pipsGap, ...pips, promptGap, prompt);

    this.append(header, grid, status);
    const observer = new ResizeObserver((entries) => {
      this.resized(entries);
    });
    if (this.isConnected) observer.observe(this);
    return {
      observer,
      lead,
      descriptionGap,
      description,
      modelGap,
      model,
      title,
      rule,
      grid,
      cells: [],
      prefix,
      prefixMark,
      labelGap,
      label,
      pipsGap,
      pips,
      promptGap,
      prompt,
    };
  }

  private resized(entries: readonly ResizeObserverEntry[]): void {
    const own = entries.find((entry) => entry.target === this);
    if (own !== undefined) {
      const { width, height } = own.contentRect;
      if (width === 0 && height === 0) {
        this.watchScroller(undefined);
        this.stopAnimation();
        return;
      }
      this.contentWidth = width;
      this.watchScroller(scrollViewAround(this));
    }
    this.gridHeight = this.availableGridHeight?.();
    this.syncElement();
    this.startAnimationIfNeeded();
  }

  private watchScroller(scroller: ScrollView | undefined): void {
    const dom = this.dom;
    if (dom === undefined || this.scroller === scroller) return;
    if (this.scroller !== undefined) dom.observer.unobserve(this.scroller);
    this.scroller = scroller;
    if (scroller !== undefined) dom.observer.observe(scroller);
  }

  private syncElement(): void {
    const dom = this.dom;
    if (dom === undefined) return;
    const width = Math.max(1, this.contentWidth);
    this.syncHeader(dom, width);
    this.syncGrid(dom, width);
    this.syncStatus(dom, width);
  }

  private syncHeader(dom: AgentSwarmElements, width: number): void {
    const narrow = width <= 3;
    dom.lead.textContent = narrow ? HEADER_RULE.repeat(width) : HEADER_LEAD;
    dom.title.hidden = narrow;
    dom.rule.hidden = narrow;
    dom.descriptionGap.textContent = this.description.length > 0 ? HEADER_SEPARATOR : '';
    const description = stripTerminalSequences(this.description);
    dom.description.textContent = description;
    dom.title.style.userSelect = description.length > 0 ? 'text' : undefined;
    const model = this.modelText();
    dom.modelGap.textContent = model.length > 0 ? HEADER_SEPARATOR : '';
    dom.model.textContent = stripTerminalSequences(model);
    dom.rule.textContent = ` ${HEADER_RULE.repeat(width)}`;
  }

  private syncGrid(dom: AgentSwarmElements, width: number): void {
    const count = this.members.length;
    dom.grid.hidden = count === 0;
    if (count === 0) return;
    const layout = calculateAgentSwarmGridLayout({
      width,
      height: this.gridHeight ?? Number.POSITIVE_INFINITY,
      count,
    });
    Object.assign(dom.grid.style, {
      width: layout.columns * layout.cellWidth + layout.columnGap * (layout.columns - 1),
      columnGap: layout.columnGap,
    });
    while (dom.cells.length < count) {
      const cell = new AgentSwarmCell();
      dom.cells.push(cell);
      dom.grid.append(cell);
    }
    const nowMs = Date.now();
    for (const [index, member] of this.members.entries()) {
      const snapshot = snapshotOf(member, nowMs);
      const estimate = this.estimateFor(member, snapshot, layout, nowMs);
      const displayTicks = estimate === undefined ? member.ticks : estimate.displayTicks;
      dom.cells[index]!.show(member.id, cellView(member, snapshot, layout, displayTicks, this.colors), layout.cellWidth);
    }
  }

  private syncStatus(dom: AgentSwarmElements, width: number): void {
    const status = totalStatus(this.members, { failed: this.failed, aborted: this.aborted });
    const mark = this.toolCallActive ? '' : TOTAL_STATUS_MARKS[status];
    const prefix = this.toolCallActive
      ? stripTerminalSequences(this.activitySpinnerText?.() ?? '')
      : mark.length > 0 ? ' ' : ACTIVITY_SPINNER_PLACEHOLDER;
    dom.prefix.textContent = prefix;
    dom.prefixMark.textContent = mark;
    if (mark.length > 0) dom.prefixMark.style.color = themeColor(totalStatusColor(status));
    const hasPrefix = prefix.length + mark.length > 0;
    const contentWidth = hasPrefix ? Math.max(0, width - visibleWidth(prefix + mark)) : width;
    const content = hasPrefix && contentWidth <= 0 ? undefined : this.statusContent(contentWidth, status);
    dom.labelGap.textContent = content === undefined ? '' : ' ';
    dom.label.textContent = content?.label ?? '';
    if (content !== undefined) dom.label.style.color = themeColor(content.labelPaint);
    const pips = content?.pips ?? [];
    dom.pipsGap.textContent = pips.length > 0 ? ' '.repeat(TOTAL_STATUS_BAR_GAP) : '';
    for (const [index, span] of dom.pips.entries()) {
      const segment = pips[index];
      span.textContent = segment === undefined ? '' : STATUS_BAR_CHAR.repeat(segment.width);
      if (segment !== undefined) span.style.color = themeColor(segment.paint);
    }
    dom.promptGap.textContent = ' '.repeat(content?.promptGap ?? 0);
    dom.prompt.textContent = content?.prompt ?? '';
  }

  private statusContent(width: number, status: TotalStatus): StatusContent {
    if (status === 'working' && !this.inputComplete) return this.orchestratingContent(width);
    const label = totalStatusLabel(status);
    const barWidth = Math.max(0, width - 1 - visibleWidth(label) - TOTAL_STATUS_BAR_GAP);
    return {
      label,
      labelPaint: totalStatusLabelColor(status, this.members),
      pips: this.members.length === 0 || barWidth <= 0 ? [] : statusBarSegments(this.members, barWidth),
      promptGap: 0,
      prompt: '',
    };
  }

  private orchestratingContent(width: number): StatusContent {
    const template = this.itemsStarted
      ? ''
      : collapseWhitespace(stripTerminalSequences(this.promptTemplateText));
    const label = t(template.length > 0 ? PROMPTING_LABEL : ORCHESTRATING_LABEL);
    const available = Math.max(0, width - 1 - visibleWidth(label) - PROMPTING_TEXT_TRAILING_GAP);
    const promptGap = visibleWidth(template) <= available - 1 ? 1 : 2;
    const promptWidth = Math.max(0, available - promptGap);
    const shown = template.length > 0 && promptWidth > 0;
    return {
      label,
      labelPaint: 'primary',
      pips: [],
      promptGap: shown ? promptGap : 0,
      prompt: shown ? truncateStartToWidth(template, promptWidth) : '',
    };
  }

  private hasAnimatedMembers(): boolean {
    const now = Date.now();
    if (
      this.toolCallActive &&
      (this.progressEstimator.hasPendingCatchup() ||
        this.members.some((member) => member.phase === 'running'))
    ) {
      return true;
    }
    return this.members.some((member) =>
      (
        member.phase === 'completed' &&
        member.completedAtMs !== undefined &&
        now - member.completedAtMs < COMPLETE_FILL_MS
      ) ||
      (
        member.phase === 'failed' &&
        member.failedAtMs !== undefined &&
        now - member.failedAtMs < COMPLETE_FILL_MS
      ),
    );
  }

  private promoteToRunning(member: AgentSwarmMember, nowMs?: number, setTicks = false): void {
    if (member.phase === 'pending' || member.phase === 'queued' || member.phase === 'suspended') {
      member.phase = 'running';
      this.projectionVersion += 1;
      if (nowMs !== undefined) this.progressEstimator.markStarted(member.id, nowMs);
      if (setTicks) member.ticks = Math.max(member.ticks, 1);
    }
    delete member.suspendedReason;
  }

  private completeMember(member: AgentSwarmMember, nowMs: number, completedText?: string): void {
    if (member.phase !== 'completed') {
      this.projectionVersion += 1;
      this.progressEstimator.markCompleted(member.id, nowMs);
      member.completedAtMs = nowMs;
    }
    const normalizedCompletedText =
      normalizeFinalOutputText(completedText) ??
      normalizeFinalOutputText(latestNonEmptyLine(member.latestModelText));
    if (normalizedCompletedText !== undefined) {
      member.completedText = capFinalOutputLabel(normalizedCompletedText);
    }
    member.phase = 'completed';
    releaseTerminalMemberText(member);
    clearMemberState(member, ...COMPLETED_CLEAR_KEYS);
  }

  private failMember(member: AgentSwarmMember, nowMs: number, failureText?: string): void {
    if (member.phase !== 'failed') {
      this.projectionVersion += 1;
      this.progressEstimator.markFailed(member.id, nowMs);
      member.failedAtMs = nowMs;
    }
    const normalizedFailureText = normalizeFailureText(failureText);
    if (normalizedFailureText !== undefined) {
      member.failureText = capFinalOutputLabel(normalizedFailureText);
    }
    member.phase = 'failed';
    releaseTerminalMemberText(member);
    clearMemberState(member, ...FAILED_CLEAR_KEYS);
  }

  private cancelMember(member: AgentSwarmMember, nowMs: number): void {
    const previousPhase = member.phase;
    this.projectionVersion += 1;
    this.progressEstimator.markCancelled(member.id, nowMs);
    member.phase = 'cancelled';
    clearMemberState(member, ...CANCELLED_CLEAR_KEYS);
    if (previousPhase === 'pending' || previousPhase === 'queued' || previousPhase === 'suspended') {
      member.cancelledLabelText = CANCELLED_LABEL;
      member.cancelledLabelColor = cancelledLabelColor(this.colors);
      member.cancelledMarkColor = this.colors.warning;
      member.cancelledBarColor = this.colors.warning;
    } else if (previousPhase === 'running') {
      const text = runningCellLabelText(member, latestNonEmptyLine(member.latestModelText));
      member.cancelledLabelText = typeof text === 'string' ? capFinalOutputLabel(text) : text;
      member.cancelledLabelColor = cancelledLabelColor(this.colors);
      member.cancelledMarkColor = this.colors.warning;
      member.cancelledBarColor = this.colors.warning;
    } else {
      member.cancelledLabelText = ABORTED_LABEL;
      member.cancelledLabelColor = this.colors.warning;
      member.cancelledMarkColor = this.colors.warning;
      member.cancelledBarColor = this.colors.warning;
    }
    releaseTerminalMemberText(member);
  }
}

function createMembers(count: number, phase: AgentSwarmPhase): AgentSwarmMember[] {
  return Array.from({ length: count }, (_item, index) => ({
    id: String(index + 1).padStart(3, '0'),
    phase,
    ticks: 0,
    itemText: '',
    latestModelText: '',
  }));
}

function clearMemberState(member: AgentSwarmMember, ...keys: ClearableMemberKey[]): void {
  for (const key of keys) delete member[key];
}

function releaseTerminalMemberText(member: AgentSwarmMember): void {
  member.latestModelText = '';
  delete member.cellCache;
}

function capFinalOutputLabel(text: string): string {
  return capCodeUnits(
    truncateToWidth(text, MAX_FINAL_OUTPUT_LABEL_CHARS, ''),
    MAX_FINAL_OUTPUT_LABEL_CODE_UNITS,
  );
}

function capCodeUnits(text: string, maxCodeUnits: number): string {
  if (text.length <= maxCodeUnits) return text;
  const graphemeEnd = graphemeSafeEnd(text, maxCodeUnits);
  let end = graphemeEnd > 0 ? graphemeEnd : maxCodeUnits;
  let osc8CloseSuffix = '';
  let sgrActive = false;
  let index = text.indexOf('\u001B');
  while (index >= 0 && index < end) {
    const sequenceEnd = ansiSequenceEnd(text, index);
    if (sequenceEnd === undefined || sequenceEnd > end) {
      end = index;
      break;
    }
    const sequence = text.slice(index, sequenceEnd);
    const osc8Close = osc8CloseAfterSequence(sequence);
    if (osc8Close !== undefined) osc8CloseSuffix = osc8Close ?? '';
    sgrActive = sgrActiveAfterSequence(sequence, sgrActive);
    index = text.indexOf('\u001B', sequenceEnd);
  }
  const codePoint = text.codePointAt(end - 1);
  if (codePoint !== undefined && codePoint > 0xffff) end -= 1;
  return `${text.slice(0, end)}${osc8CloseSuffix}${sgrActive ? '\u001B[0m' : ''}`;
}

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function graphemeSafeEnd(text: string, end: number): number {
  let boundary = 0;
  for (const { index, segment } of graphemeSegmenter.segment(text)) {
    if (index + segment.length > end) break;
    boundary = index + segment.length;
  }
  return boundary;
}

function osc8CloseAfterSequence(sequence: string): string | null | undefined {
  if (!sequence.startsWith('\u001B]8;')) return undefined;
  const terminator = sequence.endsWith('\u0007') ? '\u0007' : '\u001B\\';
  const body = sequence.slice(4, sequence.length - terminator.length);
  const separatorIndex = body.indexOf(';');
  if (separatorIndex < 0) return undefined;
  return body.slice(separatorIndex + 1).length > 0 ? `\u001B]8;;${terminator}` : null;
}

function sgrActiveAfterSequence(sequence: string, active: boolean): boolean {
  if (!sequence.startsWith('\u001B[') || !sequence.endsWith('m')) return active;
  const body = sequence.slice(2, -1);
  if (body.length === 0) return false;
  for (const param of body.split(';')) {
    active = param !== '' && Number(param) !== 0;
  }
  return active;
}

function ansiSequenceEnd(text: string, start: number): number | undefined {
  if (text[start] !== '\u001B') return undefined;
  const kind = text[start + 1];
  if (kind === undefined) return undefined;
  if (kind === '[') {
    for (let index = start + 2; index < text.length; index += 1) {
      const ch = text.charAt(index);
      if (ch >= '@' && ch <= '~') return index + 1;
    }
    return undefined;
  }
  if (kind === ']' || kind === '_') {
    for (let index = start + 2; index < text.length; index += 1) {
      if (text[index] === '\u0007') return index + 1;
      if (text[index] === '\u001B' && text[index + 1] === '\\') return index + 2;
    }
    return undefined;
  }
  let index = start + 1;
  while (index < text.length) {
    const ch = text.charAt(index);
    if (ch >= ' ' && ch <= '/') {
      index += 1;
      continue;
    }
    return ch >= '0' && ch <= '~' ? index + 1 : undefined;
  }
  return undefined;
}

function isTerminalPhase(phase: AgentSwarmPhase): boolean {
  return phase === 'completed' || phase === 'failed' || phase === 'cancelled';
}

function terminalPhaseElapsedMs(member: AgentSwarmMember, nowMs: number): number {
  const startedAtMs = member.phase === 'completed'
    ? member.completedAtMs
    : member.phase === 'failed'
      ? member.failedAtMs
      : undefined;
  return startedAtMs === undefined ? 0 : Math.max(0, nowMs - startedAtMs);
}

export function agentSwarmItemsFromArgs(args: Record<string, unknown>): string[] {
  const items = args['items'];
  if (!Array.isArray(items)) return [];
  return items.map(String);
}

function agentSwarmResumeItemsFromArgs(args: Record<string, unknown>): string[] {
  const resumeAgentIds = args['resume_agent_ids'];
  if (
    typeof resumeAgentIds !== 'object' ||
    resumeAgentIds === null ||
    Array.isArray(resumeAgentIds)
  ) {
    return [];
  }
  return Object.keys(resumeAgentIds).map(() => t(RESUMED_ITEM_LABEL));
}

function agentSwarmWorkItemsStartedFromArguments(argumentsText: string): boolean {
  return /"items"\s*:/.test(argumentsText) || /"resume_agent_ids"\s*:/.test(argumentsText);
}

export function agentSwarmPartialItemsFromArguments(argumentsText: string): string[] {
  const match = /"items"\s*:\s*\[/.exec(argumentsText);
  if (match === null) return [];
  const items: string[] = [];
  for (let i = match.index + match[0].length; i < argumentsText.length; i += 1) {
    const ch = argumentsText[i];
    if (ch === ']') return items;
    if (ch !== '"') continue;

    const parsed = parsePartialJsonString(argumentsText, i + 1);
    items.push(parsed.value);
    if (parsed.closed) {
      i = parsed.nextIndex;
      continue;
    }
    return items;
  }
  return items;
}

function agentSwarmPartialResumeItemsFromArguments(argumentsText: string): string[] {
  const match = /"resume_agent_ids"\s*:\s*\{/.exec(argumentsText);
  if (match === null) return [];
  return Array.from(
    { length: countPartialJsonObjectEntries(argumentsText, match.index + match[0].length) },
    () => t(RESUMED_ITEM_LABEL),
  );
}

export function agentSwarmDescriptionFromArgs(args: Record<string, unknown>): string {
  const description = args['description'];
  return typeof description === 'string' ? description : '';
}

function agentSwarmPromptTemplateFromArgs(args: Record<string, unknown>): string {
  const promptTemplate = args['prompt_template'];
  return typeof promptTemplate === 'string' ? promptTemplate : '';
}

function agentSwarmPartialPromptTemplateFromArguments(argumentsText: string): string {
  const match = /"prompt_template"\s*:\s*"/.exec(argumentsText);
  if (match === null) return '';
  return parsePartialJsonString(argumentsText, match.index + match[0].length).value;
}

export function agentSwarmResultSummaryFromOutput(output: string): AgentSwarmResultSummary {
  const statuses = parseAgentSwarmResultStatuses(output);
  let completed = 0;
  let failed = 0;
  let aborted = 0;
  for (const status of statuses) {
    if (status.status === 'completed') completed += 1;
    if (status.status === 'failed') failed += 1;
    if (status.status === 'cancelled') aborted += 1;
  }
  return {
    completed,
    failed,
    aborted,
    parsed: statuses.length > 0,
  };
}

export function isAgentSwarmRejection(output: string): boolean {
  return (
    !/\b(?:aborted|cancelled|interrupted)\b/i.test(output) &&
    !agentSwarmResultSummaryFromOutput(output).parsed
  );
}

function parseAgentSwarmResultStatuses(output: string): AgentSwarmResultStatus[] {
  const xmlStatuses = parseAgentSwarmXmlResultStatuses(output);
  if (xmlStatuses.length > 0) return xmlStatuses;
  return parseAgentSwarmLegacyResultStatuses(output);
}

function forEachSubagentTag<T>(
  output: string,
  callback: (attrs: string, body: string, index: number) => T | undefined,
): T[] {
  const result: T[] = [];
  const tagPattern = /<subagent\b([^>]*)>/g;
  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = tagPattern.exec(output)) !== null) {
    const attrs = match[1] ?? '';
    const closeIndex = output.indexOf('</subagent>', tagPattern.lastIndex);
    if (closeIndex < 0) break;
    const body = output.slice(tagPattern.lastIndex, closeIndex);
    index += 1;
    const value = callback(attrs, body, index);
    if (value !== undefined) result.push(value);
    tagPattern.lastIndex = closeIndex + '</subagent>'.length;
  }
  return result;
}

function parseAgentSwarmXmlResultStatuses(output: string): AgentSwarmResultStatus[] {
  return forEachSubagentTag(output, (attrs, body, tagIndex) => {
    const explicitIndex = Number(xmlAttribute(attrs, 'index'));
    const index =
      Number.isInteger(explicitIndex) && explicitIndex > 0 ? explicitIndex : tagIndex;
    const outcome = xmlAttribute(attrs, 'outcome');
    if (
      outcome !== 'completed' &&
      outcome !== 'failed' &&
      outcome !== 'aborted' &&
      outcome !== 'cancelled'
    ) {
      return undefined;
    }
    return {
      index,
      status: outcome === 'aborted' || outcome === 'cancelled' ? 'cancelled' : outcome,
      completedText: outcome === 'completed' ? body : undefined,
      failureText: outcome === 'failed' ? body : undefined,
    };
  });
}

function xmlAttribute(attrs: string, name: string): string | undefined {
  const match = new RegExp(`\\b${name}="([^"]*)"`).exec(attrs);
  return match?.[1];
}

function forEachAgentBlock<T>(
  output: string,
  callback: (block: string, index: number) => T | undefined,
): T[] {
  const result: T[] = [];
  for (const block of output.split(/\n(?=\[agent \d+\]\n)/)) {
    const indexMatch = /^\[agent (\d+)\]$/m.exec(block);
    if (indexMatch === null) continue;
    const value = callback(block, Number(indexMatch[1]));
    if (value !== undefined) result.push(value);
  }
  return result;
}

function parseAgentSwarmLegacyResultStatuses(output: string): AgentSwarmResultStatus[] {
  return forEachAgentBlock(output, (block, index) => {
    const statusMatch = /^status: (completed|failed|aborted|cancelled)$/m.exec(block);
    if (statusMatch === null) return undefined;
    const status = statusMatch[1] as 'completed' | 'failed' | 'aborted' | 'cancelled';
    return {
      index,
      status: status === 'aborted' || status === 'cancelled' ? 'cancelled' : status,
      completedText: status === 'completed' ? parseAgentSwarmCompletedText(block) : undefined,
      failureText: status === 'failed' ? parseAgentSwarmFailureText(block) : undefined,
    };
  });
}

function parseAgentSwarmCompletedText(block: string): string | undefined {
  const marker = '\n[summary]\n';
  const markerIndex = block.indexOf(marker);
  if (markerIndex < 0) return undefined;
  return normalizeFinalOutputText(block.slice(markerIndex + marker.length));
}

function parseAgentSwarmFailureText(block: string): string | undefined {
  const match = /^subagent error:\s*([\s\S]*)$/m.exec(block);
  if (match === null) return undefined;
  return normalizeFailureText(match[1]);
}

function textGridLayout(
  columns: number,
  rows: number,
  cellWidth: number,
  gapWidth: number,
  idWidth: number,
): AgentSwarmGridLayout {
  return {
    renderText: true,
    barCells: barCellsForTextCellWidth(cellWidth, idWidth),
    columns,
    rows,
    cellWidth,
    columnGap: gapWidth,
    leftPadding: 0,
  };
}

export function calculateAgentSwarmGridLayout(
  input: AgentSwarmGridLayoutInput,
): AgentSwarmGridLayout {
  const count = Math.max(0, Math.floor(input.count));
  const width = Math.max(0, Math.floor(input.width));
  const height = Math.max(0, Math.floor(input.height));
  const idWidth = agentSwarmGridIdWidth(count);

  if (count === 0) {
    return {
      renderText: true,
      barCells: 1,
      columns: 0,
      rows: 0,
      cellWidth: 0,
      columnGap: 0,
      leftPadding: 0,
    };
  }

  const textGapWidth = visibleWidth(CELL_GAP);
  const compactGapWidth = textGapWidth;
  const textColumns = columnsForCellWidth(width, count, TEXT_CELL_PREFERRED_WIDTH, textGapWidth);
  const textRows = rowsForColumns(count, textColumns);
  const textCellWidth = gridCellWidth(width, textColumns, textGapWidth);
  if (textRows <= height && textCellWidth >= minTextCellWidth(idWidth)) {
    return textGridLayout(textColumns, textRows, textCellWidth, textGapWidth, idWidth);
  }
  const targetTextColumns = height <= 0 ? count : Math.min(count, Math.ceil(count / height));
  const targetTextCellWidth = gridCellWidth(width, targetTextColumns, textGapWidth);
  const targetTextRows = rowsForColumns(count, targetTextColumns);
  if (height > 0 && targetTextRows <= height && targetTextCellWidth >= minTextCellWidth(idWidth)) {
    return textGridLayout(targetTextColumns, targetTextRows, targetTextCellWidth, textGapWidth, idWidth);
  }

  const compactColumns = compactColumnsForLayout(width, count, height, idWidth, compactGapWidth);
  const compactCellWidthBudget = gridCellWidth(width, compactColumns, compactGapWidth);
  const compactBarCells = compactBarCellsForCellWidth(compactCellWidthBudget, idWidth);
  const compactActualCellWidth = compactCellWidth(idWidth, compactBarCells);
  return {
    renderText: false,
    barCells: compactBarCells,
    columns: compactColumns,
    rows: rowsForColumns(count, compactColumns),
    cellWidth: compactActualCellWidth,
    columnGap: compactGapWidth,
    leftPadding: 0,
  };
}

export function agentSwarmGridHeightForTerminalRows(
  rows: number | undefined,
  followingRows = 0,
): number | undefined {
  if (rows === undefined || !Number.isFinite(rows)) return undefined;
  const rowsAfterSwarm = Number.isFinite(followingRows)
    ? Math.max(0, Math.floor(followingRows))
    : 0;
  return Math.max(0, Math.floor(rows) - rowsAfterSwarm - AGENT_SWARM_NON_GRID_LINES);
}

function agentSwarmGridIdWidth(count: number): number {
  return Math.max(3, String(Math.max(1, count)).length);
}

function columnsForCellWidth(
  width: number,
  count: number,
  cellWidth: number,
  gapWidth: number,
): number {
  if (count <= 1) return count <= 0 ? 0 : 1;
  const columns = Math.floor((width + gapWidth) / (Math.max(1, cellWidth) + gapWidth));
  return Math.max(1, Math.min(count, columns));
}

function rowsForColumns(count: number, columns: number): number {
  if (count <= 0) return 0;
  return Math.ceil(count / Math.max(1, columns));
}

function gridCellWidth(width: number, columns: number, gapWidth: number): number {
  if (columns <= 0) return 0;
  return Math.max(
    1,
    Math.floor((width - gapWidth * Math.max(0, columns - 1)) / columns),
  );
}

function minTextCellWidth(idWidth: number): number {
  return idWidth + TEXT_BRAILLE_BAR_MIN_WIDTH + 4 + MIN_LABEL_WIDTH;
}

function barCellsForTextCellWidth(cellWidth: number, idWidth: number): number {
  const fixedWidth = idWidth + 1 + 2 + 1 + MIN_LABEL_WIDTH;
  const availableForBar = cellWidth - fixedWidth;
  return availableForBar >= TEXT_BRAILLE_BAR_MIN_WIDTH
    ? Math.min(BRAILLE_BAR_MAX_WIDTH, availableForBar)
    : TEXT_BRAILLE_BAR_MIN_WIDTH;
}

function compactColumnsForLayout(
  width: number,
  count: number,
  height: number,
  idWidth: number,
  gapWidth: number,
): number {
  const maxColumns = columnsForCellWidth(width, count, compactCellWidth(idWidth, 1), gapWidth);
  if (height <= 0) return maxColumns;
  const targetColumns = Math.min(count, Math.ceil(count / height));
  return Math.max(1, Math.min(targetColumns, maxColumns));
}

function compactBarCellsForCellWidth(cellWidth: number, idWidth: number): number {
  return Math.max(
    1,
    cellWidth - compactFixedWidth(idWidth) - COMPACT_TERMINAL_MARK_WIDTH,
  );
}

function compactCellWidth(idWidth: number, barCells: number): number {
  return compactFixedWidth(idWidth) + Math.max(1, barCells) + COMPACT_TERMINAL_MARK_WIDTH;
}

function compactFixedWidth(idWidth: number): number {
  return idWidth + 1 + 2;
}

function summarizeSnapshots(snapshots: readonly AgentSwarmSnapshot[]): AgentSwarmSummary {
  let completed = 0;
  let failed = 0;
  let cancelled = 0;
  for (const snapshot of snapshots) {
    if (snapshot.phase === 'completed') completed += 1;
    if (snapshot.phase === 'failed') failed += 1;
    if (snapshot.phase === 'cancelled') cancelled += 1;
  }
  return {
    active: snapshots.length - completed - failed - cancelled,
    completed,
    failed,
    cancelled,
  };
}

function brailleCells(
  ticks: number,
  phase: Exclude<AgentSwarmPhase, 'pending'>,
  width: number,
  phaseElapsedMs: number,
  cancelledPaint: Paint,
  colors: ColorPalette,
): Glyph[] {
  const innerWidth = Math.max(1, width);
  if (phase === 'failed') {
    const redCellCount = Math.ceil(
      completedDisplayTicks(ticks, innerWidth, phaseElapsedMs) / BRAILLE_LEVELS.length,
    );
    const placeholder: Paint = { literal: darkenRedHexColor(colors.error) };
    return brailleTicks(ticks, innerWidth, 'error', (cellIndex) =>
      cellIndex < redCellCount ? placeholder : 'textDim');
  }
  const displayTicks = phase === 'completed' ? completedDisplayTicks(ticks, innerWidth, phaseElapsedMs) : ticks;
  if (phase === 'cancelled') {
    return brailleTicks(displayTicks, innerWidth, cancelledPaint, () => cancelledPaint);
  }
  const colorMap: Record<Exclude<AgentSwarmPhase, 'pending' | 'failed' | 'cancelled'>, ColorToken> = {
    queued: 'textDim',
    suspended: 'textDim',
    running: 'success',
    completed: 'success',
  };
  return brailleTicks(displayTicks, innerWidth, colorMap[phase]);
}

function bracketBar(content: string, colors: ColorPalette): string {
  const bracket = fgHex(colors.textMuted);
  return bracket('[') + content + bracket(']');
}

function phaseColor(phase: AgentSwarmPhase): ColorToken {
  const map: Record<AgentSwarmPhase, ColorToken> = {
    pending: 'textDim',
    queued: 'textDim',
    suspended: 'textDim',
    running: 'textDim',
    completed: 'success',
    failed: 'error',
    cancelled: 'warning',
  };
  return map[phase];
}

interface StatusBarCount {
  readonly phase: StatusBarPhase;
  readonly count: number;
}

function renderStatusPipBar(
  members: readonly AgentSwarmMember[],
  width: number,
  colors: ColorPalette,
): string {
  return statusBarSegments(members, width)
    .map((segment) => fgHex(colors[segment.paint])(STATUS_BAR_CHAR.repeat(segment.width)))
    .join('');
}

function statusBarSegments(members: readonly AgentSwarmMember[], width: number): StatusSegment[] {
  const safeWidth = Math.max(1, width);
  const counts = statusBarCounts(members);
  if (counts.length === 0) return [{ width: safeWidth, paint: 'textMuted' }];

  const segmentWidths = allocateSegmentWidths(counts.map((entry) => entry.count), safeWidth);
  return counts.flatMap((entry, index) => {
    const segmentWidth = segmentWidths[index] ?? 0;
    return segmentWidth > 0 ? [{ width: segmentWidth, paint: statusBarColor(entry.phase) }] : [];
  });
}

function renderStatusLabel(label: string, color: string): string {
  return ` ${fgHex(color)(label)}`;
}

function activityPrefixForTotalStatus(status: TotalStatus, colors: ColorPalette): string {
  const mark = TOTAL_STATUS_MARKS[status];
  return mark.length > 0
    ? ` ${fgHex(colors[totalStatusColor(status)])(mark)}`
    : ACTIVITY_SPINNER_PLACEHOLDER;
}

function statusBarCounts(members: readonly AgentSwarmMember[]): StatusBarCount[] {
  const counts = new Map<StatusBarPhase, number>();
  for (const member of members) {
    const phase = statusBarPhase(member.phase);
    counts.set(phase, (counts.get(phase) ?? 0) + 1);
  }
  return STATUS_BAR_ORDER.flatMap((phase) => {
    const count = counts.get(phase) ?? 0;
    return count > 0 ? [{ phase, count }] : [];
  });
}

function statusBarPhase(phase: AgentSwarmPhase): StatusBarPhase {
  const map: Record<AgentSwarmPhase, StatusBarPhase> = {
    pending: 'queued',
    queued: 'queued',
    suspended: 'suspended',
    running: 'working',
    completed: 'completed',
    failed: 'failed',
    cancelled: 'cancelled',
  };
  return map[phase];
}

function statusBarColor(phase: StatusBarPhase): ColorToken {
  const map: Record<StatusBarPhase, ColorToken> = {
    queued: 'textMuted',
    working: 'primary',
    suspended: 'textMuted',
    completed: 'success',
    failed: 'error',
    cancelled: 'warning',
  };
  return map[phase];
}

function totalStatus(
  members: readonly AgentSwarmMember[],
  force: { readonly failed: boolean; readonly aborted: boolean },
): TotalStatus {
  if (force.aborted) return 'aborted';
  const phases = new Set(members.map((m) => m.phase));
  const hasActive = phases.has('pending') || phases.has('queued') || phases.has('suspended') || phases.has('running');
  if (!hasActive && members.length > 0) {
    if (phases.has('cancelled')) return 'aborted';
    if (phases.has('completed')) return 'completed';
    return 'failed';
  }
  if (force.failed) return 'failed';
  if (phases.has('suspended') && !phases.has('running')) return 'suspended';
  return 'working';
}

function totalStatusLabel(status: TotalStatus): string {
  const map: Record<TotalStatus, LocalizedText> = {
    working: WORKING_LABEL,
    completed: COMPLETED_LABEL,
    suspended: SUSPENDED_LABEL,
    failed: FAILED_LABEL,
    aborted: ABORTED_LABEL,
  };
  return t(map[status]);
}

function totalStatusColor(status: TotalStatus): ColorToken {
  const map: Record<TotalStatus, ColorToken> = {
    working: 'success',
    completed: 'success',
    suspended: 'textDim',
    failed: 'error',
    aborted: 'warning',
  };
  return map[status];
}

function totalStatusLabelColor(
  status: TotalStatus,
  members: readonly AgentSwarmMember[],
): ColorToken {
  if (status === 'working' && !members.some((member) => member.phase === 'completed')) {
    return 'primary';
  }
  return totalStatusColor(status);
}

function allocateSegmentWidths(counts: readonly number[], width: number): number[] {
  const total = counts.reduce((sum, count) => sum + count, 0);
  if (total <= 0 || width <= 0) return counts.map(() => 0);

  const exact = counts.map((count) => count * width / total);
  const widths = exact.map(Math.floor);
  let remaining = width - widths.reduce((sum, value) => sum + value, 0);
  const order = exact
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .toSorted((a, b) => b.fraction - a.fraction || a.index - b.index);

  for (const entry of order) {
    if (remaining <= 0) break;
    widths[entry.index] = (widths[entry.index] ?? 0) + 1;
    remaining -= 1;
  }
  return widths;
}

function cellView(
  member: AgentSwarmMember,
  snapshot: AgentSwarmSnapshot,
  layout: AgentSwarmGridLayout,
  displayTicks: number,
  colors: ColorPalette,
): CellView {
  if (snapshot.phase === 'pending') {
    const itemText = collapseWhitespace(member.itemText);
    return { kind: 'label', label: { mark: '', text: itemText.length > 0 ? itemText : QUEUED_LABEL, paint: 'textDim' } };
  }
  if (snapshot.phase === 'cancelled' && snapshot.ticks <= 0) {
    return { kind: 'label', label: cancelledCellLabel(member) };
  }
  if (layout.renderText && snapshot.phase === 'queued' && snapshot.ticks <= 0) {
    return { kind: 'label', label: { mark: '', text: QUEUED_LABEL, paint: 'textDim' } };
  }
  const bar = brailleCells(
    displayTicks,
    snapshot.phase,
    layout.barCells,
    snapshot.phaseElapsedMs,
    literalOr(member.cancelledBarColor, 'warning'),
    colors,
  );
  if (!layout.renderText) return { kind: 'compact', bar, mark: compactTerminalMark(member, snapshot.phase) };
  return { kind: 'text', bar, label: cellLabel(member, snapshot) };
}

function cellLabel(member: AgentSwarmMember, snapshot: AgentSwarmSnapshot): CellLabel {
  if (snapshot.phase === 'running') {
    const latestLine = latestNonEmptyLine(snapshot.latestModelText);
    return { mark: '', text: runningCellLabelText(member, latestLine), paint: 'textDim' };
  }
  if (snapshot.phase === 'failed' && member.failureText !== undefined) {
    return { mark: FAILURE_MARK, text: member.failureText, paint: 'error' };
  }
  if (snapshot.phase === 'completed') {
    const finalText = normalizeFinalOutputText(
      member.completedText ?? latestNonEmptyLine(snapshot.latestModelText),
    );
    return finalText === undefined
      ? { mark: SUCCESS_MARK.trimEnd(), text: '', paint: 'success' }
      : { mark: SUCCESS_MARK, text: finalText, paint: 'success' };
  }
  if (snapshot.phase === 'cancelled') return cancelledCellLabel(member);
  return { mark: '', text: PHASE_LABELS[snapshot.phase], paint: phaseColor(snapshot.phase) };
}

function runningCellLabelText(member: AgentSwarmMember, latestLine: string): CellText {
  const itemText = collapseWhitespace(member.itemText);
  const text = latestLine.length > 0 ? latestLine : itemText;
  return text.length > 0 ? text : PHASE_LABELS.running;
}

function cancelledCellLabel(member: AgentSwarmMember): CellLabel {
  return {
    mark: CANCELLED_MARK,
    markPaint: literalOr(member.cancelledMarkColor, 'warning'),
    text: member.cancelledLabelText ?? ABORTED_LABEL,
    paint: literalOr(member.cancelledLabelColor, 'warning'),
  };
}

function compactTerminalMark(member: AgentSwarmMember, phase: AgentSwarmPhase): Glyph | undefined {
  if (phase === 'completed') return { char: SUCCESS_MARK.trimEnd(), paint: 'success' };
  if (phase === 'failed') return { char: FAILURE_MARK.trimEnd(), paint: 'error' };
  if (phase === 'cancelled') {
    return { char: CANCELLED_MARK.trimEnd(), paint: literalOr(member.cancelledMarkColor, 'warning') };
  }
  return undefined;
}

function shownText(text: CellText): string {
  return typeof text === 'string' ? text : t(text);
}

function renderCellLabel(label: CellLabel, width: number, colors: ColorPalette): string {
  const style = fgHex(hexOf(label.paint, colors));
  const labelText = shownText(label.text);
  const text = label.markPaint === undefined
    ? style(label.mark + labelText)
    : fgHex(hexOf(label.markPaint, colors))(label.mark) + style(labelText);
  return truncateToWidth(text, width, style('…'));
}

function literalOr(hex: string | undefined, token: ColorToken): Paint {
  return hex === undefined ? token : { literal: hex };
}

function hexOf(paint: Paint, colors: ColorPalette): string {
  return typeof paint === 'string' ? colors[paint] : paint.literal;
}

function styleColorOf(paint: Paint): StyleColor {
  return typeof paint === 'string' ? themeColor(paint) : parseColor(paint.literal);
}

function truncateStartToWidth(text: string, width: number): string {
  if (visibleWidth(text) <= width) return text;
  const ellipsis = '…';
  const ellipsisWidth = visibleWidth(ellipsis);
  if (width <= ellipsisWidth) return truncateToWidth(ellipsis, width);

  const targetWidth = width - ellipsisWidth;
  const segments = Array.from(text);
  let tail = '';
  let tailWidth = 0;
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index] ?? '';
    const segmentWidth = visibleWidth(segment);
    if (tailWidth + segmentWidth > targetWidth) break;
    tail = segment + tail;
    tailWidth += segmentWidth;
  }
  return ellipsis + tail;
}

function collapseWhitespace(text: string): string {
  return text.replaceAll(/\s+/g, ' ').trim();
}

function normalizeFailureText(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  const nestedFailureText = nestedAgentSwarmFailureText(text);
  const normalized = stripAgentSwarmPrefix(collapseWhitespace(nestedFailureText ?? text));
  return normalized.length > 0 ? normalized : undefined;
}

function nestedAgentSwarmFailureText(text: string): string | undefined {
  const xmlFailureText = nestedAgentSwarmXmlFailureText(text);
  if (xmlFailureText !== undefined) return nestedAgentSwarmFailureText(xmlFailureText) ?? xmlFailureText;

  if (!/^\s*agent_swarm:\s*failed\b/m.test(text)) return undefined;
  const match = /^\s*subagent error:\s*([\s\S]*?)(?=\n\[agent \d+\]\n|$)/m.exec(text);
  if (match === null) return undefined;
  const failureText = match[1];
  if (failureText === undefined) return undefined;
  return nestedAgentSwarmFailureText(failureText) ?? failureText;
}

function nestedAgentSwarmXmlFailureText(text: string): string | undefined {
  if (!/<agent_swarm_result\b/.test(text)) return undefined;
  const failed = parseAgentSwarmXmlResultStatuses(text).find((entry) => {
    return entry.status === 'failed' && entry.failureText !== undefined;
  });
  return failed?.failureText;
}

function stripAgentSwarmPrefix(text: string): string {
  return text.replace(/^agent_swarm:\s*(?:failed|completed)?\s*/i, '').trim();
}

function normalizeFinalOutputText(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  const normalized = collapseWhitespace(text);
  return normalized.length > 0 ? normalized : undefined;
}

function latestNonEmptyLine(text: string): string {
  const lines = text.split(/\r?\n/);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = collapseWhitespace(lines[index] ?? '');
    if (line.length > 0) return line;
  }
  return '';
}

function countPartialJsonObjectEntries(text: string, startIndex: number): number {
  let count = 0;
  let expectKey = true;
  for (let i = startIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '}') return count;
    if (ch === ',') {
      expectKey = true;
      continue;
    }
    if (ch !== '"') continue;

    const parsed = parsePartialJsonString(text, i + 1);
    if (expectKey) {
      if (parsed.closed || parsed.value.length > 0) count += 1;
      expectKey = false;
    }
    if (!parsed.closed) return count;
    i = parsed.nextIndex;
  }
  return count;
}

function parsePartialJsonString(
  text: string,
  startIndex: number,
): { value: string; closed: boolean; nextIndex: number } {
  let value = '';
  for (let i = startIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '"') return { value, closed: true, nextIndex: i };
    if (ch !== '\\') {
      value += ch;
      continue;
    }

    const escaped = text[i + 1];
    if (escaped === undefined) return { value, closed: false, nextIndex: i };
    switch (escaped) {
      case 'n': value += '\n'; break;
      case 't': value += '\t'; break;
      case 'r': value += '\r'; break;
      case 'b': value += '\b'; break;
      case 'f': value += '\f'; break;
      case '"':
      case '\\':
      case '/':
        value += escaped;
        break;
      case 'u': {
        const hex = text.slice(i + 2, i + 6);
        if (hex.length < 4) return { value, closed: false, nextIndex: i };
        const code = Number.parseInt(hex, 16);
        if (Number.isNaN(code)) return { value, closed: false, nextIndex: i };
        value += String.fromCodePoint(code);
        i += 4;
        break;
      }
      default:
        value += escaped;
    }
    i += 1;
  }
  return { value, closed: false, nextIndex: text.length };
}

function padAnsi(text: string, width: number): string {
  const truncated = truncateToWidth(text, width);
  return truncated + ' '.repeat(Math.max(0, width - visibleWidth(truncated)));
}

function cellCacheKeyEquals(a: AgentSwarmCellCacheKey, b: AgentSwarmCellCacheKey): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

function completedDisplayTicks(ticks: number, width: number, phaseElapsedMs: number): number {
  const fullBarTicks = width * BRAILLE_LEVELS.length;
  if (ticks >= fullBarTicks) return fullBarTicks;
  const fillProgress = Math.max(0, Math.min(1, phaseElapsedMs / COMPLETE_FILL_MS));
  return Math.min(fullBarTicks, Math.ceil(ticks + (fullBarTicks - ticks) * fillProgress));
}

function darkenRedHexColor(hex: string): string {
  return darkenHexColor(
    hex,
    FAILED_PLACEHOLDER_RED_FACTOR,
    FAILED_PLACEHOLDER_NON_RED_FACTOR,
    FAILED_PLACEHOLDER_NON_RED_FACTOR,
  );
}

function cancelledLabelColor(colors: ColorPalette): string {
  return darkenHexColor(colors.warning, CANCELLED_LABEL_DARKEN_FACTOR);
}

function darkenHexColor(
  hex: string,
  redFactor: number,
  greenFactor = redFactor,
  blueFactor = redFactor,
): string {
  const match = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(hex);
  if (match === null) return hex;
  const darken = (channel: string, factor: number): string =>
    Math.max(0, Math.min(255, Math.round(Number.parseInt(channel, 16) * factor)))
      .toString(16)
      .padStart(2, '0');
  return `#${darken(match[1]!, redFactor)}${darken(match[2]!, greenFactor)}${darken(
    match[3]!,
    blueFactor,
  )}`;
}

function brailleTicks(
  ticks: number,
  width: number,
  filled: Paint,
  emptyForCell: (cellIndex: number) => Paint = () => 'textDim',
): Glyph[] {
  const dotsPerCell = BRAILLE_LEVELS.length;
  const cycleSize = width * dotsPerCell;
  const safeTicks = Math.max(0, Math.ceil(ticks));
  const completedCycles = Math.floor(safeTicks / cycleSize);
  const cycleTicks = safeTicks % cycleSize;
  const activeCells = cycleTicks === 0 ? 0 : Math.ceil(cycleTicks / dotsPerCell);
  const separatorIndex = completedCycles > 0 && activeCells > 0 && activeCells < width
    ? activeCells
    : -1;

  return Array.from({ length: width }, (_cell, i): Glyph => {
    if (i === separatorIndex) return { char: BRAILLE_RIGHT_COLUMN_FULL, paint: filled };
    const cellStart = i * dotsPerCell;
    const countThisCycle = Math.max(0, Math.min(dotsPerCell, cycleTicks - cellStart));
    const count = countThisCycle > 0 ? countThisCycle : completedCycles > 0 ? dotsPerCell : 0;
    return count === 0
      ? { char: BRAILLE_EMPTY, paint: emptyForCell(i) }
      : { char: BRAILLE_LEVELS[count - 1]!, paint: filled };
  });
}

function chalkRuns(glyphs: readonly Glyph[], colors: ColorPalette): string {
  const runs: { color: string; text: string }[] = [];
  for (const glyph of glyphs) {
    const color = hexOf(glyph.paint, colors);
    const last = runs.at(-1);
    if (last?.color === color) last.text += glyph.char;
    else runs.push({ color, text: glyph.char });
  }
  return runs.map((run) => fgHex(run.color)(run.text)).join('');
}

function snapshotOf(member: AgentSwarmMember, nowMs: number): AgentSwarmSnapshot {
  return {
    phase: member.phase,
    ticks: member.ticks,
    latestModelText: member.latestModelText,
    phaseElapsedMs: terminalPhaseElapsedMs(member, nowMs),
  };
}

function titleGlyphs(): Span[] {
  const chars = Array.from(AGENT_SWARM_TITLE);
  return chars.map((char, index) => {
    const span = new Span(char);
    const ratio = Math.min(1, (index / (chars.length - 1)) * AGENT_SWARM_TITLE_ACCENT_BIAS);
    Object.assign(span.style, {
      bold: true,
      color: colorMix(themeColor('primary'), themeColor('accent'), ratio),
      userSelect: 'none',
    });
    return span;
  });
}

function scrollViewAround(element: Element): ScrollView | undefined {
  for (let at = element.parentElement; at !== null; at = at.parentElement) {
    if (at instanceof ScrollView) return at;
  }
  return undefined;
}

class AgentSwarmCell extends Box {
  private readonly id = new TextBlock();
  private readonly bar = new TextBlock();
  private readonly open = new Span('[');
  private readonly close = new Span(']');
  private readonly mark = new Span();
  private ticks: Span[] = [];
  private readonly label = new TextBlock();
  private readonly labelMark = new Span();
  private readonly labelText = new Span();

  constructor() {
    super();
    Object.assign(this.style, { flexDirection: 'row', flexShrink: 0, columnGap: 1 });
    this.id.style.flexShrink = 0;
    this.id.style.textWrap = 'nowrap';
    this.id.style.color = themeColor('primary');
    this.id.style.userSelect = 'none';
    this.id.style.pointerEvents = 'none';
    Object.assign(this.bar.style, { flexShrink: 0, textWrap: 'nowrap', userSelect: 'none' });
    this.open.style.color = themeColor('textMuted');
    this.close.style.color = themeColor('textMuted');
    this.bar.append(this.open, this.close, this.mark);
    Object.assign(this.label.style, {
      flexGrow: 1,
      flexBasis: 0,
      textWrap: 'nowrap',
      textOverflow: 'ellipsis',
    });
    this.labelMark.style.userSelect = 'none';
    this.labelMark.style.pointerEvents = 'none';
    this.label.append(this.labelMark, this.labelText);
    this.append(this.id, this.bar, this.label);
  }

  show(id: string, view: CellView, width: number): void {
    this.style.flexBasis = width;
    this.id.textContent = id;
    this.bar.hidden = view.kind === 'label';
    this.label.hidden = view.kind === 'compact';
    if (view.kind !== 'label') this.showBar(view.bar, view.kind === 'compact' ? view.mark : undefined);
    if (view.kind === 'compact') this.style.userSelect = undefined;
    else this.showLabel(view.label);
  }

  private showBar(cells: readonly Glyph[], mark: Glyph | undefined): void {
    if (this.ticks.length !== cells.length) {
      this.ticks = cells.map(() => new Span());
      this.bar.replaceChildren(this.open, ...this.ticks, this.close, this.mark);
    }
    for (const [index, cell] of cells.entries()) {
      const span = this.ticks[index]!;
      span.textContent = cell.char;
      span.style.color = styleColorOf(cell.paint);
    }
    this.mark.textContent = mark?.char ?? '';
    if (mark !== undefined) this.mark.style.color = styleColorOf(mark.paint);
  }

  private showLabel(label: CellLabel): void {
    const text = stripTerminalSequences(shownText(label.text));
    this.labelMark.textContent = label.mark;
    this.labelMark.style.color = styleColorOf(label.markPaint ?? label.paint);
    this.labelText.textContent = text;
    this.labelText.style.color = styleColorOf(label.paint);
    this.style.userSelect = typeof label.text === 'string' && text.length > 0 ? 'text' : undefined;
  }
}
