import {
  COMPACTION_SUMMARY_PREFIX,
  isCompactionSummaryMessage,
  isRealUserInput,
} from '#/agent/contextMemory/compactionHandoff';
import type { ContextMessage, SkillActivationOrigin } from '#/agent/contextMemory/types';
import { APIEmptyResponseError, APIStatusError } from '#/app/llmProtocol/errors';
import type { Message } from '#/app/llmProtocol/message';
import type { TokenUsage } from '#/app/llmProtocol/usage';
import { estimateTokensForMessage } from '#/llm-adapter/contract/tokens';
import { grandTotal } from '#human/llm/usage';

import { CONTEXT_RECOVERY_HEADING } from './contextRecovery';

export const COMPACTION_OVERFLOW_SHRINK_RATIOS = [0.7, 0.5, 0.35] as const;
export const COMPACTION_SUMMARY_SOFT_WINDOW_RATIO = 0.6;
export const COMPACTION_SUMMARY_REBUILD_RATIO = 0.2;
export const COMPACTION_SUMMARY_BUDGET_CAP_TOKENS = 25_000;
const COMPACTION_SUMMARY_MIN_BUDGET_TOKENS = 512;
const COMPACTION_SUMMARY_ELISION_MARKER = '\n\n[... compaction summary trimmed to budget ...]\n\n';

export function resolveCompactionSummaryBudget(effectiveMaxContextTokens: number): number | undefined {
  if (!Number.isFinite(effectiveMaxContextTokens) || effectiveMaxContextTokens <= 0) {
    return undefined;
  }
  const softLine = Math.floor(effectiveMaxContextTokens * COMPACTION_SUMMARY_SOFT_WINDOW_RATIO);
  const budget = Math.min(
    Math.floor(softLine * COMPACTION_SUMMARY_REBUILD_RATIO),
    COMPACTION_SUMMARY_BUDGET_CAP_TOKENS,
  );
  return budget >= COMPACTION_SUMMARY_MIN_BUDGET_TOKENS ? budget : undefined;
}

export function boundCompactionSummary(
  summary: string,
  budgetTokens: number | undefined,
  estimateText: (text: string) => number,
): string {
  if (budgetTokens === undefined || budgetTokens <= 0 || summary.length === 0) return summary;
  if (estimateText(summary) <= budgetTokens) return summary;
  if (estimateText(COMPACTION_SUMMARY_ELISION_MARKER) >= budgetTokens) {
    return sliceSummaryPrefixWithinBudget(summary, budgetTokens, estimateText);
  }
  let low = 0;
  let high = summary.length;
  let best = sliceSummaryHeadTail(summary, 0);
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidate = sliceSummaryHeadTail(summary, mid);
    if (estimateText(candidate) <= budgetTokens) {
      best = candidate;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best;
}

function sliceSummaryHeadTail(summary: string, keepChars: number): string {
  if (keepChars <= 0) return COMPACTION_SUMMARY_ELISION_MARKER.trim();
  if (keepChars >= summary.length) return summary;
  const headChars = Math.ceil(keepChars * 0.5);
  const tailChars = Math.floor(keepChars * 0.5);
  const head = summary.slice(0, headChars).trimEnd();
  const tail = tailChars > 0 ? summary.slice(summary.length - tailChars).trimStart() : '';
  return tail.length > 0
    ? `${head}${COMPACTION_SUMMARY_ELISION_MARKER}${tail}`
    : `${head}${COMPACTION_SUMMARY_ELISION_MARKER.trimEnd()}`;
}

function sliceSummaryPrefixWithinBudget(
  summary: string,
  budgetTokens: number,
  estimateText: (text: string) => number,
): string {
  let low = 0;
  let high = summary.length;
  let best = '';
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidate = summary.slice(0, mid);
    if (estimateText(candidate) <= budgetTokens) {
      best = candidate;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best;
}

export interface HistoryTokenProfile {
  readonly estimateMessage: (message: Message) => number;
  readonly estimateRequest: (messages: readonly Message[]) => number;
}

export function assistantUsageTotal(message: Message): number | undefined {
  if (message.role !== 'assistant') return undefined;
  const usage = (message as ContextMessage).usage;
  if (usage === undefined) return undefined;
  const total = grandTotal(usage);
  return total !== undefined && Number.isFinite(total) && total > 0 ? total : undefined;
}

export function buildHistoryTokenProfile(
  history: readonly ContextMessage[],
  baseOverheadTokens: number,
  estimateBase: (message: Message) => number,
): HistoryTokenProfile {
  const weights = history.map((message) => estimateBase(message));
  const anchors: { index: number; tokens: number }[] = [];
  for (let i = 0; i < history.length; i++) {
    const tokens = assistantUsageTotal(history[i]!);
    if (tokens !== undefined) {
      anchors.push({ index: i, tokens });
    }
  }
  if (anchors.length === 0) {
    return {
      estimateMessage: estimateBase,
      estimateRequest: (messages) => {
        let total = baseOverheadTokens;
        for (const message of messages) total += estimateBase(message);
        return total;
      },
    };
  }

  for (let k = anchors.length - 2; k >= 0; k--) {
    if (anchors[k]!.tokens > anchors[k + 1]!.tokens) {
      anchors[k]!.tokens = anchors[k + 1]!.tokens;
    }
  }

  let prevIndex = -1;
  let prevTokens = baseOverheadTokens;
  for (let k = 0; k < anchors.length; k++) {
    const { index, tokens } = anchors[k]!;
    let spanEstimate = 0;
    for (let j = prevIndex + 1; j <= index; j++) {
      spanEstimate += weights[j]!;
    }
    const measuredDelta = tokens - prevTokens;
    if (measuredDelta > spanEstimate) {
      distributeExcessTokens(
        weights,
        prevIndex + 1,
        index,
        spanEstimate,
        measuredDelta - spanEstimate,
      );
    }
    prevIndex = index;
    prevTokens = tokens;
  }

  const byMessage = new Map<Message, number>();
  for (let i = 0; i < history.length; i++) {
    byMessage.set(history[i]!, weights[i]!);
  }
  const estimateMessage = (message: Message): number =>
    byMessage.get(message) ?? estimateBase(message);
  return {
    estimateMessage,
    estimateRequest: (messages) => {
      let total = baseOverheadTokens;
      for (const message of messages) total += estimateMessage(message);
      return total;
    },
  };
}

function distributeExcessTokens(
  weights: number[],
  start: number,
  end: number,
  spanEstimate: number,
  excess: number,
): void {
  if (excess <= 0 || start > end) return;
  if (spanEstimate <= 0) {
    weights[end] = (weights[end] ?? 0) + excess;
    return;
  }
  const baseSlice = weights.slice(start, end + 1);
  let distributed = 0;
  for (let j = start; j <= end; j++) {
    const add = Math.floor((excess * baseSlice[j - start]!) / spanEstimate);
    weights[j] = weights[j]! + add;
    distributed += add;
  }
  weights[end] = weights[end]! + (excess - distributed);
}

export interface CompactionAttemptResult {
  readonly summary: string;
  readonly summaryOutputTokens?: number;
  readonly usage: TokenUsage | null;
  readonly traceId?: string;
}

export class CompactionTruncatedError extends Error {
  constructor() {
    super('Compaction response was truncated before producing a complete summary.');
    this.name = 'CompactionTruncatedError';
  }
}

export function findAPIStatusError(error: unknown): APIStatusError | undefined {
  let current: unknown = error;
  const seen = new Set<unknown>();
  while (current !== undefined && current !== null && !seen.has(current)) {
    if (current instanceof APIStatusError) return current;
    seen.add(current);
    current = current instanceof Error ? current.cause : undefined;
  }
  return undefined;
}

export function collectSummary(
  finish: {
    readonly message: { readonly content: readonly { readonly type: string; readonly text?: string }[] };
    readonly usage?: unknown;
    readonly traceId?: string;
    readonly providerFinishReason?: string;
  },
  thinkingLevel?: string,
): CompactionAttemptResult {
  if (finish.providerFinishReason === 'truncated') {
    throw new CompactionTruncatedError();
  }

  const hasThinking =
    (thinkingLevel !== undefined && thinkingLevel !== 'off') ||
    finish.message.content.some((part) => part.type === 'think');
  const summary = finish.message.content
    .filter((part) => part.type === 'text')
    .map((part) => part.text ?? '')
    .join('')
    .trim();
  if (summary.length === 0) {
    throw new APIEmptyResponseError('The compaction response did not contain a non-empty summary.');
  }

  const usage = (finish.usage ?? null) as TokenUsage | null;
  const summaryOutputTokens =
    !hasThinking && usage !== null ? usage.output : undefined;
  return { summary, summaryOutputTokens, usage, traceId: finish.traceId };
}

export function historySafeToCompact(
  current: readonly ContextMessage[],
  original: readonly ContextMessage[],
): boolean {
  if (current.length < original.length) return false;
  if (!original.every((message, index) => sameCompactedMessage(message, current[index]!))) return false;
  return current
    .slice(original.length)
    .every((message) => isRealUserInput(message) || message.origin?.kind === 'injection');
}

function sameCompactedMessage(left: ContextMessage, right: ContextMessage): boolean {
  if (left === right) return true;
  if (left.role !== right.role) return false;
  return (
    JSON.stringify(left.content) === JSON.stringify(right.content) &&
    JSON.stringify(left.toolCalls ?? []) === JSON.stringify(right.toolCalls ?? []) &&
    JSON.stringify(left.tools ?? null) === JSON.stringify(right.tools ?? null) &&
    JSON.stringify(left.origin ?? null) === JSON.stringify(right.origin ?? null)
  );
}

export function shrinkCompactionHistoryAfterOverflow<T extends Message>(
  messages: readonly T[],
  attempt: number,
  estimateMessage: (message: T) => number = estimateTokensForMessage,
): T[] {
  if (messages.length <= 1) return messages.slice();
  const ratio =
    COMPACTION_OVERFLOW_SHRINK_RATIOS[
      Math.min(attempt - 1, COMPACTION_OVERFLOW_SHRINK_RATIOS.length - 1)
    ]!;
  let totalTokens = 0;
  for (const message of messages) totalTokens += estimateMessage(message);
  const tokenBudget = Math.floor(totalTokens * ratio);
  return takeRecentMessagesWithinTokenBudget(messages, tokenBudget, estimateMessage);
}

export function takeRecentMessagesWithinTokenBudget<T extends Message>(
  messages: readonly T[],
  tokenBudget: number,
  estimateMessage: (message: T) => number = estimateTokensForMessage,
): T[] {
  let start = messages.length;
  let tokens = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const messageTokens = estimateMessage(messages[i]!);
    if (tokens + messageTokens > tokenBudget) break;
    tokens += messageTokens;
    start = i;
  }
  if (start === 0) start = 1;
  return dropLeadingToolResults(messages.slice(start));
}

export function dropLeadingToolResults<T extends { readonly role: string }>(
  messages: readonly T[],
): T[] {
  let start = 0;
  while (start < messages.length && messages[start]!.role === 'tool') {
    start += 1;
  }
  return messages.slice(start);
}

export const SNIPPED_TOOL_RESULT_MARKER = '[snipped tool result — ';
export const DEFAULT_TOOL_RESULT_SNIP_MIN_BYTES = 1024;
export const DEFAULT_TOOL_RESULT_SNIP_HEAD_LINES = 40;
export const DEFAULT_TOOL_RESULT_SNIP_TAIL_LINES = 40;

export interface SnipToolResultOptions {
  readonly minBytes?: number;
  readonly headLines?: number;
  readonly tailLines?: number;
}

export function snipLargeToolResults<
  T extends { readonly role: string; readonly content: readonly unknown[] },
>(messages: readonly T[], options?: SnipToolResultOptions): T[] {
  const minBytes = options?.minBytes ?? DEFAULT_TOOL_RESULT_SNIP_MIN_BYTES;
  const headLines = options?.headLines ?? DEFAULT_TOOL_RESULT_SNIP_HEAD_LINES;
  const tailLines = options?.tailLines ?? DEFAULT_TOOL_RESULT_SNIP_TAIL_LINES;
  let changed: T[] | undefined;
  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i]!;
    if (message.role !== 'tool') {
      if (changed !== undefined) changed.push(message);
      continue;
    }
    const next = snipToolResultContent(message, minBytes, headLines, tailLines);
    if (next === message) {
      if (changed !== undefined) changed.push(message);
      continue;
    }
    if (changed === undefined) changed = messages.slice(0, i);
    changed.push(next as T);
  }
  return changed ?? [...messages];
}

interface SnippableTextPart {
  readonly type: 'text';
  readonly text: string;
}

function isSnippableTextPart(part: unknown): part is SnippableTextPart {
  return (
    typeof part === 'object' &&
    part !== null &&
    (part as { type?: unknown }).type === 'text' &&
    typeof (part as { text?: unknown }).text === 'string'
  );
}

function snipToolResultContent(
  message: { readonly role: string; readonly content: readonly unknown[] },
  minBytes: number,
  headLines: number,
  tailLines: number,
): { readonly role: string; readonly content: readonly unknown[] } | typeof message {
  const textIndex = message.content.findIndex(isSnippableTextPart);
  if (textIndex < 0) return message;
  const textPart = message.content[textIndex] as SnippableTextPart;
  if (textPart.text.startsWith(SNIPPED_TOOL_RESULT_MARKER)) return message;
  if (textPart.text.length < minBytes) return message;

  const lines = textPart.text.split('\n');
  if (lines.length <= headLines + tailLines) return message;
  const head = lines.slice(0, headLines).join('\n');
  const tail = lines.slice(-tailLines).join('\n');
  const omitted = lines.length - headLines - tailLines;
  const replacement =
    `${SNIPPED_TOOL_RESULT_MARKER}${omitted} lines omitted for compaction; ` +
    `re-run the tool if the full output is needed]\n${head}\n` +
    `[... ${omitted} lines omitted ...]\n${tail}`;
  return {
    ...message,
    content: message.content.map((part, index) =>
      index === textIndex ? { type: 'text' as const, text: replacement } : part,
    ),
  };
}

export const COMPACTION_ACTIVE_SKILLS_HEADING = '## Active Skills';
export const COMPACTION_WORKING_SET_HEADING = '## Recent Working Set';
export const COMPACTION_TODO_LIST_HEADING = '## TODO List';

const MAX_RECOVERED_ACTIVE_SKILLS = 6;
const MAX_RECOVERED_WORKING_SET_FILES = 10;
const WORKING_SET_TOOL_NAMES = new Set(['Read', 'Edit', 'Write']);
const WRITE_TOOL_NAMES = new Set(['Edit', 'Write']);

const SYSTEM_APPENDED_SUMMARY_HEADINGS = new Set<string>([
  CONTEXT_RECOVERY_HEADING,
  COMPACTION_TODO_LIST_HEADING,
  COMPACTION_ACTIVE_SKILLS_HEADING,
  COMPACTION_WORKING_SET_HEADING,
]);

function isSystemAppendedSummaryHeading(trimmedLine: string): boolean {
  if (SYSTEM_APPENDED_SUMMARY_HEADINGS.has(trimmedLine)) return true;
  return trimmedLine.startsWith(`${COMPACTION_TODO_LIST_HEADING} (`);
}

function unwrapCompactionReminderText(raw: string): string {
  const trimmed = raw.trim();
  const withoutOpen = trimmed.startsWith('<system-reminder>\n')
    ? trimmed.slice('<system-reminder>\n'.length)
    : trimmed;
  return withoutOpen.replace(/\n<\/system-reminder>(?=\s*$|\n)/, '');
}

export function stripSummaryScaffoldText(raw: string): string {
  const inner = unwrapCompactionReminderText(raw).trim();
  const withoutPrefix = inner.startsWith(COMPACTION_SUMMARY_PREFIX)
    ? inner.slice(COMPACTION_SUMMARY_PREFIX.length).trimStart()
    : inner;
  const lines = withoutPrefix.split('\n');
  const kept: string[] = [];
  let skippingSystemSection = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('## ')) {
      skippingSystemSection = isSystemAppendedSummaryHeading(trimmed);
    }
    if (!skippingSystemSection) {
      kept.push(line);
    }
  }
  const cleaned = kept.join('\n').trim();
  return cleaned.length > 0 ? `[Previous compaction summary]\n${cleaned}` : raw;
}

export function stripPriorCompactionScaffolding<T extends ContextMessage>(
  messages: readonly T[],
): T[] {
  let changed: T[] | undefined;
  for (const [i, message] of messages.entries()) {
    if (!isCompactionSummaryMessage(message)) {
      if (changed !== undefined) changed.push(message);
      continue;
    }
    let nextContent: ContextMessage['content'] | undefined;
    for (const [j, part] of message.content.entries()) {
      if (part.type !== 'text') {
        if (nextContent !== undefined) nextContent.push(part);
        continue;
      }
      const nextText = stripSummaryScaffoldText(part.text);
      if (nextText === part.text) {
        if (nextContent !== undefined) nextContent.push(part);
        continue;
      }
      nextContent ??= message.content.slice(0, j);
      nextContent.push({ type: 'text', text: nextText });
    }
    if (nextContent === undefined) {
      if (changed !== undefined) changed.push(message);
      continue;
    }
    changed ??= messages.slice(0, i);
    changed.push({ ...message, content: nextContent } as T);
  }
  return changed ?? [...messages];
}

const ACTIVE_SKILL_PATH_SEPARATOR = ' (';
const ACTIVE_SKILL_ARGS_SEPARATOR = ' — args: ';

interface RecoveredSkillLine {
  readonly name: string;
  readonly line: string;
}

function renderActiveSkillLine(skill: SkillActivationOrigin): string {
  const pathPart = skill.skillPath !== undefined ? ` (${skill.skillPath})` : '';
  const argsPart =
    skill.skillArgs !== undefined && skill.skillArgs.length > 0
      ? ` — args: ${skill.skillArgs}`
      : '';
  return `- ${skill.skillName}${pathPart}${argsPart}`;
}

function skillNameFromRecoveryLine(line: string): string | undefined {
  const body = line.startsWith('- ') ? line.slice(2).trim() : '';
  if (body.length === 0) return undefined;
  const pathIndex = body.indexOf(ACTIVE_SKILL_PATH_SEPARATOR);
  const argsIndex = body.indexOf(ACTIVE_SKILL_ARGS_SEPARATOR);
  const cut = Math.min(
    pathIndex >= 0 ? pathIndex : body.length,
    argsIndex >= 0 ? argsIndex : body.length,
  );
  const name = body.slice(0, cut).trim();
  return name.length > 0 ? name : undefined;
}

function priorActiveSkillLines(history: readonly ContextMessage[]): readonly RecoveredSkillLine[] {
  for (const message of history.toReversed()) {
    if (!isCompactionSummaryMessage(message)) continue;
    const lines: string[] = [];
    for (const part of message.content) {
      if (part.type === 'text') lines.push(...part.text.split('\n'));
    }
    const headingIndex = lines.findIndex(
      (line) => line.trim() === COMPACTION_ACTIVE_SKILLS_HEADING,
    );
    if (headingIndex < 0) continue;
    const recovered: RecoveredSkillLine[] = [];
    for (const line of lines.slice(headingIndex + 1)) {
      const trimmed = line.trim();
      if (trimmed.startsWith('## ')) break;
      if (!trimmed.startsWith('- ')) continue;
      const name = skillNameFromRecoveryLine(trimmed);
      if (name !== undefined) recovered.push({ name, line: trimmed });
    }
    if (recovered.length > 0) return recovered;
  }
  return [];
}

export function renderActiveSkillsRecoverySection(
  history: readonly ContextMessage[],
): string | undefined {
  const slashKept = new Set<string>();
  const latestByName = new Map<string, SkillActivationOrigin>();
  for (const message of history) {
    if (message.origin?.kind !== 'skill_activation') continue;
    if (message.origin.trigger === 'user-slash') {
      slashKept.add(message.origin.skillName);
      latestByName.delete(message.origin.skillName);
      continue;
    }
    if (slashKept.has(message.origin.skillName)) continue;
    latestByName.delete(message.origin.skillName);
    latestByName.set(message.origin.skillName, message.origin);
  }
  const fresh = [...latestByName.values()].slice(-MAX_RECOVERED_ACTIVE_SKILLS);
  const lines = fresh.map(renderActiveSkillLine);
  if (lines.length < MAX_RECOVERED_ACTIVE_SKILLS) {
    const seen = new Set(fresh.map((skill) => skill.skillName));
    for (const recovered of priorActiveSkillLines(history)) {
      if (lines.length >= MAX_RECOVERED_ACTIVE_SKILLS) break;
      if (seen.has(recovered.name) || slashKept.has(recovered.name)) continue;
      seen.add(recovered.name);
      lines.push(recovered.line);
    }
  }
  if (lines.length === 0) return undefined;
  return [
    COMPACTION_ACTIVE_SKILLS_HEADING,
    'Model-loaded skill instructions were dropped during compaction; re-read SKILL.md (or re-invoke Skill) before continuing skill-governed work:',
    ...lines,
  ].join('\n');
}

interface WorkingFileState {
  readonly path: string;
  readonly lastTool: string;
  readonly lastErrored: boolean;
  readonly lineRange?: string;
  modified: boolean;
}

function parseWorkingToolArguments(
  raw: string | null,
): { readonly path: string; readonly lineRange?: string } | undefined {
  if (typeof raw !== 'string') return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined;
  const record = parsed as Record<string, unknown>;
  const pathValue = record['path'];
  if (typeof pathValue !== 'string') return undefined;
  const path = pathValue.trim();
  if (path.length === 0) return undefined;
  const offset = record['line_offset'];
  const count = record['n_lines'];
  if (typeof offset === 'number' && Number.isFinite(offset)) {
    const range =
      typeof count === 'number' && Number.isFinite(count)
        ? `lines ${String(offset)}+${String(count)}`
        : `from line ${String(offset)}`;
    return { path, lineRange: range };
  }
  return { path };
}

export function renderRecentWorkingSetSection(
  history: readonly ContextMessage[],
): string | undefined {
  const toolErroredByCallId = new Map<string, boolean>();
  for (const message of history) {
    if (message.role === 'tool' && typeof message.toolCallId === 'string') {
      toolErroredByCallId.set(message.toolCallId, message.isError === true);
    }
  }
  const byPath = new Map<string, WorkingFileState>();
  for (const message of history.toReversed()) {
    if (message.role !== 'assistant' || message.toolCalls.length === 0) continue;
    for (const call of message.toolCalls.toReversed()) {
      if (!WORKING_SET_TOOL_NAMES.has(call.name)) continue;
      const args = parseWorkingToolArguments(call.arguments);
      if (args === undefined) continue;
      const errored = toolErroredByCallId.get(call.id) === true;
      const isWrite = WRITE_TOOL_NAMES.has(call.name) && !errored;
      const existing = byPath.get(args.path);
      if (existing !== undefined) {
        if (isWrite) existing.modified = true;
        continue;
      }
      if (byPath.size >= MAX_RECOVERED_WORKING_SET_FILES) continue;
      byPath.set(args.path, {
        path: args.path,
        lastTool: call.name,
        lastErrored: errored,
        lineRange: args.lineRange,
        modified: isWrite,
      });
    }
  }
  if (byPath.size === 0) return undefined;
  const lines = [...byPath.values()].map((entry) => {
    const details: string[] = [];
    if (entry.modified) details.push('modified');
    details.push(entry.lastErrored ? `last ${entry.lastTool} failed` : `last: ${entry.lastTool}`);
    if (entry.lineRange !== undefined) details.push(entry.lineRange);
    return `- ${entry.path} (${details.join('; ')})`;
  });
  return [COMPACTION_WORKING_SET_HEADING, ...lines].join('\n');
}
