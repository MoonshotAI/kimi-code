import { getMarkdown, languageMap, type MarkdownIt } from 'markstream-vue';
import type { ChatTurn, ContextCue, DiffViewLine, TaskNotification, ToolCall, TurnAttachment, TurnFileChange } from '../../core/client/types';
import type { ModelContextSnapshot } from '../../core/conversation';
import {
  buildSwarmCardRows,
  formatNotificationDuration,
  formatProviderErrorMessage,
  notificationStatus,
  splitLines,
  stockNotificationDisplay,
  type SwarmMember,
} from '../../core/client';
import type { Translator } from '../../core/contracts';
import {
  basename,
  collapseWhitespaceWithMap,
  compileSearchSegments,
  formatDuration,
  formatMessageTime,
  formatTokens,
  formatZonedDateTime,
  humanizeCronSchedule,
  isBenignExitOne,
  normalizeToolName,
  parseShellCommandLabel,
  parseCronCreateResult,
  parseCronDeleteResult,
  parseCronListResult,
  parseNotifyUserArgs,
  parseReadOutput,
  parseSwarmResult,
  parseTaskListResult,
  parseTaskOutputResult,
  parseTaskStopResult,
  parseWaitForResult,
  pathRelativeTo,
  type CompiledSearchSegments,
  type CronJobFields,
  type SegmentText,
  type WhitespaceMode,
} from '../../core/lib';
import { resolvePluginToolPresentation } from '../../client/plugins';
import {
  classifyMentionHref,
  pastedTextLineCount,
  pastedTextPillLabel,
  quotePillLabel,
  unescapeRenderedLinkText,
  type AttachmentAttrs,
  type ComposerDocumentSnapshot,
} from '../../editor/model';
import { attachmentTargetFor } from '../../editor/features/attachment';
import { truncateMentionName } from '../../editor/features/mention';
import { composerSepTouchesQuote, resolveComposerRenderBlocks } from '../../editor/transcript/snapshotBlocks';
import { splitDiffFences } from '../../markdown/lib/codeFences';
import { isMarkdownFence } from '../../markdown/lib/codePreview';
import { splitFrontmatter } from '../../markdown/lib/frontmatter';
import { frontmatterMetadata } from '../../markdown/lib/frontmatterMetadata';
import { configureMarkdownIt } from '../../markdown/lib/inlineMath';
import { markdownRenderPlan } from '../../markdown/lib/markdownPerformance';
import {
  flattenAssistantFold,
  isoMs,
  renderBlockKey,
  splitAssistantFold,
  toolNoteCue,
  toolStackKey,
  turnActivitySeedMs,
  turnBlocks,
  turnWorkMs,
  type ActivityItem,
  type AssistantRenderBlock,
} from '../chatTurnRendering';
import { summarizeActivity, summarizeLive } from '../lib/activitySummary';
import { computerUseArgFields, toolLabel, toolSummary } from '../lib/toolMeta';
import { formatCronHeadLabel } from './cronNoticeFormat';
import { promptSystemPreview, promptToolsPreview, splitPromptSections } from './sessionContextPreludeFormat';
import {
  notificationDetailPanelMeta,
  notificationDetailRows,
  notificationHasPreview,
  notificationPreviewCaption,
  notificationSubjectText,
  notificationWallTimeMs,
} from './notificationFormat';
import { foldBrowserRetries, type ActivityRunItem, type BrowserRetryItem } from './tool-calls/browserRetries';
import { browserHandledDialogs, digestBrowserActivity } from './tool-calls/browserActivity';
import { browserPageHost, readableBrowserUrl } from './tool-calls/browserPages';
import {
  browserToolFailed,
  browserToolPresentation,
  isBrowserTool,
  type BrowserToolContext,
} from './tool-calls/browserToolPresentation';
import {
  BROWSER_URL_HEAD,
  browserToolView,
  formatBrowserPlainValue,
  parseBrowserUrlParts,
  type BrowserFact,
  type BrowserToolView,
  type BrowserValue,
} from './tool-calls/browserToolView';
import { answerFor, clipAskSummary, formatAskQuestionSummary, parseAskBackground, parseAskInput, parseAskOutput, resolveAnswer } from './tool-calls/askUserToolParse';
import { GOAL_TOOL_KIND, goalHeadline, goalVisibleOutput } from './tool-calls/goalToolOutput';
import { parseSelectToolsNames, parseSelectToolsResult } from './tool-calls/selectToolsTool';
import {
  argFallbackText,
  argFilePath,
  canExpandSwarmRow,
  parseArgRecord,
  parseBashToolArgs,
  parseEditToolView,
  parseAgentToolInput,
  parseGlobToolArgs,
  parseGrepMatches,
  parseGrepToolArgs,
  parseReadLineRange,
  parseSwarmInput,
  parseTodoItems,
  str,
  SWARM_ROW_STATUS_KEYS,
  swarmRowStatus,
  urlHost,
} from './tool-calls/toolArgs';

export interface TurnSearchContext {
  readonly t: Translator;
  readonly locale: string;
  readonly cwd?: string;
  readonly inspector: boolean;
  readonly turnFolding: boolean;
  readonly activityRunFolding: boolean;
  readonly notifyUserEnabled: boolean;
  readonly showDebugContext: boolean;
  readonly contextPrelude?: ModelContextSnapshot | null;
  readonly streamingTurnId: string | null;
  readonly latestNotifyToolCallId: string | undefined;
  readonly isMobile: boolean;
  readonly turnFilesInteractive: boolean;
  readonly mediaLabels: { image: string; video: string };
  readonly pastedTextMeta: (lineCount: number) => string;
  readonly userTextContent: (turn: ChatTurn) => string | null;
  readonly turnSnapshot: (turn: ChatTurn) => ComposerDocumentSnapshot | undefined;
  readonly editRefillAttachments: (turn: ChatTurn) => TurnAttachment[];
  readonly fileAttachments: (turn: ChatTurn) => TurnAttachment[];
  readonly rowState: (turnId: string) => Map<string, unknown> | undefined;
  readonly turnFileChanges: (turnId: string) => { changes: TurnFileChange[]; expected?: number } | undefined;
  readonly browserContexts: ReadonlyMap<ToolCall, BrowserToolContext>;
  readonly cronContexts?: ReadonlyMap<string, CronJobFields>;
  readonly assistantRun: (index: number) => readonly ChatTurn[];
  readonly isAssistantRunEnd: (index: number) => boolean;
  readonly assistantRunHasOutput: (index: number) => boolean;
  readonly assistantRunFinalText: (index: number) => string;
  readonly forkEntryAvailable: (turn: ChatTurn) => boolean;
  readonly interruptedTurnId: string | null;
  readonly isNextTurnSteered: (index: number) => boolean;
  readonly steerReceiptText: (turn: ChatTurn) => string;
  readonly turnTimeLabel: (turn: ChatTurn) => string;
  readonly clampableUserTurns: ReadonlySet<string>;
  readonly expandedUserTurns: ReadonlySet<string>;
  readonly resolveSwarmMembers?: (toolCallId: string) => SwarmMember[] | undefined;
  readonly resolveAgentTaskId?: (toolCallId: string) => string | undefined;
  readonly resolveAgentModel?: (toolCallId: string, agentId?: string) => { display?: string; effort?: string } | undefined;
  readonly resolveAgentTaskState?: (toolCallId: string, agentId: string | undefined) => string | undefined;
  readonly modelDisplay?: (alias: string | undefined) => string | undefined;
  readonly subagentEffort?: (effort: string | undefined) => string | undefined;
}

const LANGUAGE_OVERRIDES: Record<string, string> = {
  typescript: 'TypeScript',
  ts: 'TypeScript',
  javascript: 'JavaScript',
  js: 'JavaScript',
};

let cachedMd: MarkdownIt | null | undefined;
function searchMarkdown(): MarkdownIt | null {
  if (cachedMd !== undefined) return cachedMd;
  try {
    cachedMd = typeof getMarkdown === 'function' ? configureMarkdownIt(getMarkdown('kimi-transcript-search')) : null;
  } catch {
    cachedMd = null;
  }
  return cachedMd;
}

class SegmentBuilder {
  readonly segments: SegmentText[] = [];
  private pendingGap = true;

  breakBlock(): void {
    this.pendingGap = true;
  }

  push(raw: string, mode: WhitespaceMode = 'collapse', gapBefore = false): void {
    if (raw.length === 0) return;
    let { text } = collapseWhitespaceWithMap(raw, mode);
    if (text.length === 0) return;
    const prev = this.segments.at(-1);
    const gap = this.pendingGap || gapBefore || prev === undefined;
    if (!gap && prev.text.endsWith(' ') && text.startsWith(' ')) {
      text = text.slice(1);
      if (text.length === 0) return;
    }
    this.segments.push({ text, gapBefore: gap });
    this.pendingGap = false;
  }

  pushBlock(raw: string, mode: WhitespaceMode = 'collapse'): void {
    if (raw.length === 0) {
      this.pendingGap = true;
      return;
    }
    this.pendingGap = true;
    this.push(raw, mode, true);
    this.pendingGap = true;
  }
}

function displayLanguageTitle(info: string): string {
  const raw = info.trim().split(/\s+/)[0] ?? '';
  if (!raw) return '';
  const key = raw.toLowerCase();
  const map = languageMap as Record<string, string | undefined> | undefined;
  return LANGUAGE_OVERRIDES[key] ?? map?.[key] ?? raw;
}

function pushDiffFence(builder: SegmentBuilder, code: string): void {
  builder.pushBlock('diff');
  for (const line of code.split('\n')) {
    if (line.startsWith('@@')) {
      builder.pushBlock(line, 'preserve');
    } else if (/^\+(?!\+\+)/.test(line)) {
      builder.pushBlock(`+${line.slice(1)}`, 'preserve');
    } else if (/^-(?!--)/.test(line)) {
      builder.pushBlock(`-${line.slice(1)}`, 'preserve');
    } else if (line.startsWith(' ')) {
      builder.pushBlock(line.slice(1), 'preserve');
    } else {
      builder.pushBlock(line, 'preserve');
    }
  }
}

const HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
};

function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code: string) => {
    const lower = code.toLowerCase();
    if (lower in HTML_ENTITIES) return HTML_ENTITIES[lower]!;
    if (lower.startsWith('#x')) {
      const cp = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
    }
    if (lower.startsWith('#')) {
      const cp = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
    }
    return match;
  });
}

interface DetailsCursor {
  readonly saved: readonly boolean[];
  index: number;
}

interface DetailsFrame {
  open: boolean;
  summaryDepth: number;
  seenSummary: boolean;
}

function resolveDetailsOpen(attrs: string, cursor?: DetailsCursor): boolean {
  const defaultOpen = /(?:^|\s)open(?=\s|=|\/|$)/i.test(attrs);
  if (!cursor) return defaultOpen;
  const saved = cursor.saved[cursor.index];
  cursor.index += 1;
  return typeof saved === 'boolean' ? saved : defaultOpen;
}

class DetailsTracker {
  private readonly stack: DetailsFrame[] = [];

  constructor(private readonly cursor?: DetailsCursor) {}

  isVisible(): boolean {
    const len = this.stack.length;
    if (len === 0) return true;
    for (let i = 0; i < len - 1; i += 1) {
      if (!this.stack[i]!.open) return false;
    }
    const top = this.stack[len - 1]!;
    return top.open || top.summaryDepth > 0;
  }

  onDetailsOpen(attrs: string): void {
    const isOpen = resolveDetailsOpen(attrs, this.cursor);
    this.stack.push({ open: isOpen, summaryDepth: 0, seenSummary: false });
  }

  onDetailsClose(): void {
    this.stack.pop();
  }

  onSummaryOpen(): void {
    const top = this.stack.at(-1);
    if (!top) return;
    if (!top.seenSummary) {
      top.seenSummary = true;
      top.summaryDepth = 1;
    } else if (top.summaryDepth > 0) {
      top.summaryDepth += 1;
    }
  }

  onSummaryClose(): void {
    const top = this.stack.at(-1);
    if (top && top.summaryDepth > 0) top.summaryDepth -= 1;
  }
}

const HTML_BLOCK_BREAK_TAGS = new Set([
  'address', 'article', 'aside', 'blockquote', 'br', 'dd', 'details', 'div',
  'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1',
  'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'nav', 'ol',
  'p', 'pre', 'section', 'summary', 'table', 'tbody', 'td', 'tfoot', 'th',
  'thead', 'tr', 'ul', 'wbr',
]);

const HTML_TAG_RE = /<(\/?)([a-z][a-z0-9-]*)(?=[\s/>])([^>]*)>|<[^>]+>/gi;

function processHtmlContent(
  html: string,
  tracker: DetailsTracker,
  builder: SegmentBuilder,
  asBlock: boolean,
): void {
  const withoutComments = html.replace(/<!--[\s\S]*?-->/g, '');
  let pending = '';
  let lastIndex = 0;

  const flush = (): void => {
    if (!pending) return;
    const decoded = decodeHtmlEntities(pending);
    pending = '';
    if (asBlock) {
      if (decoded.trim()) builder.pushBlock(decoded, 'collapse');
    } else if (decoded) {
      builder.push(decoded, 'collapse');
    }
  };

  HTML_TAG_RE.lastIndex = 0;
  for (let match = HTML_TAG_RE.exec(withoutComments); match !== null; match = HTML_TAG_RE.exec(withoutComments)) {
    if (match.index > lastIndex && tracker.isVisible()) {
      pending += withoutComments.slice(lastIndex, match.index);
    }
    const closing = match[1] === '/';
    const tag = match[2]?.toLowerCase() ?? '';
    if (tag === 'details') {
      flush();
      if (closing) tracker.onDetailsClose();
      else tracker.onDetailsOpen(match[3] ?? '');
      builder.breakBlock();
    } else if (tag === 'summary') {
      flush();
      if (closing) tracker.onSummaryClose();
      else tracker.onSummaryOpen();
      builder.breakBlock();
    } else if (HTML_BLOCK_BREAK_TAGS.has(tag)) {
      flush();
      if (tracker.isVisible()) builder.breakBlock();
    }
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < withoutComments.length && tracker.isVisible()) {
    pending += withoutComments.slice(lastIndex);
  }
  flush();
  if (asBlock && tracker.isVisible()) builder.breakBlock();
}

interface MarkdownTokenLike {
  type: string;
  tag?: string;
  info?: string;
  content: string;
  children?: MarkdownTokenLike[] | null;
  attrGet?: (name: string) => string | null;
}

function collectLinkText(children: readonly MarkdownTokenLike[], startIndex: number): { text: string; endIndex: number; hasImage: boolean } {
  let text = '';
  let hasImage = false;
  let depth = 1;
  let i = startIndex + 1;
  while (i < children.length && depth > 0) {
    const child = children[i]!;
    if (child.type === 'link_open') depth += 1;
    else if (child.type === 'link_close') {
      depth -= 1;
      if (depth === 0) break;
    } else if (child.type === 'image') {
      hasImage = true;
    } else if (child.type === 'text' || child.type === 'code_inline') {
      text += child.content;
    } else if (child.type === 'softbreak') {
      text += ' ';
    }
    i += 1;
  }
  return { text, endIndex: i, hasImage };
}

function pushInlineTokens(
  builder: SegmentBuilder,
  children: readonly MarkdownTokenLike[],
  tracker: DetailsTracker,
): void {
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i]!;
    if (child.type === 'html_inline') {
      processHtmlContent(child.content, tracker, builder, false);
      continue;
    }
    if (child.type === 'html_block') {
      processHtmlContent(child.content, tracker, builder, true);
      continue;
    }
    if (!tracker.isVisible()) continue;
    switch (child.type) {
      case 'text':
      case 'code_inline':
        builder.push(child.content, 'collapse');
        break;
      case 'softbreak':
        builder.push(' ', 'collapse');
        break;
      case 'hardbreak':
        builder.breakBlock();
        break;
      case 'image':
        break;
      case 'link_open': {
        const href = child.attrGet?.('href') ?? '';
        const kind = classifyMentionHref(href);
        if (kind !== null) {
          const collected = collectLinkText(children, i);
          if (!collected.hasImage) {
            const name = unescapeRenderedLinkText(collected.text);
            builder.push(truncateMentionName(name), 'collapse');
            i = collected.endIndex;
          }
        }
        break;
      }
      case 'math_inline':
        builder.push(child.content, 'collapse');
        break;
      default:
        break;
    }
  }
}

interface PreviewCursor {
  readonly saved: ReadonlySet<number>;
  index: number;
}

interface RetainedMarkdownState {
  readonly details?: readonly boolean[];
  readonly previews?: ReadonlySet<number>;
}

function pushMarkdownSegment(
  builder: SegmentBuilder,
  text: string,
  renderAsPre: boolean,
  t: Translator,
  detailsCursor?: DetailsCursor,
  previewCursor?: PreviewCursor,
): void {
  const md = searchMarkdown();
  if (md === null) {
    for (const para of text.split('\n\n')) builder.pushBlock(para, 'collapse');
    return;
  }
  const tokens = md.parse(text, {}) as unknown as MarkdownTokenLike[];
  const tracker = new DetailsTracker(detailsCursor);
  for (const token of tokens) {
    if (token.type === 'html_block') {
      processHtmlContent(token.content, tracker, builder, true);
      continue;
    }
    if (token.type === 'inline') {
      if (token.children && token.children.length > 0) {
        pushInlineTokens(builder, token.children, tracker);
      } else if (token.content && tracker.isVisible()) {
        builder.push(token.content, 'collapse');
      }
      continue;
    }
    if (token.type === 'fence') {
      const info = token.info ?? '';
      const isMd = !renderAsPre && isMarkdownFence(info);
      if (!tracker.isVisible()) {
        if (isMd && previewCursor) previewCursor.index += 1;
        continue;
      }
      builder.breakBlock();
      let previewActive = false;
      if (isMd && previewCursor) {
        previewActive = previewCursor.saved.has(previewCursor.index);
        previewCursor.index += 1;
      }
      if (!renderAsPre) {
        const title = displayLanguageTitle(info);
        if (title) builder.pushBlock(title);
        if (isMd) {
          builder.pushBlock(t('filePreview.markdownCode'));
          builder.pushBlock(t('filePreview.preview'));
        }
      }
      const content = token.content.endsWith('\n') ? token.content.slice(0, -1) : token.content;
      if (previewActive) {
        pushMarkdownSegments(builder, content, t);
      } else if (renderAsPre) {
        builder.pushBlock(content, 'preserve');
      } else {
        for (const line of content.split('\n')) {
          builder.pushBlock(line, 'preserve');
        }
      }
      continue;
    }
    if (!tracker.isVisible()) continue;
    switch (token.type) {
      case 'code_block': {
        const content = token.content.endsWith('\n') ? token.content.slice(0, -1) : token.content;
        builder.pushBlock(content, 'preserve');
        break;
      }
      case 'math_block':
        builder.pushBlock(token.content, 'collapse');
        break;
      default:
        if (
          token.type.endsWith('_open') ||
          token.type.endsWith('_close') ||
          token.type === 'hr'
        ) {
          builder.breakBlock();
        }
        break;
    }
  }
}

function retainedMarkdownState(
  state: Map<string, unknown> | undefined,
  stateKey: string,
  text: string,
): RetainedMarkdownState | undefined {
  const raw = state?.get(`markdown:${stateKey}`);
  if (!raw || typeof raw !== 'object') return undefined;
  const saved = raw as { text?: unknown; details?: unknown; previews?: unknown };
  if (saved.text !== text) return undefined;
  const details = Array.isArray(saved.details)
    ? saved.details.filter((entry): entry is boolean => typeof entry === 'boolean')
    : undefined;
  const previews = Array.isArray(saved.previews)
    ? new Set(saved.previews.filter((entry): entry is number => typeof entry === 'number'))
    : undefined;
  if ((!details || details.length === 0) && (!previews || previews.size === 0)) return undefined;
  return { details, previews };
}

export function pushMarkdownSegments(
  builder: SegmentBuilder,
  text: string,
  t: Translator,
  retained?: RetainedMarkdownState,
): void {
  if (!text) return;
  const { frontmatter, body } = splitFrontmatter(text);
  if (frontmatter !== null) {
    const entries = frontmatterMetadata(frontmatter);
    if (entries) {
      for (const entry of entries) {
        builder.pushBlock(entry.key);
        if (entry.tags) {
          for (const tag of entry.tags) builder.pushBlock(tag);
        } else {
          builder.pushBlock(entry.value, 'preserve');
        }
      }
    } else {
      builder.pushBlock(frontmatter, 'preserve');
    }
  }
  if (!body) return;
  const plan = markdownRenderPlan(body);
  const detailsCursor = retained?.details && retained.details.length > 0 ? { saved: retained.details, index: 0 } : undefined;
  const previewCursor = retained?.previews && retained.previews.size > 0 ? { saved: retained.previews, index: 0 } : undefined;
  for (const seg of splitDiffFences(body)) {
    if (seg.kind === 'diff') {
      pushDiffFence(builder, seg.code);
    } else {
      pushMarkdownSegment(builder, seg.text, plan.renderCodeBlocksAsPre, t, detailsCursor, previewCursor);
    }
  }
}

function attachmentNameFor(
  attrs: AttachmentAttrs,
  attachments: TurnAttachment[],
  snapshot: ComposerDocumentSnapshot | undefined,
  mediaLabels: { image: string; video: string },
): string {
  const target = attachmentTargetFor(attrs.attId, attachments, snapshot?.attachments);
  const entry = snapshot?.attachments.find((item) => item.attId === attrs.attId);
  if (entry !== undefined && (entry.kind === 'image' || entry.kind === 'video') && entry.mediaOrdinal !== undefined) {
    return `${mediaLabels[entry.kind]} ${entry.mediaOrdinal}`;
  }
  const kind = target?.kind ?? attrs.kind;
  if ((kind === 'image' || kind === 'video') && target?.mediaOrdinal !== undefined) {
    return `${mediaLabels[kind]} ${target.mediaOrdinal}`;
  }
  return attrs.name;
}

function pushComposerText(
  builder: SegmentBuilder,
  text: string,
  snapshot: ComposerDocumentSnapshot | undefined,
  attachments: TurnAttachment[],
  ctx: TurnSearchContext,
): void {
  const blocks = resolveComposerRenderBlocks(text, snapshot);

  builder.breakBlock();
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index]!;
    if (block.type === 'quote') {
      builder.push(quotePillLabel(block.text), 'preserve');
      if (block.comment) {
        if (ctx.isMobile) {
          builder.pushBlock(block.comment, 'preserve');
        } else {
          builder.push(quotePillLabel(block.comment), 'preserve');
        }
      }
      continue;
    }
    if (block.type === 'sep') {
      builder.push(block.text, composerSepTouchesQuote(blocks, index) ? 'collapse' : 'preserve');
      continue;
    }
    for (const segment of block.segments) {
      if (segment.type === 'text') {
        builder.push(segment.value, 'preserve');
      } else if (segment.type === 'mention') {
        builder.push(truncateMentionName(segment.attrs.name), 'preserve');
      } else if (segment.type === 'link') {
        builder.push(segment.attrs.label, 'preserve');
      } else if (segment.type === 'browser-reference') {
        builder.push(truncateMentionName(segment.attrs.label), 'preserve');
        const comment = snapshot?.browserReferences?.find((ref) => ref.id === segment.attrs.refId)?.comment;
        if (comment) builder.push(comment, 'preserve');
      } else if (segment.type === 'attachment') {
        builder.push(truncateMentionName(attachmentNameFor(segment.attrs, attachments, snapshot, ctx.mediaLabels)), 'preserve');
        if (segment.attrs.comment) builder.push(quotePillLabel(segment.attrs.comment), 'preserve');
      } else if (segment.type === 'pasted-text') {
        builder.push(pastedTextPillLabel(segment.attrs.text), 'preserve');
        builder.push(ctx.pastedTextMeta(pastedTextLineCount(segment.attrs.text)), 'preserve');
      }
    }
  }
  builder.breakBlock();
}

function childStateMap(
  parent: Map<string, unknown> | undefined,
  scope: string,
): Map<string, Map<string, unknown>> | undefined {
  return parent?.get(`blocks:${scope}`) as Map<string, Map<string, unknown>> | undefined;
}

function pushContextCue(
  builder: SegmentBuilder,
  cue: ContextCue,
  ctx: TurnSearchContext,
  state: Map<string, unknown> | undefined,
): void {
  const { t } = ctx;
  const label = t(`inspector.debug.cue.${cue.kind}`);
  const body =
    cue.tools === undefined
      ? cue.text
      : [cue.text, JSON.stringify(cue.tools, null, 2)].filter(Boolean).join('\n\n');
  const preview = cue.text.replaceAll(/<[^>]+>/g, ' ').replaceAll(/\s+/g, ' ').trim();
  const size = t('inspector.debug.chars', { n: formatTokens(body.length) });
  builder.pushBlock(label);
  if (cue.name) builder.pushBlock(cue.name);
  if (preview) builder.pushBlock(preview);
  builder.pushBlock(size);
  if (state?.get(`context-cue:${cue.id}`) === true) {
    builder.pushBlock(body, 'preserve');
  }
}

function pushThinking(
  builder: SegmentBuilder,
  block: { thinking: string; durationMs?: number },
  ctx: TurnSearchContext,
  state: Map<string, unknown> | undefined,
): void {
  const { t, locale } = ctx;
  builder.pushBlock(t('thinking.panelTitle'));
  if (block.durationMs !== undefined) {
    const span = formatDuration(block.durationMs, locale);
    if (span) builder.pushBlock(`· ${span}`);
  }
  if (state?.get('thinking:open') === true && block.thinking) {
    builder.pushBlock(block.thinking, 'preserve');
  }
}

function pushNotification(
  builder: SegmentBuilder,
  items: readonly TaskNotification[],
  ctx: TurnSearchContext,
  state: Map<string, unknown> | undefined,
): void {
  const { t, locale } = ctx;
  const openKeys = state?.get('notification:open') as Set<string> | undefined;
  items.forEach((n, index) => {
    const key = n.id !== '' ? `${n.id}#${index}` : `ntf-${index}`;
    const isSubagent = n.sourceKind === 'subagent' || (n.agentId !== undefined && n.agentId !== '');
    const isQuestion =
      n.questionAnswer !== undefined ||
      (n.sourceId.startsWith('question-') && notificationStatus(n) === 'killed');
    if (isQuestion) {
      const qState: 'answered' | 'dismissed' | 'cancelled' =
        notificationStatus(n) === 'killed'
          ? 'cancelled'
          : Object.keys(n.questionAnswer?.answers ?? {}).length > 0
            ? 'answered'
            : 'dismissed';
      if (qState !== 'answered') {
        builder.pushBlock(t(`conversation.notification.question.${qState}`));
        return;
      }
      builder.pushBlock(t('tools.ask.collected'));
      const openKey = `notification:question:${key}:open`;
      const isOpen = state?.has(openKey) ? state.get(openKey) === true : true;
      if (isOpen) {
        for (const [q, a] of Object.entries(n.questionAnswer?.answers ?? {})) {
          builder.pushBlock(q);
          const ansText = a === true ? t('tools.ask.answered') : a.trim() === '' ? t('tools.ask.unanswered') : a;
          builder.pushBlock(ansText, 'preserve');
        }
      }
      return;
    }
    const senderLabel = isSubagent
      ? t('conversation.notification.sentBy.subagent')
      : t('conversation.notification.sentBy.task');
    const senderShort = isSubagent
      ? t('conversation.notification.senderShort.subagent')
      : t('conversation.notification.senderShort.task');
    const stock = stockNotificationDisplay(n);
    const subject = notificationSubjectText(n);
    const status = stock?.userStopped === true
      ? t('conversation.notification.userStopped')
      : t(`conversation.notification.statusTitle.${notificationStatus(n)}`);
    const duration = formatNotificationDuration(notificationWallTimeMs(n), locale);

    builder.pushBlock(senderLabel);
    builder.pushBlock(senderShort);
    if (subject) builder.pushBlock(subject);
    builder.pushBlock(status);
    if (duration) builder.pushBlock(duration);

    if (openKeys?.has(key)) {
      const rows = notificationDetailRows(n, t);
      if (rows.length > 0 || n.outputFile) {
        builder.pushBlock(n.outputFile ? t('conversation.notification.outputFileLabel') : senderShort);
        const meta = notificationDetailPanelMeta(n);
        if (meta) builder.pushBlock(meta);
        for (const row of rows) {
          builder.pushBlock(row.label);
          if (row.key === 'createdAt') {
            builder.pushBlock(formatMessageTime(row.value, t('conversation.yesterday')));
          } else {
            builder.pushBlock(row.value, 'preserve');
          }
        }
      }
      if (notificationHasPreview(n, t)) {
        builder.pushBlock(t('tasks.fieldOutput'));
        const caption = notificationPreviewCaption(n, t);
        if (caption) builder.pushBlock(caption);
        if (n.outputPreview?.text) builder.pushBlock(n.outputPreview.text, 'preserve');
      }
    }
  });
}

function isToolCardOpen(
  state: Map<string, unknown> | undefined,
  toolId: string,
  defaultOpen: boolean,
  suffix = 'open',
): boolean {
  const key = `tool:${toolId}:${suffix}`;
  return state?.has(key) ? state.get(key) === true : defaultOpen;
}

function pushToolOutput(builder: SegmentBuilder, output: readonly string[] | undefined): void {
  if (!output || output.length === 0) return;
  for (const line of output) {
    builder.pushBlock(line, 'preserve');
  }
}

function diffLineSign(line: DiffViewLine): string {
  return line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' ';
}

function pushBrowserUrl(builder: SegmentBuilder, url: string, t: Translator): void {
  const parts = parseBrowserUrlParts(url);
  if (parts === undefined) {
    builder.pushBlock(url);
    return;
  }
  builder.pushBlock(`${parts.scheme}${parts.host}${parts.path}`);
  for (const param of parts.params) {
    if (param.value === undefined) {
      builder.pushBlock(param.key);
    } else {
      const shown = param.long ? `${param.value.slice(0, BROWSER_URL_HEAD)}…` : param.value;
      builder.pushBlock(`${param.key}=${shown}`);
      if (param.long) builder.pushBlock(t('tools.browser.detail.urlExpand'));
    }
  }
  if (parts.hash) builder.pushBlock(parts.hash);
}

function pushBrowserValue(builder: SegmentBuilder, value: BrowserValue | null | undefined, t: Translator): void {
  if (value === undefined) return;
  if (value === null) {
    builder.pushBlock(formatBrowserPlainValue(null, t));
    return;
  }
  switch (value.type) {
    case 'text':
      builder.pushBlock(value.text, 'preserve');
      return;
    case 'code':
      builder.pushBlock(value.text);
      return;
    case 'url':
      pushBrowserUrl(builder, value.url, t);
      return;
    case 'keys':
      for (const key of value.keys) builder.pushBlock(key);
      return;
    case 'element':
      builder.pushBlock(value.name || t('tools.browser.element'));
      builder.pushBlock(value.ref);
      return;
    case 'number':
    case 'bool':
    case 'duration':
    case 'time':
    case 'bytes':
    case 'point':
    case 'size':
    case 'region': {
      const plain = formatBrowserPlainValue(value, t);
      if (plain) builder.pushBlock(plain);
      return;
    }
  }
}

function pushBrowserFacts(builder: SegmentBuilder, facts: readonly BrowserFact[], t: Translator): void {
  for (const fact of facts) {
    builder.pushBlock(t(`tools.browser.detail.facts.${fact.key}`));
    pushBrowserValue(builder, fact.value, t);
  }
}

function pushBrowserToolView(
  builder: SegmentBuilder,
  view: BrowserToolView,
  tool: ToolCall,
  t: Translator,
  state: Map<string, unknown> | undefined,
): void {
  for (const section of view.sections) {
    switch (section.kind) {
      case 'error':
        builder.pushBlock(section.code);
        if (section.message) builder.pushBlock(section.message);
        pushBrowserFacts(builder, section.facts, t);
        break;
      case 'request':
      case 'result':
        pushBrowserFacts(builder, section.facts, t);
        break;
      case 'page':
        if (section.title) builder.pushBlock(section.title);
        if (section.url) pushBrowserUrl(builder, section.url, t);
        pushBrowserFacts(builder, section.facts, t);
        for (const change of section.changes) {
          builder.pushBlock(t(`tools.browser.detail.facts.${change.key}`));
          pushBrowserValue(builder, change.before, t);
          pushBrowserValue(builder, change.after, t);
        }
        break;
      case 'elements':
        pushBrowserFacts(builder, section.facts, t);
        for (const row of section.rows) {
          for (const field of [row.ref, row.role, row.name, row.text, row.value, ...row.states]) {
            if (field) builder.pushBlock(field);
          }
        }
        break;
      case 'candidates':
        for (const row of section.rows) {
          builder.pushBlock(t(`tools.browser.detail.relation.${row.relation}`));
          for (const field of [row.ref, row.role, row.name, row.tagName, row.id, row.evidence]) {
            if (field) builder.pushBlock(field);
          }
          if (row.classes.length > 0) builder.pushBlock(row.classes.join(' '));
        }
        break;
      case 'tabs':
        for (const row of section.rows) {
          if (row.tabId) builder.pushBlock(row.tabId);
          if (row.title) builder.pushBlock(row.title);
          if (row.url) pushBrowserUrl(builder, row.url, t);
        }
        break;
      case 'text':
        pushBrowserFacts(builder, section.facts, t);
        for (const block of section.blocks) builder.pushBlock(block.text, 'preserve');
        break;
      case 'table':
        for (const row of section.rows) {
          for (const cell of row) pushBrowserValue(builder, cell, t);
        }
        break;
      case 'shot':
        pushBrowserFacts(builder, section.facts, t);
        break;
      case 'receipt':
        break;
    }
  }
  if (view.rest.length > 0) {
    builder.pushBlock(t('tools.browser.detail.rest'));
    builder.pushBlock(String(view.rest.length));
    if (isToolCardOpen(state, tool.id, false, 'browser-rest')) {
      for (const source of ['args', 'result'] as const) {
        const entries = view.rest.filter((entry) => entry.source === source);
        if (entries.length === 0) continue;
        builder.pushBlock(t(source === 'args' ? 'tools.browser.detail.rawRequest' : 'tools.browser.detail.rawResult'));
        for (const entry of entries) {
          builder.pushBlock(entry.path);
          const val = typeof entry.value === 'string' ? entry.value : (JSON.stringify(entry.value) ?? '');
          if (val) builder.pushBlock(val, 'preserve');
        }
      }
    }
  }
  if (view.resultUnreadable) builder.pushBlock(t('tools.browser.detail.unreadable'));
  builder.pushBlock(t('tools.browser.detail.raw'));
  if (isToolCardOpen(state, tool.id, view.resultUnreadable, 'browser-raw')) {
    builder.pushBlock(t('tools.browser.detail.rawRequest'));
    if (tool.arg) builder.pushBlock(tool.arg, 'preserve');
    builder.pushBlock(t('tools.browser.detail.rawResult'));
    pushToolOutput(builder, tool.output);
  }
}

function pushToolCall(
  builder: SegmentBuilder,
  tool: ToolCall,
  ctx: TurnSearchContext,
  state: Map<string, unknown> | undefined,
): void {
  const { t, locale } = ctx;
  const kind = normalizeToolName(tool.name);

  if (tool.mcpAuth) {
    const req = tool.mcpAuth.phase === 'waiting' ? tool.mcpAuth.request : undefined;
    const isExpired = req !== undefined && req.expiresAt <= Date.now();
    const phase = isExpired ? 'expired' : tool.mcpAuth.phase;
    const server = tool.mcpAuth.serverName.replace(/^plugin-[^:]+:/u, '');
    builder.pushBlock(t(`tools.mcpAuth.${phase}`, { server }));
    if (!isExpired && req) {
      builder.pushBlock(req.authorizationUrl);
      builder.pushBlock(t('tools.mcpAuth.open'));
      builder.pushBlock(t('login.copyLink'));
    }
    if ((phase === 'failed' || phase === 'reconnectFailed') && tool.output?.length) {
      builder.pushBlock(t('login.rcViewErrorDetails'));
    }
    return;
  }

  if (isBrowserTool(tool)) {
    const bctx = ctx.browserContexts.get(tool) ?? {};
    const presentation = browserToolPresentation(tool, bctx, t);
    builder.pushBlock(presentation.label);
    if (presentation.detail) builder.pushBlock(presentation.detail);
    if (isToolCardOpen(state, tool.id, tool.defaultExpanded === true)) {
      const view = browserToolView(tool, bctx);
      if (view) {
        pushBrowserToolView(builder, view, tool, t, state);
      } else {
        builder.pushBlock(t('tools.browser.detail.rawRequest'));
        if (tool.arg) builder.pushBlock(tool.arg, 'preserve');
        builder.pushBlock(t('tools.browser.detail.rawResult'));
        pushToolOutput(builder, tool.output);
      }
    }
    return;
  }

  if (kind === 'notifyuser' && tool.status !== 'error' && ctx.notifyUserEnabled) {
    const update = parseNotifyUserArgs(tool.arg);
    const title = update.title || t('tools.notifyUser.posting');
    builder.pushBlock(title);
    if (tool.startedAt && Number.isFinite(Date.parse(tool.startedAt))) {
      builder.pushBlock(formatMessageTime(tool.startedAt, t('conversation.yesterday')));
    }
    if (isToolCardOpen(state, tool.id, ctx.latestNotifyToolCallId === tool.id) && update.message) {
      pushMarkdownSegments(builder, update.message, t, retainedMarkdownState(state, `notify:${tool.id}`, update.message));
    }
    return;
  }

  if (kind === 'exitplanmode') {
    builder.pushBlock(toolLabel(t, tool.name));
    const reviewState = tool.plan?.review?.state;
    if (reviewState) builder.pushBlock(t(`tools.plan.review.${reviewState}`));
    if (tool.timing) builder.pushBlock(tool.timing);
    if (isToolCardOpen(state, tool.id, tool.defaultExpanded === true)) {
      const path = tool.plan?.path ?? tool.planPath;
      if (path) builder.pushBlock(path);
      if (tool.plan?.plan) pushMarkdownSegments(builder, tool.plan.plan, t, retainedMarkdownState(state, 'body', tool.plan.plan));
      else pushToolOutput(builder, tool.output);
      if (tool.plan?.review?.selectedOption) {
        builder.pushBlock(t('tools.plan.selectedOption'));
        builder.pushBlock(tool.plan.review.selectedOption);
      }
      if (tool.plan?.review?.feedback) {
        builder.pushBlock(t('tools.plan.feedback'));
        builder.pushBlock(tool.plan.review.feedback, 'preserve');
      }
    }
    return;
  }

  if (kind === 'todo') {
    const todos = parseTodoItems(tool.arg);
    const total = todos.length;
    const doneCount = todos.filter((td) => td.status === 'done').length;
    const current = todos.find((td) => td.status === 'in_progress');
    const hasOutput = !!(tool.output && tool.output.length > 0);
    const isOpen = isToolCardOpen(state, tool.id, tool.defaultExpanded === true && (total > 0 || hasOutput));
    builder.pushBlock(t('tools.label.todo'));
    if (!isOpen) {
      if (current) builder.pushBlock(current.title);
      if (total > 0) builder.pushBlock(`${doneCount} / ${total}`);
      return;
    }
    if (total > 0) {
      builder.pushBlock(`· ${doneCount} / ${total}`);
      for (const td of todos) builder.pushBlock(td.title);
    } else if (hasOutput) {
      pushToolOutput(builder, tool.output);
    }
    return;
  }

  if (kind === 'agentswarm') {
    const input = parseSwarmInput(tool.arg);
    const label = toolLabel(t, tool.name);
    const description = input.description ?? '';
    const members = ctx.resolveSwarmMembers?.(tool.id) ?? [];
    const result = parseSwarmResult(tool.output);
    const rows = buildSwarmCardRows(members, result);
    const total = Math.max(rows.length, input.itemCount ?? 0);
    const done = rows.filter((r) => r.phase === 'completed' || r.phase === 'failed' || r.phase === 'cancelled').length;
    builder.pushBlock(label);
    if (description) builder.pushBlock(description);
    if (total > 0) builder.pushBlock(`${done} / ${total}`);
    if (!isToolCardOpen(state, tool.id, true)) return;
    if (rows.length > 0) {
      const rawOpenRows = state?.get(`tool:${tool.id}:openRows`);
      const openRows = Array.isArray(rawOpenRows) ? (rawOpenRows as unknown[]) : [];
      rows.forEach((row, index) => {
        builder.pushBlock(row.name);
        builder.pushBlock(t(SWARM_ROW_STATUS_KEYS[swarmRowStatus(row)]));
        builder.pushBlock(String(index + 1).padStart(2, '0'));
        if (canExpandSwarmRow(row) && openRows.includes(row.id)) {
          builder.pushBlock(row.detail, 'preserve');
        }
      });
    } else {
      const fallbackOutput = !result && tool.status !== 'running' ? (tool.output ?? []).join('\n').trim() : '';
      if (fallbackOutput) builder.pushBlock(fallbackOutput, 'preserve');
      else if (tool.status === 'running') builder.pushBlock(t('tools.swarm.waiting'));
    }
    return;
  }

  if (kind === 'task') {
    const { description, subagentType, runInBackground } = parseAgentToolInput(tool.arg);
    const agentTarget = tool.agentId ?? ctx.resolveAgentTaskId?.(tool.id);
    const taskState = runInBackground ? ctx.resolveAgentTaskState?.(tool.id, agentTarget) : undefined;
    const displayStatus = taskState === 'run'
      ? 'running'
      : taskState === 'done'
        ? 'ok'
        : taskState === 'fail'
          ? 'error'
          : taskState === 'cancelled'
            ? 'cancelled'
            : tool.status;
    const headline = runInBackground ? t('tools.agent.backgroundAgent') : t('tools.agent.foregroundAgent');
    builder.pushBlock(headline);
    builder.pushBlock(`${displayStatus === 'ok' ? 1 : 0} / 1`);
    if (isToolCardOpen(state, tool.id, true, 'expanded')) {
      builder.pushBlock(description || subagentType || toolLabel(t, tool.name));
      const agentType = description ? subagentType : '';
      const boundModel = ctx.resolveAgentModel?.(tool.id, agentTarget);
      const modelLine = [agentType, boundModel?.display, boundModel?.effort].filter(Boolean).join(' · ');
      if (modelLine) builder.pushBlock(modelLine);
    }
    return;
  }

  if (kind === 'askuserquestion') {
    const questions = parseAskInput(tool.arg);
    const output = parseAskOutput(tool.output);
    const recognized = output.recognized;
    const answeredCount = Object.keys(output.answers).length;
    const isDismissed = recognized && answeredCount === 0 && output.note.length > 0;
    const backgroundLaunch = tool.status !== 'error' && !recognized && parseAskBackground(tool.arg);
    if (recognized && tool.status === 'ok' && (isDismissed || answeredCount === 0)) {
      const first = questions[0]?.question ?? '';
      const note = t('tools.ask.unanswered');
      builder.pushBlock(first ? `${first} —— ${note}` : note);
      return;
    }
    if (recognized && tool.status === 'ok') {
      builder.pushBlock(t('tools.ask.collected'));
      if (isToolCardOpen(state, tool.id, !backgroundLaunch && questions.length > 0)) {
        questions.forEach((q, qi) => {
          builder.pushBlock(q.question);
          const resolved = resolveAnswer(answerFor(output.answers, q.question, qi), q.options);
          const parts = q.options.filter((_, oi) => resolved.selected.has(oi)).map((o) => o.label);
          if (resolved.otherText) parts.push(resolved.otherText);
          const ans = parts.length > 0
            ? new Intl.ListFormat(locale, { type: 'conjunction' }).format(parts)
            : resolved.indeterminate
              ? t('tools.ask.answered')
              : t('tools.ask.unanswered');
          builder.pushBlock(ans, 'preserve');
        });
      }
      return;
    }
    const questionSummary = formatAskQuestionSummary(questions, (count) => t('tools.ask.more', { count }));
    const summaryText = recognized
      ? (isDismissed ? t('tools.ask.dismissed') : questionSummary)
      : (backgroundLaunch ? questionSummary : clipAskSummary(tool.output?.[0] ?? ''));
    const chipText = backgroundLaunch
      ? t('tools.ask.waiting')
      : !recognized
        ? ''
        : isDismissed
          ? t('tools.ask.dismissed')
          : answeredCount === 0
            ? ''
            : answeredCount === 1
              ? t('tools.ask.answer', { count: 1 })
              : t('tools.ask.answers', { count: answeredCount });
    const hasOutput = !!(tool.output && tool.output.length > 0);
    const canExpand = backgroundLaunch
      ? questions.length > 0 || hasOutput
      : (recognized && (questions.length > 0 || isDismissed)) || hasOutput;
    builder.pushBlock(backgroundLaunch ? t('tools.ask.background') : toolLabel(t, tool.name));
    if (summaryText) builder.pushBlock(summaryText);
    if (chipText) builder.pushBlock(chipText);
    if (canExpand && isToolCardOpen(state, tool.id, !backgroundLaunch && canExpand)) {
      if (backgroundLaunch) {
        for (const q of questions) builder.pushBlock(q.question);
      } else if (hasOutput) {
        pushToolOutput(builder, tool.output);
      }
    }
    return;
  }

  if (kind === 'edit' || kind === 'write' || kind === 'multi_edit') {
    const isWrite = kind === 'write';
    const view = parseEditToolView(tool);
    const isOpen = isToolCardOpen(state, tool.id, false);
    const pushStats = (): void => {
      if (!view.hasStats) return;
      if (view.stats.added > 0) builder.pushBlock(`+${view.stats.added}`);
      if (view.stats.removed > 0) builder.pushBlock(`−${view.stats.removed}`);
    };
    builder.pushBlock(isWrite ? t('tools.label.write') : t('tools.label.edit'));
    if (view.fileName) builder.pushBlock(view.fileName);
    else if (view.pathText) builder.pushBlock(view.pathText);
    pushStats();
    if (!view.hasStats && isWrite && tool.status === 'ok') {
      builder.pushBlock(t('tools.chip.created'));
    }
    if (!isOpen) return;
    builder.breakBlock();
    if (!view.fileName && view.pathText) {
      builder.pushBlock(view.pathText);
    }
    if (view.showDiff && view.editDiff) {
      for (const line of view.editDiff) {
        builder.pushBlock(diffLineSign(line), 'preserve');
        builder.pushBlock(line.text, 'preserve');
      }
    } else if (view.showContent && view.writeContent) {
      for (const line of splitLines(view.writeContent.content)) {
        builder.pushBlock(line, 'preserve');
      }
    } else if (tool.output?.length) {
      pushToolOutput(builder, tool.output);
    } else {
      builder.pushBlock(t('tools.output.waiting'));
    }
    return;
  }

  if (kind === 'bash') {
    const { command, cwd } = parseBashToolArgs(tool.arg);
    const label = parseShellCommandLabel(command);
    const hasOutput = !!(tool.output && tool.output.length > 0);
    const isRunning = tool.status === 'running';
    const canExpand = hasOutput || isRunning || command.length > 0;
    const isOpen = isToolCardOpen(state, tool.id, tool.defaultExpanded === true && canExpand);
    if (isRunning) {
      const program = label.program;
      builder.pushBlock(command && program ? t('tools.agent.status.runningProgram', { program }) : t('tools.agent.status.running'));
    } else {
      builder.pushBlock(t('tools.label.bash'));
    }
    const commandPreview = isRunning ? label.argsPreview : label.display;
    if (commandPreview) {
      builder.pushBlock(commandPreview);
    }
    if (tool.status === 'error' && isBenignExitOne(command, tool.output ?? [])) {
      builder.pushBlock('· exit 1');
    }
    if (!isOpen) return;
    if (command) {
      for (const line of splitLines(command)) builder.pushBlock(line, 'preserve');
    }
    if (hasOutput) pushToolOutput(builder, tool.output);
    else builder.pushBlock(isRunning ? t('tools.output.waiting') : t('tools.output.empty'));
    const displayCwd = label.cwd || cwd;
    if (displayCwd) {
      builder.breakBlock();
      builder.push('cwd');
      builder.push(displayCwd, 'preserve');
      builder.breakBlock();
    }
    return;
  }

  if (kind === 'read') {
    const args = parseArgRecord(tool.arg);
    const path = argFilePath(args) ?? '';
    const fileName = path ? basename(path) : '';
    const argText = argFallbackText(tool.arg);
    const { range } = parseReadLineRange(args);
    const parsed = tool.status === 'ok' ? parseReadOutput(tool.output ?? []) : null;
    const hasMedia = tool.status === 'ok' && tool.media !== undefined;
    const lineCount = parsed?.contents.length ?? tool.output?.length ?? 0;
    const canExpand = hasMedia || parsed !== null || !!(tool.output && tool.output.length > 0);
    builder.pushBlock(t('tools.label.read'));
    if (fileName) builder.pushBlock(fileName);
    if (range) builder.pushBlock(range);
    if (!fileName && (path || argText)) builder.pushBlock(path || argText);
    if (lineCount > 0) builder.pushBlock(t('tools.chip.lines', { count: lineCount }));
    if (isToolCardOpen(state, tool.id, tool.defaultExpanded === true && canExpand) && !hasMedia) {
      if (parsed) {
        parsed.contents.forEach((row, index) => {
          const lineNo = parsed.lineNumbers?.[index];
          if (lineNo !== undefined) builder.pushBlock(String(lineNo));
          builder.pushBlock(row, 'preserve');
        });
      } else if (tool.output?.length) {
        pushToolOutput(builder, tool.output);
      } else {
        builder.pushBlock(t('tools.output.waiting'));
      }
    }
    return;
  }

  if (kind === 'grep' || kind === 'search') {
    const isContentSearch = kind === 'grep';
    const { pattern, scope } = parseGrepToolArgs(parseArgRecord(tool.arg));
    const argText = argFallbackText(tool.arg);
    const matches = parseGrepMatches(tool.output);
    builder.pushBlock(t(isContentSearch ? 'tools.label.grep' : 'tools.label.search'));
    if (pattern) builder.pushBlock(pattern);
    else if (argText) builder.pushBlock(argText);
    if (scope) builder.pushBlock(scope);
    if (matches.length > 0) builder.pushBlock(t('tools.chip.results', { count: matches.length }));
    if (isToolCardOpen(state, tool.id, tool.defaultExpanded === true && matches.length > 0)) {
      if (isContentSearch) {
        for (const match of matches) {
          if (match.path) builder.pushBlock(`${match.path}:${match.line}`);
          builder.pushBlock(match.text);
        }
      } else {
        pushToolOutput(builder, tool.output);
      }
    }
    return;
  }

  if (kind === 'glob' || kind === 'ls') {
    const isGlob = kind === 'glob';
    const { pattern, dir } = parseGlobToolArgs(parseArgRecord(tool.arg));
    const argText = argFallbackText(tool.arg);
    const files = (tool.output ?? []).filter((l) => l.trim().length > 0);
    builder.pushBlock(t(isGlob ? 'tools.label.glob' : 'tools.label.ls'));
    if (isGlob && pattern) builder.pushBlock(pattern);
    else if (!isGlob && dir) builder.pushBlock(dir);
    else if (argText) builder.pushBlock(argText);
    if (isGlob && dir) builder.pushBlock(dir);
    if (isGlob && files.length > 0) builder.pushBlock(t('tools.chip.files', { count: files.length }));
    if (isToolCardOpen(state, tool.id, tool.defaultExpanded === true && files.length > 0)) {
      if (isGlob) {
        for (const file of files) builder.pushBlock(file);
      } else {
        pushToolOutput(builder, tool.output);
      }
    }
    return;
  }

  if (kind === 'web_fetch') {
    const rec = parseArgRecord(tool.arg);
    const url = str(rec?.url) ?? str(rec?.uri) ?? '';
    const host = url ? urlHost(url) : '';
    const argText = argFallbackText(tool.arg);
    const hasOutput = !!(tool.output && tool.output.length > 0);
    builder.pushBlock(t('tools.label.web_fetch'));
    if (host) builder.pushBlock(host);
    else if (argText) builder.pushBlock(argText);
    if (hasOutput && isToolCardOpen(state, tool.id, tool.defaultExpanded === true && hasOutput)) {
      if (host) builder.pushBlock(host);
      if (url) builder.pushBlock(url);
      pushToolOutput(builder, tool.output);
    }
    return;
  }

  if (kind === 'skill') {
    const rec = parseArgRecord(tool.arg);
    const skillName = str(rec?.skill) ?? str(rec?.name) ?? '';
    const skillArgs = str(rec?.args) ?? '';
    const summary = toolSummary(t, tool.name, tool.arg);
    const summaryFull = toolSummary(t, tool.name, tool.arg, true);
    const showOutput = tool.status === 'error' && !!(tool.output && tool.output.length > 0);
    const canExpand = Boolean(skillArgs) || showOutput || summaryFull !== summary;
    builder.pushBlock(t('tools.label.skill'));
    if (summary) builder.pushBlock(summary);
    if (tool.timing) builder.pushBlock(tool.timing);
    if (canExpand && isToolCardOpen(state, tool.id, tool.defaultExpanded === true && canExpand)) {
      if (skillName) builder.pushBlock(skillName);
      if (skillArgs) builder.pushBlock(skillArgs, 'preserve');
      else if (!skillName && summaryFull) builder.pushBlock(summaryFull, 'preserve');
      if (showOutput) pushToolOutput(builder, tool.output);
    }
    return;
  }

  if (
    kind === 'creategoal' ||
    kind === 'getgoal' ||
    kind === 'setgoalbudget' ||
    kind === 'updategoal'
  ) {
    const rec = parseArgRecord(tool.arg);
    const objective = str(rec?.objective) ?? '';
    const criterion = str(rec?.completionCriterion) ?? str(rec?.completion_criterion) ?? '';
    const headline = goalHeadline(kind, rec, t);
    const hasOutput = !!(tool.output && tool.output.length > 0);
    const canExpand = Boolean(criterion) || hasOutput;
    builder.pushBlock(toolLabel(t, tool.name));
    if (headline) builder.pushBlock(headline);
    if (kind === GOAL_TOOL_KIND.create && tool.status === 'ok') {
      builder.pushBlock(t('status.goalStatusActive'));
    }
    if (canExpand && isToolCardOpen(state, tool.id, tool.defaultExpanded === true && canExpand)) {
      if (objective) {
        builder.pushBlock(objective, 'preserve');
        if (criterion) builder.pushBlock(criterion, 'preserve');
      }
      if (hasOutput) pushToolOutput(builder, goalVisibleOutput(tool.output ?? [], kind));
    }
    return;
  }

  if (kind === 'select_tools') {
    const requested = parseSelectToolsNames(tool.arg);
    const parsed = tool.status !== 'running' && tool.resultText !== undefined
      ? parseSelectToolsResult(tool.resultText)
      : null;
    const hasParsed =
      parsed !== null &&
      (parsed.loaded.length > 0 || parsed.alreadyAvailable.length > 0 || parsed.unknown.length > 0);
    const summaryParts: string[] = [];
    if (tool.status === 'running') {
      summaryParts.push(
        requested.length > 0
          ? t('tools.selectTools.loading', { count: requested.length })
          : t('tools.selectTools.loadingAny'),
      );
    } else if (parsed !== null) {
      if (parsed.loaded.length > 0) summaryParts.push(t('tools.selectTools.loaded', { count: parsed.loaded.length }));
      if (parsed.alreadyAvailable.length > 0) summaryParts.push(t('tools.selectTools.alreadyAvailable', { count: parsed.alreadyAvailable.length }));
      if (parsed.unknown.length > 0) summaryParts.push(t('tools.selectTools.unknown', { count: parsed.unknown.length }));
    }
    const rawResultText = tool.resultText ?? tool.output?.join('\n') ?? '';
    const selectSoft = tool.status === 'error' && /select_tools failed:|tool catalog is unavailable/i.test(rawResultText);
    const headerSummary = summaryParts.length > 0
      ? summaryParts.join(' · ')
      : selectSoft
        ? t('tools.selectTools.fallback')
        : tool.status === 'error'
          ? t('tools.selectTools.failure')
          : tool.resultText?.trim().length === 0
            ? t('tools.selectTools.empty')
            : t('tools.selectTools.fallback');
    builder.pushBlock(headerSummary);
    if (tool.status === 'running' && requested.length > 0) builder.pushBlock(requested.join(', '));
    if (selectSoft) builder.pushBlock(`· ${t('tools.selectTools.skipped')}`);
    const loadedSet = new Set(parsed?.loaded ?? []);
    const reqMatches = requested.length === loadedSet.size && requested.every((n) => loadedSet.has(n));
    const rows: Array<{ label: string; names: readonly string[] }> = [
      { label: t('tools.selectTools.field.requested'), names: reqMatches ? [] : requested },
      { label: t('tools.selectTools.field.loaded'), names: parsed?.loaded ?? [] },
      { label: t('tools.selectTools.field.alreadyAvailable'), names: parsed?.alreadyAvailable ?? [] },
      { label: t('tools.selectTools.field.unknown'), names: parsed?.unknown ?? [] },
    ].filter((r) => r.names.length > 0);
    const rawLines = tool.status === 'running'
      ? []
      : tool.status !== 'error' && hasParsed
        ? (parsed?.notes ?? [])
        : (tool.resultText ?? tool.output?.join('\n') ?? '').split('\n').filter((_, i, a) => a.length > 1 || a[0] !== '');
    const canExpand = rows.length > 0 || rawLines.length > 0;
    if (canExpand && isToolCardOpen(state, tool.id, tool.defaultExpanded === true && canExpand)) {
      for (const row of rows) {
        builder.pushBlock(row.label);
        builder.pushBlock(row.names.join('\n'), 'preserve');
      }
      if (rawLines.length > 0) pushToolOutput(builder, rawLines);
    }
    return;
  }

  if (kind === 'waitfor') {
    const rec = parseArgRecord(tool.arg);
    const taskId = str(rec?.task_id) ?? str(rec?.taskId);
    const parsed = tool.status === 'error' ? null : parseWaitForResult(tool.output);
    const firstLine = tool.output?.find((l) => l.trim().length > 0) ?? '';
    const waitFinishedStatuses = new Set(['completed', 'failed', 'timed_out', 'killed', 'lost']);
    const finStatus = parsed?.finishedStatus
      ? (waitFinishedStatuses.has(parsed.finishedStatus)
        ? t(`conversation.notification.status.${parsed.finishedStatus}`)
        : parsed.finishedStatus)
      : '';
    const headline = tool.status === 'running'
      ? (taskId ? t('tools.waitfor.waitingTask', { id: taskId }) : t('tools.waitfor.waitingAny'))
      : tool.status === 'error'
        ? firstLine
        : !parsed
          ? (taskId ?? firstLine)
          : parsed.status === 'completed'
            ? (parsed.finishedDescription ?? parsed.taskId ?? '')
            : parsed.status === 'timed_out'
              ? (parsed.runningCount > 0 ? t('tools.waitfor.stillRunning', { count: parsed.runningCount }) : t('tools.waitfor.timedOut'))
              : parsed.status === 'interrupted'
                ? t('tools.waitfor.interrupted')
                : t('tools.waitfor.noTasks');
    const waited = parsed && parsed.status !== 'no_tasks' ? formatDuration(parsed.waitedMs, locale) : '';
    const chip = waited || tool.timing || '';
    builder.pushBlock(toolLabel(t, tool.name));
    if (headline) builder.pushBlock(headline);
    if (chip) builder.pushBlock(chip);
    if (tool.status !== 'error' && parsed?.status === 'timed_out') builder.pushBlock(`· ${t('tools.waitfor.timedOut')}`);
    else if (tool.status !== 'error' && parsed?.status === 'completed') {
      if (parsed.finishedStatus === 'failed' || parsed.finishedStatus === 'lost') builder.pushBlock(`· ${finStatus || t('tools.agent.status.error')}`);
      else if (parsed.finishedStatus === 'killed' || parsed.finishedStatus === 'timed_out') builder.pushBlock(`· ${finStatus}`);
    }
    const hasOutput = !!(tool.output && tool.output.length > 0);
    const canExpand = parsed !== null || hasOutput;
    if (canExpand && isToolCardOpen(state, tool.id, tool.defaultExpanded === true && canExpand)) {
      if (parsed) {
        const resKey = parsed.status === 'timed_out'
          ? 'tools.waitfor.timedOut'
          : parsed.status === 'no_tasks'
            ? 'tools.waitfor.noTasks'
            : `tools.waitfor.result.${parsed.status}`;
        builder.pushBlock(t('tools.waitfor.field.result'));
        builder.pushBlock(t(resKey));
        if (parsed.taskId) {
          builder.pushBlock(t('tools.waitfor.field.task'));
          builder.pushBlock(parsed.taskId);
        }
        if (parsed.status === 'completed' && finStatus) {
          builder.pushBlock(t('tools.waitfor.field.taskStatus'));
          builder.pushBlock(finStatus);
        }
        if (parsed.status === 'completed' && parsed.finishedDescription) {
          builder.pushBlock(t('tools.waitfor.field.description'));
          builder.pushBlock(parsed.finishedDescription, 'preserve');
        }
        if (waited) {
          builder.pushBlock(t('tools.waitfor.field.waited'));
          builder.pushBlock(waited);
        }
        const timeoutText = parsed.timeoutMs === undefined ? '' : formatDuration(parsed.timeoutMs, locale);
        if (timeoutText) {
          builder.pushBlock(t('tools.waitfor.field.timeout'));
          builder.pushBlock(timeoutText);
        }
        if (parsed.extraCount > 0) {
          builder.pushBlock(t('tools.waitfor.field.finishedDuringWait'));
          builder.pushBlock(String(parsed.extraCount));
        }
        if (parsed.runningCount > 0) {
          builder.pushBlock(t('tools.waitfor.field.stillRunning'));
          builder.pushBlock(String(parsed.runningCount));
        }
        if (parsed.runningSamples.length > 0) {
          builder.pushBlock(t('tools.waitfor.field.runningTasks'));
          for (const sample of parsed.runningSamples) builder.pushBlock(sample);
          const moreRunning = parsed.runningCount - parsed.runningSamples.length;
          if (moreRunning > 0) builder.pushBlock(t('tools.waitfor.moreRunning', { count: moreRunning }));
        }
        if (parsed.warning) {
          builder.pushBlock(t('tools.waitfor.field.warning'));
          builder.pushBlock(parsed.warning, 'preserve');
        }
        if (parsed.outputPreview) pushToolOutput(builder, parsed.outputPreview.split('\n'));
      } else if (hasOutput) {
        pushToolOutput(builder, tool.output);
      }
    }
    return;
  }

  if (kind === 'tasklist' || kind === 'taskoutput' || kind === 'taskstop') {
    const rec = parseArgRecord(tool.arg);
    const taskId = str(rec?.task_id) ?? '';
    const activeOnly = rec?.active_only !== false;
    const isOk = tool.status === 'ok';
    const list = isOk && kind === 'tasklist' ? parseTaskListResult(tool.output) : null;
    const read = isOk && kind === 'taskoutput' ? parseTaskOutputResult(tool.output) : null;
    const stop = isOk && kind === 'taskstop' ? parseTaskStopResult(tool.output) : null;
    const fields = read?.fields ?? stop;
    const bgStatuses = new Set(['running', 'completed', 'failed', 'timed_out', 'killed', 'lost']);
    const bgKinds = new Set(['process', 'agent', 'question']);
    const trStatus = (val: string | undefined): string =>
      val ? (bgStatuses.has(val) ? t(`tools.bgTask.status.${val}`) : val) : '';
    const trKind = (val: string | undefined): string =>
      val ? (bgKinds.has(val) ? t(`tools.bgTask.kind.${val}`) : val) : '';
    const subject = kind === 'tasklist'
      ? t(activeOnly ? 'tools.bgTask.active' : 'tools.bgTask.all')
      : (fields?.description || taskId);
    const chip = list
      ? (list.count > 0 ? t('tools.bgTask.count', { count: list.count }) : t('tools.bgTask.none'))
      : trStatus(fields?.status);
    builder.pushBlock(toolLabel(t, tool.name));
    if (subject) builder.pushBlock(subject);
    if (chip) builder.pushBlock(chip);
    const hasOutput = !!(tool.output && tool.output.length > 0);
    const canExpand = (list?.tasks.length ?? 0) > 0 || fields !== null || hasOutput;
    if (canExpand && isToolCardOpen(state, tool.id, tool.defaultExpanded === true && canExpand)) {
      if (list && list.tasks.length > 0) {
        for (const task of list.tasks) {
          const desc = task.description || task.task_id;
          if (desc) builder.pushBlock(desc);
          const meta = [trKind(task.kind), trStatus(task.status)].filter(Boolean).join(' · ');
          if (meta) builder.pushBlock(meta);
        }
      } else if (fields) {
        for (const key of ['status', 'kind', 'command', 'pid', 'exit_code', 'subagent_type', 'model', 'reason', 'stop_reason', 'output_path']) {
          const rawVal = fields[key];
          if (!rawVal) continue;
          const displayVal = key === 'status' ? trStatus(rawVal) : key === 'kind' ? trKind(rawVal) : rawVal;
          builder.pushBlock(t(`tools.bgTask.field.${key}`));
          builder.pushBlock(displayVal, 'preserve');
        }
      }
      if (read?.truncated) builder.pushBlock(t('tools.bgTask.truncated'));
      if (read) pushToolOutput(builder, read.output);
      else if (list === null && fields === null && hasOutput) pushToolOutput(builder, tool.output);
    }
    return;
  }

  if (kind === 'croncreate' || kind === 'cronlist' || kind === 'crondelete') {
    const rec = parseArgRecord(tool.arg);
    const promptArg = str(rec?.prompt) ?? '';
    const summary = toolSummary(t, tool.name, tool.arg);
    const summaryFull = toolSummary(t, tool.name, tool.arg, true);
    const isOk = tool.status === 'ok';
    const created = isOk && kind === 'croncreate' ? parseCronCreateResult(tool.output) : null;
    const deleted = isOk && kind === 'crondelete' ? parseCronDeleteResult(tool.output) : null;
    const list = isOk && kind === 'cronlist' ? parseCronListResult(tool.output) : null;
    const parsed = created !== null || deleted !== null || list !== null;
    const hasOutput = !!(tool.output && tool.output.length > 0);
    const showArgs = !parsed && summaryFull !== '' && summaryFull !== summary;
    const fieldSource = deleted ? (ctx.cronContexts?.get(tool.id) ?? deleted) : created;
    const canExpand = fieldSource !== null || list !== null || showArgs || (!parsed && hasOutput);
    builder.pushBlock(toolLabel(t, tool.name, tool.arg));
    if (summary) builder.pushBlock(summary);
    if (canExpand && isToolCardOpen(state, tool.id, tool.defaultExpanded === true && canExpand)) {
      const cronSchedule = (cron: string | undefined, recurring: boolean): string =>
        cron ? (humanizeCronSchedule(t, cron, recurring) ?? '') : '';
      const cronNextFire = (value: string | undefined): string =>
        !value || value === 'null' ? '—' : formatZonedDateTime(locale, value);
      if (fieldSource) {
        const schedule = cronSchedule(fieldSource.cron, fieldSource.recurring !== 'false');
        const promptVal = deleted ? (fieldSource.prompt ?? '') : promptArg;
        const recurringVal = fieldSource.recurring === undefined
          ? ''
          : t(fieldSource.recurring === 'false' ? 'tools.cron.recurring.no' : 'tools.cron.recurring.yes');
        const nextFire = deleted ? '' : cronNextFire(fieldSource.nextFireAt);
        for (const [key, val] of [
          ['id', fieldSource.id ?? ''],
          ['cron', fieldSource.cron ?? ''],
          ['schedule', schedule],
          ['prompt', promptVal],
          ['recurring', recurringVal],
          ['nextFireAt', nextFire],
        ] as const) {
          if (!val) continue;
          builder.pushBlock(t(`tools.cron.field.${key}`));
          builder.pushBlock(val, 'preserve');
        }
      } else if (list) {
        if (list.jobs.length === 0) builder.pushBlock(t('tools.cron.none'));
        for (const job of list.jobs) {
          let preview = job.prompt ?? '';
          if (preview) {
            try {
              const p: unknown = JSON.parse(preview);
              if (typeof p === 'string') preview = p;
            } catch {}
          }
          const jobLabel = preview || job.id;
          if (jobLabel) builder.pushBlock(jobLabel, 'preserve');
          const recurring = job.recurring !== 'false';
          const metaParts = [
            cronSchedule(job.cron, recurring) || job.cron || '',
            t(recurring ? 'tools.cron.recurring.yes' : 'tools.cron.recurring.no'),
            cronNextFire(job.nextFireAt),
            job.stale === 'true' ? t('conversation.cron.finalDelivery') : '',
          ].filter(Boolean);
          const metaLine = [job.id ?? '', ...metaParts].filter(Boolean).join(' · ');
          if (metaLine) builder.pushBlock(metaLine);
        }
      }
      if (showArgs) builder.pushBlock(summaryFull, 'preserve');
      if (!parsed && hasOutput) pushToolOutput(builder, tool.output);
    }
    return;
  }

  const pluginPresentation = resolvePluginToolPresentation(tool.name, tool.arg, tool.id);
  const label = pluginPresentation?.label ?? toolLabel(t, tool.name, tool.arg);
  const summary = pluginPresentation?.summary ?? toolSummary(t, tool.name, tool.arg);
  const summaryFull = toolSummary(t, tool.name, tool.arg, true);
  const argFields = computerUseArgFields(t, tool.name, tool.arg);
  const hasMedia = tool.status === 'ok' && tool.media !== undefined;
  const outputLines = hasMedia
    ? (tool.resultText?.trimEnd() ? tool.resultText.trimEnd().split('\n') : undefined)
    : tool.output;
  const hasOutput = !!(tool.output && tool.output.length > 0);
  const canExpand =
    hasOutput ||
    hasMedia ||
    argFields.length > 0 ||
    (Boolean(summaryFull) && summaryFull !== summary);

  builder.pushBlock(label);
  if (summary) builder.pushBlock(summary);

  if (canExpand && isToolCardOpen(state, tool.id, tool.defaultExpanded === true && canExpand)) {
    for (const field of argFields) {
      builder.pushBlock(field.label);
      builder.pushBlock(field.value, 'preserve');
    }
    if (summaryFull && summaryFull !== summary) {
      builder.pushBlock(summaryFull, 'preserve');
    }
    if (outputLines && outputLines.length > 0) {
      pushToolOutput(builder, outputLines);
    }
  }
}

function pushBrowserRetryRun(
  builder: SegmentBuilder,
  item: BrowserRetryItem,
  ctx: TurnSearchContext,
  state: Map<string, unknown> | undefined,
): void {
  const { t } = ctx;
  const bctx = ctx.browserContexts.get(item.tool) ?? {};
  const presentation = browserToolPresentation(item.tool, bctx, t);
  builder.pushBlock(presentation.label);
  if (presentation.detail) builder.pushBlock(presentation.detail);
  builder.pushBlock(t('tools.browser.retry.chip', { count: item.retries }));
  if (!isToolCardOpen(state, item.tool.id, false, 'retries-open')) return;
  const calls = item.attempts.filter((attempt) => attempt.kind === 'tool').length;
  builder.pushBlock(t('tools.browser.retry.attempts', { count: calls }));
  for (const attempt of item.attempts) {
    const attemptKey = attempt.kind === 'tool'
      ? `tool-${attempt.tool.id || attempt.sourceIndex}`
      : `thinking-${attempt.sourceIndex}`;
    const rawAttemptState = state?.get(`retry:${attemptKey}`);
    const attemptState = rawAttemptState instanceof Map ? (rawAttemptState as Map<string, unknown>) : undefined;
    if (attempt.kind === 'thinking') {
      pushThinking(builder, attempt, ctx, attemptState);
    } else {
      pushToolCall(builder, attempt.tool, ctx, attemptState);
    }
  }
}

function activityRunItemKey(item: ActivityRunItem): string {
  if (item.kind === 'browser-retry') return `retry-${toolStackKey(item)}`;
  return item.kind === 'tool' ? toolStackKey(item) : `thinking-${item.sourceIndex}`;
}

function pushActivityRun(
  builder: SegmentBuilder,
  items: ActivityItem[],
  ctx: TurnSearchContext,
  state: Map<string, unknown> | undefined,
): void {
  const { t, locale } = ctx;
  const contextOf = (tool: ToolCall) => ctx.browserContexts.get(tool);
  const folded = foldBrowserRetries(items, contextOf);
  const firstKey = items[0] ? activityRunItemKey(items[0]) : '';
  const openKey = `activity:${firstKey}`;
  const isOpen = ctx.inspector || !ctx.activityRunFolding || state?.get(openKey) === true;

  if (ctx.inspector || ctx.activityRunFolding) {
    const pureThinking = items.length > 0 && items.every((item) => item.kind === 'thinking');
    const runStatus = items.some((item) => item.kind === 'tool' && item.tool.status === 'running')
      ? 'running'
      : items.some((item) => item.kind === 'tool' && browserToolFailed(item.tool) && !folded.recovered.has(item.tool))
        ? 'error'
        : 'done';
    builder.pushBlock(runStatus);
    builder.breakBlock();
    if (pureThinking) {
      builder.pushBlock(t(runStatus === 'running' ? 'thinking.streaming' : 'thinking.panelTitle'));
    } else {
      const currentItem = items.findLast((item) => item.kind === 'tool' && item.tool.status === 'running') ?? null;
      const clauses = runStatus === 'running'
        ? (() => { const live = summarizeLive(t, items, currentItem, { contextOf, recovered: folded.recovered }); return live.current ? [live.current, ...live.done] : live.done; })()
        : summarizeActivity(t, items, {
          locale,
          browser: { contextOf, recovered: folded.recovered },
        }).clauses;
      clauses.forEach((clause, ci) => {
        if (ci > 0) builder.push(' · ');
        for (const frag of clause.fragments) builder.push(frag.text);
      });
    }
    builder.breakBlock();
  }

  if (isOpen) {
    const itemStates = childStateMap(state, openKey);
    for (const item of folded.items) {
      const itemState = itemStates?.get(activityRunItemKey(item));
      if (item.kind === 'thinking') {
        pushThinking(builder, item, ctx, itemState);
      } else if (item.kind === 'browser-retry') {
        pushBrowserRetryRun(builder, item, ctx, itemState);
      } else {
        pushToolCall(builder, item.tool, ctx, itemState);
        if (ctx.showDebugContext && item.tool.note) {
          pushContextCue(builder, toolNoteCue(item.tool)!, ctx, itemState);
        }
      }
    }
  }
}

function pushAssistantBlock(
  builder: SegmentBuilder,
  block: AssistantRenderBlock,
  index: number,
  ctx: TurnSearchContext,
  blockStates: Map<string, Map<string, unknown>> | undefined,
): void {
  const blockKey = renderBlockKey(block, index);
  const state = blockStates?.get(blockKey);
  switch (block.kind) {
    case 'thinking':
      pushThinking(builder, block, ctx, state);
      break;
    case 'text':
      if (block.text) pushMarkdownSegments(builder, block.text, ctx.t, retainedMarkdownState(state, blockKey, block.text));
      break;
    case 'activity-run':
      pushActivityRun(builder, block.items, ctx, state);
      break;
    case 'tool':
      pushToolCall(builder, block.tool, ctx, state);
      if (ctx.showDebugContext && block.tool.note) {
        pushContextCue(builder, toolNoteCue(block.tool)!, ctx, state);
      }
      break;
    case 'notification':
      pushNotification(builder, block.items, ctx, state);
      break;
    case 'context':
      pushContextCue(builder, block.cue, ctx, state);
      break;
  }
}

function pushBrowserSources(
  builder: SegmentBuilder,
  runTurns: readonly ChatTurn[],
  ctx: TurnSearchContext,
  rowState: Map<string, unknown> | undefined,
): void {
  const { t } = ctx;
  const tools = runTurns.flatMap((turn) =>
    turnBlocks(turn).flatMap((block) => (block.kind === 'tool' && isBrowserTool(block.tool) ? [block.tool] : [])),
  );
  if (tools.length === 0) return;
  const pages = digestBrowserActivity(tools, {
    context: (tool) => ctx.browserContexts.get(tool as ToolCall),
  }).pages;
  const dialogs = browserHandledDialogs(tools);
  if (pages.length === 0 && dialogs.length === 0) return;

  const read = pages.filter((p) => p.read);
  const passed = pages.filter((p) => !p.read);
  let pageSummary: string | undefined;
  if (pages.length > 0) {
    if (read.length === 0) pageSummary = t('tools.browser.sources.visited', { count: passed.length });
    else if (passed.length === 0) pageSummary = t('tools.browser.sources.read', { count: read.length });
    else pageSummary = t('tools.browser.sources.readAndPassed', { read: read.length, passed: passed.length });
  }
  const summary = [
    pageSummary,
    dialogs.length > 0 ? t('tools.browser.sources.dialogs', { count: dialogs.length }) : undefined,
  ].filter(Boolean).join(' · ');
  if (summary) builder.pushBlock(summary);

  if (rowState?.get('browser-sources:open') === true) {
    for (const group of [
      { title: t('tools.browser.sources.readGroup'), pages: read },
      { title: t('tools.browser.sources.passedGroup'), pages: passed },
    ]) {
      if (group.pages.length === 0) continue;
      builder.pushBlock(group.title);
      for (const page of group.pages) {
        builder.pushBlock(page.label);
        builder.pushBlock(page.titled ? readableBrowserUrl(page.url) : browserPageHost(page.url));
        const pageTag = page.read
          ? t('tools.browser.sources.readTag')
          : page.visits > 1
            ? t('tools.browser.sources.visits', { count: page.visits })
            : t('tools.browser.sources.passedTag');
        builder.pushBlock(pageTag);
      }
    }
    if (dialogs.length > 0) {
      builder.pushBlock(t('tools.browser.sources.dialogsGroup'));
      for (const dialog of dialogs) {
        builder.pushBlock(t(`browser.dialogRecords.kinds.${dialog.kind}`));
        const outcome = t('browser.dialogRecords.answeredBy', {
          outcome: t(`browser.dialogRecords.outcomes.${dialog.outcome}`),
          answerer: t(`browser.dialogRecords.answerers.${dialog.answerer}`),
        });
        const meta = [dialog.origin, outcome].filter(Boolean).join(' · ');
        if (meta) builder.pushBlock(meta);
        if (dialog.message) builder.pushBlock(dialog.message);
        if (dialog.text !== undefined) {
          builder.pushBlock(t('tools.browser.sources.dialogAnswer', { text: JSON.stringify(dialog.text) }));
        }
        for (const file of dialog.files) builder.pushBlock(file);
      }
    }
  }
}

function pushTurnFilesSummary(
  builder: SegmentBuilder,
  info: { changes: TurnFileChange[]; expected?: number },
  ctx: TurnSearchContext,
  rowState: Map<string, unknown> | undefined,
): void {
  const { t, cwd } = ctx;
  const loading = info.expected !== undefined && info.changes.length === 0;
  if (loading) return;
  const n = info.changes.length;
  builder.pushBlock(t(n === 1 ? 'conversation.turnFiles.titleOne' : 'conversation.turnFiles.titleOther', { number: n }));
  const anyUncountable = info.changes.some((c) => c.binary === true || c.oversize === true);
  if (!anyUncountable) {
    let added = 0;
    let removed = 0;
    for (const c of info.changes) {
      added += c.added;
      removed += c.removed;
    }
    if (added > 0) builder.pushBlock(`+${added}`);
    if (removed > 0) builder.pushBlock(`−${removed}`);
  }
  if (ctx.turnFilesInteractive && n > 0) {
    builder.pushBlock(t('diff.reviewChanges'));
  }
  const expanded = rowState?.get('files:expanded') === true;
  const visible = expanded ? info.changes : info.changes.slice(0, 3);
  for (const change of visible) {
    const relative = cwd ? pathRelativeTo(change.path, cwd) : null;
    const disp = relative !== null ? (relative || basename(change.path)) : change.path.replace(/\\/g, '/');
    const idx = Math.max(disp.lastIndexOf('/'), disp.lastIndexOf('\\'));
    const dir = idx > 0 ? disp.slice(0, idx) : '';
    const base = idx >= 0 ? disp.slice(idx + 1) : disp;
    builder.pushBlock(base);
    if (dir) builder.pushBlock(dir);
    if (change.added > 0) builder.pushBlock(`+${change.added}`);
    if (change.removed > 0) builder.pushBlock(`−${change.removed}`);
  }
  if (n > 3) {
    const hidden = n - 3;
    builder.pushBlock(
      expanded
        ? t('conversation.turnFiles.showLess')
        : hidden === 1
          ? t('conversation.turnFiles.moreOne')
          : t('conversation.turnFiles.more', { number: hidden }),
    );
  }
}

function pushContextPrelude(
  builder: SegmentBuilder,
  snapshot: ModelContextSnapshot,
  t: Translator,
  rowState: Map<string, unknown> | undefined,
): void {
  const charsLabel = (count: number) => t('inspector.debug.chars', { n: formatTokens(count) });
  const systemPrompt = snapshot.system_prompt ?? '';
  if (systemPrompt) {
    const sections = splitPromptSections(systemPrompt);
    const sectionsLabel = t('inspector.debug.sectionsCount', { n: sections.length });
    const systemSize = charsLabel(systemPrompt.length);
    const preview = promptSystemPreview(sections);
    builder.pushBlock(t('inspector.debug.systemPrompt'));
    builder.pushBlock(sectionsLabel);
    if (preview) builder.pushBlock(preview);
    builder.pushBlock(systemSize);
    if (rowState?.get('context-prelude:system') === true) {
      builder.pushBlock(t('inspector.debug.systemPrompt'));
      builder.pushBlock(`${sectionsLabel} · ${systemSize}`);
      for (const section of sections) {
        builder.pushBlock(section.title === undefined ? t('inspector.debug.unnamedSection') : `# ${section.title}`);
        builder.pushBlock(charsLabel(section.text.length));
        if (section.index === 0 && section.text) builder.pushBlock(section.text, 'preserve');
      }
    }
  }
  const tools = snapshot.tools ?? [];
  if (tools.length > 0) {
    const toolsText = JSON.stringify(tools, null, 2);
    const toolsSize = charsLabel(toolsText.length);
    const preview = promptToolsPreview(tools);
    builder.pushBlock(t('inspector.debug.toolDefinitions'));
    builder.pushBlock(String(tools.length));
    if (preview) builder.pushBlock(preview);
    builder.pushBlock(toolsSize);
    if (rowState?.get('context-prelude:tools') === true) {
      builder.pushBlock(t('inspector.debug.toolDefinitions'));
      builder.pushBlock(`${tools.length} · ${toolsSize}`);
      for (const tool of tools) {
        builder.pushBlock(tool.name);
        if (tool.description) builder.pushBlock(tool.description);
        builder.pushBlock(charsLabel(JSON.stringify(tool, null, 2).length));
      }
    }
  }
}

export function extractTurnSearchSegments(
  turn: ChatTurn,
  turnIndex: number,
  ctx: TurnSearchContext,
): SegmentText[] {
  const builder = new SegmentBuilder();
  const { t, locale } = ctx;
  const rowState = ctx.rowState(turn.id);

  if (turnIndex === 0 && ctx.contextPrelude) {
    pushContextPrelude(builder, ctx.contextPrelude, t, rowState);
  }

  if (turn.contextBefore?.length) {
    for (const cue of turn.contextBefore) pushContextCue(builder, cue, ctx, rowState);
  }

  if (turn.role === 'user') {
    for (const att of ctx.fileAttachments(turn)) {
      if (att.name) builder.pushBlock(truncateMentionName(att.name));
    }
    if (turn.pluginCommand) {
      builder.pushBlock('▶');
      builder.pushBlock(`/${turn.pluginCommand.pluginId}:${turn.pluginCommand.commandName}`);
    }
    const content = ctx.userTextContent(turn);
    if (content !== null || (turn.inlineAttachments?.length ?? 0) > 0) {
      pushComposerText(builder, content ?? '', ctx.turnSnapshot(turn), ctx.editRefillAttachments(turn), ctx);
      if (ctx.clampableUserTurns.has(turn.id)) {
        builder.pushBlock(
          t(ctx.expandedUserTurns.has(turn.id) ? 'conversation.userMessage.collapse' : 'conversation.userMessage.expand'),
        );
      }
    }
    const receipt = ctx.steerReceiptText(turn);
    if (receipt) builder.pushBlock(receipt);
    if (turn.createdAt) {
      builder.pushBlock(formatMessageTime(turn.createdAt, t('conversation.yesterday')));
    }
  } else if (turn.role === 'compaction') {
    if (turn.compaction?.error) {
      builder.pushBlock(
        turn.compaction.trigger === 'auto'
          ? t('conversation.compactionFailedAuto')
          : t('conversation.compactionFailed'),
      );
      builder.pushBlock(formatProviderErrorMessage(turn.compaction.error.message));
    } else {
      builder.pushBlock(
        turn.compaction?.trigger === 'auto'
          ? t('conversation.compactedAuto')
          : t('conversation.compactedPlain'),
      );
      const c = turn.compaction;
      if (typeof c?.tokensBefore === 'number' && typeof c?.tokensAfter === 'number') {
        builder.pushBlock(
          t('conversation.compactedTokens', {
            before: formatTokens(c.tokensBefore),
            after: formatTokens(c.tokensAfter),
          }),
        );
        const saved = c.tokensBefore - c.tokensAfter;
        if (saved > 0) builder.pushBlock(`-${formatTokens(saved)}`);
      }
    }
  } else if (turn.role === 'cron') {
    builder.pushBlock(formatCronHeadLabel(t, turn.cron));
    if (turn.text) builder.pushBlock(turn.text, 'preserve');
    if (turn.createdAt) builder.pushBlock(formatMessageTime(turn.createdAt, t('conversation.yesterday')));
  } else if (turn.role === 'goal') {
    builder.pushBlock(t('conversation.goal.continuation'));
    builder.pushBlock(t('conversation.goal.bubble'));
    if (rowState?.get('goal:prompt:open') === true && turn.text) {
      builder.pushBlock(turn.text, 'preserve');
    }
    if (turn.createdAt) builder.pushBlock(formatMessageTime(turn.createdAt, t('conversation.yesterday')));
  } else {
    const fold = splitAssistantFold(turn, { notifyUserEnabled: ctx.notifyUserEnabled });
    const isStreaming = turn.id === ctx.streamingTurnId;
    if (!ctx.inspector && ctx.turnFolding && fold.folded.length > 0) {
      if (!isStreaming) {
        const seedMs = turnActivitySeedMs(turnBlocks(turn));
        const createdMs = isoMs(turn.createdAt);
        const startMs = seedMs === undefined ? createdMs : createdMs === undefined ? seedMs : Math.min(seedMs, createdMs);
        const spanMs = turnWorkMs({
          startMs,
          endedMs: isoMs(turn.endedAt),
          durationMs: turn.durationMs,
          state: { phase: 'settled' },
        });
        const duration = spanMs === undefined ? '' : formatDuration(spanMs, locale);
        builder.pushBlock(
          duration ? t('conversation.fold.worked', { duration }) : t('conversation.fold.workedUnknown'),
        );
      }
      const turnFoldOpen = isStreaming || rowState?.get('turn-fold') === true;
      if (turnFoldOpen) {
        const foldItems = fold.folded.filter((block) => block.kind !== 'text' || block.text);
        const foldStates = childStateMap(rowState, 'turn-fold');
        foldItems.forEach((blk, bi) => pushAssistantBlock(builder, blk, bi, ctx, foldStates));
      }
    }
    const visible = (ctx.inspector || !ctx.turnFolding ? flattenAssistantFold(fold) : fold.visible)
      .filter((block) => block.kind !== 'text' || block.text);
    const visibleStates = childStateMap(rowState, 'visible-blocks');
    visible.forEach((blk, bi) => pushAssistantBlock(builder, blk, bi, ctx, visibleStates));

    const isRunEnd = ctx.isAssistantRunEnd(turnIndex);
    if (!ctx.inspector && !isStreaming && isRunEnd && turn.daemonTurnContinuation !== 'turn') {
      pushBrowserSources(builder, ctx.assistantRun(turnIndex), ctx, rowState);
    }
    if (!ctx.inspector) {
      const files = ctx.turnFileChanges(turn.id);
      if (files) pushTurnFilesSummary(builder, files, ctx, rowState);
    }
    if (
      !ctx.inspector &&
      !isStreaming &&
      isRunEnd &&
      turn.daemonTurnContinuation !== 'turn' &&
      (!ctx.isNextTurnSteered(turnIndex) || ctx.forkEntryAvailable(turn)) &&
      (ctx.assistantRunHasOutput(turnIndex) || ctx.forkEntryAvailable(turn))
    ) {
      const timeLabel = ctx.turnTimeLabel(turn);
      if (timeLabel) {
        builder.pushBlock(timeLabel);
      }
    }
    if (turn.id === ctx.interruptedTurnId) {
      builder.pushBlock(t('conversation.turnInterrupted'));
    }
  }

  if (turn.contextAfter?.length) {
    for (const cue of turn.contextAfter) pushContextCue(builder, cue, ctx, rowState);
  }

  return builder.segments;
}

function serializePrimitiveList(values: Iterable<unknown>): string {
  const entries: string[] = [];
  for (const entry of values) {
    if (typeof entry === 'string' || typeof entry === 'number') entries.push(String(entry));
  }
  entries.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return entries.join(',');
}

function appendRowStateSignature(map: Map<string, unknown> | undefined, prefix: string, parts: string[]): void {
  if (!map || map.size === 0) return;
  for (const [k, v] of map) {
    if (k.startsWith('blocks:') && v instanceof Map) {
      for (const [childKey, childVal] of v as Map<string, unknown>) {
        if (childVal instanceof Map) {
          appendRowStateSignature(childVal, `${prefix}${k}/${childKey}:`, parts);
        }
      }
      continue;
    }
    if (k.startsWith('retry:') && v instanceof Map) {
      appendRowStateSignature(v as Map<string, unknown>, `${prefix}${k}:`, parts);
      continue;
    }
    if (k.startsWith('markdown:') && v !== null && typeof v === 'object') {
      const saved = v as { text?: unknown; details?: unknown; previews?: unknown };
      const textLen = typeof saved.text === 'string' ? saved.text.length : '';
      if (Array.isArray(saved.details) && saved.details.length > 0) {
        const flags = saved.details.map((entry) => (entry === true ? '1' : '0')).join('');
        parts.push(`${prefix}${k}:details=${flags}:${textLen}`);
      }
      if (Array.isArray(saved.previews) && saved.previews.length > 0) {
        const ids = serializePrimitiveList(saved.previews);
        if (ids) parts.push(`${prefix}${k}:previews=${ids}:${textLen}`);
      }
      continue;
    }
    if (typeof v === 'boolean') {
      parts.push(`${prefix}${k}=${v ? '1' : '0'}`);
    } else if ((Array.isArray(v) && v.length > 0) || (v instanceof Set && v.size > 0)) {
      const serialized = serializePrimitiveList(v);
      if (serialized) parts.push(`${prefix}${k}=${serialized}`);
    } else if (k.endsWith(':duration') && typeof v === 'number') {
      parts.push(`${prefix}${k}=${v}`);
    }
  }
}

function rowStateSignature(rowState: Map<string, unknown> | undefined): string {
  if (!rowState || rowState.size === 0) return '';
  const parts: string[] = [];
  appendRowStateSignature(rowState, '', parts);
  parts.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return parts.join('|');
}

function turnFileChangesSignature(info: { changes: TurnFileChange[]; expected?: number } | undefined): string {
  if (info === undefined) return '';
  const rows = info.changes.map(
    (c) => `${c.path}:${c.added}:${c.removed}:${c.binary === true ? 1 : 0}:${c.oversize === true ? 1 : 0}`,
  );
  return `${info.expected ?? ''}|${rows.join(';')}`;
}

const snapshotIds = new WeakMap<ModelContextSnapshot, number>();
let nextSnapshotId = 1;

function contextPreludeSignature(turnIndex: number, snapshot: ModelContextSnapshot | null | undefined): string {
  if (turnIndex !== 0 || !snapshot) return '';
  let id = snapshotIds.get(snapshot);
  if (id === undefined) {
    id = nextSnapshotId++;
    snapshotIds.set(snapshot, id);
  }
  return String(id);
}

function assistantRunDynamicSignature(
  turn: ChatTurn,
  turnIndex: number,
  ctx: TurnSearchContext,
  isRunEnd: boolean,
): string {
  if (turn.role !== 'assistant') return '';
  const includesRunSources = isRunEnd && !ctx.inspector && turn.daemonTurnContinuation !== 'turn';
  const rawRunTurns = includesRunSources ? ctx.assistantRun(turnIndex) : [turn];
  const runTurns = rawRunTurns.includes(turn) ? rawRunTurns : [...rawRunTurns, turn];
  const parts: string[] = [];
  if (includesRunSources && rawRunTurns.length > 1) {
    parts.push(`run:${rawRunTurns.map((entry) => entry.id).join(',')}`);
  }
  for (const entry of runTurns) {
    for (const block of turnBlocks(entry)) {
      if (block.kind !== 'tool') continue;
      if (isBrowserTool(block.tool)) {
        const bctx = ctx.browserContexts.get(block.tool);
        if (bctx) parts.push(`b:${block.tool.id}:${bctx.element ?? ''}:${bctx.url ?? ''}:${bctx.title ?? ''}:${bctx.page ?? ''}:${bctx.address ?? ''}`);
      } else if (entry === turn && normalizeToolName(block.tool.name) === 'agentswarm') {
        const members = ctx.resolveSwarmMembers?.(block.tool.id);
        if (members && members.length > 0) {
          parts.push(
            `sw:${block.tool.id}:${members.map((m) => `${m.id}:${m.phase}:${m.name}:${m.agentId ?? ''}:${m.subagentType ?? ''}:${m.model ?? ''}:${m.thinkingEffort ?? ''}:${m.text ?? ''}:${m.outputLines?.length ?? 0}`).join(',')}`,
          );
        }
      } else if (entry === turn && normalizeToolName(block.tool.name) === 'task') {
        const target = block.tool.agentId ?? ctx.resolveAgentTaskId?.(block.tool.id);
        const bm = ctx.resolveAgentModel?.(block.tool.id, target);
        const st = ctx.resolveAgentTaskState?.(block.tool.id, target);
        if (target || bm || st) {
          parts.push(`ag:${block.tool.id}:${target ?? ''}:${bm?.display ?? ''}:${bm?.effort ?? ''}:${st ?? ''}`);
        }
      } else if (entry === turn && normalizeToolName(block.tool.name) === 'crondelete') {
        const cctx = ctx.cronContexts?.get(block.tool.id);
        if (cctx) parts.push(`cron:${block.tool.id}:${cctx.id ?? ''}:${cctx.cron ?? ''}:${cctx.prompt ?? ''}:${cctx.recurring ?? ''}`);
      }
    }
  }
  return parts.join('|');
}

export function turnSearchCacheKey(
  turn: ChatTurn,
  turnIndex: number,
  ctx: TurnSearchContext,
): string | null {
  if (turn.id === ctx.streamingTurnId) return null;
  const rowState = ctx.rowState(turn.id);
  const clampFlag = ctx.clampableUserTurns.has(turn.id)
    ? (ctx.expandedUserTurns.has(turn.id) ? 'E' : 'C')
    : '';
  const isAssistant = turn.role === 'assistant';
  const isRunEnd = isAssistant && ctx.isAssistantRunEnd(turnIndex);
  const forkAvail = isRunEnd && ctx.forkEntryAvailable(turn);
  const nextSteered = isRunEnd && ctx.isNextTurnSteered(turnIndex);
  const timeLabel = isRunEnd ? ctx.turnTimeLabel(turn) : '';
  const runHasOutput =
    isRunEnd &&
    !ctx.inspector &&
    turn.daemonTurnContinuation !== 'turn' &&
    timeLabel !== '' &&
    !nextSteered &&
    !forkAvail &&
    ctx.assistantRunHasOutput(turnIndex);
  return [
    ctx.locale,
    ctx.cwd ?? '',
    ctx.inspector ? '1' : '0',
    ctx.turnFolding ? '1' : '0',
    ctx.activityRunFolding ? '1' : '0',
    ctx.notifyUserEnabled ? '1' : '0',
    ctx.showDebugContext ? '1' : '0',
    contextPreludeSignature(turnIndex, ctx.contextPrelude),
    ctx.isMobile ? '1' : '0',
    ctx.turnFilesInteractive ? '1' : '0',
    isRunEnd ? '1' : '0',
    nextSteered ? '1' : '0',
    runHasOutput ? '1' : '0',
    forkAvail ? '1' : '0',
    timeLabel,
    turn.id === ctx.interruptedTurnId ? '1' : '0',
    clampFlag,
    turn.role === 'user' ? ctx.steerReceiptText(turn) : '',
    ctx.latestNotifyToolCallId ?? '',
    isAssistant && !ctx.inspector ? turnFileChangesSignature(ctx.turnFileChanges(turn.id)) : '',
    assistantRunDynamicSignature(turn, turnIndex, ctx, isRunEnd),
    rowStateSignature(rowState),
  ].join('\0');
}

export function createTurnSearchIndexCache() {
  const cache = new WeakMap<ChatTurn, { key: string; compiled: CompiledSearchSegments }>();

  return function getCompiledTurnSearch(
    turn: ChatTurn,
    turnIndex: number,
    ctx: TurnSearchContext,
  ): CompiledSearchSegments {
    const key = turnSearchCacheKey(turn, turnIndex, ctx);
    if (key === null) {
      return compileSearchSegments(extractTurnSearchSegments(turn, turnIndex, ctx));
    }

    const hit = cache.get(turn);
    if (hit !== undefined && hit.key === key) return hit.compiled;

    const compiled = compileSearchSegments(extractTurnSearchSegments(turn, turnIndex, ctx));
    cache.set(turn, { key, compiled });
    return compiled;
  };
}
