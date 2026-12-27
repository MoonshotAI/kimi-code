import { getMarkdown, languageMap, type MarkdownIt } from 'markstream-vue';
import type { ChatTurn, ContextCue, TaskNotification, ToolCall, TurnAttachment, TurnFileChange } from '../../core/client/types';
import {
  cleanNotificationRest,
  compactNotificationOutputPath,
  formatNotificationDuration,
  formatProviderErrorMessage,
  isStockNotificationTitle,
  notificationStatus,
  splitNotificationWallTime,
  stockNotificationDisplay,
} from '../../core/client';
import type { Translator } from '../../core/contracts';
import {
  basename,
  collapseWhitespaceWithMap,
  compileSearchSegments,
  cronScheduleText,
  formatDuration,
  formatMessageTime,
  formatTokens,
  normalizeToolName,
  parseNotifyUserArgs,
  pathRelativeTo,
  type CompiledSearchSegments,
  type SegmentText,
  type WhitespaceMode,
} from '../../core/lib';
import {
  classifyMentionHref,
  pastedTextLineCount,
  pastedTextPillLabel,
  quotePillLabel,
  splitInlineSegments,
  splitQuoteBlocks,
  unescapeRenderedLinkText,
  type AttachmentAttrs,
  type ComposerDocumentSnapshot,
} from '../../editor/model';
import { attachmentTargetFor } from '../../editor/features/attachment';
import { truncateMentionName } from '../../editor/features/mention';
import { snapshotRenderBlocks, type ComposerRenderBlock } from '../../editor/transcript/snapshotBlocks';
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
import { summarizeActivity } from '../lib/activitySummary';
import { toolLabel, toolSummary } from '../lib/toolMeta';
import { foldBrowserRetries, type ActivityRunItem } from './tool-calls/browserRetries';
import { browserHandledDialogs, digestBrowserActivity } from './tool-calls/browserActivity';
import { browserPageHost, readableBrowserUrl } from './tool-calls/browserPages';
import { isBrowserTool, type BrowserToolContext } from './tool-calls/browserToolPresentation';
import { answerFor, parseAskBackground, parseAskInput, parseAskOutput, resolveAnswer } from './tool-calls/askUserToolParse';
import { argFallbackText, argFilePath, num, parseArgRecord } from './tool-calls/toolArgs';

export interface TurnSearchContext {
  readonly t: Translator;
  readonly locale: string;
  readonly cwd?: string;
  readonly inspector: boolean;
  readonly turnFolding: boolean;
  readonly activityRunFolding: boolean;
  readonly notifyUserEnabled: boolean;
  readonly showDebugContext: boolean;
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

function stripHtmlTags(html: string): string {
  return html.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, '');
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

function pushInlineTokens(builder: SegmentBuilder, children: readonly MarkdownTokenLike[]): void {
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i]!;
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
      case 'html_inline': {
        if (/^<\s*(?:br|hr|wbr)\b/i.test(child.content)) {
          builder.breakBlock();
        } else {
          const plain = stripHtmlTags(child.content);
          if (plain) builder.push(plain, 'collapse');
        }
        break;
      }
      default:
        break;
    }
  }
}

function pushMarkdownSegment(
  builder: SegmentBuilder,
  text: string,
  renderAsPre: boolean,
  t: Translator,
): void {
  const md = searchMarkdown();
  if (md === null) {
    for (const para of text.split('\n\n')) builder.pushBlock(para, 'collapse');
    return;
  }
  const tokens = md.parse(text, {}) as unknown as MarkdownTokenLike[];
  for (const token of tokens) {
    switch (token.type) {
      case 'inline':
        if (token.children && token.children.length > 0) {
          pushInlineTokens(builder, token.children);
        } else if (token.content) {
          builder.push(token.content, 'collapse');
        }
        break;
      case 'fence': {
        builder.breakBlock();
        const info = token.info ?? '';
        if (!renderAsPre) {
          const title = displayLanguageTitle(info);
          if (title) builder.pushBlock(title);
          if (isMarkdownFence(info)) {
            builder.pushBlock(t('filePreview.markdownCode'));
            builder.pushBlock(t('filePreview.preview'));
          }
        }
        const content = token.content.endsWith('\n') ? token.content.slice(0, -1) : token.content;
        if (renderAsPre) {
          builder.pushBlock(content, 'preserve');
        } else {
          for (const line of content.split('\n')) {
            builder.pushBlock(line, 'preserve');
          }
        }
        break;
      }
      case 'code_block': {
        const content = token.content.endsWith('\n') ? token.content.slice(0, -1) : token.content;
        builder.pushBlock(content, 'preserve');
        break;
      }
      case 'math_block':
        builder.pushBlock(token.content, 'collapse');
        break;
      case 'html_block': {
        const plain = stripHtmlTags(token.content);
        if (plain.trim()) builder.pushBlock(plain, 'collapse');
        else builder.breakBlock();
        break;
      }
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

export function pushMarkdownSegments(builder: SegmentBuilder, text: string, t: Translator): void {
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
  for (const seg of splitDiffFences(body)) {
    if (seg.kind === 'diff') {
      pushDiffFence(builder, seg.code);
    } else {
      pushMarkdownSegment(builder, seg.text, plan.renderCodeBlocksAsPre, t);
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
  const blocks: ComposerRenderBlock[] = snapshot !== undefined
    ? snapshotRenderBlocks(snapshot)
    : splitQuoteBlocks(text).map((block) => {
        if (block.type === 'quote' && !block.source) {
          const segments = splitInlineSegments(block.text);
          const segment = segments[0];
          if (segments.length === 1 && segment?.type === 'attachment') {
            return {
              type: 'inline' as const,
              text: block.text,
              annotation: true,
              segments: [{ ...segment, attrs: { ...segment.attrs, comment: block.comment } }],
            };
          }
        }
        if (block.type !== 'inline') return block;
        return {
          type: 'inline' as const,
          text: block.text,
          segments: splitInlineSegments(block.text).map((segment) =>
            segment.type === 'quote' || segment.type === 'pasted-text'
              ? { type: 'text' as const, value: segment.attrs.text }
              : segment,
          ),
        };
      });

  const sepTouchesQuote = (index: number): boolean => {
    const prev = blocks[index - 1];
    const next = blocks[index + 1];
    return (
      prev?.type === 'quote' ||
      next?.type === 'quote' ||
      (prev?.type === 'inline' && prev.annotation === true) ||
      (next?.type === 'inline' && next.annotation === true)
    );
  };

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
      builder.push(block.text, sepTouchesQuote(index) ? 'collapse' : 'preserve');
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
      if (n.questionAnswer) {
        for (const [q, a] of Object.entries(n.questionAnswer.answers)) {
          builder.pushBlock(q);
          if (typeof a === 'string') builder.pushBlock(a);
        }
        if (n.questionAnswer.note) builder.pushBlock(n.questionAnswer.note);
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
    const customTitle = isStockNotificationTitle(n.title) ? '' : n.title.trim();
    const { content, wallTimeMs } = splitNotificationWallTime(n.body);
    const firstLine = (content.split(/\r?\n/)[0] ?? '').trim();
    const subject = stock !== undefined
      ? stock.description
      : customTitle !== '' && firstLine !== '' && customTitle !== firstLine
        ? `${customTitle} · ${firstLine}`
        : customTitle || firstLine;
    const status = stock?.userStopped === true
      ? t('conversation.notification.userStopped')
      : t(`conversation.notification.statusTitle.${notificationStatus(n)}`);
    const duration = formatNotificationDuration(stock?.wallTimeMs ?? wallTimeMs, locale);

    builder.pushBlock(senderLabel);
    builder.pushBlock(senderShort);
    if (subject) builder.pushBlock(subject);
    builder.pushBlock(status);
    if (duration) builder.pushBlock(duration);

    if (openKeys?.has(key)) {
      const fullDesc = stock !== undefined
        ? [stock.description, cleanNotificationRest(stock.rest)].filter(Boolean).join('\n')
        : customTitle !== '' && content.trim() !== '' && customTitle !== content.trim()
          ? `${customTitle}\n${content.trim()}`
          : customTitle || content.trim();
      if (fullDesc) builder.pushBlock(fullDesc, 'preserve');
      if (stock?.reason) builder.pushBlock(stock.reason, 'preserve');
      if (n.sourceId) builder.pushBlock(n.sourceId);
      if (n.outputFile?.path) {
        builder.pushBlock(compactNotificationOutputPath(n.outputFile.path));
        builder.pushBlock(n.outputFile.path);
      }
      if (n.outputPreview?.text) builder.pushBlock(n.outputPreview.text, 'preserve');
    }
  });
}

function pushToolCall(
  builder: SegmentBuilder,
  tool: ToolCall,
  ctx: TurnSearchContext,
  state: Map<string, unknown> | undefined,
): void {
  const { t, locale } = ctx;
  const kind = normalizeToolName(tool.name);

  if (kind === 'notifyuser' && tool.status !== 'error' && ctx.notifyUserEnabled) {
    const update = parseNotifyUserArgs(tool.arg);
    const title = update.title || t('tools.notifyUser.posting');
    builder.pushBlock(title);
    if (tool.startedAt && Number.isFinite(Date.parse(tool.startedAt))) {
      builder.pushBlock(formatMessageTime(tool.startedAt, t('conversation.yesterday')));
    }
    const openKey = `tool:${tool.id}:open`;
    const isOpen = state?.has(openKey)
      ? state.get(openKey) === true
      : ctx.latestNotifyToolCallId === tool.id;
    if (isOpen && update.message) {
      pushMarkdownSegments(builder, update.message, t);
    }
    return;
  }

  if (kind === 'exitplanmode') {
    builder.pushBlock(toolLabel(t, tool.name));
    const reviewState = tool.plan?.review?.state;
    if (reviewState) builder.pushBlock(t(`tools.plan.review.${reviewState}`));
    if (tool.timing) builder.pushBlock(tool.timing);
    const openKey = `tool:${tool.id}:open`;
    const isOpen = state?.has(openKey) ? state.get(openKey) === true : tool.defaultExpanded === true;
    if (isOpen) {
      const path = tool.plan?.path ?? tool.planPath;
      if (path) builder.pushBlock(path);
      if (tool.plan?.plan) pushMarkdownSegments(builder, tool.plan.plan, t);
      else if (tool.output?.length) builder.pushBlock(tool.output.join('\n'), 'preserve');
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

  if (kind === 'task') {
    let description: string | undefined;
    let subagentType: string | undefined;
    let runInBackground = false;
    try {
      const obj = JSON.parse(tool.arg) as Record<string, unknown>;
      description = typeof obj['description'] === 'string' ? obj['description'] : undefined;
      subagentType = typeof obj['subagent_type'] === 'string' ? obj['subagent_type'] : undefined;
      runInBackground = obj['run_in_background'] === true;
    } catch {
      description = undefined;
    }
    const headline = runInBackground ? t('tools.agent.backgroundAgent') : t('tools.agent.foregroundAgent');
    builder.pushBlock(headline);
    builder.pushBlock(`${tool.status === 'ok' ? 1 : 0} / 1`);
    const expandedKey = `tool:${tool.id}:expanded`;
    const isExpanded = state?.has(expandedKey) ? state.get(expandedKey) === true : true;
    if (isExpanded) {
      builder.pushBlock(description || subagentType || toolLabel(t, tool.name));
      if (description && subagentType) builder.pushBlock(subagentType);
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
      const openKey = `tool:${tool.id}:open`;
      const isOpen = state?.has(openKey) ? state.get(openKey) === true : !backgroundLaunch && questions.length > 0;
      if (isOpen) {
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
          builder.pushBlock(ans);
        });
      }
      return;
    }
  }

  if (kind === 'read') {
    const args = parseArgRecord(tool.arg);
    const path = argFilePath(args) ?? '';
    const fileName = path ? basename(path) : '';
    const argText = argFallbackText(tool.arg);
    const startLine = args ? (num(args.offset) ?? num(args.line_start) ?? num(args.start_line)) : undefined;
    const len = args ? (num(args.limit) ?? num(args.length)) : undefined;
    const endLine = args
      ? (num(args.line_end) ?? num(args.end_line) ?? (startLine !== undefined && len !== undefined ? startLine + len : undefined))
      : undefined;
    const range = startLine !== undefined && endLine !== undefined
      ? `:${startLine}-${endLine}`
      : startLine !== undefined
        ? `:${startLine}`
        : '';
    builder.pushBlock(t('tools.label.read'));
    if (fileName) builder.pushBlock(fileName);
    if (range) builder.pushBlock(range);
    if (!fileName && (path || argText)) builder.pushBlock(path || argText);
    const openKey = `tool:${tool.id}:open`;
    const isOpen = state?.has(openKey) ? state.get(openKey) === true : tool.defaultExpanded === true;
    if (isOpen && tool.output?.length) {
      builder.pushBlock(tool.output.join('\n'), 'preserve');
    }
    return;
  }

  builder.pushBlock(toolLabel(t, tool.name, tool.arg));
  const summary = toolSummary(t, tool.name, tool.arg);
  if (summary) builder.pushBlock(summary);
  if (tool.timing) builder.pushBlock(tool.timing);

  const openKey = `tool:${tool.id}:open`;
  const isOpen = state?.has(openKey) ? state.get(openKey) === true : tool.defaultExpanded === true;
  if (isOpen && tool.output?.length) {
    builder.pushBlock(tool.output.join('\n'), 'preserve');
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
    const durationMs = state?.get(`${openKey}:duration`) as number | undefined;
    const summary = summarizeActivity(t, items, {
      durationMs,
      locale,
      browser: { contextOf, recovered: folded.recovered },
    });
    const runStatus = items.some((item) => item.kind === 'tool' && item.tool.status === 'running')
      ? 'running'
      : 'done';
    builder.pushBlock(runStatus);
    builder.breakBlock();
    summary.clauses.forEach((clause, ci) => {
      if (ci > 0) builder.push(' · ');
      for (const frag of clause.fragments) builder.push(frag.text);
    });
    builder.breakBlock();
  }

  if (isOpen) {
    const itemStates = childStateMap(state, openKey);
    for (const item of folded.items) {
      const itemState = itemStates?.get(activityRunItemKey(item));
      if (item.kind === 'thinking') {
        pushThinking(builder, item, ctx, itemState);
      } else if (item.kind === 'browser-retry') {
        pushToolCall(builder, item.tool, ctx, itemState);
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
  const state = blockStates?.get(renderBlockKey(block, index));
  switch (block.kind) {
    case 'thinking':
      pushThinking(builder, block, ctx, state);
      break;
    case 'text':
      if (block.text) pushMarkdownSegments(builder, block.text, ctx.t);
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

export function extractTurnSearchSegments(
  turn: ChatTurn,
  turnIndex: number,
  ctx: TurnSearchContext,
): SegmentText[] {
  const builder = new SegmentBuilder();
  const { t, locale } = ctx;
  const rowState = ctx.rowState(turn.id);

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
    const c = turn.cron;
    const missed = c?.missedCount !== undefined;
    const parts = [missed ? t('conversation.cron.missed') : t('conversation.cron.fired')];
    if (c?.cron && c.recurring !== false) {
      const sched = cronScheduleText(t, c.cron);
      if (sched) parts.push(sched);
    }
    if (c) {
      if (c.recurring === false) parts.push(t('conversation.cron.oneShot'));
      if (typeof c.coalescedCount === 'number' && c.coalescedCount > 1) {
        parts.push(t('conversation.cron.coalesced', { n: c.coalescedCount }));
      }
      if (c.missedCount !== undefined) {
        parts.push(t('conversation.cron.missedCount', { n: c.missedCount }));
      }
      if (c.stale === true) parts.push(t('conversation.cron.finalDelivery'));
    }
    builder.pushBlock(parts.join(' · '));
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
    if (v === true) {
      parts.push(`${prefix}${k}=1`);
    } else if (v instanceof Set && v.size > 0) {
      const entries: string[] = [];
      for (const entry of v) {
        if (typeof entry === 'string' || typeof entry === 'number') entries.push(String(entry));
      }
      entries.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      parts.push(`${prefix}${k}=${entries.join(',')}`);
    } else if (k.endsWith(':duration') && typeof v === 'number') {
      parts.push(`${prefix}${k}=${v}`);
    }
  }
}

function rowStateSignature(rowState: Map<string, unknown> | undefined): string {
  if (!rowState || rowState.size === 0) return '';
  const parts: string[] = [];
  appendRowStateSignature(rowState, '', parts);
  return parts.join('|');
}

export function createTurnSearchIndexCache() {
  const cache = new WeakMap<ChatTurn, { key: string; compiled: CompiledSearchSegments }>();

  return function getCompiledTurnSearch(
    turn: ChatTurn,
    turnIndex: number,
    ctx: TurnSearchContext,
  ): CompiledSearchSegments {
    const rowState = ctx.rowState(turn.id);
    if (turn.id === ctx.streamingTurnId || ctx.turnFileChanges(turn.id) !== undefined) {
      return compileSearchSegments(extractTurnSearchSegments(turn, turnIndex, ctx));
    }

    const clampFlag = ctx.clampableUserTurns.has(turn.id)
      ? (ctx.expandedUserTurns.has(turn.id) ? 'E' : 'C')
      : '';
    const key = [
      ctx.locale,
      ctx.cwd ?? '',
      ctx.inspector ? '1' : '0',
      ctx.turnFolding ? '1' : '0',
      ctx.activityRunFolding ? '1' : '0',
      ctx.notifyUserEnabled ? '1' : '0',
      ctx.showDebugContext ? '1' : '0',
      ctx.isMobile ? '1' : '0',
      ctx.isAssistantRunEnd(turnIndex) ? '1' : '0',
      ctx.isNextTurnSteered(turnIndex) ? '1' : '0',
      turn.id === ctx.interruptedTurnId ? '1' : '0',
      clampFlag,
      ctx.steerReceiptText(turn),
      ctx.latestNotifyToolCallId ?? '',
      rowStateSignature(rowState),
    ].join('\0');

    const hit = cache.get(turn);
    if (hit !== undefined && hit.key === key) return hit.compiled;

    const compiled = compileSearchSegments(extractTurnSearchSegments(turn, turnIndex, ctx));
    cache.set(turn, { key, compiled });
    return compiled;
  };
}
