import { isAbsolute, relative, sep } from 'node:path';

import {
  Container,
  Spacer,
  stripTerminalSequences,
  Text,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from '@moonshot-ai/pi-tui';
import type { Component, MarkdownTheme, TUI } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  Span,
  spansFromAnsi,
  TextBlock,
  themeColor,
  type DomComponent,
} from '@moonshot-ai/pi-tui/dom';
import { Markdown, type KimiMarkdownOptions } from '#/tui/components/markdown/markdown';
import { highlightLines, langFromPath, splitPlainLines } from '#/tui/components/media/code-highlight';
import { renderClusteredDiff, renderDiffLinesClustered } from '#/tui/components/media/diff-preview';
import {
  BRAILLE_SPINNER_FRAMES,
  BRAILLE_SPINNER_INTERVAL_MS,
  COMMAND_PREVIEW_LINES,
  DETACH_HINT_TEXT,
  FOREGROUND_BASH_HINT_DELAY_MS,
  MESSAGE_INDENT,
  OUTCOME_MAX_LINES,
  RESULT_PREVIEW_LINES,
  SUBAGENT_PREVIEW_TEXT_MAX_CHARS,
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
  SUCCESS_MARK,
} from '#/tui/constant/symbols';
import { t, type LocalizedText } from '#/tui/i18n';
import { currentTheme, fgHex } from '#/tui/theme';
import { createMarkdownTheme } from '#/tui/theme/pi-tui-theme';
import type { Elapsed, ToolCallBlockData, ToolResultBlockData } from '#/tui/types';
import type { TokenUsage } from '@moonshot-ai/kimi-code-sdk';
import { appendStreamingArgsPreview } from '#/tui/utils/event-payload';
import { isDetachableForegroundToolCall } from '#/tui/utils/foreground-task';
import { createMarkdownOptions } from '#/tui/utils/markdown-options';
import { notifyResultState } from '#/tui/utils/notify-result';
import { hasDetailLayoutWidth, hasLayoutWidth } from '#/tui/utils/component-capabilities';
import { isExperimentalFlagEnabled } from '#/tui/commands/experimental-flags';
import { decodeMcpToolName } from '#/tui/utils/mcp-tool-name';
import { isRenderCacheEnabled } from '#/tui/utils/render-cache';
import { formatTokenCount } from '#/utils/usage/usage-format';

import { agentSwarmResultSummaryFromOutput } from './agent-swarm-progress';
import { PlanBoxComponent } from './plan-box';
import {
  POINTER_BACKGROUNDS,
  TruncatedHeaderLine,
  unselectableAnsiNodes,
  type HeaderContent,
  type HeaderSegments,
} from './truncated-header-line';
import { ShellExecutionComponent } from './shell-execution';
import { chipText, countNonEmptyLines } from './tool-renderers/chip';
import { buildGoalToolHeader, isGoalToolName, parseGoalToolOutput } from './tool-renderers/goal';
import { searchNoticeOnly } from './tool-renderers/grep-output';
import { parseReadMediaOutput } from './tool-renderers/media';
import { nonEmptyLines, outcomeLine, outcomeRows } from './tool-renderers/outcome';
import {
  buildExpandHintRow,
  TruncatedOutputComponent,
  trimTrailingEmptyLines,
} from './tool-renderers/truncated';
import {
  CardOnly,
  CloneableDomBox,
  createToolCardFrame,
  dimPaddedText,
  domElementForCard,
  domElementForDetail,
  formatBytes,
  formatElapsed,
  indentedDimText,
  isSpilledToolOutput,
  styledToolSpan,
  ToolTextComponent,
  WidthAwareDomBox,
  type CloneableDomComponent,
} from './tool-renderers/types';
import { isGenericToolResult, pickResultRenderer } from './tool-renderers/registry';
import {
  isTodoListRead,
  TodoCardBody,
  todoCardHidesItems,
  todoListFromResult,
} from './tool-renderers/todo';
import { sanitizeShellOutput } from '#/tui/utils/shell-output';
import { buildWaitForHeader, parseWaitForOutput } from './tool-renderers/wait-for';

const MAX_ARG_LENGTH = 60;
const MAX_SUB_TOOL_CALLS_SHOWN = 4;
const MAX_SUBAGENT_DESCRIPTION_LENGTH = 60;
const APPROVED_PLAN_MARKER = '## Approved Plan:';
const AUTO_APPROVED_PLAN_MARKER = '## Plan (auto-approved, not user-reviewed):';
const STREAMING_PROGRESS_INTERVAL_MS = 1000;
const PROGRESS_URL_RE = /https?:\/\/\S+/g;
const ABORTED_MARK = '⊘';
const MAX_LIVE_OUTPUT_CHARS = 50_000;
const CARD_PREAMBLE_CHILDREN = 2;
const dimHeaderStyle = (text: string): string => currentTheme.dim(text);
const notifyTitleStyle = (text: string): string => currentTheme.boldFg('textStrong', text);

type SubagentTextKind = 'thinking' | 'text';
type SubagentPhase = 'queued' | 'spawning' | 'running' | 'done' | 'failed' | 'backgrounded';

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

function subToolVerb(phase: SubToolActivity['phase']): string {
  return phase === 'ongoing' ? t({ en: 'Using', zh: '正在调用' }) : t({ en: 'Used', zh: '已调用' });
}

interface SubToolActivity {
  readonly id: string;
  name: string;
  args: Record<string, unknown>;
  phase: 'ongoing' | 'done' | 'failed';
  output?: string;
  readonly orderSeq: number;
}

export interface ToolCallSubagentSnapshot {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly toolCallDescription: string;
  readonly agentName: string | undefined;
  readonly model?: string;
  readonly effort?: string;
  readonly phase: SubagentPhase | undefined;
  readonly foregroundTaskRunning: boolean;
  readonly toolCount: number;
  readonly elapsedSeconds: number | undefined;
  readonly tokens: number;
  readonly isError: boolean;
  readonly errorText: string | undefined;
  readonly latestActivity: string | undefined;
}

export interface ToolCallReadSnapshot {
  readonly toolCallId: string;
  readonly filePath: string | undefined;
  readonly phase: 'pending' | 'done' | 'failed';
  readonly lines: number;
}

function backgroundFailureMessage(
  status: 'completed' | 'failed' | 'timed_out' | 'killed' | 'lost' | undefined,
): LocalizedText | undefined {
  switch (status) {
    case 'lost':
      return {
        en: 'Background agent lost (session restarted before completion)',
        zh: '后台智能体已丢失（会话在它完成前重启）',
      };
    case 'killed':
      return { en: 'Background agent killed', zh: '后台智能体已停止' };
    case 'timed_out':
      return { en: 'Background agent timed out', zh: '后台智能体超时' };
    case 'failed':
      return { en: 'Background agent failed', zh: '后台智能体失败' };
    case 'completed':
    case undefined:
      return undefined;
  }
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function formatSubagentContextTokens(contextTokens: number | undefined): string | undefined {
  if (contextTokens === undefined || contextTokens <= 0) return undefined;
  return `${formatTokenCount(contextTokens)} tok`;
}

function usageInputTotal(usage: TokenUsage): number {
  return (usage.inputOther ?? 0) + (usage.inputCacheRead ?? 0) + (usage.inputCacheCreation ?? 0);
}

function usageTotal(usage: TokenUsage | undefined): number {
  if (usage === undefined) return 0;
  return usageInputTotal(usage) + usage.output;
}

function formatSubagentTokens(usage: TokenUsage | undefined): string | undefined {
  const total = usageTotal(usage);
  if (total <= 0) return undefined;
  return `${formatTokenCount(total)} tok`;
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
  readonly kind: 'approved' | 'auto_approved' | 'rejected' | 'undecided';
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
  if (!isExitPlanModeOutcomeOutput(output)) return { kind: 'undecided' };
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
  if (
    value.length <= STREAMING_ARGS_PREVIEW_MAX_CHARS &&
    previewText.trimEnd().endsWith('}')
  ) {
    try {
      const parsed = JSON.parse(previewText) as unknown;
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {}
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

function truncateArgValue(key: string, value: string): string {
  if (value.length <= MAX_ARG_LENGTH) return value;
  if (PATH_KEYS.has(key)) {
    return '…' + value.slice(value.length - (MAX_ARG_LENGTH - 1));
  }
  return value.slice(0, MAX_ARG_LENGTH - 1) + '…';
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

export interface KeyArgument {
  readonly text: string;
  readonly keep: 'head' | 'tail';
}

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
    Agent: ['description', 'prompt'],
    NotifyUser: ['title', 'message'],
  };

  if (toolName === 'Glob') {
    const pattern = args['pattern'];
    if (typeof pattern !== 'string' || pattern.length === 0) return null;
    let summary = pattern;
    const path = args['path'];
    if (typeof path === 'string' && path.length > 0) {
      summary += ` · ${makeWorkspaceRelativePath(path, workspaceDir)}`;
    }
    if (args['include_ignored'] === true) {
      summary += t({ en: ' · include ignored', zh: ' · 含已忽略的文件' });
    }
    return { text: summary, keep: 'head' };
  }

  const candidates = keyMap[toolName] ?? Object.keys(args);
  for (const key of candidates) {
    const val = args[key];
    if (typeof val === 'string' && val.length > 0) {
      const firstLine = val.split('\n')[0] ?? val;
      const displayValue =
        toolName === 'Bash' && val.includes('\n') ? `${firstLine}…` : firstLine;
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
  if (raw === undefined || raw.length === 0) return t({ en: 'SubAgent', zh: '子智能体' });
  const label = raw
    .split(/[-_\s]+/)
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
  if (/\bagent$/i.test(label)) return label;
  return t({ en: `${label} Agent`, zh: `${label} 智能体` });
}

function tailNonEmptyLines(text: string, maxLines: number): string[] {
  if (text.length === 0) return [];
  const lines: string[] = [];
  let end = text.length;
  while (end > 0 && lines.length < maxLines) {
    const start = text.lastIndexOf('\n', end - 1);
    const line = text.slice(start + 1, end).trimEnd();
    if (line.trim().length > 0) lines.push(line);
    end = start === -1 ? 0 : start;
  }
  return lines.toReversed();
}

function tailSourceLines(text: string, maxLines: number): string {
  let end = text.length;
  for (let seen = 0; seen < maxLines; seen++) {
    if (end === 0) return text;
    const start = text.lastIndexOf('\n', end - 1);
    if (start === -1) return text;
    end = start;
  }
  return text.slice(end + 1);
}

function tailPreviewText(text: string): string {
  if (text.length <= SUBAGENT_PREVIEW_TEXT_MAX_CHARS) return text;
  const tail = text.slice(text.length - SUBAGENT_PREVIEW_TEXT_MAX_CHARS);
  const lineBreak = tail.indexOf('\n');
  if (lineBreak !== -1) {
    const aligned = tail.slice(lineBreak + 1);
    if (tailNonEmptyLines(aligned, 2).length === 2) {
      return stripTerminalSequences(aligned);
    }
  }
  return stripTerminalSequences(tail);
}

function lastNonEmptyLine(text: string): string | undefined {
  let end = text.length;
  while (end > 0) {
    const start = text.lastIndexOf('\n', end - 1);
    const trimmed = text.slice(start + 1, end).trim();
    if (trimmed.length > 0) return trimmed;
    end = start === -1 ? 0 : start;
  }
  return undefined;
}

class PrefixedWrappedLine extends WidthAwareDomBox {
  private renderCache: { width: number; lines: string[] } | undefined;

  constructor(
    private readonly firstPrefix: string,
    private readonly continuationPrefix: string,
    private readonly text: string,
    private readonly tailLines?: number,
    private readonly minLines?: number,
  ) {
    super();
  }

  protected override onInvalidate(): void {
    this.renderCache = undefined;
  }

  protected override populateDomBox(box: Box, boxWidth: number): void {
    const prefixWidth = Math.max(
      visibleWidth(this.firstPrefix),
      visibleWidth(this.continuationPrefix),
    );
    const contentWidth = Math.max(1, boxWidth - prefixWidth);
    const wrapped = wrapTextWithAnsi(this.text.replaceAll('\t', '   '), contentWidth);
    const tail =
      this.tailLines !== undefined && wrapped.length > this.tailLines
        ? wrapped.slice(wrapped.length - this.tailLines)
        : wrapped;
    const rowCount = Math.max(tail.length, this.minLines ?? 0, 1);
    Object.assign(box.style, {
      flexDirection: 'row',
      minHeight: this.minLines,
      maxHeight: this.tailLines,
    });
    const gutterBlock = new TextBlock();
    gutterBlock.style.width = prefixWidth;
    gutterBlock.style.flexShrink = 0;
    gutterBlock.style.userSelect = 'none';
    gutterBlock.style.pointerEvents = 'none';
    for (let index = 0; index < rowCount; index++) {
      if (index > 0) gutterBlock.append('\n');
      gutterBlock.append(...spansFromAnsi(index === 0 ? this.firstPrefix : this.continuationPrefix));
    }
    const contentBlock = new TextBlock();
    Object.assign(contentBlock.style, { flexGrow: 1, flexBasis: 0 });
    const hasVisibleText = tail.some((line) => stripTerminalSequences(line).trim().length > 0);
    if (!hasVisibleText) {
      contentBlock.style.userSelect = 'none';
      contentBlock.style.pointerEvents = 'none';
      contentBlock.append(' ');
    } else {
      contentBlock.append(...spansFromAnsi(tail.join('\n')));
    }
    box.replaceChildren(gutterBlock, contentBlock);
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

function bulletedHeader(marker: string, head: string): HeaderSegments {
  return {
    marker,
    head,
    flex: { text: '', keep: 'head' },
    tail: '',
  };
}

interface NotifyUserHeaderContent extends HeaderSegments {
  readonly notifyUserTitle: string;
}

function isNotifyUserHeaderContent(content: HeaderContent): content is NotifyUserHeaderContent {
  return typeof content !== 'string' && 'notifyUserTitle' in content;
}

function notifyUserPrefix(fullscreen: boolean): string {
  if (fullscreen) return currentTheme.fg('primary', STATUS_BULLET);
  return `${currentTheme.bg(
    'primary',
    fgHex(NOTIFY_USER_MARK_FOREGROUND)(t(NOTIFY_USER_MARK)),
  )} `;
}

function notifyUserLiveArgs(toolCall: ToolCallBlockData): Record<string, unknown> {
  const stream = toolCall.streamingArguments;
  if (stream === undefined) return toolCall.args;
  return {
    ...toolCall.args,
    title: extractPartialStringField(stream, 'title') ?? toolCall.args['title'],
    message: extractPartialStringField(stream, 'message') ?? toolCall.args['message'],
  };
}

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
    .replaceAll('**', '')
    .trim();
}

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
      this.prefix = content.marker ?? content.head;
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

  protected override syncDomElement(width?: number): void {
    const box = this[DOM_ELEMENT]();
    if (this.title === undefined || !this.expanded) {
      box.style.flexDirection = 'column';
      super.syncDomElement(width);
      return;
    }
    const { prefixBlock, titleBlock } = this.buildExpandedDomRow();
    box.style.flexDirection = 'row';
    box.replaceChildren(prefixBlock, titleBlock);
  }

  override createDomElement(width?: number): Box {
    if (this.title === undefined || !this.expanded) return super.createDomElement(width);
    const box = new Box();
    box.style.flexDirection = 'row';
    const { prefixBlock, titleBlock } = this.buildExpandedDomRow();
    box.append(prefixBlock, titleBlock);
    return box;
  }

  private buildExpandedDomRow(): {
    prefixBlock: TextBlock;
    titleBlock: TextBlock;
  } {
    const prefixBlock = new TextBlock();
    prefixBlock.style.width = visibleWidth(this.prefix);
    prefixBlock.style.flexShrink = 0;
    prefixBlock.style.userSelect = 'none';
    prefixBlock.style.pointerEvents = 'none';
    prefixBlock.append(...spansFromAnsi(this.prefix));
    const titleBlock = new TextBlock(this.title ?? '');
    titleBlock.style.flexGrow = 1;
    titleBlock.style.flexBasis = 0;
    titleBlock.style.bold = true;
    titleBlock.style.color = themeColor('textStrong');
    return { prefixBlock, titleBlock };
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
    const continuation =
      remainder.length > 0 ? wrapTextWithAnsi(remainder, continuationWidth) : [];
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

function stripTerminalSequencesExceptLinks(text: string): string {
  return text
    .split(/(\u001B\]8;[^;]*;[^\u0007\u001B]*(?:\u0007|\u001B\\))/g)
    .map((part) => (part.startsWith('\u001B]8;') ? part : stripTerminalSequences(part)))
    .join('');
}

function createDimmedMarkdownTheme(): MarkdownTheme {
  const dim = (text: string): string => currentTheme.dim(text);
  const stripHash = (text: string): string =>
    text.replace(/^((?:\u001B\[[0-9;]*m)*)#{1,6}[ \t]+/, '$1');
  return {
    heading: (text) => dim(stripHash(text)),
    link: dim,
    linkUrl: dim,
    code: dim,
    codeBlock: dim,
    codeBlockBorder: dim,
    quote: dim,
    quoteBorder: dim,
    hr: dim,
    listBullet: (text) => dim(text.replace(/^-/, '•')),
    bold: dim,
    italic: dim,
    strikethrough: dim,
    underline: dim,
    highlightCode: (code) => code.split('\n').map(dim),
  };
}

class NotifyUserMarkdown extends Markdown implements CloneableDomComponent {
  constructor(
    private readonly rawSource: string,
    private readonly padX: number,
    private readonly padY: number,
    private readonly mdTheme: MarkdownTheme,
    private readonly mdOptions?: KimiMarkdownOptions,
  ) {
    super(rawSource, padX, padY, mdTheme, undefined, mdOptions);
  }

  createDomElement(): Box {
    return new Markdown(
      this.rawSource,
      this.padX,
      this.padY,
      this.mdTheme,
      undefined,
      this.mdOptions,
    )[DOM_ELEMENT]();
  }
}

class ToolOutputMarkdown extends Markdown implements CloneableDomComponent {
  private dimCache: { source: string[]; lines: string[] } | undefined;
  private dimmedDomMarkdown: Markdown | undefined;

  constructor(
    private readonly rawSource: string,
    private readonly padX: number,
    private readonly padY: number,
    mdTheme: MarkdownTheme,
    private readonly mdOptions?: KimiMarkdownOptions,
  ) {
    super(rawSource, padX, padY, mdTheme, undefined, mdOptions);
  }

  override invalidate(): void {
    this.dimCache = undefined;
    this.dimmedDomMarkdown?.setTheme(createDimmedMarkdownTheme());
    this.dimmedDomMarkdown?.invalidate();
    super.invalidate();
  }

  override [DOM_ELEMENT](): Box {
    this.dimmedDomMarkdown ??= this.buildDimmedMarkdown();
    return this.dimmedDomMarkdown[DOM_ELEMENT]();
  }

  createDomElement(): Box {
    return this.buildDimmedMarkdown()[DOM_ELEMENT]();
  }

  private buildDimmedMarkdown(): Markdown {
    return new Markdown(
      this.rawSource,
      this.padX,
      this.padY,
      createDimmedMarkdownTheme(),
      { color: (text) => currentTheme.dim(text) },
      this.mdOptions,
    );
  }

  override render(width: number): string[] {
    const source = super.render(width);
    if (isRenderCacheEnabled() && this.dimCache?.source === source) return this.dimCache.lines;
    const lines = source.map((line) =>
      currentTheme.dim(
        truncateToWidth(stripTerminalSequencesExceptLinks(line).trimEnd(), Math.max(1, width), '…'),
      ),
    );
    if (isRenderCacheEnabled()) this.dimCache = { source, lines };
    return lines;
  }
}

class InteractiveExpandHintComponent extends CloneableDomBox {
  private readonly text: Text;

  constructor(private readonly hintText: string) {
    super();
    this.text = new Text(currentTheme.dim(hintText), 2, 0);
  }

  render(width: number): readonly string[] {
    return this.text.render(width);
  }

  protected override onInvalidate(): void {
    this.text.invalidate();
  }

  protected override populateDomBox(box: Box): void {
    box.replaceChildren(buildExpandHintRow(2, this.hintText, true));
  }
}

abstract class MultiLineTextDomBox extends CloneableDomBox {
  private readonly texts: readonly Text[];

  protected constructor(ansiLines: readonly string[], paddingX: number) {
    super();
    this.texts = ansiLines.map((line) => new Text(line, paddingX, 0));
  }

  render(width: number): readonly string[] {
    return this.texts.flatMap((text) => text.render(width));
  }

  protected override onInvalidate(): void {
    for (const text of this.texts) text.invalidate();
  }
}

class WritePreviewComponent extends MultiLineTextDomBox {
  constructor(
    private readonly entries: readonly {
      readonly lineNumber: number;
      readonly highlighted: string;
    }[],
  ) {
    super(
      entries.map(
        ({ lineNumber, highlighted }) =>
          currentTheme.dim(String(lineNumber).padStart(4) + '  ') + highlighted,
      ),
      2,
    );
  }

  protected override populateDomBox(box: Box): void {
    Object.assign(box.style, { paddingLeft: 2, paddingRight: 2 });
    const block = new TextBlock();
    for (const [index, { lineNumber, highlighted }] of this.entries.entries()) {
      if (index > 0) block.append('\n');
      block.append(
        styledToolSpan(String(lineNumber).padStart(4) + '  ', {
          dim: true,
          userSelect: 'none',
          pointerEvents: 'none',
        }),
        ...spansFromAnsi(highlighted),
      );
    }
    box.replaceChildren(block);
  }
}

function splitNodesWithUnselectablePrefix(
  nodes: readonly (Span | string)[],
  prefixLength: number,
): (Span | string)[] {
  if (prefixLength <= 0) return [...nodes];
  let remaining = prefixLength;
  const out: (Span | string)[] = [];
  for (const node of nodes) {
    if (remaining <= 0) {
      out.push(node);
      continue;
    }
    const text = typeof node === 'string' ? node : node.textContent;
    if (text.length <= remaining) {
      remaining -= text.length;
      if (typeof node === 'string') {
        out.push(styledToolSpan(text, { userSelect: 'none', pointerEvents: 'none' }));
      } else {
        const clone = styledToolSpan(text, { ...node.style, userSelect: 'none', pointerEvents: 'none' });
        if (node.href !== undefined) clone.href = node.href;
        out.push(clone);
      }
      continue;
    }
    const headText = text.slice(0, remaining);
    const tailText = text.slice(remaining);
    remaining = 0;
    if (typeof node === 'string') {
      out.push(styledToolSpan(headText, { userSelect: 'none', pointerEvents: 'none' }), tailText);
    } else {
      const headClone = styledToolSpan(headText, { ...node.style, userSelect: 'none', pointerEvents: 'none' });
      const tailClone = styledToolSpan(tailText, { ...node.style });
      if (node.href !== undefined) {
        headClone.href = node.href;
        tailClone.href = node.href;
      }
      out.push(headClone, tailClone);
    }
  }
  return out;
}

class EditDiffBodyComponent extends MultiLineTextDomBox {
  constructor(
    private readonly lines: readonly string[],
    private readonly hiddenHint: string | undefined,
  ) {
    super(hiddenHint === undefined ? lines : [...lines, hiddenHint], 2);
  }

  protected override populateDomBox(box: Box): void {
    const children: Box[] = [];
    if (this.lines.length > 0) {
      const codeBox = new Box();
      Object.assign(codeBox.style, { paddingLeft: 2, paddingRight: 2 });
      const block = new TextBlock();
      for (const [index, line] of this.lines.entries()) {
        const plain = stripTerminalSequences(line);
        const isGapMeta = plain.startsWith('     … ');
        if (index > 0) {
          block.append(isGapMeta ? styledToolSpan('\n', { userSelect: 'none' }) : '\n');
        }
        if (isGapMeta) {
          block.append(...unselectableAnsiNodes(line));
          continue;
        }
        const gutterMatch = /^(\s*\d+ )/.exec(plain);
        const gutterLen = gutterMatch?.[1]?.length ?? 0;
        block.append(...splitNodesWithUnselectablePrefix(spansFromAnsi(line), gutterLen));
      }
      codeBox.append(block);
      children.push(codeBox);
    }
    if (this.hiddenHint !== undefined) {
      children.push(buildExpandHintRow(2, stripTerminalSequences(this.hiddenHint), true));
    }
    box.replaceChildren(...children);
  }
}

function buildProgressDomNodes(raw: string): (Span | string)[] {
  if (raw.length === 0) return [];
  PROGRESS_URL_RE.lastIndex = 0;
  if (!PROGRESS_URL_RE.test(raw)) {
    PROGRESS_URL_RE.lastIndex = 0;
    return [styledToolSpan(raw, { dim: true })];
  }
  PROGRESS_URL_RE.lastIndex = 0;
  const nodes: (Span | string)[] = [];
  let cursor = 0;
  for (const match of raw.matchAll(PROGRESS_URL_RE)) {
    const start = match.index;
    const url = match[0];
    if (start > cursor) nodes.push(raw.slice(cursor, start));
    const link = styledToolSpan(url, { color: themeColor('warning'), underline: true });
    link.href = url;
    nodes.push(link);
    cursor = start + url.length;
  }
  if (cursor < raw.length) nodes.push(raw.slice(cursor));
  return nodes;
}

class StableSpacer extends Spacer {
  private cache: { width: number; lines: string[] } | undefined;

  override render(width: number): string[] {
    if (!isRenderCacheEnabled()) return super.render(width);
    if (this.cache?.width !== width) this.cache = { width, lines: super.render(width) };
    return this.cache.lines;
  }
}

export class ToolCallComponent extends Container implements DomComponent {
  private expanded = false;
  private toolCall: ToolCallBlockData;
  private readonly markdownTheme = createMarkdownTheme();
  private hiddenContent: boolean | undefined = undefined;
  private truncatedAtLastRender = false;
  readonly startedAtMs = Date.now();

  private result: ToolResultBlockData | undefined;
  private elapsed: Elapsed | undefined;
  private projectionVersion = 0;
  private ui: TUI | undefined;
  private planPath: string | undefined;
  private currentPlan: string | undefined;
  private headerText: TruncatedHeaderLine;
  private callPreviewEndIndex = 0;
  private domElement: Box | undefined;
  private domHeaderRow: Box | undefined;
  private domBodyBox: Box | undefined;
  private domRowDetail: Box | undefined;
  private cardLayoutWidth = 80;
  private detailLayoutWidth = 80;

  private subagentAgentId: string | undefined;
  private subagentAgentName: string | undefined;
  private readonly ongoingSubCalls = new Map<string, OngoingSubCall>();
  private readonly finishedSubCalls: FinishedSubCall[] = [];
  private readonly subToolActivities = new Map<string, SubToolActivity>();
  private subToolOrderSeq = 0;
  private hiddenSubCallCount = 0;
  private subagentText = '';
  private subagentThinkingText = '';
  private lastSubagentStreamKind: SubagentTextKind = 'text';
  private subagentPhase: SubagentPhase | undefined;
  private detachedFromForeground = false;
  private backgroundTaskTerminalPhase: 'done' | 'failed' | undefined;
  private subagentContextTokens: number | undefined;
  private subagentUsage: TokenUsage | undefined;
  private subagentModel: string | undefined;
  private subagentEffort: string | undefined;
  private subagentResultSummary: string | undefined;
  private subagentError: string | LocalizedText | undefined;
  private streamingProgressTimer: ReturnType<typeof setInterval> | undefined;
  private subagentElapsedTimer: ReturnType<typeof setInterval> | undefined;
  private subagentStartedAtMs: number | undefined;
  private subagentEndedAtMs: number | undefined;
  private subagentSpinnerFrame = 0;

  private progressLines: string[] = [];
  private progressStatusRows = 0;
  private static readonly MAX_PROGRESS_LINES = 24;
  private liveOutput = '';

  private detachHintTimer: ReturnType<typeof setTimeout> | undefined;
  private detachHintVisible = false;
  private foregroundTaskStartMs: number | undefined;

  private onSnapshotChange: (() => void) | undefined;

  constructor(
    toolCall: ToolCallBlockData,
    result: ToolResultBlockData | undefined,
    ui?: TUI,
    private readonly workspaceDir?: string,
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
    this.syncChildrenLayoutWidths();
    this.syncStreamingProgressTimer();
    this.syncSubagentElapsedTimer();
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

    if (!this.expanded) {
      this.truncatedAtLastRender = this.children.some(
        (child, index) =>
          (child instanceof TruncatedHeaderLine &&
            (index !== 1 ||
              (this.toolCall.name === 'Bash' && this.toolCall.truncated !== true)) &&
            child.wasTruncated()) ||
          ((child instanceof TruncatedOutputComponent || child instanceof ShellExecutionComponent) &&
            child.wasTruncated()),
      );
    } else if (
      !this.truncatedAtLastRender &&
      this.collapsedOutcomeClips(width)
    ) {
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
    this.rebuildBody();
  }

  [DOM_ELEMENT](): Box {
    if (this.domElement === undefined) {
      const { root, headerRow, bodyBox } = createToolCardFrame(this.headerText[DOM_ELEMENT]());
      root.addEventListener('connectchange', (event) => {
        if (event.detail.connected) {
          this.syncStreamingProgressTimer();
          this.syncSubagentElapsedTimer();
          this.syncDetachHintTimer();
          return;
        }
        this.stopStreamingProgressTimer();
        this.stopSubagentElapsedTimer();
        this.stopDetachHintTimer();
      });
      this.domElement = root;
      this.domHeaderRow = headerRow;
      this.domBodyBox = bodyBox;
      this.syncDomCardBody();
      this.syncHeaderPointerLook();
    }
    return this.domElement;
  }

  rowDetailElement(): Box {
    if (this.domRowDetail === undefined) {
      this.domRowDetail = new Box();
      this.syncDomRowDetail();
    }
    return this.domRowDetail;
  }

  setLayoutWidth(width: number): void {
    const next = Math.max(1, width);
    if (next === this.cardLayoutWidth) return;
    this.cardLayoutWidth = next;
    this.headerText.setLayoutWidth(next);
    for (let index = CARD_PREAMBLE_CHILDREN; index < this.children.length; index++) {
      const child = this.children[index];
      if (hasLayoutWidth(child)) child.setLayoutWidth(next);
    }
    this.syncHeaderPointerLook();
  }

  setDetailLayoutWidth(width: number): void {
    const next = Math.max(1, width);
    if (next === this.detailLayoutWidth) return;
    this.detailLayoutWidth = next;
    for (let index = CARD_PREAMBLE_CHILDREN; index < this.children.length; index++) {
      const child = this.children[index];
      if (hasDetailLayoutWidth(child)) child.setDetailLayoutWidth(next);
    }
    this.syncHeaderPointerLook();
  }

  private syncChildrenLayoutWidths(): void {
    this.headerText.setLayoutWidth(this.cardLayoutWidth);
    for (let index = CARD_PREAMBLE_CHILDREN; index < this.children.length; index++) {
      const child = this.children[index];
      if (hasLayoutWidth(child)) child.setLayoutWidth(this.cardLayoutWidth);
      if (hasDetailLayoutWidth(child)) child.setDetailLayoutWidth(this.detailLayoutWidth);
    }
  }

  private syncDomContainers(): void {
    this.syncDomCardBody();
    this.syncDomRowDetail();
  }

  private syncDomCardBody(): void {
    if (this.domBodyBox === undefined) return;
    const bodyChildren = this.children.slice(CARD_PREAMBLE_CHILDREN).map(domElementForCard);
    this.domBodyBox.replaceChildren(...bodyChildren);
  }

  private syncDomRowDetail(): void {
    if (this.domRowDetail === undefined) return;
    const parts = this.children
      .slice(CARD_PREAMBLE_CHILDREN)
      .filter((child) => !(child instanceof CardOnly))
      .map(domElementForDetail);
    this.domRowDetail.replaceChildren(...parts);
  }

  private syncHeaderPointerLook(): void {
    const headerRow = this.domHeaderRow;
    if (headerRow === undefined) return;
    if (this.expanded || this.hasHiddenContent()) {
      headerRow.style['&:hover'] = { backgroundColor: POINTER_BACKGROUNDS.hovered };
      headerRow.style['&:active'] = { backgroundColor: POINTER_BACKGROUNDS.pressed };
    } else {
      headerRow.style['&:hover'] = undefined;
      headerRow.style['&:active'] = undefined;
    }
  }

  private computeTruncatedAtWidth(width: number): boolean {
    if (!this.expanded) {
      return this.children.some(
        (child, index) =>
          (child instanceof TruncatedHeaderLine &&
            (index !== 1 ||
              (this.toolCall.name === 'Bash' && this.toolCall.truncated !== true)) &&
            child.wasTruncatedAt(width)) ||
          ((child instanceof TruncatedOutputComponent || child instanceof ShellExecutionComponent) &&
            child.wasTruncatedAt(width)),
      );
    }
    return this.collapsedOutcomeClips(width);
  }

  hasHiddenContent(): boolean {
    this.hiddenContent ??= this.computeHiddenContent();
    if (this.hiddenContent || this.truncatedAtLastRender) return true;
    const domWidth =
      this.domElement?.isConnected === true
        ? this.domElement.getBoundingClientRect().width || this.cardLayoutWidth
        : this.domRowDetail?.isConnected === true
          ? this.domRowDetail.getBoundingClientRect().width || this.detailLayoutWidth
          : 0;
    return domWidth > 0 ? this.computeTruncatedAtWidth(domWidth) : false;
  }

  private collapsedOutcomeClipCache: { width: number; clips: boolean } | undefined;

  private collapsedOutcomeClips(width: number): boolean {
    const cacheEnabled = isRenderCacheEnabled();
    if (cacheEnabled && this.collapsedOutcomeClipCache?.width === width) {
      return this.collapsedOutcomeClipCache.clips;
    }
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
    let clips = false;
    for (const row of rows) {
      if (!(row instanceof TruncatedHeaderLine)) continue;
      row.render(width);
      if (row.wasTruncated()) clips = true;
    }
    if (cacheEnabled) this.collapsedOutcomeClipCache = { width, clips };
    return clips;
  }

  isExpanded(): boolean {
    return this.expanded;
  }

  private computeHiddenContent(): boolean {
    const { name, args } = this.toolCall;
    if (this.isSingleSubagentView()) return false;
    if (this.toolCall.truncated === true && this.result === undefined) return false;
    if (
      name === 'NotifyUser' &&
      isExperimentalFlagEnabled('notify_user') &&
      this.result === undefined
    ) {
      return str(notifyUserLiveArgs(this.toolCall)['message']).trim().length > 0;
    }
    if (this.result === undefined && this.toolCall.streamingArguments !== undefined) {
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
    if (result.is_error === true) {
      const output = name === 'Bash' ? sanitizeShellOutput(result.output) : result.output;
      return trimTrailingEmptyLines(output.split('\n')).length > RESULT_PREVIEW_LINES + 1;
    }
    switch (name) {
      case 'ReadMediaFile':
        return (
          parseReadMediaOutput(result.output) !== null ||
          nonEmptyLines(result.output).length > OUTCOME_MAX_LINES
        );
      case 'Grep':
      case 'Glob':
        return (
          !searchNoticeOnly(this.toolCall, result.output) ||
          nonEmptyLines(result.output).length > OUTCOME_MAX_LINES
        );
      case 'WaitFor':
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
        return (
          !isExitPlanModeOutcomeOutput(result.output) &&
          nonEmptyLines(result.output).length > OUTCOME_MAX_LINES
        );
      case 'AskUserQuestion':
        return (
          args['background'] === true && nonEmptyLines(result.output).length > OUTCOME_MAX_LINES
        );
      case 'CreateGoal':
      case 'GetGoal':
        return (
          parseGoalToolOutput(result.output) === undefined &&
          nonEmptyLines(result.output).length > OUTCOME_MAX_LINES
        );
      case 'Edit':
      case 'Write':
        return false;
      case 'TodoList':
        return todoCardHidesItems(todoListFromResult(result.output));
      case 'SetGoalBudget':
      case 'UpdateGoal':
      case 'AgentSwarm':
      case 'EnterPlanMode':
        return false;
      default:
        return nonEmptyLines(result.output).length > OUTCOME_MAX_LINES;
    }
  }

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
        const filePath = str(args['file_path'] ?? args['path']);
        const full = renderDiffLinesClustered(oldStr, newStr, filePath, { contextLines: 3 });
        const capped = renderDiffLinesClustered(oldStr, newStr, filePath, {
          contextLines: 3,
          maxLines: COMMAND_PREVIEW_LINES,
        });
        return capped.length !== full.length || capped.at(-1) !== full.at(-1);
      }
      case 'Write': {
        const content = str(args['content']);
        return hasMoreLinesThan(content, COMMAND_PREVIEW_LINES + 1);
      }
      default:
        return false;
    }
  }

  setResult(result: ToolResultBlockData, elapsed: Elapsed): void {
    this.result = result;
    this.elapsed = elapsed;
    this.projectionVersion += 1;
    this.progressLines = [];
    this.progressStatusRows = 0;
    this.liveOutput = '';
    this.resetForegroundHintState();
    this.finalizeSubagentElapsedIfNeeded();
    this.syncStreamingProgressTimer();
    this.syncSubagentElapsedTimer();
    this.headerText.setText(this.buildHeader());
    this.rebuildBody();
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
    this.liveOutput += text;
    this.hiddenContent = undefined;
    if (this.liveOutput.length > MAX_LIVE_OUTPUT_CHARS) {
      this.liveOutput = `${t({ en: '[…truncated]', zh: '[…已截断]' })}\n${this.liveOutput.slice(
        this.liveOutput.length - MAX_LIVE_OUTPUT_CHARS,
      )}`;
    }
    this.rebuildContent();
    this.notifySnapshotChange();
    this.ui?.requestRender();
  }

  dispose(): void {
    this.stopStreamingProgressTimer();
    this.stopSubagentElapsedTimer();
    if (this.resetForegroundHintState()) this.rebuildBody();
  }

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

  setSubagentMeta(agentId: string, agentName?: string): void {
    if (this.subagentAgentId === agentId && this.subagentAgentName === agentName) return;
    this.subagentAgentId = agentId;
    this.subagentAgentName = agentName;
    this.headerText.setText(this.buildHeader());
    this.rebuildContent();
    this.notifySnapshotChange();
    this.ui?.requestRender();
  }

  setSnapshotListener(cb: (() => void) | undefined): void {
    this.onSnapshotChange = cb;
    if (cb !== undefined) cb();
  }

  getSubagentSnapshot(): ToolCallSubagentSnapshot {
    const finished = this.finishedSubCalls.length + this.hiddenSubCallCount;
    const contextTokens = this.subagentContextTokens;
    const tokens =
      contextTokens && contextTokens > 0
        ? contextTokens
        : (this.subagentUsage === undefined ? 0 : usageTotal(this.subagentUsage));
    const latestActivity = computeLatestActivity(
      this.ongoingSubCalls,
      this.finishedSubCalls,
      this.getCombinedSubagentText(),
      this.workspaceDir,
    );
    const derivedPhase = this.getDerivedSubagentPhase();
    const errorText =
      this.subagentErrorText() ?? (derivedPhase === 'failed' ? this.result?.output : undefined);
    return {
      toolCallId: this.toolCall.id,
      toolName: this.toolCall.name,
      toolCallDescription: str(this.toolCall.args['description']) || str(this.toolCall.description),
      agentName: this.subagentAgentName,
      model: this.subagentModel,
      effort: this.subagentEffort,
      phase: derivedPhase,
      foregroundTaskRunning: this.foregroundTaskStartMs !== undefined,
      toolCount: finished,
      elapsedSeconds: this.getSubagentElapsedSeconds(),
      tokens,
      isError: derivedPhase === 'failed',
      errorText,
      latestActivity,
    };
  }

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
      lines: countNonEmptyLines(this.result.output),
    };
  }

  get toolCallView(): Readonly<ToolCallBlockData> {
    return this.toolCall;
  }

  get toolResultView(): Readonly<ToolResultBlockData> | undefined {
    return this.result;
  }

  get foregroundTaskStartedAtMs(): number | undefined {
    return this.foregroundTaskStartMs;
  }

  get toolElapsed(): Elapsed | undefined {
    return this.elapsed;
  }

  get transcriptProjectionVersion(): number {
    return this.projectionVersion;
  }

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
      if (output !== undefined) existing.output = output;
      return;
    }
    this.subToolActivities.set(id, {
      id,
      name,
      args,
      phase,
      ...(output !== undefined ? { output } : {}),
      orderSeq: ++this.subToolOrderSeq,
    });
  }

  private subagentErrorText(): string | undefined {
    const error = this.subagentError;
    return error === undefined || typeof error === 'string' ? error : t(error);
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
    this.streamingProgressTimer = setInterval(() => {
      if (!this.isStreamingEditPreview()) {
        this.stopStreamingProgressTimer();
        return;
      }
      this.rebuildBody();
      this.ui?.requestRender();
    }, STREAMING_PROGRESS_INTERVAL_MS);
  }

  private stopStreamingProgressTimer(): void {
    if (this.streamingProgressTimer === undefined) return;
    clearInterval(this.streamingProgressTimer);
    this.streamingProgressTimer = undefined;
  }

  private isDetachHintEligible(): boolean {
    return isDetachableForegroundToolCall(this.toolCall);
  }

  private showDetachHint(): void {
    if (this.result !== undefined) return;
    if (!this.isDetachHintEligible()) return;
    if (this.foregroundTaskStartMs === undefined) return;
    if (this.detachHintVisible) return;
    this.detachHintVisible = true;
    this.rebuildBody();
    this.notifySnapshotChange();
    this.ui?.requestRender();
  }

  markForegroundTaskRunning(startedAtMs: number = Date.now()): void {
    if (this.result !== undefined) return;
    if (!this.isDetachHintEligible()) return;
    if (this.foregroundTaskStartMs !== undefined) return;
    if (this.ui === undefined) return;
    this.foregroundTaskStartMs = startedAtMs;
    if (this.toolCall.name === 'Agent') {
      this.showDetachHint();
      return;
    }
    this.syncDetachHintTimer();
  }

  private syncDetachHintTimer(): void {
    if (
      this.result !== undefined ||
      this.foregroundTaskStartMs === undefined ||
      this.detachHintVisible ||
      this.detachHintTimer !== undefined ||
      !this.isDetachHintEligible()
    ) {
      return;
    }
    const remaining = this.foregroundTaskStartMs + FOREGROUND_BASH_HINT_DELAY_MS - Date.now();
    if (remaining <= 0) {
      this.showDetachHint();
      return;
    }
    this.detachHintTimer = setTimeout(() => {
      this.detachHintTimer = undefined;
      this.showDetachHint();
    }, remaining);
  }

  clearForegroundTaskRunning(): void {
    if (!this.resetForegroundHintState()) return;
    this.rebuildBody();
    this.notifySnapshotChange();
    this.ui?.requestRender();
  }

  private resetForegroundHintState(): boolean {
    const hadState =
      this.foregroundTaskStartMs !== undefined ||
      this.detachHintVisible ||
      this.detachHintTimer !== undefined;
    this.foregroundTaskStartMs = undefined;
    this.detachHintVisible = false;
    this.stopDetachHintTimer();
    return hadState;
  }

  private stopDetachHintTimer(): void {
    if (this.detachHintTimer === undefined) return;
    clearTimeout(this.detachHintTimer);
    this.detachHintTimer = undefined;
  }

  private buildDetachHintBlock(): void {
    if (!this.detachHintVisible) return;
    if (this.result !== undefined) return;
    this.addChild(new CardOnly(dimPaddedText(t(DETACH_HINT_TEXT), 2, 'none')));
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
    this.subagentElapsedTimer = setInterval(() => {
      const latestPhase = this.getDerivedSubagentPhase();
      if (latestPhase !== 'queued' && latestPhase !== 'spawning' && latestPhase !== 'running') {
        this.stopSubagentElapsedTimer();
        return;
      }
      this.subagentSpinnerFrame = (this.subagentSpinnerFrame + 1) % BRAILLE_SPINNER_FRAMES.length;
      this.headerText.setText(this.buildHeader());
      this.notifySnapshotChange();
      this.ui?.requestRender();
    }, BRAILLE_SPINNER_INTERVAL_MS);
  }

  private stopSubagentElapsedTimer(): void {
    if (this.subagentElapsedTimer === undefined) return;
    clearInterval(this.subagentElapsedTimer);
    this.subagentElapsedTimer = undefined;
  }

  private finalizeSubagentElapsedIfNeeded(): void {
    if (
      this.toolCall.name === 'Agent' &&
      this.subagentStartedAtMs !== undefined &&
      this.subagentEndedAtMs === undefined
    ) {
      this.subagentEndedAtMs = Date.now();
    }
  }

  onSubagentSpawned(meta: {
    agentId: string;
    agentName?: string | undefined;
    runInBackground: boolean;
  }): void {
    this.subagentAgentId = meta.agentId;
    this.subagentAgentName = meta.agentName;
    this.subagentPhase = meta.runInBackground ? 'backgrounded' : 'queued';
    this.projectionVersion += 1;
    this.subagentStartedAtMs = Date.now();
    this.subagentEndedAtMs = undefined;
    this.syncSubagentElapsedTimer();
    this.headerText.setText(this.buildHeader());
    this.rebuildContent();
    this.notifySnapshotChange();
    this.ui?.requestRender();
  }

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

  onSubagentCompleted(payload: {
    contextTokens?: number | undefined;
    usage?: TokenUsage | undefined;
    resultSummary: string;
  }): void {
    this.subagentPhase = 'done';
    this.projectionVersion += 1;
    this.subagentEndedAtMs ??= Date.now();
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

  onSubagentFailed(payload: { error: string }): void {
    this.subagentPhase = 'failed';
    this.projectionVersion += 1;
    this.subagentEndedAtMs ??= Date.now();
    this.subagentError = payload.error;
    this.syncSubagentElapsedTimer();
    this.headerText.setText(this.buildHeader());
    this.rebuildContent();
    this.notifySnapshotChange();
    this.ui?.requestRender();
  }

  setBackgroundTaskTerminalStatus(
    status: 'completed' | 'failed' | 'timed_out' | 'killed' | 'lost',
    options: { errorText?: string | undefined } = {},
  ): void {
    const phase: 'done' | 'failed' = status === 'completed' ? 'done' : 'failed';
    const { errorText } = options;
    const phaseUnchanged = this.backgroundTaskTerminalPhase === phase;
    let errorChanged = false;
    if (phase === 'failed') {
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
    this.projectionVersion += 1;
    this.subagentEndedAtMs ??= Date.now();
    this.syncSubagentElapsedTimer();
    this.headerText.setText(this.buildHeader());
    this.rebuildContent();
    this.notifySnapshotChange();
  }

  markBackgrounded(): void {
    if (this.detachedFromForeground) return;
    this.detachedFromForeground = true;
    this.resetForegroundHintState();
    this.subagentPhase = 'backgrounded';
    this.projectionVersion += 1;
    this.headerText.setText(this.buildHeader());
    this.rebuildContent();
    this.notifySnapshotChange();
    this.ui?.requestRender();
  }

  getSubagentAgentId(): string | undefined {
    if (this.subagentAgentId !== undefined) return this.subagentAgentId;
    if (this.toolCall.name !== 'Agent' || this.result === undefined) return undefined;
    const match = this.result.output.match(/^agent_id:\s*(agent-[A-Za-z0-9_-]+)/m);
    return match?.[1];
  }

  getAgentToolDescription(): string | undefined {
    if (this.toolCall.name !== 'Agent') return undefined;
    const desc = this.toolCall.args['description'];
    return typeof desc === 'string' ? desc : undefined;
  }

  appendSubagentText(text: string, kind: SubagentTextKind = 'text'): void {
    this.lastSubagentStreamKind = kind;
    if (kind === 'thinking') {
      this.subagentThinkingText = tailPreviewText(this.subagentThinkingText + text);
    } else {
      this.subagentText = tailPreviewText(this.subagentText + text);
    }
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
      ...(existing?.streamingArguments !== undefined
        ? { streamingArguments: existing.streamingArguments }
        : {}),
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
    this.ongoingSubCalls.set(delta.id, {
      name: delta.name ?? existing?.name ?? 'Tool',
      args: parsed,
      streamingArguments: nextArgsText,
    });
    this.upsertSubToolActivity(delta.id, delta.name ?? existing?.name ?? 'Tool', parsed, 'ongoing');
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

  appendSubToolLiveOutput(id: string, text: string, options?: { readonly replace?: boolean }): void {
    if (text.length === 0) return;
    const activity = this.subToolActivities.get(id);
    const ongoing = this.ongoingSubCalls.get(id);
    if (activity === undefined && ongoing === undefined) return;
    const name = activity?.name ?? ongoing?.name ?? 'Tool';
    const args = activity?.args ?? ongoing?.args ?? {};
    const existingOutput = options?.replace === true ? '' : (activity?.output ?? '');
    let output = existingOutput + text;
    if (output.length > MAX_LIVE_OUTPUT_CHARS) {
      output = `${t({ en: '[…truncated]', zh: '[…已截断]' })}\n${output.slice(output.length - MAX_LIVE_OUTPUT_CHARS)}`;
    }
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
      output: result.output,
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

    if (toolCall.name === 'ExitPlanMode') {
      const label = currentTheme.boldFg('primary', t({ en: 'Current plan', zh: '当前计划' }));
      if (!isFinished || result === undefined || result.is_error === true) {
        return label;
      }
      const outcome = interpretExitPlanModeOutcome(result.output);
      if (outcome.kind === 'approved') {
        const chipText =
          outcome.chosen !== undefined && outcome.chosen.length > 0
            ? t({ en: `Approved: ${outcome.chosen}`, zh: `已批准：${outcome.chosen}` })
            : t({ en: 'Approved', zh: '已批准' });
        return `${label}${currentTheme.fg('success', ` · ${chipText}`)}`;
      }
      if (outcome.kind === 'auto_approved') {
        return `${label}${currentTheme.fg('warning', t({ en: ' · Auto-approved', zh: ' · 已自动批准' }))}`;
      }
      return label;
    }

    if (toolCall.name === 'AskUserQuestion') {
      const isBackgroundAsk = toolCall.args['background'] === true;
      const label = isFinished
        ? isError
          ? t({ en: 'Could not collect your input', zh: '未能收到你的回答' })
          : isBackgroundAsk
            ? t({ en: 'Started background question', zh: '已在后台提问' })
            : t({ en: 'Collected your answers', zh: '已收到你的回答' })
        : isBackgroundAsk
          ? t({ en: 'Starting background question', zh: '正在后台提问' })
          : t({ en: 'Waiting for your input', zh: '等待你回答' });
      const tone = isError ? 'error' : 'primary';
      return bulletedHeader(bullet, currentTheme.boldFg(tone, label));
    }

    if (toolCall.name === 'NotifyUser' && isExperimentalFlagEnabled('notify_user')) {
      if (isTruncated) {
        return bulletedHeader(
          bullet,
          currentTheme.boldFg('error', t({ en: 'Update cut off', zh: '进展被截断' })) +
            currentTheme.dim(
              t({ en: ' (arguments truncated by max_tokens)', zh: '（参数达到 max_tokens 上限）' }),
            ),
        );
      }
      const delivery = notifyResultState(result?.output);
      if (!isFinished || (!isError && delivery === 'displayed')) {
        const title = notifyUserTitle(isFinished ? toolCall.args : notifyUserLiveArgs(toolCall));
        const content: NotifyUserHeaderContent = {
          marker: notifyUserPrefix(this.ui?.mode === 'fullscreen'),
          head: '',
          flex: { text: title, style: notifyTitleStyle, keep: 'head' },
          tail: '',
          notifyUserTitle: title,
        };
        return content;
      }
      const label = isError
        ? t({ en: 'Could not send you an update', zh: '进展发送失败' })
        : delivery === 'displayed'
          ? t({ en: 'Sent you an update', zh: '已发送进展' })
          : delivery === 'suppressed'
            ? t({ en: 'Update not displayed', zh: '进展未显示' })
            : t({ en: 'Update completed', zh: '进展已处理' });
      const tone = isError ? 'error' : 'primary';
      const preview = extractKeyArgumentDetail(toolCall.name, toolCall.args, this.workspaceDir);
      const head = currentTheme.boldFg(tone, label);
      if (preview === null) return bulletedHeader(bullet, head);
      return {
        marker: bullet,
        head: `${head}${currentTheme.dim(' (')}`,
        flex: { text: preview.text, style: dimHeaderStyle, keep: 'head' },
        tail: currentTheme.dim(')'),
      };
    }

    if (toolCall.name === 'Bash') {
      if (isTruncated) {
        return bulletedHeader(
          bullet,
          `${currentTheme.fg('error', t({ en: 'Truncated', zh: '已截断' }))} ${currentTheme.boldFg('primary', 'Bash')}`,
        );
      }
      const label = isFinished
        ? t({ en: 'Ran a command', zh: '已运行命令' })
        : t({ en: 'Running a command', zh: '正在运行命令' });
      const tone = isError ? 'error' : 'primary';
      const command = extractKeyArgumentDetail(toolCall.name, toolCall.args, this.workspaceDir);
      const chipStr = isFinished && result !== undefined ? this.buildHeaderChip(result) : '';
      const head = currentTheme.boldFg(tone, label);
      if (command === null) return bulletedHeader(bullet, `${head}${chipStr}`);
      return {
        marker: bullet,
        head: `${head}${currentTheme.dim(' · $ ')}`,
        flex: { text: command.text, style: dimHeaderStyle, keep: 'head' },
        tail: chipStr,
      };
    }

    const goalHeader = buildGoalToolHeader({
      toolCall,
      result,
      bullet: '',
      chip: isFinished && result !== undefined ? this.buildHeaderChip(result) : '',
    });
    if (goalHeader !== undefined) return bulletedHeader(bullet, goalHeader);

    const waitForHeader = buildWaitForHeader({
      toolCall,
      result,
      bullet: '',
      chip: isFinished && result !== undefined ? this.buildHeaderChip(result) : '',
    });
    if (waitForHeader !== undefined) return bulletedHeader(bullet, waitForHeader);

    if (this.isSingleSubagentView()) {
      return this.buildSingleSubagentHeader();
    }

    const finishedVerb =
      toolCall.name === 'TodoList' && isTodoListRead(toolCall.args)
        ? t({ en: 'Read', zh: '已读取' })
        : t({ en: 'Used', zh: '已调用' });
    const verb = isFinished
      ? finishedVerb
      : isTruncated
        ? t({ en: 'Truncated', zh: '已截断' })
        : t({ en: 'Using', zh: '正在调用' });
    const keyArg = extractKeyArgumentDetail(toolCall.name, toolCall.args, this.workspaceDir);
    const decoded = decodeMcpToolName(toolCall.name);
    const verbStyled = isTruncated
      ? currentTheme.fg('error', verb)
      : verb;
    const toolLabel =
      decoded !== null
        ? `${currentTheme.boldFg('primary', decoded.toolName)}${currentTheme.dim(` · MCP/${decoded.serverName}`)}`
        : currentTheme.boldFg('primary', toolCall.name);
    let chipStr = '';
    if (isFinished && result) chipStr = this.buildHeaderChip(result);
    const head = `${verbStyled} ${toolLabel}`;
    if (keyArg === null) return bulletedHeader(bullet, `${head}${chipStr}`);
    return {
      marker: bullet,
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
    this.collapsedOutcomeClipCache = undefined;
    while (this.children.length > this.callPreviewEndIndex) {
      this.children.pop();
    }
    this.buildProgressBlock();
    this.buildDetachHintBlock();
    this.buildLiveOutputBlock();
    this.buildContent();
    this.buildSubagentBlock();
    this.syncChildrenLayoutWidths();
    this.syncDomContainers();
    this.syncHeaderPointerLook();
  }

  private rebuildBody(): void {
    this.hiddenContent = undefined;
    this.collapsedOutcomeClipCache = undefined;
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
    this.syncChildrenLayoutWidths();
    this.syncDomContainers();
    this.syncHeaderPointerLook();
  }

  private buildProgressBlock(): void {
    if (this.progressLines.length === 0) return;
    if (this.result !== undefined) return;
    for (const raw of this.progressLines) {
      if (raw.length === 0) {
        this.addChild(dimPaddedText('', 2, 'none'));
        continue;
      }
      PROGRESS_URL_RE.lastIndex = 0;
      const styled = PROGRESS_URL_RE.test(raw)
        ? raw.replace(PROGRESS_URL_RE, (url) => {
          const visible = currentTheme.underlineFg('warning', url);
          return `\u001B]8;;${url}\u001B\\${visible}\u001B]8;;\u001B\\`;
        })
        : currentTheme.dim(raw);
      PROGRESS_URL_RE.lastIndex = 0;
      this.addChild(
        new ToolTextComponent(styled, 2, 0, {
          paddingLeft: 2,
          paddingRight: 2,
          build: () => buildProgressDomNodes(raw),
        }),
      );
    }
  }

  private buildLiveOutputBlock(): void {
    if (this.result !== undefined) return;
    if (this.liveOutput.length === 0) return;
    if (!this.expanded) {
      const lines = nonEmptyLines(this.liveOutput);
      const latest = lines.at(-1);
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
        ? t({
            en: `subagent ${this.subagentAgentName} (${this.formatAgentId()})`,
            zh: `子智能体 ${this.subagentAgentName}（${this.formatAgentId()}）`,
          })
        : t({
            en: `subagent (${this.formatAgentId()})`,
            zh: `子智能体（${this.formatAgentId()}）`,
          });
    this.addChild(
      new ToolTextComponent(`  ${currentTheme.dim(`↳ ${headerLabel}`)}${phaseChip}`, 0, 0, {
        paddingLeft: 2,
        prefix: { width: 2, build: () => [styledToolSpan('↳ ', { dim: true })] },
        build: () => [styledToolSpan(headerLabel, { dim: true }), ...spansFromAnsi(phaseChip)],
      }),
    );

    if (this.hiddenSubCallCount > 0) {
      const suffix = this.hiddenSubCallCount > 1 ? 's' : '';
      const moreText = t({
        en: `${String(this.hiddenSubCallCount)} more tool call${suffix} …`,
        zh: `还有 ${String(this.hiddenSubCallCount)} 次工具调用…`,
      });
      this.addChild(
        new ToolTextComponent(currentTheme.italic(currentTheme.dim(`    ${moreText}`)), 0, 0, {
          paddingLeft: 4,
          userSelect: 'none',
          build: () => [styledToolSpan(moreText, { dim: true, italic: true })],
        }),
      );
    }

    for (const sub of this.finishedSubCalls) {
      const mark = sub.isError
        ? currentTheme.fg('error', '✗')
        : currentTheme.fg('success', '•');
      const keyArg = extractKeyArgument(sub.name, sub.args, this.workspaceDir);
      const nameCol = currentTheme.fg('primary', sub.name);
      const argCol = keyArg ? currentTheme.dim(` (${keyArg})`) : '';
      const line = t({
        en: `    ${mark} Used ${nameCol}${argCol}`,
        zh: `    ${mark} 已调用 ${nameCol}${argCol}`,
      });
      this.addChild(
        new ToolTextComponent(line, 0, 0, {
          paddingLeft: 4,
          prefix: {
            width: 2,
            build: () => [
              styledToolSpan(sub.isError ? '✗ ' : '• ', {
                color: themeColor(sub.isError ? 'error' : 'success'),
              }),
            ],
          },
          build: () => [
            t({ en: 'Used ', zh: '已调用 ' }),
            styledToolSpan(sub.name, { color: themeColor('primary') }),
            ...(keyArg ? [styledToolSpan(` (${keyArg})`, { dim: true })] : []),
          ],
        }),
      );
    }

    for (const [_id, call] of this.ongoingSubCalls) {
      const keyArg = extractKeyArgument(call.name, call.args, this.workspaceDir);
      const nameCol = currentTheme.fg('primary', call.name);
      const argCol = keyArg ? currentTheme.dim(` (${keyArg})`) : '';
      const line = t({
        en: `    ${currentTheme.dim('…')} Using ${nameCol}${argCol}`,
        zh: `    ${currentTheme.dim('…')} 正在调用 ${nameCol}${argCol}`,
      });
      this.addChild(
        new ToolTextComponent(line, 0, 0, {
          paddingLeft: 4,
          prefix: { width: 2, build: () => [styledToolSpan('… ', { dim: true })] },
          build: () => [
            t({ en: 'Using ', zh: '正在调用 ' }),
            styledToolSpan(call.name, { color: themeColor('primary') }),
            ...(keyArg ? [styledToolSpan(` (${keyArg})`, { dim: true })] : []),
          ],
        }),
      );
    }

    if (this.subagentText.length > 0) {
      const tailLines = tailSourceLines(this.subagentText, 3).split('\n');
      for (const line of tailLines) {
        this.addChild(indentedDimText(4, line));
      }
    }

    if (this.subagentPhase === 'done' && this.subagentResultSummary !== undefined) {
      const summaryLines = this.subagentResultSummary.split('\n').slice(0, 2);
      for (const line of summaryLines) {
        this.addChild(
          new ToolTextComponent(`    ${currentTheme.dim('└')} ${line}`, 0, 0, {
            paddingLeft: 4,
            prefix: { width: 2, build: () => [styledToolSpan('└ ', { dim: true })] },
            build: () => (line.length === 0 ? [' '] : [line]),
          }),
        );
      }
    }

    const errorText = this.subagentErrorText();
    if (this.subagentPhase === 'failed' && errorText !== undefined) {
      const errLines = errorText.split('\n');
      for (const line of errLines) {
        this.addChild(
          new ToolTextComponent(`    ${currentTheme.fg('error', '└')} ${line}`, 0, 0, {
            paddingLeft: 4,
            prefix: { width: 2, build: () => [styledToolSpan('└ ', { color: themeColor('error') })] },
            build: () => (line.length === 0 ? [' '] : [line]),
          }),
        );
      }
    }
  }

  private formatPhaseChip(): string {
    if (this.subagentPhase === undefined) return '';
    const parts: string[] = [];
    switch (this.subagentPhase) {
      case 'queued':
        parts.push(t({ en: '○ queued', zh: '○ 排队中' }));
        break;
      case 'spawning':
        parts.push(t({ en: '↻ starting…', zh: '↻ 正在启动…' }));
        break;
      case 'running':
        parts.push(t({ en: '↻ running', zh: '↻ 运行中' }));
        break;
      case 'done': {
        parts.push(currentTheme.fg('success', t({ en: '✓ done', zh: '✓ 已完成' })));
        const toolCount = this.finishedSubCalls.length + this.hiddenSubCallCount;
        if (toolCount > 0) {
          parts.push(
            t({
              en: `${String(toolCount)} tool${toolCount > 1 ? 's' : ''}`,
              zh: `${String(toolCount)} 次工具调用`,
            }),
          );
        }
        const tokens =
          formatSubagentContextTokens(this.subagentContextTokens) ??
          formatSubagentTokens(this.subagentUsage);
        if (tokens !== undefined) parts.push(tokens);
        break;
      }
      case 'failed':
        parts.push(currentTheme.fg('error', t({ en: '✗ failed', zh: '✗ 失败' })));
        break;
      case 'backgrounded':
        parts.push(t({ en: '◐ backgrounded', zh: '◐ 后台运行中' }));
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
    if (this.detachedFromForeground && this.subagentPhase === 'backgrounded') {
      return 'backgrounded';
    }
    if (this.result !== undefined) return this.result.is_error ? 'failed' : 'done';
    return this.subagentPhase;
  }

  private buildSingleSubagentHeader(): HeaderContent {
    const phase = this.getDerivedSubagentPhase();
    const isDone = phase === 'done';
    const marker = this.buildSingleSubagentMarker(phase);
    const labelText = formatSubagentLabel(this.subagentAgentName);
    const label = currentTheme.boldFg('primary', labelText);
    const status = this.formatSingleSubagentStatus(phase);
    const rawDescription = str(this.toolCall.args['description']);
    const description =
      rawDescription.length > MAX_SUBAGENT_DESCRIPTION_LENGTH
        ? `${rawDescription.slice(0, MAX_SUBAGENT_DESCRIPTION_LENGTH - 1)}…`
        : rawDescription;
    const descriptionPlain =
      description.length > 0 ? t({ en: ` (${description})`, zh: `（${description}）` }) : '';
    const descriptionText = descriptionPlain.length > 0 ? currentTheme.dim(descriptionPlain) : '';
    const statsText = this.formatSingleSubagentStatsText();
    if (isDone) {
      return bulletedHeader(
        marker,
        `${currentTheme.boldFg('success', labelText)} ${currentTheme.fg(
          'success',
          t({
            en: `Completed${descriptionPlain}${statsText}`,
            zh: `已完成${descriptionPlain}${statsText}`,
          }),
        )}`,
      );
    }
    const stats = currentTheme.dim(statsText);
    return bulletedHeader(marker, `${label} ${status}${descriptionText}${stats}`);
  }

  private formatSingleSubagentStatus(phase: SubagentPhase | undefined): string {
    switch (phase) {
      case 'done':
        return currentTheme.fg('success', t({ en: 'Completed', zh: '已完成' }));
      case 'failed':
        return currentTheme.fg('error', t({ en: 'Failed', zh: '失败' }));
      case 'running':
        return currentTheme.fg('primary', t({ en: 'Running', zh: '运行中' }));
      case 'backgrounded':
        return t({ en: 'Backgrounded', zh: '后台运行中' });
      case 'queued':
        return currentTheme.fg('primary', t({ en: 'Queued', zh: '排队中' }));
      case 'spawning':
      case undefined:
        return currentTheme.fg('primary', t({ en: 'Starting', zh: '启动中' }));
    }
  }

  private formatSingleSubagentStatsText(): string {
    const parts: string[] = [];
    if (this.subagentModel !== undefined) parts.push(this.subagentModel);
    if (this.subagentEffort !== undefined) parts.push(this.subagentEffort);
    parts.push(
      t({
        en: `${String(this.subToolActivities.size)} tool${this.subToolActivities.size === 1 ? '' : 's'}`,
        zh: `${String(this.subToolActivities.size)} 次工具调用`,
      }),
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
    const end = this.subagentEndedAtMs ?? Date.now();
    return Math.max(0, Math.floor((end - this.subagentStartedAtMs) / 1000));
  }

  private buildSingleSubagentMarker(phase: SubagentPhase | undefined): string {
    if (phase === 'failed') return currentTheme.fg('error', '✗ ');
    if (phase === 'done') return currentTheme.fg('success', STATUS_BULLET);
    if (phase === 'backgrounded') return currentTheme.dim('◐ ');
    const frame = BRAILLE_SPINNER_FRAMES[this.subagentSpinnerFrame] ?? BRAILLE_SPINNER_FRAMES[0];
    return currentTheme.fg('primary', `${frame} `);
  }

  private buildSingleSubagentBlock(): void {
    const phase = this.getDerivedSubagentPhase();

    this.addChild(this.buildSingleSubagentSummaryComponent());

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

  private subagentToolCountLabel(): string {
    const count = this.subToolActivities.size;
    return t({
      en: `${String(count)} tool${count === 1 ? '' : 's'}`,
      zh: `${String(count)} 次工具调用`,
    });
  }

  private buildSingleSubagentSummaryComponent(): ToolTextComponent {
    const ansi = this.buildSingleSubagentSummaryLine();
    return new ToolTextComponent(ansi, 0, 0, {
      paddingLeft: 2,
      prefix: { width: 2, build: () => [styledToolSpan('· ', { dim: true })] },
      build: () => {
        const countLabel = this.subagentToolCountLabel();
        const current = this.getCurrentSubToolActivity();
        if (current === undefined) return [styledToolSpan(countLabel, { dim: true })];
        const verb = subToolVerb(current.phase);
        const keyArg = extractKeyArgument(current.name, current.args, this.workspaceDir);
        const nodes: (Span | string)[] = [
          styledToolSpan(`${countLabel} · `, { dim: true }),
          `${verb} `,
          styledToolSpan(current.name, { color: themeColor('primary') }),
        ];
        if (keyArg) nodes.push(styledToolSpan(` (${keyArg})`, { dim: true }));
        if (current.phase === 'failed') {
          nodes.push(
            styledToolSpan(' ✗', {
              color: themeColor('error'),
              userSelect: 'none',
              pointerEvents: 'none',
            }),
          );
        } else if (current.phase === 'done') {
          nodes.push(
            styledToolSpan(' ✓', {
              color: themeColor('success'),
              userSelect: 'none',
              pointerEvents: 'none',
            }),
          );
        }
        return nodes;
      },
    });
  }

  private buildSingleSubagentSummaryLine(): string {
    const countLabel = this.subagentToolCountLabel();
    const current = this.getCurrentSubToolActivity();
    if (current === undefined) {
      return currentTheme.dim(`  · ${countLabel}`);
    }
    const verb = subToolVerb(current.phase);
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
    const text =
      content === undefined ? '…' : tailSourceLines(content.text, THINKING_PREVIEW_LINES * 4);
    const styled =
      content === undefined
        ? currentTheme.dim(text)
        : content.tone === 'thinking'
          ? currentTheme.dim(text)
          : currentTheme.fg('textDim', text);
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
    const source = kind === 'error' ? this.subagentErrorText() : this.subagentText;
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
        dimPaddedText(
          t({
            en: 'Tool call arguments truncated by max_tokens — call never executed.',
            zh: '工具调用参数被 max_tokens 截断，没有执行。',
          }),
          2,
        ),
      );
      return;
    }
    if (name === 'NotifyUser' && isExperimentalFlagEnabled('notify_user')) {
      if (!this.expanded) return;
      const inFlight = this.result === undefined;
      const args = inFlight ? notifyUserLiveArgs(this.toolCall) : this.toolCall.args;
      const message = str(args['message']).trim();
      if (message.length === 0) return;
      const displayed =
        this.result !== undefined &&
        this.result.is_error !== true &&
        notifyResultState(this.result.output) === 'displayed';
      const MarkdownComponent = inFlight || displayed ? ToolOutputMarkdown : NotifyUserMarkdown;
      this.addChild(
        new MarkdownComponent(message, MESSAGE_INDENT.length, 0, this.markdownTheme, {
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
    const shouldCap = !this.expanded;
    if (name === 'Write') {
      const content = str(this.toolCall.args['content']);
      if (content.length === 0) return;
      const filePath = str(this.toolCall.args['file_path'] ?? this.toolCall.args['path']);
      const lang = langFromPath(filePath);
      const allLines = highlightLines(content, lang);
      const writeShouldCap = !this.expanded && allLines.length > COMMAND_PREVIEW_LINES + 1;
      const shown = writeShouldCap ? allLines.slice(0, COMMAND_PREVIEW_LINES) : allLines;
      const remaining = allLines.length - shown.length;
      if (shown.length > 0) {
        this.addChild(
          new WritePreviewComponent(
            shown.map((highlighted, i) => ({ lineNumber: i + 1, highlighted })),
          ),
        );
      }
      if (writeShouldCap && remaining > 0) {
        this.addChild(
          new InteractiveExpandHintComponent(
            t({
              en: `… (${String(remaining)} more lines, ${String(allLines.length)} total, ctrl+o to expand)`,
              zh: `… 还有 ${String(remaining)} 行，共 ${String(allLines.length)} 行（ctrl+o 展开）`,
            }),
          ),
        );
      }
    } else if (name === 'Edit') {
      const oldStr = str(this.toolCall.args['old_string']);
      const newStr = str(this.toolCall.args['new_string']);
      if (oldStr.length === 0 && newStr.length === 0) return;
      const filePath = str(this.toolCall.args['file_path'] ?? this.toolCall.args['path']);
      const { lines, hiddenHint } = renderClusteredDiff(oldStr, newStr, filePath, {
        contextLines: 3,
        ...(shouldCap ? { maxLines: COMMAND_PREVIEW_LINES } : {}),
      });
      const headerLine = lines[0];
      if (headerLine !== undefined) {
        this.addChild(
          new CardOnly(
            new ToolTextComponent(headerLine, 2, 0, {
              paddingLeft: 2,
              paddingRight: 2,
              build: () => spansFromAnsi(headerLine),
            }),
          ),
        );
      }
      if (lines.length > 1) {
        this.addChild(new EditDiffBodyComponent(lines.slice(1), hiddenHint));
      }
    } else if (name === 'Bash') {
      const executionCwd = this.stampedExecutionCwd();
      if (executionCwd !== undefined) {
        this.addChild(
          dimPaddedText(t({ en: `cwd: ${executionCwd}`, zh: `工作目录：${executionCwd}` }), 2),
        );
      }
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

  private buildStreamingPreview(streamText: string): void {
    const name = this.toolCall.name;
    const previewText = streamText.slice(0, STREAMING_ARGS_PREVIEW_MAX_CHARS);
    if (name === 'Write') {
      const content = extractPartialStringField(previewText, 'content');
      if (content === undefined || content.length === 0) return;
      const allLines = splitPlainLines(content);
      const maxLines = COMMAND_PREVIEW_LINES;
      const scrollLines =
        allLines.length > maxLines
          ? allLines.slice(allLines.length - maxLines)
          : allLines;
      const baseLineNumber = allLines.length > maxLines ? allLines.length - maxLines : 0;
      if (scrollLines.length > 0) {
        this.addChild(
          new WritePreviewComponent(
            scrollLines.map((highlighted, i) => ({
              lineNumber: baseLineNumber + i + 1,
              highlighted,
            })),
          ),
        );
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
        startedAtMs === undefined ? 0 : Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000));
      const size = formatBytes(bytes);
      const elapsed = formatElapsed(elapsedSeconds);
      const progress =
        filePath.length > 0
          ? t({
              en: `Preparing changes for ${filePath}... ${size} · ${elapsed} elapsed`,
              zh: `正在准备修改 ${filePath}… ${size} · 已用 ${elapsed}`,
            })
          : t({
              en: `Preparing changes... ${size} · ${elapsed} elapsed`,
              zh: `正在准备修改… ${size} · 已用 ${elapsed}`,
            });
      this.addChild(dimPaddedText(progress, 2));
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
  }

  private buildPlanPreview(): void {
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
    return { label: t({ en: 'Rejected', zh: '已拒绝' }), colorHex: currentTheme.color('error') };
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

    if (result.output.trimStart().startsWith('<system-reminder>')) {
      return;
    }

    if (this.toolCall.name === 'ExitPlanMode' && isExitPlanModeOutcomeOutput(result.output)) {
      const outcome = interpretExitPlanModeOutcome(result.output);
      if (outcome.kind === 'rejected' && outcome.feedback !== undefined) {
        const trimmed = outcome.feedback.trim();
        if (trimmed.length > 0) {
          const labelTone = (text: string) => currentTheme.boldFg('warning', text);
          this.addChild(
            new ToolTextComponent(labelTone(t({ en: '↪ Suggestion', zh: '↪ 修改建议' })), 2, 0, {
              paddingLeft: 2,
              paddingRight: 2,
              prefix: {
                width: 2,
                build: () => [styledToolSpan('↪ ', { bold: true, color: themeColor('warning') })],
              },
              build: () => [
                styledToolSpan(t({ en: 'Suggestion', zh: '修改建议' }), {
                  bold: true,
                  color: themeColor('warning'),
                }),
              ],
            }),
          );
          for (const line of trimmed.split('\n')) {
            this.addChild(
              new ToolTextComponent(line, 4, 0, {
                paddingLeft: 4,
                paddingRight: 4,
                build: () => (line.length === 0 ? [] : [line]),
              }),
            );
          }
        }
      }
      return;
    }

    if (this.toolCall.name === 'TodoList' && !result.is_error) {
      const todos = todoListFromResult(result.output);
      if (todos.length > 0) this.addChild(new TodoCardBody(todos, this.expanded));
      return;
    }

    if (this.toolCall.name === 'EnterPlanMode' && !result.is_error) {
      return;
    }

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
    const lead = t({ en: 'Agent swarm: ', zh: 'Swarm 结果：' });
    const segments: string[] = [];
    const domEntries: {
      readonly mark: string;
      readonly text: string;
      readonly color: 'success' | 'error' | 'warning';
    }[] = [];

    if (summary.completed > 0) {
      const mark = `${SUCCESS_MARK.trimEnd()} `;
      const text = t({
        en: `${String(summary.completed)} completed`,
        zh: `${String(summary.completed)} 个已完成`,
      });
      segments.push(currentTheme.fg('success', `${mark}${text}`));
      domEntries.push({ mark, text, color: 'success' });
    }
    if (summary.failed > 0) {
      const mark = `${FAILURE_MARK.trimEnd()} `;
      const text = t({
        en: `${String(summary.failed)} failed`,
        zh: `${String(summary.failed)} 个失败`,
      });
      segments.push(currentTheme.fg('error', `${mark}${text}`));
      domEntries.push({ mark, text, color: 'error' });
    }
    if (summary.aborted > 0) {
      const mark = `${ABORTED_MARK} `;
      const text = t({
        en: `${String(summary.aborted)} aborted`,
        zh: `${String(summary.aborted)} 个已中止`,
      });
      segments.push(currentTheme.fg('warning', `${mark}${text}`));
      domEntries.push({ mark, text, color: 'warning' });
    }

    if (segments.length > 0) {
      this.addChild(
        new ToolTextComponent(`${dim(lead)}${segments.join(dim(' · '))}`, 2, 0, {
          paddingLeft: 2,
          paddingRight: 2,
          build: () => {
            const nodes: (Span | string)[] = [
              styledToolSpan(lead, { color: themeColor('textDim') }),
            ];
            for (const [index, entry] of domEntries.entries()) {
              if (index > 0) nodes.push(styledToolSpan(' · ', { color: themeColor('textDim') }));
              nodes.push(
                styledToolSpan(entry.mark, {
                  color: themeColor(entry.color),
                  userSelect: 'none',
                  pointerEvents: 'none',
                }),
                styledToolSpan(entry.text, { color: themeColor(entry.color) }),
              );
            }
            return nodes;
          },
        }),
      );
      return;
    }

    const isAborted = result.is_error === true && /\b(?:aborted|cancelled)\b/i.test(result.output);
    const colorToken = isAborted ? 'warning' : result.is_error === true ? 'error' : 'success';
    const statusMark = isAborted
      ? `${ABORTED_MARK} `
      : result.is_error === true
        ? `${FAILURE_MARK.trimEnd()} `
        : `${SUCCESS_MARK.trimEnd()} `;
    const statusText = isAborted
      ? t({ en: 'Aborted.', zh: '已中止。' })
      : result.is_error === true
        ? t({ en: 'Failed.', zh: '失败。' })
        : t({ en: 'Completed.', zh: '已完成。' });
    const label = `${statusMark}${statusText}`;
    this.addChild(
      new ToolTextComponent(`${dim(lead)}${currentTheme.fg(colorToken, label)}`, 2, 0, {
        paddingLeft: 2,
        paddingRight: 2,
        build: () => [
          styledToolSpan(lead, { color: themeColor('textDim') }),
          styledToolSpan(statusMark, {
            color: themeColor(colorToken),
            userSelect: 'none',
            pointerEvents: 'none',
          }),
          styledToolSpan(statusText, { color: themeColor(colorToken) }),
        ],
      }),
    );
  }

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
          : t({ en: 'User dismissed the question.', zh: '你关闭了这个提问。' });
      this.addChild(indentedDimText(2, noteText));
      return true;
    }

    for (const [question, answer] of Object.entries(answers as Record<string, unknown>)) {
      const answerText = typeof answer === 'string' ? answer : JSON.stringify(answer);
      this.addChild(
        new ToolTextComponent(`  ${currentTheme.dim('Q')}  ${question}`, 0, 0, {
          paddingLeft: 2,
          prefix: { width: 3, build: () => [styledToolSpan('Q  ', { dim: true })] },
          build: () => (question.length === 0 ? [' '] : [question]),
        }),
      );
      this.addChild(
        new ToolTextComponent(`  ${accent('→')}  ${answerText}`, 0, 0, {
          paddingLeft: 2,
          prefix: {
            width: 3,
            build: () => [styledToolSpan('→  ', { color: themeColor('primary') })],
          },
          build: () => (answerText.length === 0 ? [' '] : [answerText]),
        }),
      );
    }
    return true;
  }
}

function computeLatestActivity(
  ongoing: ReadonlyMap<string, OngoingSubCall>,
  finished: readonly FinishedSubCall[],
  text: string,
  workspaceDir?: string,
): string | undefined {
  if (ongoing.size > 0) {
    const lastOngoing = [...ongoing.values()].at(-1);
    if (lastOngoing !== undefined) {
      const verb = t({ en: 'Using', zh: '正在调用' });
      return formatActivityLine(verb, lastOngoing.name, lastOngoing.args, workspaceDir);
    }
  }
  if (finished.length > 0) {
    const last = finished.at(-1);
    if (last !== undefined) {
      const verb = t({ en: 'Used', zh: '已调用' });
      return formatActivityLine(verb, last.name, last.args, workspaceDir);
    }
  }
  if (text.length > 0) {
    const tail = lastNonEmptyLine(text);
    if (tail !== undefined) return tail;
  }
  return undefined;
}

function formatTokens(n: number): string {
  return `${formatTokenCount(n)} tok`;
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

function hasMoreLinesThan(text: string, maxLines: number): boolean {
  if (!text.includes('\r')) {
    let lines = 1;
    let index = text.indexOf('\n');
    while (index !== -1) {
      lines += 1;
      if (lines > maxLines) return true;
      index = text.indexOf('\n', index + 1);
    }
    return lines > maxLines;
  }
  let lines = 1;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 10) {
      lines += 1;
      if (lines > maxLines) return true;
    } else if (code === 13) {
      if (text.charCodeAt(i + 1) === 10) i += 1;
      lines += 1;
      if (lines > maxLines) return true;
    }
  }
  return lines > maxLines;
}
