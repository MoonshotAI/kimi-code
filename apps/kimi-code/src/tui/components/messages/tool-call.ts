/**
 * Renders a tool call entry in the transcript.
 * Supports expand/collapse via Ctrl+O.
 */

import { isAbsolute, relative, sep } from 'node:path';

import type { TokenUsage } from '@moonshot-ai/kimi-code-sdk';
import {
  Container,
  Spacer,
  stripTerminalSequences,
  Text,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from '@moonshot-ai/pi-tui';
import type { Component, TUI } from '@moonshot-ai/pi-tui';
import chalk from 'chalk';

import { t } from '#/i18n';
import { isExperimentalFlagEnabled } from '#/tui/commands/experimental-flags';
import { Markdown } from '#/tui/components/markdown/markdown';
import {
  codeLineCount,
  highlightLines,
  highlightLinesWindow,
  langFromPath,
} from '#/tui/components/media/code-highlight';
import { renderDiffLinesClustered } from '#/tui/components/media/diff-preview';
import {
  BRAILLE_SPINNER_FRAMES,
  BRAILLE_SPINNER_INTERVAL_MS,
  COMMAND_PREVIEW_LINES,
  FOREGROUND_BASH_HINT_DELAY_MS,
  MAX_SUB_TOOL_ACTIVITIES,
  MESSAGE_INDENT,
  OUTCOME_MAX_LINES,
  RESULT_PREVIEW_LINES,
  SUBAGENT_TOOL_OUTPUT_MAX_CHARS,
  THINKING_PREVIEW_LINES,
} from '#/tui/constant/rendering';
import {
  STREAMING_ARGS_FIELD_RE,
  STREAMING_ARGS_PREVIEW_MAX_CHARS,
} from '#/tui/constant/streaming';
import {
  FAILURE_MARK,
  NOTIFY_USER_MARK,
  NOTIFY_USER_MARK_FOREGROUND,
  STATUS_BULLET,
  STATUS_DOT,
  SUCCESS_MARK,
} from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';
import { createMarkdownTheme } from '#/tui/theme/pi-tui-theme';
import type { Elapsed, ToolCallBlockData, ToolResultBlockData } from '#/tui/types';
import { appendStreamingArgsPreview } from '#/tui/utils/event-payload';
import { createMarkdownOptions } from '#/tui/utils/markdown-options';
import { decodeMcpToolName } from '#/tui/utils/mcp-tool-name';
import { notifyResultState } from '#/tui/utils/notify-result';
import { isRenderCacheEnabled } from '#/tui/utils/render-cache';
import { sanitizeShellOutput } from '#/tui/utils/shell-output';
import {
  formatByteSize,
  formatElapsed,
  formatSubagentContextTokens,
  formatSubagentTokens,
  formatTokens,
  lastNonEmptyLine,
  str,
  tailNonEmptyLines,
  tailPreviewText,
  tailSourceLines,
  usageTotal,
} from '#/tui/utils/tool-call-format';
import {
  SYSTEM_RENDER_CLOCK,
  type RenderClock,
  type RenderTimerHandle,
} from '#/utils/render-clock';

import { agentSwarmResultSummaryFromOutput } from './agent-swarm-progress';
import { PlanBoxComponent } from './plan-box';
import { ShellExecutionComponent } from './shell-execution';
import { chipText } from './tool-renderers/chip';
import { buildGoalToolHeader, isGoalToolName, parseGoalToolOutput } from './tool-renderers/goal';
import { searchNoticeOnly } from './tool-renderers/grep-output';
import { parseReadMediaOutput } from './tool-renderers/media';
import { nonEmptyLines, outcomeLine, outcomeRows } from './tool-renderers/outcome';
import {
  classifyPreflightFailure,
  isPreflightFailureOutput,
  preflightTitle,
} from './tool-renderers/preflight';
import { isGenericToolResult, pickResultRenderer } from './tool-renderers/registry';
import {
  isTodoListRead,
  TodoCardBody,
  todoCardHidesItems,
  todoListFromResult,
} from './tool-renderers/todo';
import { TruncatedOutputComponent, trimTrailingEmptyLines } from './tool-renderers/truncated';
import { CardOnly, isSpilledToolOutput } from './tool-renderers/types';
import { buildAdvisorHeader } from './tool-renderers/advisor';
import { buildWaitForHeader, parseWaitForOutput } from './tool-renderers/wait-for';
import {
  renderHeaderContent,
  TruncatedHeaderLine,
  type HeaderContent,
  type HeaderSegments,
} from './truncated-header-line';

const MAX_ARG_LENGTH = 60;
const MAX_SUB_TOOL_CALLS_SHOWN = 4;
// Cap the Agent `description` in the single-subagent header so a long prompt
// cannot wrap the header onto a second row and break the card's stable height.
const MAX_SUBAGENT_DESCRIPTION_LENGTH = 60;
const APPROVED_PLAN_MARKER = '## Approved Plan:';
const AUTO_APPROVED_PLAN_MARKER = '## Plan (auto-approved, not user-reviewed):';
const STREAMING_PROGRESS_INTERVAL_MS = 1000;
const ABORTED_MARK = '⊘';
const MAX_LIVE_OUTPUT_CHARS = 50_000;
/** The leading spacer and header every card starts with; the body follows them. */
const CARD_PREAMBLE_CHILDREN = 2;
// Prefix marking a bounded stream buffer that dropped its head (live tool
// output, child-agent stream text, sub-tool output); everything after it is
// the tail that survived.
const TAIL_TRUNCATION_MARKER = '[…truncated]\n';
// One shared reference: the header line compares segment styles by identity
// to keep its render cache across rebuilds, and the palette is read at call
// time so theme switches still apply.
const dimHeaderStyle = (text: string): string => currentTheme.dim(text);

const notifyTitleStyle = (text: string): string => currentTheme.boldFg('textStrong', text);

/** The prefix that marks a NotifyUser card: a primary bullet in fullscreen, else the Update badge. */
function notifyUserPrefix(fullscreen: boolean): string {
  if (fullscreen) return currentTheme.fg('primary', STATUS_BULLET);
  return `${currentTheme.bg(
    'primary',
    chalk.hex(NOTIFY_USER_MARK_FOREGROUND)(NOTIFY_USER_MARK),
  )} `;
}

/** The call's own arguments, with a streaming title/message filled in as it arrives. */
function notifyUserLiveArgs(toolCall: ToolCallBlockData): Record<string, unknown> {
  const stream = toolCall.streamingArguments;
  if (stream === undefined) return toolCall.args;
  return {
    ...toolCall.args,
    title: extractPartialStringField(stream, 'title') ?? toolCall.args['title'],
    message: extractPartialStringField(stream, 'message') ?? toolCall.args['message'],
  };
}

/** The card's title: the explicit `title`, else the message's first meaningful line. */
function notifyUserTitle(args: Record<string, unknown>): string {
  const title = stripTerminalSequences(str(args['title']))
    .replaceAll(/[\r\n]+/g, ' ')
    .trim();
  if (title.length > 0) return title;
  const firstLine = str(args['message'])
    .split(/\r\n|\r|\n/)
    .find((line) => line.trim().length > 0)
    ?.trim();
  if (firstLine === undefined) return '';
  return stripTerminalSequences(firstLine)
    .replace(/^[-*#>\s]+/, '')
    .replaceAll('**', '');
}

/** Delay before a long-running foreground Bash/Agent card advertises Ctrl+B. */
function getDetachHintText(): string {
  return t('tui.messages.toolCall.detachHint');
}

/** Keep only the tail of a bounded buffer, marking the dropped head with a truncation line. */
function tailCapped(text: string, maxChars: number): string {
  return text.length > maxChars
    ? `${TAIL_TRUNCATION_MARKER}${text.slice(text.length - maxChars)}`
    : text;
}

type SubagentTextKind = 'thinking' | 'text';
type SubagentPhase = 'queued' | 'spawning' | 'running' | 'done' | 'failed' | 'backgrounded';

interface NotifyUserHeaderContent extends HeaderSegments {
  readonly notifyUserTitle: string;
}

function isNotifyUserHeaderContent(content: HeaderContent): content is NotifyUserHeaderContent {
  return typeof content !== 'string' && 'notifyUserTitle' in content;
}

/**
 * The header of a NotifyUser card: an Update badge plus the notification's
 * title. Expanded, a long title wraps onto continuation rows instead of being
 * clipped, so the whole update stays readable without opening a dialog.
 */
class NotifyUserHeader extends TruncatedHeaderLine {
  private prefix = '';
  private title: string | undefined;
  private expanded = false;
  private expandedCache: { width: number; lines: string[] } | undefined;

  constructor(content: HeaderContent) {
    super(content);
    this.setText(content);
  }

  override setText(content: HeaderContent): void {
    if (isNotifyUserHeaderContent(content)) {
      this.prefix = content.head;
      this.title = content.notifyUserTitle;
    } else {
      this.prefix = '';
      this.title = undefined;
    }
    this.expandedCache = undefined;
    super.setText(content);
  }

  setExpanded(expanded: boolean): void {
    if (this.expanded === expanded) return;
    this.expanded = expanded;
    this.invalidate();
  }

  override invalidate(): void {
    this.expandedCache = undefined;
    super.invalidate();
  }

  override render(width: number): string[] {
    if (this.title === undefined || !this.expanded) return super.render(width);
    const safeWidth = Math.max(1, width);
    if (isRenderCacheEnabled() && this.expandedCache?.width === safeWidth) {
      return this.expandedCache.lines;
    }
    const firstPrefix = this.prefix;
    const firstWidth = Math.max(1, safeWidth - visibleWidth(firstPrefix));
    const continuationWidth = Math.max(1, safeWidth - visibleWidth(MESSAGE_INDENT));
    const first = wrapTextWithAnsi(this.title, firstWidth)[0] ?? '';
    const remainder = this.title.slice(first.length).trimStart();
    const continuation = remainder.length > 0 ? wrapTextWithAnsi(remainder, continuationWidth) : [];
    const lines = [first, ...continuation].map((row, index) =>
      truncateToWidth(
        `${index === 0 ? firstPrefix : MESSAGE_INDENT}${notifyTitleStyle(row)}`,
        safeWidth,
        '…',
      ),
    );
    if (isRenderCacheEnabled()) this.expandedCache = { width: safeWidth, lines };
    return lines;
  }
}

interface FinishedSubCall {
  readonly name: string;
  readonly args: Record<string, unknown>;
  readonly output: string;
  readonly isError: boolean;
}

interface OngoingSubCall {
  readonly name: string;
  readonly args: Record<string, unknown>;
  readonly streamingArguments?: string | undefined;
}

interface SubToolActivity {
  readonly id: string;
  name: string;
  args: Record<string, unknown>;
  phase: 'ongoing' | 'done' | 'failed';
  output?: string;
  readonly orderSeq: number;
}

/**
 * Immutable subagent state snapshot. `AgentGroupComponent` reads one-time
 * views via `ToolCallComponent.getSubagentSnapshot()` and renders its own
 * branch lines; `onSnapshotChange` notifies it when state changes.
 *
 * `latestActivity` priority, used only while running:
 *   1. latest ongoing sub-tool (`Using {name} ({keyArg})`)
 *   2. latest finished sub-tool (`Used {name} ({keyArg})`)
 *   3. last non-empty line from accumulated subagent text
 */
export interface ToolCallSubagentSnapshot {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly toolCallDescription: string;
  readonly agentName: string | undefined;
  /** Display name of the model the subagent is bound to, when known (live only). */
  readonly model?: string;
  /** Thinking effort, present only for concrete levels (on/off hidden). */
  readonly effort?: string;
  readonly phase: SubagentPhase | undefined;
  readonly toolCount: number;
  readonly elapsedSeconds: number | undefined;
  readonly tokens: number;
  readonly isError: boolean;
  readonly errorText: string | undefined;
  readonly latestActivity: string | undefined;
}

/**
 * Immutable Read tool state snapshot. `ReadGroupComponent` reads one-time
 * views via `ToolCallComponent.getReadSnapshot()` and sums lines for the group
 * header. `lines` is 0 while pending or failed, and the non-empty result line
 * count when done, matching the single-card chip.
 */
export interface ToolCallReadSnapshot {
  readonly toolCallId: string;
  readonly filePath: string | undefined;
  readonly phase: 'pending' | 'done' | 'failed';
  readonly lines: number;
}

function backgroundFailureMessage(
  status: 'completed' | 'failed' | 'timed_out' | 'killed' | 'lost' | undefined,
): string | undefined {
  switch (status) {
    case 'lost':
      return t('tui.messages.toolCall.backgroundLost');
    case 'killed':
      return t('tui.messages.toolCall.backgroundKilled');
    case 'timed_out':
      return t('tui.messages.toolCall.backgroundTimedOut');
    case 'failed':
      return t('tui.messages.toolCall.backgroundFailed');
    case 'completed':
    case undefined:
      return undefined;
  }
}

function extractApprovedPlan(output: string): string {
  const marker = output.includes(AUTO_APPROVED_PLAN_MARKER)
    ? AUTO_APPROVED_PLAN_MARKER
    : APPROVED_PLAN_MARKER;
  const markerIndex = output.indexOf(marker);
  if (markerIndex < 0) return '';
  return output.slice(markerIndex + marker.length).trim();
}

interface ExitPlanModeOutcome {
  readonly kind: 'approved' | 'auto_approved' | 'rejected';
  readonly chosen?: string;
  readonly feedback?: string;
  readonly path?: string;
}

const REJECT_PREFIX = 'User rejected the plan.';
const REJECT_FEEDBACK_PREFIX = 'User rejected the plan. Feedback:';
const APPROVED_OPTION_RE = /^User approved option "([^"]+)"\./;
const PLAN_REJECT_PREFIX = 'Plan rejected by user.';
const SELECTED_APPROACH_RE = /^Exited plan mode\. Selected approach: ([^\n]+)\n/;
const PLAN_SAVED_TO_RE = /\nPlan saved to: ([^\n]+)\n/;

/**
 * Parses the ExitPlanMode result content string to recover the approval outcome
 * and optional plan path. Core-side templates live in
 * `packages/agent-core-v2/src/features/plan/tools/exit-plan-mode/exitPlanModeTool.ts` and
 * `packages/agent-core-v2/src/features/plan/exitPlanModeReview.ts`:
 *   - Approved output starts with 'Exited plan mode.' and selected options
 *     are reported as 'Selected approach: <label>'. Older outputs may start
 *     with 'User approved option "<label>".' Plan-file mode may include
 *     'Plan saved to: <path>'.
 *   - Auto-approved output (auto permission mode skips the review ask) also
 *     starts with 'Exited plan mode.' but marks the plan body with
 *     '## Plan (auto-approved, not user-reviewed):' instead of
 *     '## Approved Plan:' — the user never saw or approved the plan.
 *   - Rejected output starts with 'Plan rejected by user.' or older
 *     'User rejected the plan.'; feedback uses 'User rejected the plan.
 *     Feedback:\n\n<text>'.
 * This is a string protocol rather than a structured payload. Prefer a
 * structured event payload if core starts emitting one.
 */
function interpretExitPlanModeOutcome(output: string): ExitPlanModeOutcome {
  if (output.startsWith(REJECT_PREFIX)) {
    if (output.startsWith(REJECT_FEEDBACK_PREFIX)) {
      const feedback = output.slice(REJECT_FEEDBACK_PREFIX.length).trimStart();
      return { kind: 'rejected', feedback };
    }
    return { kind: 'rejected' };
  }
  if (output.startsWith(PLAN_REJECT_PREFIX)) {
    return { kind: 'rejected' };
  }
  const pathMatch = PLAN_SAVED_TO_RE.exec(output);
  const path = pathMatch?.[1]?.trim();
  if (output.includes(AUTO_APPROVED_PLAN_MARKER)) {
    return path !== undefined && path.length > 0
      ? { kind: 'auto_approved', path }
      : { kind: 'auto_approved' };
  }
  const optionMatch = SELECTED_APPROACH_RE.exec(output) ?? APPROVED_OPTION_RE.exec(output);
  if (optionMatch !== null) {
    return path !== undefined && path.length > 0
      ? { kind: 'approved', chosen: optionMatch[1], path }
      : { kind: 'approved', chosen: optionMatch[1] };
  }
  return path !== undefined && path.length > 0 ? { kind: 'approved', path } : { kind: 'approved' };
}

function isExitPlanModeOutcomeOutput(output: string): boolean {
  return (
    output.startsWith(REJECT_PREFIX) ||
    output.startsWith(PLAN_REJECT_PREFIX) ||
    output.startsWith('Exited plan mode.') ||
    APPROVED_OPTION_RE.test(output) ||
    output.includes(APPROVED_PLAN_MARKER) ||
    output.includes(AUTO_APPROVED_PLAN_MARKER)
  );
}

function unescapeJsonString(s: string): string {
  return s.replaceAll(/\\(["\\/bfnrt])/g, (_, ch: string) => {
    switch (ch) {
      case 'n':
        return '\n';
      case 't':
        return '\t';
      case 'r':
        return '\r';
      case 'b':
        return '\b';
      case 'f':
        return '\f';
      case '"':
        return '"';
      case '\\':
        return '\\';
      case '/':
        return '/';
      default:
        return ch;
    }
  });
}

/**
 * Pull the live value of a JSON string field out of partially-streamed
 * arguments, even if the closing quote hasn't arrived yet. Handles the
 * common JSON string escapes so `\n` in a streamed `content` becomes a
 * real newline we can highlight. Returns `undefined` if the field hasn't
 * started streaming yet.
 */
export function extractPartialStringField(text: string, key: string): string | undefined {
  const opener = new RegExp(`"${key}"\\s*:\\s*"`);
  const match = opener.exec(text);
  if (match === null) return undefined;
  const start = match.index + match[0].length;
  let out = '';
  let i = start;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') {
      const next = text[i + 1];
      if (next === undefined) return out;
      switch (next) {
        case 'n':
          out += '\n';
          break;
        case 't':
          out += '\t';
          break;
        case 'r':
          out += '\r';
          break;
        case 'b':
          out += '\b';
          break;
        case 'f':
          out += '\f';
          break;
        case '"':
          out += '"';
          break;
        case '\\':
          out += '\\';
          break;
        case '/':
          out += '/';
          break;
        case 'u': {
          if (i + 5 >= text.length) return out;
          const hex = text.slice(i + 2, i + 6);
          const code = Number.parseInt(hex, 16);
          if (Number.isNaN(code)) return out;
          out += String.fromCodePoint(code);
          i += 6;
          continue;
        }
        default:
          out += next;
      }
      i += 2;
      continue;
    }
    if (ch === '"') return out;
    out += ch;
    i++;
  }
  return out;
}

function parseArgsPreview(value: string): Record<string, unknown> {
  const previewText = value.slice(0, STREAMING_ARGS_PREVIEW_MAX_CHARS);
  if (previewText.trim().length === 0) return {};
  if (value.length <= STREAMING_ARGS_PREVIEW_MAX_CHARS && previewText.trimEnd().endsWith('}')) {
    try {
      const parsed = JSON.parse(previewText) as unknown;
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // fall through to partial scan
    }
  }
  const result: Record<string, unknown> = {};
  for (const match of previewText.matchAll(STREAMING_ARGS_FIELD_RE)) {
    const key = match[1];
    const rawValue = match[2];
    if (key === undefined || rawValue === undefined) continue;
    if (!(key in result)) result[key] = unescapeJsonString(rawValue);
  }
  return result;
}

const PATH_KEYS = new Set(['path', 'file_path']);

/**
 * Cut `value` to `max` display cells through the header layout's cutter, so
 * the cut lands on grapheme boundaries — a CJK character or an emoji is never
 * halved and no lone surrogate can come out — and stays lazy for a huge value
 * (only the head, or a width-sized window of the tail, is ever walked).
 */
function cutToCells(value: string, max: number, keep: 'head' | 'tail'): string {
  return renderHeaderContent({ head: '', flex: { text: value, keep }, tail: '' }, max);
}

/** The header's key argument: paths keep their file name, everything else keeps its start. */
function truncateArgValue(key: string, value: string): string {
  return cutToCells(value, MAX_ARG_LENGTH, PATH_KEYS.has(key) ? 'tail' : 'head');
}

function makeWorkspaceRelativePath(filePath: string, workspaceDir: string | undefined): string {
  if (workspaceDir === undefined || workspaceDir.length === 0 || !isAbsolute(filePath)) {
    return filePath;
  }
  const relativePath = relative(workspaceDir, filePath);
  if (
    relativePath.length === 0 ||
    relativePath === '..' ||
    relativePath.startsWith(`..${sep}`) ||
    isAbsolute(relativePath)
  ) {
    return filePath;
  }
  return relativePath;
}

function displayKeyArgument(
  toolName: string,
  key: string,
  value: string,
  workspaceDir: string | undefined,
): string {
  return toolName === 'Read' && PATH_KEYS.has(key)
    ? makeWorkspaceRelativePath(value, workspaceDir)
    : value;
}

/**
 * The header's key argument, untruncated: the width-aware header line sizes
 * it to the terminal. `keep` says which end must survive a cut — paths keep
 * their file name, everything else keeps its start.
 */
export interface KeyArgument {
  readonly text: string;
  readonly keep: 'head' | 'tail';
}

/**
 * Capped variant for contexts without a width-aware header (subagent
 * summaries, the activity viewer): the first {@link MAX_ARG_LENGTH} display
 * cells, keeping a path's file name.
 */
export function extractKeyArgument(
  toolName: string,
  args: Record<string, unknown>,
  workspaceDir?: string,
): string | null {
  const detail = extractKeyArgumentDetail(toolName, args, workspaceDir);
  if (detail === null) return null;
  return truncateArgValue(detail.keep === 'tail' ? 'path' : 'value', detail.text);
}

export function extractKeyArgumentDetail(
  toolName: string,
  args: Record<string, unknown>,
  workspaceDir?: string,
): KeyArgument | null {
  const keyMap: Record<string, string[]> = {
    Bash: ['command'],
    Read: ['path', 'file_path'],
    Write: ['path', 'file_path'],
    Edit: ['path', 'file_path'],
    Grep: ['pattern'],
    Glob: ['pattern'],
    FetchURL: ['url'],
    WebSearch: ['query'],
    // Prefer the short `description` so the header preview never spills a
    // multi-line `prompt` into the TUI chrome.
    Agent: ['description', 'prompt'],
    NotifyUser: ['title', 'message'],
  };

  // Glob: concatenate multiple args into a single summary so the header
  // shows pattern, optional explicit path, and ignored-file inclusion.
  if (toolName === 'Glob') {
    const pattern = args['pattern'];
    if (typeof pattern !== 'string' || pattern.length === 0) return null;
    let summary = pattern;
    const path = args['path'];
    if (typeof path === 'string' && path.length > 0) {
      summary += ` · ${makeWorkspaceRelativePath(path, workspaceDir)}`;
    }
    if (args['include_ignored'] === true) {
      summary += ` · ${t('tui.messages.toolCall.includeIgnored')}`;
    }
    return { text: summary, keep: 'head' };
  }

  const candidates = keyMap[toolName] ?? Object.keys(args);
  for (const key of candidates) {
    const val = args[key];
    if (typeof val === 'string' && val.length > 0) {
      const firstLine = val.split('\n')[0] ?? val;
      const displayValue = toolName === 'Bash' && val.includes('\n') ? `${firstLine}…` : firstLine;
      return {
        text: displayKeyArgument(toolName, key, displayValue, workspaceDir),
        keep: PATH_KEYS.has(key) ? 'tail' : 'head',
      };
    }
  }
  return null;
}

function formatSubagentLabel(agentName: string | undefined): string {
  const raw = agentName?.trim();
  if (raw === undefined || raw.length === 0) return t('tui.messages.toolCall.subAgentDefault');
  const label = raw
    .split(/[-_\s]+/)
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
  if (/\bagent$/i.test(label)) return label;
  return `${label} ${t('tui.messages.toolCall.subAgentSuffix')}`;
}

class PrefixedWrappedLine implements Component {
  private renderCache: { width: number; lines: string[] } | undefined;

  constructor(
    private readonly firstPrefix: string,
    private readonly continuationPrefix: string,
    private readonly text: string,
    // When set, only the last N wrapped display rows are kept, so a long
    // unwrapped paragraph scrolls within a fixed window instead of growing
    // unbounded. The first kept row still gets `firstPrefix`.
    private readonly tailLines?: number,
    // When set, the output is padded with empty continuation rows until it
    // reaches this many display rows, so a short paragraph still fills a
    // fixed-height window. Applied after `tailLines`.
    private readonly minLines?: number,
  ) {}

  invalidate(): void {
    this.renderCache = undefined;
  }

  render(width: number): string[] {
    const safeWidth = Math.max(0, width);
    if (safeWidth <= 0) return [''];

    if (isRenderCacheEnabled() && this.renderCache?.width === safeWidth) {
      return this.renderCache.lines;
    }

    const prefixWidth = Math.max(
      visibleWidth(this.firstPrefix),
      visibleWidth(this.continuationPrefix),
    );
    const contentWidth = Math.max(1, safeWidth - prefixWidth);
    const wrapped = new Text(this.text, 0, 0).render(contentWidth);
    const tail =
      this.tailLines !== undefined && wrapped.length > this.tailLines
        ? wrapped.slice(wrapped.length - this.tailLines)
        : wrapped;
    const lines =
      this.minLines !== undefined && tail.length < this.minLines
        ? [...tail, ...Array.from<string>({ length: this.minLines - tail.length }).fill('')]
        : tail;
    const rendered = lines
      .map((line, index) =>
        index === 0 ? `${this.firstPrefix}${line}` : `${this.continuationPrefix}${line}`,
      )
      .map((line) => truncateToWidth(line, safeWidth, '…'));
    if (isRenderCacheEnabled()) {
      this.renderCache = { width: safeWidth, lines: rendered };
    }
    return rendered;
  }
}

class StableSpacer extends Spacer {
  private cache: { width: number; lines: string[] } | undefined;

  override render(width: number): string[] {
    if (!isRenderCacheEnabled()) return super.render(width);
    if (this.cache?.width !== width) this.cache = { width, lines: super.render(width) };
    return this.cache.lines;
  }
}

export class ToolCallComponent extends Container {
  private expanded = false;
  private toolCall: ToolCallBlockData;
  private readonly markdownTheme = createMarkdownTheme();
  /**
   * Memo for hasHiddenContent(); reset whenever the body or the result-driven
   * content is rebuilt, or live output grows.
   */
  private hiddenContent: boolean | undefined = undefined;
  /** Width-dependent half of hasHiddenContent(); recomputed on every collapsed render. */
  private truncatedAtLastRender = false;
  /** When this card mounted; the foreground-Bash Ctrl+B hint and group timers count from here. */
  readonly startedAtMs = Date.now();
  /**
   * Memo for collapsedOutcomeClips() while the card stays expanded: the row
   * derivation is width-dependent and would otherwise run on every frame.
   * Invalidated wherever the body is rebuilt.
   */
  private collapsedOutcomeClipsMemo: { width: number; clips: boolean } | undefined = undefined;
  private result: ToolResultBlockData | undefined;
  private elapsed: Elapsed | undefined;
  private projectionVersion = 0;
  private ui: TUI | undefined;
  private planPath: string | undefined;
  /**
   * Fallback plan body used when the LLM uses plan-file mode and
   * `args.plan` is empty. `KimiTUI` calls `setPlanInfo` with
   * `session.getPlan()` content so the plan box can render while
   * approval is pending, and so rejected or revised results still show
   * the plan body even without a `## Approved Plan:` marker.
   */
  private currentPlan: string | undefined;
  private headerText: TruncatedHeaderLine;
  private callPreviewEndIndex = 0;

  // ── Subagent state ───────────────────────────────────────────────
  //
  // Populated by `setSubagentMeta` / `appendSubToolCall` / `finishSubToolCall`
  // when KimiTUI routes a `subagent.event` with this tool call
  // id as its `parent_tool_call_id`. Rendered at the tail of
  // buildContent so it shows up both during streaming and after the
  // parent tool call resolves.
  private subagentAgentId: string | undefined;
  private subagentAgentName: string | undefined;
  private readonly ongoingSubCalls = new Map<string, OngoingSubCall>();
  private readonly finishedSubCalls: FinishedSubCall[] = [];
  private readonly subToolActivities = new Map<string, SubToolActivity>();
  private subToolOrderSeq = 0;
  private hiddenSubCallCount = 0;
  /**
   * Recent normal-output lines from the child agent. Historical replay can also
   * store mixed text here.
   */
  private subagentText = '';
  private subagentThinkingText = '';
  /** Tracks whether the child agent's latest streamed delta was text or thinking,
   *  so the active window can follow whichever is currently live. */
  private lastSubagentStreamKind: SubagentTextKind = 'text';
  // ── Subagent lifecycle state from subagent.spawned/started/completed/failed ──
  private subagentPhase: SubagentPhase | undefined;
  /**
   * Distinguishes a foreground subagent that the user detached via Ctrl+B from
   * one that started in the background. Both set `subagentPhase = 'backgrounded'`,
   * but only the detached one should keep showing `◐ backgrounded` after its
   * spawn-success ToolResult lands — a started-in-background agent reads as
   * `done` once its result arrives.
   */
  private detachedFromForeground = false;
  /**
   * Authoritative terminal phase for a backgrounded subagent. Set from
   * `BackgroundTaskInfo.status` via `setBackgroundTaskTerminalStatus` once
   * the backing task reaches a terminal state — either live (a bg agent
   * fails / is killed) or on resume (reconcile reclassifies a still-running
   * task as `lost`). Beats the spawn-success ToolResult in both render
   * paths (`getDerivedSubagentPhase` for standalone, `getSubagentSnapshot`
   * for grouped), which would otherwise mislabel every terminated
   * background agent — including lost ones — as `✓ Completed`.
   */
  private backgroundTaskTerminalPhase: 'done' | 'failed' | undefined;
  private subagentContextTokens: number | undefined;
  private subagentUsage: TokenUsage | undefined;
  /** Display name of the model the subagent is bound to (from its `agent.status.updated`). */
  private subagentModel: string | undefined;
  /** Thinking effort, set only for concrete levels (boolean on/off hidden). */
  private subagentEffort: string | undefined;
  private subagentResultSummary: string | undefined;
  private subagentError: string | undefined;
  private streamingProgressTimer: RenderTimerHandle | undefined;
  private subagentElapsedTimer: RenderTimerHandle | undefined;
  private subagentStartedAtMs: number | undefined;
  private subagentEndedAtMs: number | undefined;
  private subagentSpinnerFrame = 0;

  // ── Live progress lines ──────────────────────────────────────────
  //
  // Populated by `appendProgress` whenever the tool emits an
  // `onUpdate({kind:'status', text})` while still running. Used by
  // long-blocking tools (e.g. the MCP `authenticate` synthetic tool
  // whose 15-minute browser wait would otherwise display only a
  // spinner). Cleared when the result lands — the result is the
  // authoritative final state.
  private progressLines: string[] = [];
  private progressStatusRows = 0;
  private static readonly MAX_PROGRESS_LINES = 24;
  private liveOutput = '';

  /**
   * Advertises `Ctrl+B` on a foreground Bash/Agent card that has been running
   * for {@link DETACH_HINT_DELAY_MS}. Cleared when the result lands.
   */
  private detachHintTimer: RenderTimerHandle | undefined;
  private detachHintVisible = false;

  /**
   * Registered by a group container (`AgentGroupComponent` or
   * `ReadGroupComponent`) when this component is borrowed as a hidden state
   * container. Any state change (subagent meta, phase, sub-tool, result, etc.)
   * triggers a throttled group re-render. `undefined` means no group is
   * subscribed and standalone rendering is unaffected. A ToolCallComponent can
   * only belong to one group at a time, so one listener slot is enough.
   */
  private onSnapshotChange: (() => void) | undefined;

  constructor(
    toolCall: ToolCallBlockData,
    result: ToolResultBlockData | undefined,
    ui?: TUI,
    private readonly workspaceDir?: string,
    private readonly clock: RenderClock = SYSTEM_RENDER_CLOCK,
  ) {
    super();
    this.toolCall = toolCall;
    this.result = result;
    this.elapsed = result === undefined ? undefined : { known: false };
    this.ui = ui;
    this.applySubagentReplay(toolCall.subagent);

    this.addChild(new StableSpacer(1));
    this.headerText =
      toolCall.name === 'NotifyUser'
        ? new NotifyUserHeader(this.buildHeader())
        : new TruncatedHeaderLine(this.buildHeader());
    this.addChild(this.headerText);
    this.buildCallPreview();
    this.callPreviewEndIndex = this.children.length;
    this.buildProgressBlock();
    this.buildLiveOutputBlock();
    this.buildContent();
    this.buildSubagentBlock();
    this.syncStreamingProgressTimer();
    this.syncSubagentElapsedTimer();
    this.startDetachHintTimer();
  }

  private renderCache:
    | { width: number; lines: string[]; childRefs: Component[]; childLines: (readonly string[])[] }
    | undefined;

  override render(width: number): string[] {
    const cache = this.renderCache;
    const cacheValid =
      isRenderCacheEnabled() &&
      cache !== undefined &&
      cache.width === width &&
      cache.childRefs.length === this.children.length;

    const childRefs: Component[] = [];
    const childLines: (readonly string[])[] = [];
    let allReused = cacheValid;

    let i = 0;
    for (const child of this.children) {
      const lines = child.render(width);
      childRefs.push(child);
      childLines.push(lines);
      if (cacheValid && (cache.childRefs[i] !== child || cache.childLines[i] !== lines)) {
        allReused = false;
      }
      i++;
    }

    // An outcome row cut to this width hides the remainder of a long line, and
    // an error preview cut to its row cap hides the rest of a wrapped error;
    // ctrl+o reveals both. The header (child 1) is excluded — a cut key
    // argument is not what ctrl+o reveals for most tools; Bash is the
    // exception, its full command renders in the body once expanded. The
    // value is kept while expanded so the footer can still offer collapse.
    if (!this.expanded) {
      this.truncatedAtLastRender = this.children.some(
        (child, index) =>
          (child instanceof TruncatedHeaderLine &&
            (index !== 1 || (this.toolCall.name === 'Bash' && this.toolCall.truncated !== true)) &&
            child.wasTruncated()) ||
          ((child instanceof TruncatedOutputComponent ||
            child instanceof ShellExecutionComponent) &&
            child.wasTruncated()),
      );
    } else if (!this.truncatedAtLastRender && this.collapsedOutcomeClips(width)) {
      this.truncatedAtLastRender = true;
    }

    if (allReused) {
      return cache!.lines;
    }

    const out: string[] = [];
    for (const lines of childLines) {
      for (const line of lines) out.push(line);
    }
    if (isRenderCacheEnabled()) {
      this.renderCache = { width, lines: out, childRefs, childLines };
    }
    return out;
  }

  private rowDetailCache:
    | { width: number; lines: string[]; parts: Component[]; partLines: (readonly string[])[] }
    | undefined;

  /** The expanded body without the header and the parts a group row already states. */
  renderRowDetail(width: number): string[] {
    const parts = this.children.slice(CARD_PREAMBLE_CHILDREN).filter((child) => !(child instanceof CardOnly));
    const partLines = parts.map((part) => part.render(width));
    const cache = this.rowDetailCache;
    if (
      isRenderCacheEnabled() &&
      cache !== undefined &&
      cache.width === width &&
      cache.parts.length === parts.length &&
      parts.every((part, index) => cache.parts[index] === part && cache.partLines[index] === partLines[index])
    ) {
      return cache.lines;
    }
    const lines = partLines.flat();
    this.rowDetailCache = { width, lines, parts, partLines };
    return lines;
  }

  statusMarker(): string {
    const { toolCall, result } = this;
    if (result === undefined) {
      if (toolCall.truncated === true) return currentTheme.fg('error', FAILURE_MARK);
      return currentTheme.fg('text', STATUS_BULLET);
    }
    if (result.is_error === true) return currentTheme.fg('error', FAILURE_MARK);
    if (isGoalToolName(toolCall.name)) return currentTheme.fg('primary', STATUS_BULLET);
    if (toolCall.name === 'WaitFor' && parseWaitForOutput(result.output)?.status === 'timed_out') {
      return currentTheme.fg('warning', STATUS_BULLET);
    }
    return currentTheme.fg('success', STATUS_BULLET);
  }

  override invalidate(): void {
    this.renderCache = undefined;
    this.rowDetailCache = undefined;
    this.headerText.setText(this.buildHeader());
    this.rebuildBody();
    super.invalidate();
  }

  setExpanded(expanded: boolean): void {
    if (this.expanded === expanded) return;
    this.expanded = expanded;
    if (this.headerText instanceof NotifyUserHeader) this.headerText.setExpanded(expanded);
    // rebuildBody (not rebuildContent) so the args-driven call preview
    // — which is what carries Write content / Edit diff — re-renders
    // with the new line cap. rebuildContent only touches result-driven
    // children and would leave the call preview stuck at its initial
    // collapsed size.
    this.rebuildBody();
  }

  /**
   * Whether ctrl+o would reveal anything this card keeps out of its collapsed
   * form. Mirrors the collapsed rules of buildCallPreview and the result
   * renderers (short output shown whole, bodies that only render expanded);
   * the footer reads it to decide whether to advertise ctrl+o.
   */
  hasHiddenContent(): boolean {
    this.hiddenContent ??= this.computeHiddenContent();
    return this.hiddenContent || this.truncatedAtLastRender;
  }

  /**
   * Whether the collapsed outcome row would be cut at `width`. While the card
   * stays expanded the answer cannot change between frames, so it is computed
   * once per width and invalidated on the same events that rebuild the body
   * (result, live output, tool-call update, expansion).
   */
  private collapsedOutcomeClips(width: number): boolean {
    const cacheEnabled = isRenderCacheEnabled();
    const memo = this.collapsedOutcomeClipsMemo;
    if (cacheEnabled && memo !== undefined && memo.width === width) return memo.clips;
    const clips = this.computeCollapsedOutcomeClips(width);
    if (cacheEnabled) this.collapsedOutcomeClipsMemo = { width, clips };
    return clips;
  }

  private computeCollapsedOutcomeClips(width: number): boolean {
    const result = this.result;
    if (result === undefined || result.output.length === 0 || result.is_error === true) {
      return false;
    }
    const name = this.toolCall.name;
    if (name !== 'Bash' && !isGenericToolResult(name)) return false;
    const leadsWithMetadata =
      name === 'Bash' &&
      (result.output.startsWith('task_id:') || isSpilledToolOutput(result.output));
    const rows = outcomeRows(
      result.output,
      name === 'Bash' && !leadsWithMetadata ? 'last' : 'first',
    );
    for (const row of rows) {
      if (!(row instanceof TruncatedHeaderLine)) continue;
      row.render(width);
      if (row.wasTruncated()) return true;
    }
    return false;
  }

  /** Whether the global ctrl+o toggle currently has this card expanded. */
  isExpanded(): boolean {
    return this.expanded;
  }

  private computeHiddenContent(): boolean {
    const { name, args } = this.toolCall;
    // A solo Agent card with subagent state never renders its result body and
    // its subagent block is a fixed-height window either way, so ctrl+o
    // changes nothing there.
    if (this.isSingleSubagentView()) return false;
    // Arguments cut off by max_tokens: the card shows a fixed "call never
    // executed" note in place of any preview, so there is nothing to expand.
    if (this.toolCall.truncated === true && this.result === undefined) return false;
    // A NotifyUser card has its whole body in the argument, so the toggle is
    // live as soon as the message arrives, before any result exists.
    if (
      name === 'NotifyUser' &&
      isExperimentalFlagEnabled('notify_user') &&
      this.result === undefined
    ) {
      return str(notifyUserLiveArgs(this.toolCall)['message']).trim().length > 0;
    }
    if (this.result === undefined && this.toolCall.streamingArguments !== undefined) {
      // While the arguments stream, the Write tail and the Edit progress row
      // ignore the toggle; only Bash reveals its partial command when expanded.
      return (
        name === 'Bash' &&
        (extractPartialStringField(this.toolCall.streamingArguments, 'command') ?? '').length > 0
      );
    }
    if (this.callPreviewHidesContent()) return true;
    const { result } = this;
    if (result === undefined) return nonEmptyLines(this.liveOutput).length > 1;
    if (result.output.length === 0) return false;
    if (result.output.trimStart().startsWith('<system-reminder>')) return false;
    // Mirror the error preview's fold threshold: the hint row replaces the
    // hidden rows, so a single hidden row leaves nothing for ctrl+o to gain.
    // Count rows the way the preview does — internal blanks included, only
    // trailing empties dropped (nonEmptyLines would skip interior blanks);
    // Bash's preview renders sanitized output, so control-only rows (e.g. a
    // trailing reset) must not count either.
    if (result.is_error === true) {
      const output = name === 'Bash' ? sanitizeShellOutput(result.output) : result.output;
      return trimTrailingEmptyLines(output.split('\n')).length > RESULT_PREVIEW_LINES + 1;
    }
    switch (name) {
      case 'ReadMediaFile':
        // A media envelope renders its body only when expanded; anything else
        // falls back to the generic renderer and its line-count rule.
        return (
          parseReadMediaOutput(result.output) !== null ||
          nonEmptyLines(result.output).length > OUTCOME_MAX_LINES
        );
      case 'Grep':
      case 'Glob':
        // A notice-only search (cut short, or only filtered sensitive files)
        // shows that notice the same way in both states; every other result
        // hides its body.
        return (
          !searchNoticeOnly(this.toolCall, result.output) ||
          nonEmptyLines(result.output).length > OUTCOME_MAX_LINES
        );
      case 'WaitFor':
        // A parsed wait renders its glance in both states but appends the raw
        // result only when expanded; anything else follows the line-count rule.
        return (
          parseWaitForOutput(result.output) !== undefined ||
          nonEmptyLines(result.output).length > OUTCOME_MAX_LINES
        );
      case 'Read':
      case 'FetchURL':
      case 'WebSearch':
      case 'Think':
        return true;
      case 'ExitPlanMode':
        // An approved plan is fully rendered by the call preview and the
        // outcome body is expansion-independent; only a non-outcome result
        // (an error message) can have more to show behind ctrl+o.
        return (
          !isExitPlanModeOutcomeOutput(result.output) &&
          nonEmptyLines(result.output).length > OUTCOME_MAX_LINES
        );
      case 'AskUserQuestion':
        // A foreground question renders its answers in an expansion-independent
        // view; a background one returns a metadata block through the generic
        // renderer and follows the line-count rule (the legacy engine's block
        // runs past the outcome rows).
        return (
          args['background'] === true && nonEmptyLines(result.output).length > OUTCOME_MAX_LINES
        );
      case 'CreateGoal':
      case 'GetGoal':
        // A parsed goal renders the same fixed snapshot in both states; only an
        // unparsable result falls back to the line-count rule.
        return (
          parseGoalToolOutput(result.output) === undefined &&
          nonEmptyLines(result.output).length > OUTCOME_MAX_LINES
        );
      case 'Edit':
      case 'Write':
        // The result body renders the same way in both states (the call
        // preview is checked above), so only the preview can hide content.
        return false;
      case 'SetGoalBudget':
      case 'UpdateGoal':
      case 'AgentSwarm':
      case 'EnterPlanMode':
        return false;
      case 'TodoList':
        return todoCardHidesItems(todoListFromResult(result.output));
      default:
        return nonEmptyLines(result.output).length > OUTCOME_MAX_LINES;
    }
  }

  /**
   * Whether the args-driven call preview keeps content out of the collapsed
   * card whatever the result: a multi-line Bash command shows only its first
   * line in the header, and the Edit diff and Write content previews are
   * capped, so a failed call can still have more to show behind ctrl+o.
   */
  private callPreviewHidesContent(): boolean {
    const { name, args } = this.toolCall;
    switch (name) {
      case 'NotifyUser':
        return isExperimentalFlagEnabled('notify_user') && str(args['message']).trim().length > 0;
      case 'Bash':
        return str(args['command']).includes('\n');
      case 'Edit': {
        const oldStr = str(args['old_string']);
        const newStr = str(args['new_string']);
        if (oldStr.length === 0 && newStr.length === 0) return false;
        // Mirror buildCallPreview exactly by rendering both ways: the cap
        // applies to body rows at cluster boundaries under a header row, so
        // the capped render differs from the full one only when it cut rows
        // (its trailer then replaces them).
        const filePath = str(args['file_path'] ?? args['path']);
        const full = renderDiffLinesClustered(oldStr, newStr, filePath, { contextLines: 3 });
        const capped = renderDiffLinesClustered(oldStr, newStr, filePath, {
          contextLines: 3,
          maxLines: COMMAND_PREVIEW_LINES,
        });
        return capped.length !== full.length || capped.at(-1) !== full.at(-1);
      }
      case 'Write': {
        // Mirror buildCallPreview's cap exactly: highlightLines keeps a
        // trailing empty entry for a final newline (computeWriteStats strips
        // it), and the hint row replaces the hidden rows, so a single hidden
        // row would leave nothing for ctrl+o to gain.
        const content = str(args['content']);
        return codeLineCount(content) > COMMAND_PREVIEW_LINES + 1;
      }
      default:
        return false;
    }
  }

  setResult(result: ToolResultBlockData, elapsed: Elapsed = { known: false }): void {
    this.result = result;
    this.elapsed = elapsed;
    this.projectionVersion += 1;
    // Result supersedes any live progress chatter; the result body is the
    // authoritative final state. Without this clear, a finished tool would
    // show both the streamed status lines and the final output stacked.
    this.progressLines = [];
    this.progressStatusRows = 0;
    this.liveOutput = '';
    this.detachHintVisible = false;
    this.stopDetachHintTimer();
    this.finalizeSubagentElapsedIfNeeded();
    this.syncStreamingProgressTimer();
    this.syncSubagentElapsedTimer();
    this.headerText.setText(this.buildHeader());
    // rebuildBody (not rebuildContent) so the call preview re-renders
    // with the collapsed cap applied — Write streaming previews and
    // Edit's progress placeholder needs to snap to the final preview on
    // result.
    this.rebuildBody();
    // Final results affect group summaries, especially failed/done counts.
    this.notifySnapshotChange();
  }

  updateToolCall(toolCall: ToolCallBlockData): void {
    this.projectionVersion += 1;
    this.toolCall = toolCall;
    this.syncStreamingProgressTimer();
    this.headerText.setText(this.buildHeader());
    this.rebuildBody();
    this.notifySnapshotChange();
    this.ui?.requestRender();
  }

  /**
   * Append a live progress line emitted by the tool via
   * `onUpdate({kind:'status', text})`. Splits on newlines so multi-line
   * status payloads render row-by-row. With `options.replace`, the previous
   * replaceable status block is swapped out first — periodic "still
   * waiting" updates would otherwise pile up to the cap with stale rows.
   * Old lines are dropped once the
   * buffer fills past {@link ToolCallComponent.MAX_PROGRESS_LINES} so a
   * misbehaving tool can't grow the box unboundedly.
   */
  appendProgress(text: string, options?: { readonly replace?: boolean }): void {
    if (this.result !== undefined) return;
    if (options?.replace === true && this.progressStatusRows > 0) {
      this.progressLines.splice(
        Math.max(0, this.progressLines.length - this.progressStatusRows),
        this.progressStatusRows,
      );
    }
    const lines = text.split('\n');
    for (const line of lines) {
      this.progressLines.push(line);
    }
    this.progressStatusRows = options?.replace === true ? lines.length : 0;
    while (this.progressLines.length > ToolCallComponent.MAX_PROGRESS_LINES) {
      this.progressLines.shift();
    }
    this.rebuildBody();
    this.notifySnapshotChange();
    this.ui?.requestRender();
  }

  appendLiveOutput(text: string): void {
    if (this.result !== undefined || text.length === 0) return;
    this.liveOutput = tailCapped(this.liveOutput + text, MAX_LIVE_OUTPUT_CHARS);
    this.hiddenContent = undefined;
    this.rebuildContent();
    this.notifySnapshotChange();
    this.ui?.requestRender();
  }

  dispose(): void {
    this.stopTimers();
  }

  /**
   * Stops the card's own timers without tearing the component down. Used when
   * the owning step/turn ends but the card stays mounted in the transcript —
   * the spinner must not keep repainting a card no further update can reach,
   * yet the component must remain intact for a late result.
   */
  stopTimers(): void {
    this.stopStreamingProgressTimer();
    this.stopSubagentElapsedTimer();
    this.stopDetachHintTimer();
  }

  /**
   * Injects plan body/path asynchronously. Only ExitPlanMode cards use
   * this: plan-file mode leaves `args.plan` empty, so `KimiTUI` fetches
   * the plan via `session.getPlan()` and calls this method to render the
   * plan box.
   */
  setPlanInfo(info: { plan?: string; path?: string }): void {
    if (this.toolCall.name !== 'ExitPlanMode') return;
    let changed = false;
    if (info.plan !== undefined && info.plan.length > 0 && this.currentPlan !== info.plan) {
      this.currentPlan = info.plan;
      changed = true;
    }
    if (info.path !== undefined && info.path.length > 0 && this.planPath !== info.path) {
      this.planPath = info.path;
      changed = true;
    }
    if (!changed) return;
    this.rebuildBody();
    this.ui?.requestRender();
  }

  private applySubagentReplay(subagent: ToolCallBlockData['subagent']): void {
    if (subagent === undefined) return;
    this.subagentAgentId = subagent.id;
    this.subagentAgentName = subagent.name;
    this.subagentText = tailPreviewText(subagent.text ?? '');
    for (const call of subagent.toolCalls ?? []) {
      if (call.result === undefined) {
        this.ongoingSubCalls.set(call.id, { name: call.name, args: call.args });
        this.upsertSubToolActivity(call.id, call.name, call.args, 'ongoing');
        continue;
      }
      this.finishedSubCalls.push({
        name: call.name,
        args: call.args,
        output: call.result.output,
        isError: call.result.is_error ?? false,
      });
      this.upsertSubToolActivity(
        call.id,
        call.name,
        call.args,
        call.result.is_error === true ? 'failed' : 'done',
        call.result.output,
      );
    }
    while (this.finishedSubCalls.length > MAX_SUB_TOOL_CALLS_SHOWN) {
      this.finishedSubCalls.shift();
      this.hiddenSubCallCount += 1;
    }
  }

  // ── Subagent API (called by KimiTUI event routing) ───────────────

  setSubagentMeta(agentId: string, agentName?: string): void {
    if (this.subagentAgentId === agentId && this.subagentAgentName === agentName) return;
    this.subagentAgentId = agentId;
    this.subagentAgentName = agentName;
    this.headerText.setText(this.buildHeader());
    this.rebuildContent();
    this.notifySnapshotChange();
    this.ui?.requestRender();
  }

  /**
   * Lets group containers (AgentGroup or ReadGroup) subscribe to this card's
   * state changes. Registration immediately calls back so the group receives
   * the current snapshot without separately calling getSubagentSnapshot or
   * getReadSnapshot. Pass `undefined` to unsubscribe.
   */
  setSnapshotListener(cb: (() => void) | undefined): void {
    this.onSnapshotChange = cb;
    if (cb !== undefined) cb();
  }

  /**
   * Phase-only read for cheap change detection. `getSubagentSnapshot()` also
   * derives latest activity, coerces args and allocates a snapshot object —
   * work an owning group does not need when it is only comparing phases, and
   * which it would otherwise repeat for every card on every card's tick.
   * Returns exactly the value `getSubagentSnapshot().phase` would.
   */
  getSubagentPhase(): SubagentPhase | undefined {
    return this.getDerivedSubagentPhase();
  }

  getSubagentSnapshot(): ToolCallSubagentSnapshot {
    const finished = this.finishedSubCalls.length + this.hiddenSubCallCount;
    const contextTokens = this.subagentContextTokens;
    const tokens =
      contextTokens && contextTokens > 0
        ? contextTokens
        : this.subagentUsage === undefined
          ? 0
          : usageTotal(this.subagentUsage);
    // `computeLatestActivity` reads the accumulated text only when no sub-tool
    // call can answer for it; joining thinking+text is O(child output), so keep
    // the join lazy and skip it whenever a sub-call exists.
    const latestActivity = computeLatestActivity(
      this.ongoingSubCalls,
      this.finishedSubCalls,
      this.ongoingSubCalls.size > 0 || this.finishedSubCalls.length > 0
        ? ''
        : this.getCombinedSubagentText(),
      this.workspaceDir,
    );
    // Terminal-state priority: SDK `tool.result` is authoritative for Agent
    // tool calls. Once it arrives, force done/failed over intermediate
    // spawning/running states for two reasons:
    //   1. Replay does not replay spawned/completed/failed events, so
    //      `subagentPhase` stays undefined and result must be used.
    //   2. Live type-validation failures may skip `subagent.failed`, or
    //      `tool.result` may arrive first; otherwise the UI can stay stuck at
    //      'spawning' and keep showing `Initializing...`.
    // Intermediate states without a result still use `subagentPhase`.
    // `backgrounded` has no result because background agents do not enter the
    // transcript — but a foreground subagent detached via Ctrl+B keeps
    // `subagentPhase === 'backgrounded'` even after its ToolResult lands, so
    // the group card shows `◐ backgrounded` rather than `✓ Completed`. Reuse
    // the standalone derivation so both paths agree.
    const derivedPhase = this.getDerivedSubagentPhase();
    const errorText =
      this.subagentError ?? (derivedPhase === 'failed' ? this.result?.output : undefined);
    return {
      toolCallId: this.toolCall.id,
      toolName: this.toolCall.name,
      toolCallDescription: str(this.toolCall.args['description']) || str(this.toolCall.description),
      agentName: this.subagentAgentName,
      model: this.subagentModel,
      effort: this.subagentEffort,
      phase: derivedPhase,
      toolCount: finished,
      elapsedSeconds: this.getSubagentElapsedSeconds(),
      tokens,
      isError: derivedPhase === 'failed',
      errorText,
      latestActivity,
    };
  }

  /**
   * Used by `ReadGroupComponent` to sum line counts across same-step Read
   * cards. `lines` matches the single-card chip
   * (`pluralize(nonEmptyLines(...).length, 'line')`) so group and card counts
   * do not drift: same sanitize + blank-line trim on both sides.
   */
  getReadSnapshot(): ToolCallReadSnapshot {
    const args = this.toolCall.args;
    const filePathRaw = args['file_path'] ?? args['path'];
    const filePath =
      typeof filePathRaw === 'string'
        ? makeWorkspaceRelativePath(filePathRaw, this.workspaceDir)
        : undefined;
    if (this.result === undefined) {
      return { toolCallId: this.toolCall.id, filePath, phase: 'pending', lines: 0 };
    }
    if (this.result.is_error === true) {
      return { toolCallId: this.toolCall.id, filePath, phase: 'failed', lines: 0 };
    }
    return {
      toolCallId: this.toolCall.id,
      filePath,
      phase: 'done',
      lines: nonEmptyLines(this.result.output).length,
    };
  }

  // Readonly view for group access to toolCall metadata (id, name, description).
  get toolCallView(): Readonly<ToolCallBlockData> {
    return this.toolCall;
  }

  /** The finished result, or undefined while the call still runs. */
  get toolResultView(): Readonly<ToolResultBlockData> | undefined {
    return this.result;
  }

  /** How long the call took; unknown for replayed cards. */
  get toolElapsed(): Elapsed | undefined {
    return this.elapsed;
  }

  /** Bumped on every state change a transcript projection draws from. */
  get transcriptProjectionVersion(): number {
    return this.projectionVersion;
  }

  /** Notifies the listener when internal state changes, if a group is attached. */
  private notifySnapshotChange(): void {
    this.onSnapshotChange?.();
  }

  private upsertSubToolActivity(
    id: string,
    name: string,
    args: Record<string, unknown>,
    phase: SubToolActivity['phase'],
    output?: string,
  ): void {
    const existing = this.subToolActivities.get(id);
    if (existing !== undefined) {
      existing.name = name;
      existing.args = args;
      existing.phase = phase;
      if (output !== undefined)
        existing.output = tailCapped(output, SUBAGENT_TOOL_OUTPUT_MAX_CHARS);
      return;
    }
    this.subToolActivities.set(id, {
      id,
      name,
      args,
      phase,
      output: output === undefined ? undefined : tailCapped(output, SUBAGENT_TOOL_OUTPUT_MAX_CHARS),
      orderSeq: ++this.subToolOrderSeq,
    });
    // Insertion order is recency order, so the oldest records go first. Only
    // the most recent activity is ever read (the summary line), and a busy
    // child can make hundreds of tool calls — keep a bounded store.
    while (this.subToolActivities.size > MAX_SUB_TOOL_ACTIVITIES) {
      const oldest = this.subToolActivities.keys().next().value;
      if (oldest === undefined) break;
      this.subToolActivities.delete(oldest);
    }
  }

  private getCombinedSubagentText(): string {
    return [this.subagentThinkingText, this.subagentText].filter((s) => s.length > 0).join('\n');
  }

  private isStreamingEditPreview(): boolean {
    return (
      this.toolCall.name === 'Edit' &&
      this.result === undefined &&
      this.toolCall.streamingArguments !== undefined
    );
  }

  private syncStreamingProgressTimer(): void {
    if (!this.isStreamingEditPreview()) {
      this.stopStreamingProgressTimer();
      return;
    }
    if (this.ui === undefined || this.streamingProgressTimer !== undefined) return;
    this.streamingProgressTimer = this.clock.setInterval(() => {
      if (!this.isStreamingEditPreview()) {
        this.stopStreamingProgressTimer();
        return;
      }
      this.rebuildBody();
      this.ui?.requestRender();
    }, STREAMING_PROGRESS_INTERVAL_MS);
    // Same shape as the swarm-progress frame timer and the footer loaders: a
    // preview animation must never be the reason the event loop stays open.
    this.unrefTimer(this.streamingProgressTimer);
  }

  private stopStreamingProgressTimer(): void {
    if (this.streamingProgressTimer === undefined) return;
    this.clock.clearInterval(this.streamingProgressTimer);
    this.streamingProgressTimer = undefined;
  }

  /**
   * `unref` is a property of a real timer handle: only the system clock's
   * timers can hold the event loop open. An injected clock owns the liveness
   * of its own handles, so it is left alone — the fake clock, for one, reads
   * `unref()` as cancellation, which would kill the animation it drives.
   */
  private unrefTimer(handle: RenderTimerHandle): void {
    if (this.clock !== SYSTEM_RENDER_CLOCK) return;
    handle.unref?.();
  }

  /** Only foreground Bash/Agent calls can be detached via Ctrl+B. */
  private isDetachHintEligible(): boolean {
    return this.toolCall.name === 'Bash' || this.toolCall.name === 'Agent';
  }

  private startDetachHintTimer(): void {
    if (!this.isDetachHintEligible()) return;
    if (this.result !== undefined) return;
    if (this.ui === undefined) return;
    if (this.toolCall.name === 'Agent') {
      // Subagents are long-running by nature; advertise Ctrl+B immediately
      // instead of waiting out the delay used for short Bash commands.
      if (this.detachHintVisible) return;
      this.detachHintVisible = true;
      this.rebuildBody();
      this.ui?.requestRender();
      return;
    }
    if (this.detachHintTimer !== undefined) return;
    this.detachHintTimer = this.clock.setTimeout(() => {
      this.detachHintTimer = undefined;
      if (this.result !== undefined) return;
      this.detachHintVisible = true;
      this.rebuildBody();
      this.ui?.requestRender();
    }, FOREGROUND_BASH_HINT_DELAY_MS);
  }

  private stopDetachHintTimer(): void {
    if (this.detachHintTimer === undefined) return;
    this.clock.clearTimeout(this.detachHintTimer);
    this.detachHintTimer = undefined;
  }

  private buildDetachHintBlock(): void {
    if (!this.detachHintVisible) return;
    if (this.result !== undefined) return;
    this.addChild(new CardOnly(new Text(currentTheme.dim(getDetachHintText()), 2, 0)));
  }

  private syncSubagentElapsedTimer(): void {
    const phase = this.getDerivedSubagentPhase();
    const shouldTick =
      this.isSingleSubagentView() &&
      this.subagentStartedAtMs !== undefined &&
      (phase === 'queued' || phase === 'spawning' || phase === 'running');
    if (!shouldTick) {
      this.stopSubagentElapsedTimer();
      return;
    }
    if (this.ui === undefined || this.subagentElapsedTimer !== undefined) return;
    this.subagentElapsedTimer = this.clock.setInterval(() => {
      const latestPhase = this.getDerivedSubagentPhase();
      if (latestPhase !== 'queued' && latestPhase !== 'spawning' && latestPhase !== 'running') {
        this.stopSubagentElapsedTimer();
        return;
      }
      // Drives both the braille spinner in the header and the elapsed-seconds
      // refresh. Only the header text changes on a tick, so we avoid rebuilding
      // the body (which would defeat the per-component render caches).
      this.subagentSpinnerFrame = (this.subagentSpinnerFrame + 1) % BRAILLE_SPINNER_FRAMES.length;
      this.headerText.setText(this.buildHeader());
      this.notifySnapshotChange();
      this.ui?.requestRender();
    }, BRAILLE_SPINNER_INTERVAL_MS);
    // Matches the swarm-progress frame timer and the footer loaders.
    this.unrefTimer(this.subagentElapsedTimer);
  }

  private stopSubagentElapsedTimer(): void {
    if (this.subagentElapsedTimer === undefined) return;
    this.clock.clearInterval(this.subagentElapsedTimer);
    this.subagentElapsedTimer = undefined;
  }

  private finalizeSubagentElapsedIfNeeded(): void {
    if (
      this.toolCall.name === 'Agent' &&
      this.subagentStartedAtMs !== undefined &&
      this.subagentEndedAtMs === undefined
    ) {
      this.subagentEndedAtMs = this.clock.now();
    }
  }

  /**
   * Handles SDK `subagent.spawned`. The child agent is registered with the
   * parent call, but its prompt may still be queued behind other subagents.
   * `subagent.started` moves it to 'running' when the child turn actually
   * begins.
   */
  onSubagentSpawned(meta: {
    agentId: string;
    agentName?: string | undefined;
    runInBackground: boolean;
  }): void {
    this.subagentAgentId = meta.agentId;
    this.subagentAgentName = meta.agentName;
    this.subagentPhase = meta.runInBackground ? 'backgrounded' : 'queued';
    this.subagentStartedAtMs = this.clock.now();
    this.subagentEndedAtMs = undefined;
    this.syncSubagentElapsedTimer();
    this.headerText.setText(this.buildHeader());
    this.rebuildContent();
    this.notifySnapshotChange();
    this.ui?.requestRender();
  }

  /** Handles SDK `subagent.started` once a queued child turn begins. */
  onSubagentStarted(meta: {
    agentId: string;
    agentName?: string | undefined;
    runInBackground: boolean;
  }): void {
    this.subagentAgentId = meta.agentId;
    this.subagentAgentName = meta.agentName;
    if (
      !meta.runInBackground &&
      (this.subagentPhase === undefined || this.subagentPhase === 'queued')
    ) {
      this.subagentPhase = 'running';
    }
    this.syncSubagentElapsedTimer();
    this.headerText.setText(this.buildHeader());
    this.rebuildContent();
    this.notifySnapshotChange();
    this.ui?.requestRender();
  }

  /**
   * Handles SDK `subagent.completed`. Moves the phase to 'done' and records
   * token usage plus the result summary for the header chip and tail summary.
   */
  onSubagentCompleted(payload: {
    contextTokens?: number | undefined;
    usage?: TokenUsage | undefined;
    resultSummary: string;
  }): void {
    this.subagentPhase = 'done';
    this.subagentEndedAtMs ??= this.clock.now();
    if (payload.contextTokens !== undefined && payload.contextTokens > 0) {
      this.subagentContextTokens = payload.contextTokens;
    }
    this.subagentUsage = payload.usage;
    this.subagentResultSummary =
      payload.resultSummary.length > 0 ? payload.resultSummary : undefined;
    if (this.subagentText.trim().length === 0 && this.subagentResultSummary !== undefined) {
      this.subagentText = tailPreviewText(this.subagentResultSummary);
    }
    this.syncSubagentElapsedTimer();
    this.headerText.setText(this.buildHeader());
    this.rebuildContent();
    this.notifySnapshotChange();
    this.ui?.requestRender();
  }

  /** Handles SDK `agent.status.updated` from the child agent. */
  updateSubagentMetrics(payload: {
    contextTokens?: number | undefined;
    usage?: TokenUsage | undefined;
    modelDisplay?: string | undefined;
    effortDisplay?: string | undefined;
  }): void {
    if (payload.contextTokens !== undefined && payload.contextTokens > 0) {
      this.subagentContextTokens = payload.contextTokens;
    }
    if (payload.usage !== undefined) {
      this.subagentUsage = payload.usage;
    }
    if (payload.modelDisplay !== undefined) {
      this.subagentModel = payload.modelDisplay;
    }
    if (payload.effortDisplay !== undefined) {
      this.subagentEffort = payload.effortDisplay;
    }
    this.headerText.setText(this.buildHeader());
    this.invalidate();
    this.notifySnapshotChange();
    this.ui?.requestRender();
  }

  /** Handles SDK `subagent.failed`. */
  onSubagentFailed(payload: { error: string }): void {
    this.subagentPhase = 'failed';
    this.subagentEndedAtMs ??= this.clock.now();
    this.subagentError = payload.error;
    this.syncSubagentElapsedTimer();
    this.headerText.setText(this.buildHeader());
    this.rebuildContent();
    this.notifySnapshotChange();
    this.ui?.requestRender();
  }

  /**
   * Records the actual terminal status of the backing background task so
   * the snapshot phase no longer relies on the spawn-success ToolResult.
   * Called for `agent-*` background tasks both live (when the bg agent
   * terminates non-successfully) and on resume (when reconcile
   * reclassifies a previously-running task as `lost`).
   */
  setBackgroundTaskTerminalStatus(
    status: 'completed' | 'failed' | 'timed_out' | 'killed' | 'lost',
    options: { errorText?: string | undefined } = {},
  ): void {
    const phase: 'done' | 'failed' = status === 'completed' ? 'done' : 'failed';
    const { errorText } = options;
    const phaseUnchanged = this.backgroundTaskTerminalPhase === phase;
    let errorChanged = false;
    if (phase === 'failed') {
      // Surface the failure line through the same `subagentError` slot that
      // `onSubagentFailed` writes. The standalone card reads this in
      // `buildSingleSubagentBlock`; the group card reads it via `errorText`
      // in `getSubagentSnapshot`. Priority:
      //   1. Explicit `errorText` from the caller (the real message from a
      //      live `subagent.failed` event) always wins — it is the most
      //      informative.
      //   2. Existing `subagentError` (could be from a prior
      //      `onSubagentFailed` or an earlier explicit override) is kept.
      //   3. Fall back to a friendly generic so the failure has SOME
      //      visible explanation when no source has supplied one.
      if (errorText !== undefined && this.subagentError !== errorText) {
        this.subagentError = errorText;
        errorChanged = true;
      } else if (this.subagentError === undefined) {
        const generic = backgroundFailureMessage(status);
        if (generic !== undefined) {
          this.subagentError = generic;
          errorChanged = true;
        }
      }
    }
    if (phaseUnchanged && !errorChanged) return;
    this.backgroundTaskTerminalPhase = phase;
    this.subagentEndedAtMs ??= this.clock.now();
    this.syncSubagentElapsedTimer();
    this.headerText.setText(this.buildHeader());
    this.rebuildContent();
    this.notifySnapshotChange();
  }

  /**
   * Mark a foreground subagent as detached-to-background. Called when a
   * `background.task.started` event arrives for this agent (i.e. the user
   * pressed Ctrl+B). Keeps the card showing `◐ backgrounded` instead of
   * flipping to `✓ Completed` when the spawn-success ToolResult lands.
   */
  markBackgrounded(): void {
    if (this.detachedFromForeground) return;
    this.detachedFromForeground = true;
    this.subagentPhase = 'backgrounded';
    this.headerText.setText(this.buildHeader());
    this.rebuildContent();
    this.notifySnapshotChange();
    this.ui?.requestRender();
  }

  /**
   * Subagent id for the backing AgentTool call, used by routing to find a
   * tool call's backing subagent when reconciling background task lifecycle
   * events.
   *
   * Two writers, in priority order:
   *   1. In-memory `subagentAgentId` — wired by `setSubagentMeta` /
   *      `onSubagentSpawned` for foreground agents. For backgrounded agents
   *      this stays undefined: `handleSubagentSpawned` early-returns before
   *      calling `tc.onSubagentSpawned`, and `applySubagentReplay` early-
   *      returns when the wire payload omits the `subagent` block — which
   *      it does for every replayed Agent call.
   *   2. The spawn-success ToolResult body — AgentTool unconditionally
   *      emits `agent_id: agent-N` for every Agent call (foreground and
   *      background). Parsing it gives the stable identifier even when the
   *      in-memory field is empty, which is the only way the resume path
   *      can reliably route a `background.task.terminated` to the right
   *      card and the only way the live path avoids matching by description
   *      and accidentally updating an unrelated Agent card that happens to
   *      share the same `args.description`.
   */
  getSubagentAgentId(): string | undefined {
    if (this.subagentAgentId !== undefined) return this.subagentAgentId;
    if (this.toolCall.name !== 'Agent' || this.result === undefined) return undefined;
    const match = this.result.output.match(/^agent_id:\s*(agent-[A-Za-z0-9_-]+)/m);
    return match?.[1];
  }

  /** `args.description` for `Agent` tool calls, used as a resume-path
   *  fallback when the wire format pre-dates persisted subagent ids and
   *  the only stable cross-restart identifier is the description string. */
  getAgentToolDescription(): string | undefined {
    if (this.toolCall.name !== 'Agent') return undefined;
    const desc = this.toolCall.args['description'];
    return typeof desc === 'string' ? desc : undefined;
  }

  appendSubagentText(text: string, kind: SubagentTextKind = 'text'): void {
    this.lastSubagentStreamKind = kind;
    // The preview window only ever shows a small tail, so keep the retained
    // buffer bounded instead of concatenating the whole history. Trimming the
    // merged buffer on each append costs O(cap + delta) regardless of how long
    // the agent has been running, and the text still ends with the newest
    // output.
    if (kind === 'thinking') {
      this.subagentThinkingText = tailPreviewText(this.subagentThinkingText + text);
    } else {
      this.subagentText = tailPreviewText(this.subagentText + text);
    }
    // Child-agent activity means it is running unless already terminal/backgrounded.
    if (
      this.subagentPhase === undefined ||
      this.subagentPhase === 'queued' ||
      this.subagentPhase === 'spawning'
    ) {
      this.subagentPhase = 'running';
    }
    this.headerText.setText(this.buildHeader());
    this.rebuildContent();
    this.notifySnapshotChange();
    this.ui?.requestRender();
  }

  appendSubToolCall(call: { id: string; name: string; args: Record<string, unknown> }): void {
    const existing = this.ongoingSubCalls.get(call.id);
    this.ongoingSubCalls.set(call.id, {
      name: call.name,
      args: call.args,
      streamingArguments: existing?.streamingArguments,
    });
    this.upsertSubToolActivity(call.id, call.name, call.args, 'ongoing');
    if (
      this.subagentPhase === undefined ||
      this.subagentPhase === 'queued' ||
      this.subagentPhase === 'spawning'
    ) {
      this.subagentPhase = 'running';
    }
    this.headerText.setText(this.buildHeader());
    this.rebuildContent();
    this.notifySnapshotChange();
    this.ui?.requestRender();
  }

  appendSubToolCallDelta(delta: {
    id: string;
    name?: string | undefined;
    argumentsPart: string | null;
  }): void {
    const existing = this.ongoingSubCalls.get(delta.id);
    const nextArgsText = appendStreamingArgsPreview(
      existing?.streamingArguments,
      delta.argumentsPart,
    );
    const parsed = parseArgsPreview(nextArgsText);
    const toolName = delta.name ?? existing?.name ?? t('tui.messages.toolCall.toolDefault');
    this.ongoingSubCalls.set(delta.id, {
      name: toolName,
      args: parsed,
      streamingArguments: nextArgsText,
    });
    this.upsertSubToolActivity(delta.id, toolName, parsed, 'ongoing');
    if (
      this.subagentPhase === undefined ||
      this.subagentPhase === 'queued' ||
      this.subagentPhase === 'spawning'
    ) {
      this.subagentPhase = 'running';
    }
    this.headerText.setText(this.buildHeader());
    this.rebuildContent();
    this.notifySnapshotChange();
    this.ui?.requestRender();
  }

  appendSubToolLiveOutput(
    id: string,
    text: string,
    options?: { readonly replace?: boolean },
  ): void {
    if (text.length === 0) return;
    const activity = this.subToolActivities.get(id);
    const ongoing = this.ongoingSubCalls.get(id);
    if (activity === undefined && ongoing === undefined) return;
    const name = activity?.name ?? ongoing?.name ?? t('tui.messages.toolCall.toolDefault');
    const args = activity?.args ?? ongoing?.args ?? {};
    const existingOutput = options?.replace === true ? '' : (activity?.output ?? '');
    const output = tailCapped(existingOutput + text, MAX_LIVE_OUTPUT_CHARS);
    this.upsertSubToolActivity(id, name, args, activity?.phase ?? 'ongoing', output);
    this.rebuildContent();
    this.notifySnapshotChange();
    this.ui?.requestRender();
  }

  finishSubToolCall(result: {
    tool_call_id: string;
    output: string;
    is_error?: boolean | undefined;
  }): void {
    const ongoing = this.ongoingSubCalls.get(result.tool_call_id);
    if (ongoing === undefined) return;
    this.ongoingSubCalls.delete(result.tool_call_id);
    this.finishedSubCalls.push({
      name: ongoing.name,
      args: ongoing.args,
      // Only the name and key argument of a finished sub-call are ever read;
      // keep just a bounded tail of the body so a huge result cannot linger.
      output: tailCapped(result.output, SUBAGENT_TOOL_OUTPUT_MAX_CHARS),
      isError: result.is_error ?? false,
    });
    this.upsertSubToolActivity(
      result.tool_call_id,
      ongoing.name,
      ongoing.args,
      result.is_error === true ? 'failed' : 'done',
      result.output,
    );
    while (this.finishedSubCalls.length > MAX_SUB_TOOL_CALLS_SHOWN) {
      this.finishedSubCalls.shift();
      this.hiddenSubCallCount += 1;
    }
    this.headerText.setText(this.buildHeader());
    this.rebuildContent();
    this.notifySnapshotChange();
    this.ui?.requestRender();
  }

  private buildHeader(): HeaderContent {
    const { toolCall, result } = this;
    const isFinished = result !== undefined;
    const isError = result?.is_error ?? false;
    const isTruncated = toolCall.truncated === true && !isFinished;

    const bullet = this.statusMarker();

    if (toolCall.name === 'NotifyUser' && isExperimentalFlagEnabled('notify_user')) {
      // An update card: the badge marks it as a notification rather than a tool
      // call, and the title rides the header so a long update stays one row
      // until ctrl+o expands it.
      const title = notifyUserTitle(isFinished ? toolCall.args : notifyUserLiveArgs(toolCall));
      const content: NotifyUserHeaderContent = {
        head: notifyUserPrefix(this.ui?.mode === 'fullscreen'),
        flex: { text: title, style: notifyTitleStyle, keep: 'head' },
        tail: '',
        notifyUserTitle: title,
      };
      return content;
    }

    if (toolCall.name === 'ExitPlanMode') {
      const label = currentTheme.boldFg('primary', t('tui.messages.toolCall.currentPlan'));
      if (!isFinished || result === undefined || result.is_error === true) {
        return label;
      }
      const outcome = interpretExitPlanModeOutcome(result.output);
      if (outcome.kind === 'approved') {
        const chipText =
          outcome.chosen !== undefined && outcome.chosen.length > 0
            ? t('tui.messages.toolCall.approvedWithOption', { option: outcome.chosen })
            : t('tui.messages.toolCall.approved');
        return `${label}${currentTheme.fg('success', ` · ${chipText}`)}`;
      }
      if (outcome.kind === 'auto_approved') {
        // Auto permission mode let the plan through without user review —
        // a warning-toned chip keeps "the user approved this" out of the UI.
        return `${label}${currentTheme.fg('warning', t('tui.messages.toolCall.planAutoApproved'))}`;
      }
      return label;
    }

    if (toolCall.name === 'AskUserQuestion') {
      const isBackgroundAsk = toolCall.args['background'] === true;
      const label = isFinished
        ? isError
          ? t('tui.messages.toolCall.couldNotCollectInput')
          : isBackgroundAsk
            ? t('tui.messages.toolCall.startedBackgroundQuestion')
            : t('tui.messages.toolCall.collectedAnswers')
        : isBackgroundAsk
          ? t('tui.messages.toolCall.startingBackgroundQuestion')
          : t('tui.messages.toolCall.waitingForInput');
      const tone = isError ? 'error' : 'primary';
      return `${bullet}${currentTheme.boldFg(tone, label)}`;
    }

    if (toolCall.name === 'NotifyUser' && isExperimentalFlagEnabled('notify_user')) {
      // The update itself lives in the panel above the input box; the card
      // is the durable trace in the transcript, so the header carries the
      // title (or the message's first line for updates without one) and
      // ctrl+o shows the whole message.
      if (isTruncated) {
        // max_tokens cut the arguments short: the call never ran and the
        // panel entry was dropped, so the card must not read as in flight.
        return `${bullet}${currentTheme.boldFg('error', t('tui.messages.toolCall.updateCutOff'))}${currentTheme.dim(` ${t('tui.messages.toolCall.updateArgumentsTruncated')}`)}`;
      }
      const delivery = notifyResultState(result?.output);
      const label = isFinished
        ? isError
          ? t('tui.messages.toolCall.updateCouldNotSend')
          : delivery === 'displayed'
            ? t('tui.messages.toolCall.updateSent')
            : delivery === 'suppressed'
              ? t('tui.messages.toolCall.updateNotDisplayed')
              : t('tui.messages.toolCall.updateCompleted')
        : t('tui.messages.toolCall.updateSending');
      const tone = isError ? 'error' : 'primary';
      const preview = extractKeyArgumentDetail(toolCall.name, toolCall.args, this.workspaceDir);
      const head = `${bullet}${currentTheme.boldFg(tone, label)}`;
      if (preview === null) return head;
      return {
        head: `${head}${currentTheme.dim(' (')}`,
        flex: { text: preview.text, style: dimHeaderStyle, keep: 'head' },
        tail: currentTheme.dim(')'),
      };
    }

    if (toolCall.name === 'Bash') {
      // The collapsed card is this header plus its outcome rows, so the header
      // carries the command's first line; the full command and its output only
      // render in the body once expanded (ctrl+o). Wording mirrors the other label-only
      // headers (e.g. AskUserQuestion): the whole label takes the tone colour.
      if (isTruncated) {
        return `${bullet}${currentTheme.fg('error', t('tui.messages.toolCall.verbTruncated'))} ${currentTheme.boldFg('primary', 'Bash')}`;
      }
      const label = isFinished
        ? t('tui.messages.toolCall.ranCommand')
        : t('tui.messages.toolCall.runningCommand');
      const tone = isError ? 'error' : 'primary';
      const command = extractKeyArgumentDetail(toolCall.name, toolCall.args, this.workspaceDir);
      const chipStr = isFinished && result !== undefined ? this.buildHeaderChip(result) : '';
      const head = `${bullet}${currentTheme.boldFg(tone, label)}`;
      if (command === null) return `${head}${chipStr}`;
      // The command takes whatever width the label and the chip leave over,
      // so it fills a wide terminal and the chip survives a narrow one.
      return {
        head: `${head}${currentTheme.dim(' · $ ')}`,
        flex: { text: command.text, style: dimHeaderStyle, keep: 'head' },
        tail: chipStr,
      };
    }

    const goalHeader = buildGoalToolHeader({
      toolCall,
      result,
      bullet,
      chip: isFinished && result !== undefined ? this.buildHeaderChip(result) : '',
    });
    if (goalHeader !== undefined) return goalHeader;

    const waitForHeader = buildWaitForHeader({
      toolCall,
      result,
      bullet,
      chip: isFinished && result !== undefined ? this.buildHeaderChip(result) : '',
    });
    if (waitForHeader !== undefined) return waitForHeader;

    const advisorHeader = buildAdvisorHeader({
      toolCall,
      result,
      bullet,
      chip: isFinished && result !== undefined ? this.buildHeaderChip(result) : '',
    });
    if (advisorHeader !== undefined) return advisorHeader;

    if (
      isFinished &&
      result !== undefined &&
      isPreflightFailureOutput(toolCall.name, result.output)
    ) {
      const failure = classifyPreflightFailure(toolCall.name, result.output);
      if (failure !== undefined) {
        return `${bullet}${currentTheme.boldFg('error', preflightTitle(failure.kind))} ${currentTheme.boldFg('primary', toolCall.name)}`;
      }
    }

    if (this.isSingleSubagentView()) {
      return this.buildSingleSubagentHeader();
    }

    const verb = isFinished
      ? toolCall.name === 'TodoList' && isTodoListRead(toolCall.args)
        ? t('tui.messages.toolCall.verbRead')
        : t('tui.messages.toolCall.verbUsed')
      : isTruncated
        ? t('tui.messages.toolCall.verbTruncated')
        : t('tui.messages.toolCall.verbUsing');
    const keyArg = extractKeyArgumentDetail(toolCall.name, toolCall.args, this.workspaceDir);
    const decoded = decodeMcpToolName(toolCall.name);
    const verbStyled = isTruncated ? currentTheme.fg('error', verb) : verb;
    const toolLabel =
      decoded !== null
        ? `${currentTheme.boldFg('primary', decoded.toolName)}${currentTheme.dim(` · MCP/${decoded.serverName}`)}`
        : currentTheme.boldFg('primary', toolCall.name);
    let chipStr = '';
    if (isFinished && result) chipStr = this.buildHeaderChip(result);
    const head = `${bullet}${verbStyled} ${toolLabel}`;
    if (keyArg === null) return `${head}${chipStr}`;
    return {
      head: `${head}${currentTheme.dim(' (')}`,
      flex: { text: keyArg.text, style: dimHeaderStyle, keep: keyArg.keep },
      tail: `${currentTheme.dim(')')}${chipStr}`,
    };
  }

  private buildHeaderChip(result: ToolResultBlockData): string {
    const text = chipText(this.toolCall, result);
    if (text.length === 0) return '';
    if (result.is_error) return currentTheme.fg('error', ` · ${text}`);
    return currentTheme.dim(` · ${text}`);
  }

  private rebuildContent(): void {
    this.hiddenContent = undefined;
    this.collapsedOutcomeClipsMemo = undefined;
    while (this.children.length > this.callPreviewEndIndex) {
      this.children.pop();
    }
    this.buildProgressBlock();
    this.buildDetachHintBlock();
    this.buildLiveOutputBlock();
    this.buildContent();
    this.buildSubagentBlock();
  }

  private rebuildBody(): void {
    this.hiddenContent = undefined;
    this.collapsedOutcomeClipsMemo = undefined;
    while (this.children.length > CARD_PREAMBLE_CHILDREN) {
      this.children.pop();
    }
    this.buildCallPreview();
    this.callPreviewEndIndex = this.children.length;
    this.buildProgressBlock();
    this.buildDetachHintBlock();
    this.buildLiveOutputBlock();
    this.buildContent();
    this.buildSubagentBlock();
  }

  /**
   * Render the accumulated `progressLines` between the call preview and
   * the result body. URLs inside a line are wrapped in an OSC 8 hyperlink
   * sequence so terminals that support it (iTerm2, Ghostty, kitty, modern
   * Terminal.app, VS Code) make the URL Cmd-clickable and expose
   * "Copy Link" via the context menu — even when pi-tui soft-wraps the
   * URL across multiple rows (pi-tui's wrapTextWithAnsi re-opens the
   * active OSC 8 link on each continuation line). Each embedded URL is
   * styled individually so surrounding prose keeps its default dim tone.
   */
  private buildProgressBlock(): void {
    if (this.progressLines.length === 0) return;
    if (this.result !== undefined) return;
    for (const raw of this.progressLines) {
      if (raw.length === 0) {
        this.addChild(new Text('', 2, 0));
        continue;
      }
      this.addChild(new Text(linkifyProgressUrls(raw), 2, 0));
    }
  }

  private buildLiveOutputBlock(): void {
    if (this.result !== undefined) return;
    if (this.liveOutput.length === 0) return;
    // Collapsed: the newest output line is the card's outcome row while the
    // command runs, so progress stays visible; the result's last line takes
    // the same row once it lands. ctrl+o shows the whole live tail.
    if (!this.expanded) {
      const lines = nonEmptyLines(this.liveOutput);
      const latest = lines.at(-1);
      // With earlier output above it, the newest line carries the same
      // leading ellipsis the finished card's last-line row uses.
      if (latest !== undefined) {
        this.addChild(outcomeLine(latest, lines.length > 1 ? 'above' : undefined));
      }
      return;
    }
    this.addChild(
      new ShellExecutionComponent({
        result: {
          tool_call_id: this.toolCall.id,
          output: this.liveOutput,
          is_error: false,
        },
        expanded: true,
      }),
    );
  }

  private buildSubagentBlock(): void {
    if (
      this.subagentAgentId === undefined &&
      this.ongoingSubCalls.size === 0 &&
      this.finishedSubCalls.length === 0 &&
      this.subagentText.length === 0 &&
      this.subagentPhase === undefined &&
      this.backgroundTaskTerminalPhase === undefined
    ) {
      return;
    }

    if (this.isSingleSubagentView()) {
      this.buildSingleSubagentBlock();
      return;
    }

    const phaseChip = this.formatPhaseChip();
    const headerLabel =
      this.subagentAgentName !== undefined
        ? t('tui.messages.toolCall.subagentWithName', {
            name: this.subagentAgentName,
            id: this.formatAgentId(),
          })
        : t('tui.messages.toolCall.subagentNoName', { id: this.formatAgentId() });
    this.addChild(new Text(`  ${currentTheme.dim(`↳ ${headerLabel}`)}${phaseChip}`, 0, 0));

    if (this.hiddenSubCallCount > 0) {
      const moreLabel = t(
        this.hiddenSubCallCount > 1
          ? 'tui.messages.toolCall.moreToolCalls_other'
          : 'tui.messages.toolCall.moreToolCalls_one',
        { count: this.hiddenSubCallCount },
      );
      this.addChild(new Text(currentTheme.italic(currentTheme.dim(`    ${moreLabel} …`)), 0, 0));
    }

    for (const sub of this.finishedSubCalls) {
      const mark = sub.isError ? currentTheme.fg('error', '✗') : currentTheme.fg('success', '•');
      const keyArg = extractKeyArgument(sub.name, sub.args, this.workspaceDir);
      const nameCol = currentTheme.fg('primary', sub.name);
      const argCol = keyArg ? currentTheme.dim(` (${keyArg})`) : '';
      this.addChild(
        new Text(`    ${mark} ${t('tui.messages.toolCall.used')} ${nameCol}${argCol}`, 0, 0),
      );
    }

    for (const [id, call] of this.ongoingSubCalls) {
      const keyArg = extractKeyArgument(call.name, call.args, this.workspaceDir);
      const nameCol = currentTheme.fg('primary', call.name);
      const argCol = keyArg ? currentTheme.dim(` (${keyArg})`) : '';
      void id;
      this.addChild(
        new Text(
          `    ${currentTheme.dim('…')} ${t('tui.messages.toolCall.using')} ${nameCol}${argCol}`,
          0,
          0,
        ),
      );
    }

    if (this.subagentText.length > 0) {
      const tailLines = tailSourceLines(this.subagentText, 3).split('\n');
      for (const line of tailLines) {
        this.addChild(new Text(`    ${currentTheme.dim(line)}`, 0, 0));
      }
    }

    // Result summary from subagent.completed.
    if (this.subagentPhase === 'done' && this.subagentResultSummary !== undefined) {
      const summaryLines = this.subagentResultSummary.split('\n').slice(0, 2);
      for (const line of summaryLines) {
        this.addChild(new Text(`    ${currentTheme.dim('└')} ${line}`, 0, 0));
      }
    }

    // Full error text from subagent.failed; do not collapse it.
    if (this.subagentPhase === 'failed' && this.subagentError !== undefined) {
      const errLines = this.subagentError.split('\n');
      for (const line of errLines) {
        this.addChild(new Text(`    ${currentTheme.fg('error', '└')} ${line}`, 0, 0));
      }
    }
  }

  /**
   * Header phase/token chip. No chip is shown when phase is undefined.
   *   queued        -> queued
   *   spawning      -> starting
   *   running       -> running
   *   done          -> N tools, 8.4k tok
   *   failed        -> failed
   *   backgrounded  -> backgrounded
   */
  private formatPhaseChip(): string {
    if (this.subagentPhase === undefined) return '';
    const parts: string[] = [];
    switch (this.subagentPhase) {
      case 'queued':
        parts.push(`${STATUS_DOT} ${t('tui.messages.toolCall.phaseQueued')}`);
        break;
      case 'spawning':
        parts.push(`↻ ${t('tui.messages.toolCall.phaseStarting')}`);
        break;
      case 'running':
        parts.push(`↻ ${t('tui.messages.toolCall.phaseRunning')}`);
        break;
      case 'done': {
        parts.push(currentTheme.fg('success', `✓ ${t('tui.messages.toolCall.phaseDone')}`));
        const toolCount = this.finishedSubCalls.length + this.hiddenSubCallCount;
        if (toolCount > 0) {
          parts.push(
            t(
              toolCount === 1
                ? 'tui.messages.toolCall.toolCount_one'
                : 'tui.messages.toolCall.toolCount_other',
              { count: toolCount },
            ),
          );
        }
        const tokens =
          formatSubagentContextTokens(this.subagentContextTokens) ??
          formatSubagentTokens(this.subagentUsage);
        if (tokens !== undefined) parts.push(tokens);
        break;
      }
      case 'failed':
        parts.push(currentTheme.fg('error', t('tui.messages.toolCall.phaseFailed')));
        break;
      case 'backgrounded':
        parts.push(t('tui.messages.agentGroup.backgrounded'));
        break;
    }
    return parts.length > 0 ? currentTheme.dim(` · ${parts.join(' · ')}`) : '';
  }

  private formatAgentId(): string {
    const id = this.subagentAgentId ?? '';
    return id.length > 10 ? id.slice(0, 10) + '…' : id;
  }

  private hasSubagentState(): boolean {
    return (
      this.subagentAgentId !== undefined ||
      this.ongoingSubCalls.size > 0 ||
      this.finishedSubCalls.length > 0 ||
      this.subToolActivities.size > 0 ||
      this.subagentText.length > 0 ||
      this.subagentThinkingText.length > 0 ||
      this.subagentPhase !== undefined ||
      this.backgroundTaskTerminalPhase !== undefined
    );
  }

  private isSingleSubagentView(): boolean {
    return this.toolCall.name === 'Agent' && this.hasSubagentState();
  }

  private getDerivedSubagentPhase(): SubagentPhase | undefined {
    if (this.backgroundTaskTerminalPhase !== undefined) {
      return this.backgroundTaskTerminalPhase;
    }
    // A foreground subagent detached via Ctrl+B keeps showing `backgrounded`
    // even after its spawn-success ToolResult lands, so the card doesn't flip
    // to `✓ Completed` and look like the work actually finished. Agents that
    // started in the background (`detachedFromForeground === false`) read as
    // `done` once their result lands.
    if (this.detachedFromForeground && this.subagentPhase === 'backgrounded') {
      return 'backgrounded';
    }
    if (this.result !== undefined) return this.result.is_error ? 'failed' : 'done';
    return this.subagentPhase;
  }

  private buildSingleSubagentHeader(): string {
    const phase = this.getDerivedSubagentPhase();
    const isDone = phase === 'done';
    const marker = this.buildSingleSubagentMarker(phase);
    const labelText = formatSubagentLabel(this.subagentAgentName);
    const label = currentTheme.boldFg('primary', labelText);
    const status = this.formatSingleSubagentStatus(phase);
    const rawDescription = str(this.toolCall.args['description']);
    const description =
      rawDescription.length > MAX_SUBAGENT_DESCRIPTION_LENGTH
        ? cutToCells(rawDescription, MAX_SUBAGENT_DESCRIPTION_LENGTH, 'head')
        : rawDescription;
    const descriptionPlain = description.length > 0 ? ` (${description})` : '';
    const descriptionText = descriptionPlain.length > 0 ? currentTheme.dim(descriptionPlain) : '';
    const statsText = this.formatSingleSubagentStatsText();
    if (isDone) {
      const completed = t('tui.messages.toolCall.singleSubagentCompleted', {
        description: descriptionPlain,
        stats: statsText,
      });
      return `${marker}${currentTheme.boldFg('success', labelText)} ${currentTheme.fg('success', completed)}`;
    }
    const stats = currentTheme.dim(statsText);
    return `${marker}${label} ${status}${descriptionText}${stats}`;
  }

  private formatSingleSubagentStatus(phase: SubagentPhase | undefined): string {
    switch (phase) {
      case 'done':
        return currentTheme.fg('success', t('tui.messages.toolCall.singleSubagent.completed'));
      case 'failed':
        return currentTheme.fg('error', t('tui.messages.toolCall.singleSubagent.failed'));
      case 'running':
        return currentTheme.fg('primary', t('tui.messages.toolCall.singleSubagent.running'));
      case 'backgrounded':
        return t('tui.messages.toolCall.singleSubagent.backgrounded');
      case 'queued':
        return currentTheme.fg('primary', t('tui.messages.toolCall.singleSubagent.queued'));
      case 'spawning':
      case undefined:
        return currentTheme.fg('primary', t('tui.messages.toolCall.singleSubagent.starting'));
    }
  }

  private formatSingleSubagentStatsText(): string {
    const parts: string[] = [];
    if (this.subagentModel !== undefined) parts.push(this.subagentModel);
    if (this.subagentEffort !== undefined) parts.push(this.subagentEffort);
    const toolCount = this.subToolActivities.size;
    parts.push(
      t(
        toolCount === 1
          ? 'tui.messages.toolCall.toolCount_one'
          : 'tui.messages.toolCall.toolCount_other',
        { count: toolCount },
      ),
    );
    const elapsed = this.getSubagentElapsedSeconds();
    if (elapsed !== undefined) parts.push(formatElapsed(elapsed));
    const tokens =
      this.subagentContextTokens && this.subagentContextTokens > 0
        ? this.subagentContextTokens
        : this.subagentUsage === undefined
          ? 0
          : usageTotal(this.subagentUsage);
    if (tokens > 0) parts.push(formatTokens(tokens));
    return ` · ${parts.join(' · ')}`;
  }

  private getSubagentElapsedSeconds(): number | undefined {
    if (this.subagentStartedAtMs === undefined) return undefined;
    const end = this.subagentEndedAtMs ?? this.clock.now();
    return Math.max(0, Math.floor((end - this.subagentStartedAtMs) / 1000));
  }

  private buildSingleSubagentMarker(phase: SubagentPhase | undefined): string {
    if (phase === 'failed') return currentTheme.fg('error', '✗ ');
    if (phase === 'done') return currentTheme.fg('success', STATUS_BULLET);
    if (phase === 'backgrounded') return currentTheme.dim('◐ ');
    // Active (queued / spawning / running): a braille spinner reads as alive
    // where a static bullet looked frozen.
    const frame = BRAILLE_SPINNER_FRAMES[this.subagentSpinnerFrame] ?? BRAILLE_SPINNER_FRAMES[0];
    return currentTheme.fg('primary', `${frame} `);
  }

  private buildSingleSubagentBlock(): void {
    const phase = this.getDerivedSubagentPhase();

    // Every state shares the same skeleton — header, a one-line tool summary,
    // and a fixed two-row content window — so the card height is identical
    // while running and after it finishes (no end-of-run shrink).
    this.addChild(new Text(this.buildSingleSubagentSummaryLine(), 0, 0));

    if (phase === 'failed') {
      this.addChild(this.buildSingleSubagentResultWindow('error'));
      return;
    }
    if (phase === 'done' || phase === 'backgrounded') {
      this.addChild(this.buildSingleSubagentResultWindow('output'));
      return;
    }
    this.addChild(this.buildSingleSubagentActiveWindow());
  }

  /** Most-recently-started sub-tool, preferring one that is still running. */
  private getCurrentSubToolActivity(): SubToolActivity | undefined {
    let latestOngoing: SubToolActivity | undefined;
    let latest: SubToolActivity | undefined;
    for (const activity of this.subToolActivities.values()) {
      if (latest === undefined || activity.orderSeq > latest.orderSeq) latest = activity;
      if (
        activity.phase === 'ongoing' &&
        (latestOngoing === undefined || activity.orderSeq > latestOngoing.orderSeq)
      ) {
        latestOngoing = activity;
      }
    }
    return latestOngoing ?? latest;
  }

  /**
   * The single live stream shown in the active window. A running sub-tool with
   * previewable output (Bash or any tool without a dedicated renderer) wins;
   * otherwise the most-recently-updated of the child agent's text / thinking.
   */
  private getActiveSubagentContent(): { text: string; tone: 'text' | 'thinking' } | undefined {
    const current = this.getCurrentSubToolActivity();
    if (
      current?.phase === 'ongoing' &&
      current.output !== undefined &&
      current.output.trim().length > 0 &&
      (current.name === 'Bash' || current.name === 'WaitFor' || isGenericToolResult(current.name))
    ) {
      return { text: current.output, tone: 'text' };
    }
    if (this.lastSubagentStreamKind === 'thinking' && this.subagentThinkingText.trim().length > 0) {
      return { text: this.subagentThinkingText.trimEnd(), tone: 'thinking' };
    }
    if (this.subagentText.trim().length > 0) {
      return { text: this.subagentText, tone: 'text' };
    }
    if (this.subagentThinkingText.trim().length > 0) {
      return { text: this.subagentThinkingText.trimEnd(), tone: 'thinking' };
    }
    return undefined;
  }

  private buildSingleSubagentSummaryLine(): string {
    const toolCount = this.subToolActivities.size;
    const countLabel = t(
      toolCount === 1
        ? 'tui.messages.toolCall.toolCount_one'
        : 'tui.messages.toolCall.toolCount_other',
      { count: toolCount },
    );
    const current = this.getCurrentSubToolActivity();
    if (current === undefined) {
      return currentTheme.dim(`  · ${countLabel}`);
    }
    const verb =
      current.phase === 'ongoing'
        ? t('tui.messages.toolCall.using')
        : t('tui.messages.toolCall.used');
    const keyArg = extractKeyArgument(current.name, current.args, this.workspaceDir);
    const nameCol = currentTheme.fg('primary', current.name);
    const argCol = keyArg ? currentTheme.dim(` (${keyArg})`) : '';
    const mark =
      current.phase === 'failed'
        ? currentTheme.fg('error', ' ✗')
        : current.phase === 'done'
          ? currentTheme.fg('success', ' ✓')
          : '';
    return `${currentTheme.dim(`  · ${countLabel} · `)}${verb} ${nameCol}${argCol}${mark}`;
  }

  private buildSingleSubagentActiveWindow(): Component {
    const gutter = currentTheme.dim('│');
    const content = this.getActiveSubagentContent();
    // Keep both tones muted: a bright `fg('text')` here flashed white whenever
    // the window flipped between thinking and a brief text/tool-output segment.
    const text =
      content === undefined ? '…' : tailSourceLines(content.text, THINKING_PREVIEW_LINES * 4);
    const styled =
      content === undefined
        ? currentTheme.dim(text)
        : content.tone === 'thinking'
          ? currentTheme.dim(text)
          : currentTheme.fg('textDim', text);
    // Always exactly two rows (padded when short) so the live window matches
    // the finished card's height.
    return new PrefixedWrappedLine(
      `  ${gutter} `,
      `  ${gutter} `,
      styled,
      THINKING_PREVIEW_LINES,
      THINKING_PREVIEW_LINES,
    );
  }

  private buildSingleSubagentResultWindow(kind: 'output' | 'error'): Component {
    const gutter = currentTheme.dim('│');
    const source = kind === 'error' ? this.subagentError : this.subagentText;
    const text = source === undefined ? '' : tailNonEmptyLines(source, 2).join('\n');
    const styled =
      kind === 'error' ? currentTheme.fg('error', text) : currentTheme.fg('text', text);
    return new PrefixedWrappedLine(
      `  ${gutter} `,
      `  ${gutter} `,
      styled,
      THINKING_PREVIEW_LINES,
      THINKING_PREVIEW_LINES,
    );
  }

  private buildCallPreview(): void {
    const name = this.toolCall.name;
    if (name === 'ExitPlanMode') {
      this.buildPlanPreview();
      return;
    }
    if (this.result === undefined && this.toolCall.truncated === true) {
      this.addChild(
        new Text(currentTheme.dim(t('tui.messages.toolCall.argumentsTruncated')), 2, 0),
      );
      return;
    }
    if (name === 'NotifyUser' && isExperimentalFlagEnabled('notify_user')) {
      // Collapsed: header only (the panel shows the live text). Expanded:
      // the full message as Markdown, indented under the header.
      if (!this.expanded) return;
      const message = str(this.toolCall.args['message']).trim();
      if (message.length === 0) return;
      this.addChild(
        new Markdown(message, 2, 0, this.markdownTheme, undefined, {
          ...createMarkdownOptions(),
          copySource: true,
        }),
      );
      return;
    }
    if (this.result === undefined && this.toolCall.streamingArguments !== undefined) {
      this.buildStreamingPreview(this.toolCall.streamingArguments);
      return;
    }
    // Cap Edit's diff as soon as args finalize, not only when the result
    // lands — mirroring Write's writeShouldCap below. Otherwise the render
    // tick between finalized args (streamingArguments cleared by the
    // `tool.call.started` payload) and the result draws the full diff, then
    // snaps back to the cap: a height collapse that triggers pi-tui's full
    // redraw and wipes scrollback. Streaming frames (streamingArguments set)
    // still take buildStreamingPreview above and never reach here.
    const shouldCap = !this.expanded;
    if (name === 'Write') {
      const content = str(this.toolCall.args['content']);
      if (content.length === 0) return;
      const filePath = str(this.toolCall.args['file_path'] ?? this.toolCall.args['path']);
      const lang = langFromPath(filePath);
      // Cap as soon as args finalize, not just when result lands. Otherwise the
      // brief render tick between finalized args and result draws the full file,
      // and the snap back to the collapsed cap triggers pi-tui's full-redraw
      // path which wipes the terminal scrollback (pre-TUI history). The cap
      // swaps the hidden rows for a one-line hint, so capping a single row
      // would render at the same height as the full preview.
      const totalLines = codeLineCount(content);
      const writeShouldCap = !this.expanded && totalLines > COMMAND_PREVIEW_LINES + 1;
      const shown = writeShouldCap
        ? highlightLinesWindow(content, lang, 0, COMMAND_PREVIEW_LINES).lines
        : highlightLines(content, lang);
      const remaining = totalLines - shown.length;
      for (const [i, line] of shown.entries()) {
        const lineNum = currentTheme.dim(String(i + 1).padStart(4) + '  ');
        this.addChild(new Text(lineNum + line, 2, 0));
      }
      if (writeShouldCap && remaining > 0) {
        this.addChild(
          new Text(
            currentTheme.dim(
              t('tui.messages.toolCall.moreLinesHint', {
                remaining,
                total: totalLines,
              }),
            ),
            2,
            0,
          ),
        );
      }
    } else if (name === 'Edit') {
      const oldStr = str(this.toolCall.args['old_string']);
      const newStr = str(this.toolCall.args['new_string']);
      if (oldStr.length === 0 && newStr.length === 0) return;
      const filePath = str(this.toolCall.args['file_path'] ?? this.toolCall.args['path']);
      const lines = renderDiffLinesClustered(oldStr, newStr, filePath, {
        contextLines: 3,
        maxLines: shouldCap ? COMMAND_PREVIEW_LINES : undefined,
      });
      for (const [index, line] of lines.entries()) {
        const text = new Text(line, 2, 0);
        this.addChild(index === 0 ? new CardOnly(text) : text);
      }
    } else if (name === 'Bash') {
      // The engine stamps the cwd the command actually executes in (the bound
      // environment's resolved path) into display.cwd; show it whenever it says
      // something the card does not already — a remote environment's path or an
      // explicit cwd argument. A stamp equal to the local workspace dir is
      // the default local case and keeps the card's current shape.
      const executionCwd = this.stampedExecutionCwd();
      if (executionCwd !== undefined) {
        this.addChild(new Text(currentTheme.dim(`cwd: ${executionCwd}`), 2, 0));
      }
      // Collapsed: the header already carries the command's first line, so no
      // command body is added; the outcome row comes from the live tail or the
      // result renderer. Expanded: the full command, across the whole lifecycle.
      // Owned solely by buildCallPreview so the command never renders twice;
      // shellExecutionResultRenderer renders the result only.
      if (!this.expanded) return;
      const command = str(this.toolCall.args['command']);
      if (command.length === 0) return;
      this.addChild(
        new CardOnly(
          new ShellExecutionComponent({
            command,
            showCommand: true,
            commandPreviewLines: undefined,
          }),
        ),
      );
    }
  }

  private stampedExecutionCwd(): string | undefined {
    const display = this.toolCall.display;
    if (display?.kind !== 'command') return undefined;
    const cwd = display.cwd;
    if (cwd === undefined || cwd.length === 0 || cwd === this.workspaceDir) return undefined;
    return cwd;
  }

  /**
   * Live-rendering during the `tool.call.delta` streaming window.
   *
   * For tools we recognise, we reach into the partial JSON (via
   * `extractPartialStringField`) and render a stable high-signal
   * preview: Write's `content` as highlighted code, Edit's argument
   * receive progress, Bash's `$ command`, etc. While args are still
   * streaming we render from a bounded preview buffer; once the result lands,
   * the preview snaps to the collapsed cap unless the user has expanded.
   */
  private buildStreamingPreview(streamText: string): void {
    const name = this.toolCall.name;
    const previewText = streamText.slice(0, STREAMING_ARGS_PREVIEW_MAX_CHARS);
    if (name === 'Write') {
      const content = extractPartialStringField(previewText, 'content');
      if (content === undefined || content.length === 0) return;
      const filePath =
        extractPartialStringField(previewText, 'file_path') ??
        extractPartialStringField(previewText, 'path') ??
        '';
      const lang = langFromPath(filePath);
      const maxLines = COMMAND_PREVIEW_LINES;
      const totalLines = codeLineCount(content);
      const { lines: scrollLines } = highlightLinesWindow(
        content,
        lang,
        Math.max(0, totalLines - maxLines),
        maxLines,
      );
      for (const [i, line] of scrollLines.entries()) {
        const originalLineNumber = totalLines - scrollLines.length + i;
        const lineNum = currentTheme.dim(String(originalLineNumber + 1).padStart(4) + '  ');
        this.addChild(new Text(lineNum + line, 2, 0));
      }
      return;
    }
    if (name === 'Edit') {
      const filePath =
        extractPartialStringField(previewText, 'file_path') ??
        extractPartialStringField(previewText, 'path') ??
        '';
      const bytes = Buffer.byteLength(previewText, 'utf8');
      const startedAtMs = this.toolCall.streamingStartedAtMs;
      const elapsedSeconds =
        startedAtMs === undefined
          ? 0
          : Math.max(0, Math.floor((this.clock.now() - startedAtMs) / 1000));
      const target =
        filePath.length > 0 ? t('tui.messages.toolCall.preparingChangesTarget', { filePath }) : '';
      const progress = t('tui.messages.toolCall.preparingChanges', {
        target,
        size: formatByteSize(bytes),
        elapsed: formatElapsed(elapsedSeconds),
      });
      this.addChild(new Text(currentTheme.dim(progress), 2, 0));
      return;
    }
    if (name === 'Bash' && this.expanded) {
      const cmd = extractPartialStringField(previewText, 'command');
      if (cmd === undefined || cmd.length === 0) return;
      this.addChild(
        new CardOnly(
          new ShellExecutionComponent({
            command: cmd,
            showCommand: true,
            commandPreviewLines: undefined,
          }),
        ),
      );
    }
    // Unknown tools: nothing sensible to stream without a schema, so
    // leave the body blank and let the header do the talking.
  }

  private buildPlanPreview(): void {
    // Priority: inline `args.plan`, approved plan parsed from result, then
    // asynchronously injected currentPlan used while approval is in flight.
    // Once a plan is found, PlanBoxComponent renders it.
    const plan = this.resolvePlanForPreview();
    if (plan.length === 0) return;
    const path = this.resolvePlanPath();
    this.addChild(
      new PlanBoxComponent(plan, this.markdownTheme, currentTheme.color('success'), path, {
        status: this.resolvePlanBoxStatus(),
      }),
    );
  }

  private resolvePlanForPreview(): string {
    const inlinePlan = str(this.toolCall.args['plan']);
    if (inlinePlan.length > 0) return inlinePlan;
    if (this.result !== undefined && !this.result.is_error) {
      const approved = extractApprovedPlan(this.result.output);
      if (approved.length > 0) return approved;
    }
    return this.currentPlan ?? '';
  }

  // Priority: approved result.output with 'Plan saved to: <path>', then the
  // planPath asynchronously injected by setPlanInfo while approval is in flight.
  private resolvePlanPath(): string | undefined {
    if (this.result !== undefined && !this.result.is_error) {
      const fromResult = interpretExitPlanModeOutcome(this.result.output).path;
      if (fromResult !== undefined && fromResult.length > 0) return fromResult;
    }
    return this.planPath;
  }

  private resolvePlanBoxStatus(): { label: string; colorHex: string } | undefined {
    const result = this.result;
    if (this.toolCall.name !== 'ExitPlanMode' || result === undefined) return undefined;
    if (!isExitPlanModeOutcomeOutput(result.output)) return undefined;
    const outcome = interpretExitPlanModeOutcome(result.output);
    if (outcome.kind !== 'rejected') return undefined;
    return { label: t('tui.messages.toolCall.rejected'), colorHex: currentTheme.color('error') };
  }

  private buildContent(): void {
    const { result } = this;
    if (result === undefined) return;

    if (this.toolCall.name === 'AgentSwarm') {
      this.buildAgentSwarmResultSummary(result);
      return;
    }

    if (!result.output) return;

    if (this.isSingleSubagentView()) {
      return;
    }

    // Outputs that start with a `<system-reminder>` tag are harness-injected
    // reminders piggy-backing on a tool result (e.g. a finalize hook rewrote
    // the output). They are noise for the user, so suppress the body while
    // keeping the header chip intact. Match the full reminder tag only: tool
    // metadata no longer travels inside `output` (it rides the result's
    // `note` side channel), so real output starting with a literal `<system>`
    // is user data and must stay visible.
    if (result.output.trimStart().startsWith('<system-reminder>')) {
      return;
    }

    if (this.toolCall.name === 'ExitPlanMode' && isExitPlanModeOutcomeOutput(result.output)) {
      // Approved plans are already rendered by buildCallPreview via
      // resolvePlanForPreview. Rejected or revise feedback uses a warning label
      // plus normal body text so it remains visible in the transcript.
      const outcome = interpretExitPlanModeOutcome(result.output);
      if (outcome.kind === 'rejected' && outcome.feedback !== undefined) {
        const trimmed = outcome.feedback.trim();
        if (trimmed.length > 0) {
          const labelTone = (text: string) => currentTheme.boldFg('warning', text);
          this.addChild(new Text(labelTone(t('tui.messages.toolCall.suggestionLabel')), 2, 0));
          for (const line of trimmed.split('\n')) {
            this.addChild(new Text(line, 4, 0));
          }
        }
      }
      return;
    }

    // TodoList: the card shows the reported list instead of the text dump, so
    // a resumed session still reads the list from the transcript.
    if (this.toolCall.name === 'TodoList' && !result.is_error) {
      const todos = todoListFromResult(result.output);
      if (todos.length > 0) this.addChild(new TodoCardBody(todos, this.expanded));
      return;
    }

    if (this.toolCall.name === 'EnterPlanMode' && !result.is_error) {
      return;
    }

    // NotifyUser: the message is the call's argument (rendered by
    // buildCallPreview when expanded); the acknowledgement output is noise.
    if (
      this.toolCall.name === 'NotifyUser' &&
      isExperimentalFlagEnabled('notify_user') &&
      !result.is_error &&
      notifyResultState(result.output) === 'displayed'
    ) {
      return;
    }

    if (
      this.toolCall.name === 'AskUserQuestion' &&
      this.toolCall.args['background'] !== true &&
      !result.is_error &&
      this.renderAskUserQuestionResult(result.output)
    ) {
      return;
    }

    const renderer = pickResultRenderer(this.toolCall.name);
    const components = renderer(this.toolCall, result, {
      expanded: this.expanded,
    });
    for (const component of components) {
      this.addChild(component);
    }
  }

  private buildAgentSwarmResultSummary(result: ToolResultBlockData): void {
    const summary = agentSwarmResultSummaryFromOutput(result.output);
    const dim = (s: string): string => currentTheme.fg('textDim', s);
    const segments: string[] = [];

    if (summary.completed > 0) {
      segments.push(
        currentTheme.fg(
          'success',
          `${SUCCESS_MARK.trimEnd()} ${t('tui.messages.toolCall.completedStatus', { count: String(summary.completed) })}`,
        ),
      );
    }
    if (summary.failed > 0) {
      segments.push(
        currentTheme.fg(
          'error',
          `${FAILURE_MARK.trimEnd()} ${t('tui.messages.toolCall.failedStatus', { count: String(summary.failed) })}`,
        ),
      );
    }
    if (summary.aborted > 0) {
      segments.push(
        currentTheme.fg(
          'warning',
          `${ABORTED_MARK} ${t('tui.messages.toolCall.abortedStatus', { count: String(summary.aborted) })}`,
        ),
      );
    }

    if (segments.length > 0) {
      this.addChild(
        new Text(
          `${dim(t('tui.messages.toolCall.agentSwarmLabel'))}${segments.join(dim(' · '))}`,
          2,
          0,
        ),
      );
      return;
    }

    const isAborted = result.is_error === true && /\b(?:aborted|cancelled)\b/i.test(result.output);
    const colorToken = isAborted ? 'warning' : result.is_error === true ? 'error' : 'success';
    const label = isAborted
      ? `${ABORTED_MARK} ${t('tui.messages.toolCall.abortedPeriod')}`
      : result.is_error === true
        ? `${FAILURE_MARK.trimEnd()} ${t('tui.messages.toolCall.failedPeriod')}`
        : `${SUCCESS_MARK.trimEnd()} ${t('tui.messages.toolCall.completedPeriod')}`;
    this.addChild(
      new Text(
        `${dim(t('tui.messages.toolCall.agentSwarmLabel'))}${currentTheme.fg(colorToken, label)}`,
        2,
        0,
      ),
    );
  }

  /**
   * Render AskUserQuestion's JSON payload as a friendly Q/A list.
   * Returns true on success (caller skips the default JSON dump);
   * false on parse failure (caller falls back to raw display).
   */
  private renderAskUserQuestionResult(output: string): boolean {
    let parsed: unknown;
    try {
      parsed = JSON.parse(output);
    } catch {
      return false;
    }
    if (typeof parsed !== 'object' || parsed === null) return false;

    const accent = (text: string) => currentTheme.fg('primary', text);

    const answers = (parsed as { answers?: unknown }).answers;
    const note = (parsed as { note?: unknown }).note;

    const hasAnswers =
      typeof answers === 'object' && answers !== null && Object.keys(answers).length > 0;

    if (!hasAnswers) {
      const noteText =
        typeof note === 'string' && note.length > 0
          ? note
          : t('tui.messages.toolCall.userDismissedQuestion');
      this.addChild(new Text(currentTheme.dim(`  ${noteText}`), 0, 0));
      return true;
    }

    for (const [question, answer] of Object.entries(answers as Record<string, unknown>)) {
      const answerText = typeof answer === 'string' ? answer : JSON.stringify(answer);
      this.addChild(new Text(`  ${currentTheme.dim('Q')}  ${question}`, 0, 0));
      this.addChild(new Text(`  ${accent('→')}  ${answerText}`, 0, 0));
    }
    return true;
  }
}

/**
 * Computes the second-level "latest activity" line for group rows:
 *   1. latest ongoing sub-tool (`Using {name} ({keyArg})`)
 *   2. latest finished sub-tool (`Used {name} ({keyArg})`)
 *   3. last non-empty line from accumulated subagent text
 */
function computeLatestActivity(
  ongoing: ReadonlyMap<string, OngoingSubCall>,
  finished: readonly FinishedSubCall[],
  text: string,
  workspaceDir?: string,
): string | undefined {
  if (ongoing.size > 0) {
    const lastOngoing = [...ongoing.values()].at(-1);
    if (lastOngoing !== undefined) {
      return formatActivityLine(
        t('tui.messages.toolCall.using'),
        lastOngoing.name,
        lastOngoing.args,
        workspaceDir,
      );
    }
  }
  if (finished.length > 0) {
    const last = finished.at(-1);
    if (last !== undefined) {
      return formatActivityLine(
        t('tui.messages.toolCall.used'),
        last.name,
        last.args,
        workspaceDir,
      );
    }
  }
  if (text.length > 0) {
    const tail = lastNonEmptyLine(text);
    if (tail !== undefined) return tail;
  }
  return undefined;
}

function formatActivityLine(
  verb: string,
  toolName: string,
  args: Record<string, unknown>,
  workspaceDir?: string,
): string {
  const keyArg = extractKeyArgument(toolName, args, workspaceDir);
  return keyArg ? `${verb} ${toolName} (${keyArg})` : `${verb} ${toolName}`;
}

/**
 * Render one status line: URLs become OSC 8 hyperlinks so terminals that
 * support the sequence make them Cmd-clickable and expose "Copy Link", while
 * the surrounding prose keeps the dim tone. The matcher is built per call — a
 * module-level /g regex would carry `lastIndex` from line to line.
 */
function linkifyProgressUrls(text: string): string {
  if (!text.includes('http')) return currentTheme.dim(text);
  return text.replaceAll(/https?:\/\/\S+/g, (url) => {
    const visible = currentTheme.underlineFg('warning', url);
    return `\u001B]8;;${url}\u001B\\${visible}\u001B]8;;\u001B\\`;
  });
}
