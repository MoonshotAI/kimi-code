import type {
  SessionContextItemDetail,
  SessionContextItemPart,
  SessionContextItemSummary,
  SessionContextSummary,
} from '../api/types';
import type { ChatTurn, ToolCall, TurnBlock } from '../client/types';
import { contextPartText } from './contextCopy';
import { MEDIA_PATH_IN_TEXT_RE } from './mediaMime';
import { normalizeToolName } from './normalizeToolName';

export type DebugEnvelopeKind = 'system-reminder' | 'skill' | 'hook' | 'notification' | 'system';

export type DebugTextSegment =
  | { readonly kind: 'plain'; readonly text: string }
  | {
      readonly kind: DebugEnvelopeKind;
      readonly tag: string;
      readonly attributes: string;
      readonly inner: string;
      readonly raw: string;
    };

export interface DebugContextItemMeta {
  readonly promptId?: string;
  readonly callId?: string;
  readonly originKind?: string;
  readonly originVariant?: string;
  readonly originTrigger?: string;
  readonly originName?: string;
  readonly originLabel?: string;
  readonly hiddenInChat: boolean;
  readonly hiddenThinking: boolean;
  readonly embeddedTags: readonly DebugEnvelopeKind[];
  readonly hasAttachmentNotice: boolean;
  readonly toolCallId?: string;
  readonly toolIsError: boolean;
  readonly toolDurationMs?: number;
  readonly toolNote?: string;
  readonly projectedToolOutput?: string;
}

export type DebugContextCueKind =
  | 'system-reminder'
  | 'dynamic-tool-schema'
  | 'skill'
  | 'hook'
  | 'trigger'
  | 'attachment-context'
  | 'tool-note'
  | 'compaction-prompt';

export interface DebugContextCue {
  readonly id: string;
  readonly itemId?: string;
  readonly kind: DebugContextCueKind;
  readonly label: string;
  readonly badge?: string;
  readonly preview: string;
  readonly tokens?: number;
  readonly content: string;
  readonly extraContent?: string;
  readonly loading?: boolean;
}

export interface DebugSystemSection {
  readonly index: number;
  readonly title?: string;
  readonly text: string;
  readonly tokens?: number;
}

export interface DebugToolDefinitionItem {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly tokens: number;
  readonly schemaText?: string;
  readonly loading?: boolean;
}

export interface DebugSessionPrelude {
  readonly model?: string;
  readonly tokensUsed?: number;
  readonly tokensMax?: number;
  readonly systemPrompt?: {
    readonly itemId: string;
    readonly tokens: number;
    readonly sectionCount: number;
    readonly preview: string;
    readonly rawText: string;
    readonly sections: readonly DebugSystemSection[];
    readonly loading?: boolean;
  };
  readonly tools?: {
    readonly tokens: number;
    readonly count: number;
    readonly preview: string;
    readonly items: readonly DebugToolDefinitionItem[];
  };
  readonly orphanCues: readonly DebugContextCue[];
}

export interface MergeDebugContextInput {
  readonly turns: readonly ChatTurn[];
  readonly summary: SessionContextSummary | null;
  readonly tools: readonly SessionContextItemSummary[];
  readonly items: readonly SessionContextItemSummary[];
  readonly details: ReadonlyMap<string, SessionContextItemDetail>;
  readonly loadingIds?: ReadonlySet<string>;
  readonly historyTruncated?: boolean;
}

export interface MergedDebugConversation {
  readonly prelude: DebugSessionPrelude | null;
  readonly turns: ChatTurn[];
  readonly hiddenCueCount: number;
}

const ENVELOPE_PATTERN =
  /<(system-reminder|skill-loaded|skill|hook_result|user-prompt-submit-hook|session-start-hook|hook-context|notification|task-notification|system|cron-fire)\b([^>]*)>([\s\S]*?)<\/\1>/g;

const ATTACHED_FILE_LINE_RE = new RegExp(
  `(?:^|\\n)(?:Attached file "[^"]+"[^\\n]*|${MEDIA_PATH_IN_TEXT_RE.source})`,
  'g',
);
const ATTACHED_FILE_NOTICE_RE = new RegExp(
  `Attached file "[^"]+"[^\\n]*open it with the Read tool|${MEDIA_PATH_IN_TEXT_RE.source}`,
);

const WALL_TIME_TOOL_NAMES = new Set([
  'Agent',
  'AgentSwarm',
  'Bash',
  'FetchURL',
  'Glob',
  'Grep',
  'WebSearch',
]);

function shouldRenderWallTime(toolName: string | undefined): boolean {
  if (!toolName) return false;
  return WALL_TIME_TOOL_NAMES.has(toolName) || toolName.startsWith('mcp__');
}

function envelopeKindOf(tag: string): DebugEnvelopeKind {
  switch (tag) {
    case 'system-reminder':
      return 'system-reminder';
    case 'skill-loaded':
    case 'skill':
      return 'skill';
    case 'hook_result':
    case 'user-prompt-submit-hook':
    case 'session-start-hook':
    case 'hook-context':
      return 'hook';
    case 'notification':
    case 'task-notification':
      return 'notification';
    default:
      return 'system';
  }
}

export function parseDebugTextSegments(text: string): DebugTextSegment[] {
  if (!text) return [];
  const segments: DebugTextSegment[] = [];
  let cursor = 0;
  ENVELOPE_PATTERN.lastIndex = 0;
  for (let match = ENVELOPE_PATTERN.exec(text); match !== null; match = ENVELOPE_PATTERN.exec(text)) {
    const start = match.index;
    if (start > cursor) {
      segments.push({ kind: 'plain', text: text.slice(cursor, start) });
    }
    const raw = match[0];
    const tag = match[1]!;
    const attributes = (match[2] ?? '').trim();
    const inner = match[3] ?? '';
    segments.push({
      kind: envelopeKindOf(tag),
      tag,
      attributes,
      inner,
      raw,
    });
    cursor = start + raw.length;
  }
  if (cursor < text.length) {
    segments.push({ kind: 'plain', text: text.slice(cursor) });
  }
  return segments;
}

function parseXmlAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (let match = attrRe.exec(raw); match !== null; match = attrRe.exec(raw)) {
    attrs[match[1]!] = match[2] ?? match[3] ?? '';
  }
  return attrs;
}

function stripOuterXmlTags(text: string): string {
  return text
    .replaceAll(/<\/?[a-zA-Z0-9_:-]+(?:\s[^>]*)?>/g, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim();
}

function singleLinePreview(text: string, maxLen = 140): string {
  const cleaned = stripOuterXmlTags(text);
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1).trimEnd()}…`;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringField(record: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = record?.[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function numberField(record: Record<string, unknown> | undefined, key: string): number | undefined {
  const value = record?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function booleanField(record: Record<string, unknown> | undefined, key: string): boolean {
  return record?.[key] === true;
}

function formatOriginLabel(origin: Record<string, unknown> | undefined): {
  kind?: string;
  variant?: string;
  trigger?: string;
  name?: string;
  label?: string;
} {
  const kind = stringField(origin, 'kind');
  if (!kind) return {};
  const variant = stringField(origin, 'variant');
  const trigger = stringField(origin, 'trigger');
  const parts = [kind];
  if (variant) parts.push(variant);
  const skillName = stringField(origin, 'skillName');
  if (skillName) parts.push(skillName);
  const pluginId = stringField(origin, 'pluginId');
  const commandName = stringField(origin, 'commandName');
  if (pluginId && commandName) parts.push(`${pluginId}:/${commandName}`);
  else if (commandName) parts.push(`/${commandName}`);
  const eventName = stringField(origin, 'event');
  if (eventName) parts.push(eventName);
  const systemTriggerName = stringField(origin, 'name');
  if (systemTriggerName) parts.push(systemTriggerName);
  const taskId = stringField(origin, 'taskId');
  if (taskId) parts.push(taskId);
  const taskStatus = stringField(origin, 'status');
  if (taskStatus) parts.push(taskStatus);
  if (trigger) parts.push(trigger);
  const resolvedName =
    skillName ??
    (pluginId && commandName ? `${pluginId}:${commandName}` : commandName) ??
    eventName ??
    systemTriggerName;
  return { kind, variant, trigger, name: resolvedName, label: parts.join(' · ') };
}

function collectEmbeddedTags(texts: readonly string[]): DebugEnvelopeKind[] {
  const seen = new Set<DebugEnvelopeKind>();
  for (const text of texts) {
    for (const seg of parseDebugTextSegments(text)) {
      if (seg.kind !== 'plain') seen.add(seg.kind);
    }
  }
  return [...seen];
}

function buildProjectedToolOutput(
  toolName: string | undefined,
  baseText: string,
  isError: boolean,
  note: string | undefined,
  durationMs: number | undefined,
): string | undefined {
  const showWallTime = durationMs !== undefined && shouldRenderWallTime(toolName);
  const trimmed = baseText.trim();
  const isEmpty = trimmed.length === 0 || trimmed === 'Tool output is empty.';
  if (!isError && !note && !showWallTime && !isEmpty) return undefined;
  const parts: string[] = [];
  if (note) {
    parts.push(trimmed.length === 0 ? 'Tool output is empty.' : baseText);
    parts.push(note);
    if (isError) parts.unshift('<system>ERROR: Tool execution failed.</system>');
  } else if (isError) {
    parts.push(
      baseText.length === 0
        ? '<system>ERROR: Tool execution failed. Tool output is empty.</system>'
        : `<system>ERROR: Tool execution failed.</system>\n${baseText}`,
    );
  } else if (isEmpty) {
    parts.push('<system>Tool output is empty.</system>');
  } else {
    parts.push(baseText);
  }
  if (showWallTime && durationMs !== undefined) {
    const header = `Wall time: ${(durationMs / 1000).toFixed(3)} seconds`;
    parts[0] = parts[0] ? `${header}\n${parts[0]}` : header;
  }
  return parts.join('\n\n');
}

function detectHiddenThinking(raw: Record<string, unknown> | undefined): boolean {
  if (booleanField(raw, 'hidden')) return true;
  const content = raw?.['content'];
  if (!Array.isArray(content)) return false;
  return content.some((entry) => booleanField(asRecord(entry), 'hidden'));
}

export function extractDebugItemMeta(
  item: SessionContextItemSummary,
  detail?: SessionContextItemDetail | null,
): DebugContextItemMeta {
  const raw = asRecord(detail?.raw);
  const attributes = asRecord(raw?.['attributes']);
  const origin = asRecord(raw?.['origin']) ?? asRecord(attributes?.['origin']);
  const parsedOrigin = formatOriginLabel(origin);
  const hiddenThinking = detectHiddenThinking(raw);
  const promptId = stringField(attributes, 'promptId') ?? stringField(raw, 'id');
  const callId = item.segment === 'tool_call' ? stringField(raw, 'id') : undefined;
  const toolCallId = stringField(raw, 'toolCallId');
  const toolIsError = booleanField(raw, 'isError') || booleanField(attributes, 'isError');
  const toolDurationMs = numberField(raw, 'durationMs') ?? numberField(attributes, 'durationMs');
  const toolNote = stringField(raw, 'note') ?? stringField(attributes, 'note');

  const partTexts = detail
    ? detail.parts.flatMap((part) => (typeof part.text === 'string' ? [part.text] : []))
    : [item.preview];
  const textsWithNote = toolNote ? [...partTexts, toolNote] : partTexts;
  const embeddedTags = collectEmbeddedTags(textsWithNote);
  const hasAttachmentNotice = partTexts.some((text) => ATTACHED_FILE_NOTICE_RE.test(text));

  const baseToolText = detail
    ? detail.parts
        .filter((part) => part.kind === 'text' && typeof part.text === 'string')
        .map((part) => part.text!)
        .join('\n')
    : item.preview;
  const projectedToolOutput =
    item.role === 'tool'
      ? buildProjectedToolOutput(item.name, baseToolText, toolIsError, toolNote, toolDurationMs)
      : undefined;

  const hiddenInChat =
    item.role === 'system' ||
    item.role === 'definition' ||
    item.role === 'reminder' ||
    (item.role === 'skill' && parsedOrigin.trigger !== 'user-slash') ||
    parsedOrigin.kind === 'injection' ||
    parsedOrigin.kind === 'retry' ||
    parsedOrigin.kind === 'system_trigger' ||
    parsedOrigin.kind === 'hook_result' ||
    hiddenThinking ||
    Boolean(toolNote) ||
    embeddedTags.length > 0 ||
    hasAttachmentNotice;

  return {
    promptId,
    callId,
    originKind: parsedOrigin.kind,
    originVariant: parsedOrigin.variant,
    originTrigger: parsedOrigin.trigger,
    originName: parsedOrigin.name,
    originLabel: parsedOrigin.label,
    hiddenInChat,
    hiddenThinking,
    embeddedTags,
    hasAttachmentNotice,
    toolCallId,
    toolIsError,
    toolDurationMs,
    toolNote,
    projectedToolOutput,
  };
}

export function debugContextPartText(part: SessionContextItemPart): string {
  return contextPartText(part);
}

export function debugContextItemText(
  item: SessionContextItemSummary,
  detail?: SessionContextItemDetail | null,
  meta?: DebugContextItemMeta,
): string {
  if (!detail) return item.preview;
  const chunks = detail.parts.map(contextPartText).filter(Boolean);
  const resolvedMeta = meta ?? extractDebugItemMeta(item, detail);
  if (resolvedMeta.toolNote) chunks.push(resolvedMeta.toolNote);
  if (chunks.length > 0) return chunks.join('\n\n');
  if (typeof detail.raw === 'string') return detail.raw;
  return JSON.stringify(detail.raw, null, 2) ?? '';
}

function buildSystemPrelude(
  systemItem: SessionContextItemSummary | undefined,
  detail: SessionContextItemDetail | undefined,
  loading: boolean,
): DebugSessionPrelude['systemPrompt'] | undefined {
  if (!systemItem) return undefined;
  const sections: DebugSystemSection[] = detail
    ? detail.parts.map((part, index) => ({
        index,
        title: part.name,
        text: part.text ?? '',
        tokens: part.tokens,
      }))
    : [];
  const rawText =
    typeof detail?.raw === 'string'
      ? detail.raw
      : detail
        ? detail.parts.map(debugContextPartText).join('\n\n')
        : systemItem.preview;
  const titled = sections
    .map((section) => section.title)
    .filter((title): title is string => Boolean(title));
  const preview =
    titled.length > 0 ? titled.slice(0, 5).join(' · ') : singleLinePreview(systemItem.preview);
  return {
    itemId: systemItem.id,
    tokens: systemItem.tokens,
    sectionCount: sections.length,
    preview,
    rawText,
    sections,
    loading,
  };
}

function buildToolsPrelude(
  tools: readonly SessionContextItemSummary[],
  details: ReadonlyMap<string, SessionContextItemDetail>,
  loadingIds: ReadonlySet<string>,
): DebugSessionPrelude['tools'] | undefined {
  if (tools.length === 0) return undefined;
  let totalTokens = 0;
  const items: DebugToolDefinitionItem[] = tools.map((tool) => {
    totalTokens += tool.tokens;
    const detail = details.get(tool.id);
    const schemaText = detail ? (JSON.stringify(detail.raw, null, 2) ?? '') : undefined;
    return {
      id: tool.id,
      name: tool.name ?? tool.id,
      description: tool.preview,
      tokens: tool.tokens,
      schemaText,
      loading: loadingIds.has(tool.id),
    };
  });
  const names = items.slice(0, 6).map((entry) => entry.name);
  const suffix = items.length > 6 ? `, +${items.length - 6}` : '';
  return {
    tokens: totalTokens,
    count: items.length,
    preview: `${names.join(', ')}${suffix}`,
    items,
  };
}

function isStandaloneHiddenContextItem(
  item: SessionContextItemSummary,
  meta: DebugContextItemMeta,
): boolean {
  if (item.role === 'definition' || item.role === 'system') return true;
  if (meta.originKind === 'injection' || meta.originKind === 'hook_result' || meta.originKind === 'retry') {
    return true;
  }
  if (
    (meta.originKind === 'skill_activation' || meta.originKind === 'plugin_command' || item.role === 'skill') &&
    meta.originTrigger !== 'user-slash' &&
    meta.originKind !== undefined
  ) {
    return true;
  }
  if (meta.originKind === 'system_trigger') {
    return meta.originName !== 'goal_continuation' && meta.originName !== 'subagent';
  }
  if (item.role === 'reminder') {
    return meta.originKind !== 'cron' && meta.originName !== 'goal_continuation' && meta.originKind !== 'task_notification';
  }
  return false;
}

function cueFromStandaloneItem(
  item: SessionContextItemSummary,
  detail: SessionContextItemDetail | undefined,
  meta: DebugContextItemMeta,
  loading: boolean,
): DebugContextCue {
  const fullText = debugContextItemText(item, detail, meta);
  const hasDefinitions = detail?.parts.some((part) => part.kind === 'definition') === true;
  if (
    item.role === 'definition' ||
    meta.originVariant === 'dynamic-tool-schema' ||
    hasDefinitions
  ) {
    const defNames =
      detail?.parts
        .filter((part) => part.kind === 'definition' && part.name)
        .map((part) => part.name!) ?? [];
    const badge = defNames.length > 0 ? defNames.join(', ') : (item.name ?? meta.originVariant);
    return {
      id: `ctx:${item.id}`,
      itemId: item.id,
      kind: 'dynamic-tool-schema',
      label: 'dynamic-tool-schema',
      badge,
      preview: singleLinePreview(item.preview),
      tokens: item.tokens,
      content: fullText,
      loading,
    };
  }
  if (meta.originKind === 'skill_activation' || meta.originKind === 'plugin_command' || item.role === 'skill') {
    return {
      id: `ctx:${item.id}`,
      itemId: item.id,
      kind: 'skill',
      label: meta.originKind === 'plugin_command' ? 'plugin-command' : 'skill',
      badge: meta.originName ?? item.name,
      preview: singleLinePreview(fullText),
      tokens: item.tokens,
      content: fullText,
      loading,
    };
  }
  if (meta.originKind === 'hook_result' || meta.originKind === 'hook') {
    return {
      id: `ctx:${item.id}`,
      itemId: item.id,
      kind: 'hook',
      label: 'hook',
      badge: meta.originName ?? item.name,
      preview: singleLinePreview(fullText),
      tokens: item.tokens,
      content: fullText,
      loading,
    };
  }
  if (meta.originKind === 'retry' || meta.originKind === 'system_trigger') {
    return {
      id: `ctx:${item.id}`,
      itemId: item.id,
      kind: 'trigger',
      label: meta.originKind === 'retry' ? 'retry' : 'system-trigger',
      badge: meta.originName ?? item.name,
      preview: singleLinePreview(fullText),
      tokens: item.tokens,
      content: fullText,
      loading,
    };
  }
  return {
    id: `ctx:${item.id}`,
    itemId: item.id,
    kind: 'system-reminder',
    label: 'system-reminder',
    badge: meta.originVariant ?? item.name,
    preview: singleLinePreview(fullText),
    tokens: item.tokens,
    content: fullText,
    loading,
  };
}

function cuesFromVisibleTurnMessage(
  turn: ChatTurn,
  item: SessionContextItemSummary,
  detail: SessionContextItemDetail | undefined,
  meta: DebugContextItemMeta,
  loading: boolean,
): DebugContextCue[] {
  const fullText = debugContextItemText(item, detail, meta);
  if (turn.role === 'compaction') {
    if (!fullText) return [];
    return [
      {
        id: `ctx:${item.id}:compaction`,
        itemId: item.id,
        kind: 'compaction-prompt',
        label: 'compaction-summary',
        badge: turn.compaction?.trigger,
        preview: singleLinePreview(fullText),
        tokens: item.tokens,
        content: fullText,
        loading,
      },
    ];
  }
  if (turn.role === 'cron') {
    if (!fullText) return [];
    return [
      {
        id: `ctx:${item.id}:cron`,
        itemId: item.id,
        kind: 'trigger',
        label: 'cron-fire',
        badge: turn.cron?.jobId,
        preview: singleLinePreview(fullText),
        tokens: item.tokens,
        content: fullText,
        loading,
      },
    ];
  }
  if (turn.role === 'goal') {
    if (!fullText) return [];
    return [
      {
        id: `ctx:${item.id}:goal`,
        itemId: item.id,
        kind: 'trigger',
        label: 'goal_continuation',
        preview: singleLinePreview(fullText),
        tokens: item.tokens,
        content: fullText,
        loading,
      },
    ];
  }
  if (turn.role !== 'user') return [];

  if (turn.skillActivation || turn.pluginCommand) {
    const badge = turn.pluginCommand
      ? `${turn.pluginCommand.pluginId}:${turn.pluginCommand.commandName}`
      : turn.skillActivation?.name;
    if (!fullText || fullText.trim() === turn.text.trim()) return [];
    return [
      {
        id: `ctx:${item.id}:slash`,
        itemId: item.id,
        kind: 'skill',
        label: turn.pluginCommand ? 'plugin-command' : 'skill',
        badge,
        preview: singleLinePreview(fullText),
        tokens: item.tokens,
        content: fullText,
        loading,
      },
    ];
  }

  if (!detail) {
    if (loading && (meta.embeddedTags.length > 0 || meta.hasAttachmentNotice)) {
      return [
        {
          id: `ctx:${item.id}:pending`,
          itemId: item.id,
          kind: 'system-reminder',
          label: 'context',
          preview: singleLinePreview(item.preview),
          tokens: item.tokens,
          content: item.preview,
          loading: true,
        },
      ];
    }
    return [];
  }

  const cues: DebugContextCue[] = [];
  const attachmentLines: string[] = [];
  let cueSeq = 0;

  for (const part of detail.parts) {
    if (part.kind !== 'text' || !part.text) continue;
    for (const seg of parseDebugTextSegments(part.text)) {
      if (seg.kind === 'plain') {
        ATTACHED_FILE_LINE_RE.lastIndex = 0;
        for (
          let match = ATTACHED_FILE_LINE_RE.exec(seg.text);
          match !== null;
          match = ATTACHED_FILE_LINE_RE.exec(seg.text)
        ) {
          const line = match[0].trim();
          if (line) attachmentLines.push(line);
        }
        continue;
      }
      if (seg.kind === 'notification') continue;
      if (seg.kind === 'skill') {
        const attrs = parseXmlAttributes(seg.attributes);
        const name = attrs['name'];
        const path = attrs['dir'] ?? attrs['path'];
        const previewParts = [path, singleLinePreview(seg.inner)].filter(Boolean);
        cues.push({
          id: `ctx:${item.id}:env:${cueSeq++}`,
          itemId: item.id,
          kind: 'skill',
          label: 'skill',
          badge: name,
          preview: previewParts.join(' · '),
          tokens: part.tokens,
          content: seg.raw,
        });
        continue;
      }
      if (seg.kind === 'hook') {
        const attrs = parseXmlAttributes(seg.attributes);
        cues.push({
          id: `ctx:${item.id}:env:${cueSeq++}`,
          itemId: item.id,
          kind: 'hook',
          label: 'hook',
          badge: attrs['hook_event'] ?? seg.tag,
          preview: singleLinePreview(seg.inner),
          tokens: part.tokens,
          content: seg.raw,
        });
        continue;
      }
      if (seg.kind === 'system-reminder') {
        cues.push({
          id: `ctx:${item.id}:env:${cueSeq++}`,
          itemId: item.id,
          kind: 'system-reminder',
          label: 'system-reminder',
          preview: singleLinePreview(seg.inner),
          tokens: part.tokens,
          content: seg.raw,
        });
        continue;
      }
      cues.push({
        id: `ctx:${item.id}:env:${cueSeq++}`,
        itemId: item.id,
        kind: 'attachment-context',
        label: seg.tag,
        preview: singleLinePreview(seg.inner),
        tokens: part.tokens,
        content: seg.raw,
      });
    }
  }

  if (attachmentLines.length > 0) {
    const joined = attachmentLines.join('\n');
    cues.push({
      id: `ctx:${item.id}:att`,
      itemId: item.id,
      kind: 'attachment-context',
      label: 'attachment-context',
      badge: `${attachmentLines.length}`,
      preview: singleLinePreview(joined),
      content: joined,
    });
  }

  return cues;
}

function buildToolDebugCues(
  tool: ToolCall,
  item?: SessionContextItemSummary,
  detail?: SessionContextItemDetail,
  meta?: DebugContextItemMeta,
  loading = false,
): DebugContextCue[] {
  const cues: DebugContextCue[] = [];
  const note = meta?.toolNote ?? tool.note;
  if (note && note.trim().length > 0) {
    const segments = parseDebugTextSegments(note);
    const hasReminder = segments.some((seg) => seg.kind === 'system-reminder');
    cues.push({
      id: `tool-note:${tool.id}`,
      itemId: item?.id,
      kind: hasReminder ? 'system-reminder' : 'tool-note',
      label: hasReminder ? 'system-reminder' : 'tool-note',
      badge: tool.name,
      preview: singleLinePreview(note),
      tokens: item?.tokens,
      content: note,
      extraContent: meta?.projectedToolOutput,
      loading,
    });
  }
  if (normalizeToolName(tool.name) === 'skill' && tool.status === 'ok') {
    const baseText = detail
      ? detail.parts
          .filter((part) => part.kind === 'text' && typeof part.text === 'string')
          .map((part) => part.text!)
          .join('\n')
      : (tool.output?.join('\n') ?? tool.resultText ?? '');
    if (baseText.trim().length > 0) {
      cues.push({
        id: `tool-skill:${tool.id}`,
        itemId: item?.id,
        kind: 'skill',
        label: 'skill',
        badge: tool.name,
        preview: singleLinePreview(baseText),
        tokens: item?.tokens,
        content: baseText,
        loading,
      });
    }
  }
  return cues;
}

interface MutableTurnState {
  readonly base: ChatTurn;
  compactedOut: boolean;
  goalText?: string;
  readonly leadingCues: DebugContextCue[];
  readonly userCues: DebugContextCue[];
  readonly blocks: TurnBlock[] | undefined;
  readonly insertedBeforeBlock: Map<number, TurnBlock[]>;
  readonly trailingBlocks: TurnBlock[];
  readonly toolOverrides: Map<string, { tokens?: number; cues: DebugContextCue[] }>;
}

function finalizeTurnState(state: MutableTurnState): { turn: ChatTurn; cueCount: number } {
  let cueCount = state.leadingCues.length + state.userCues.length;
  let nextBlocks = state.blocks;

  if (state.blocks !== undefined) {
    let mutated =
      state.insertedBeforeBlock.size > 0 ||
      state.trailingBlocks.length > 0 ||
      state.toolOverrides.size > 0;

    if (!mutated) {
      for (const blk of state.blocks) {
        if (blk.kind === 'tool') {
          const fallbackCues = buildToolDebugCues(blk.tool);
          if (fallbackCues.length > 0) {
            mutated = true;
            break;
          }
        }
      }
    }

    if (mutated) {
      const rebuilt: TurnBlock[] = [];
      state.blocks.forEach((blk, index) => {
        const before = state.insertedBeforeBlock.get(index);
        if (before) {
          for (const inserted of before) {
            rebuilt.push(inserted);
            cueCount += 1;
          }
        }
        if (blk.kind === 'tool') {
          const override = state.toolOverrides.get(blk.tool.id);
          const cues = override ? override.cues : buildToolDebugCues(blk.tool);
          cueCount += cues.length;
          if (cues.length > 0 || override?.tokens !== undefined) {
            rebuilt.push({
              ...blk,
              tool: {
                ...blk.tool,
                debugTokens: override?.tokens ?? blk.tool.debugTokens,
                debugCues: cues.length > 0 ? cues : undefined,
              },
            });
            return;
          }
        }
        rebuilt.push(blk);
      });
      for (const trailing of state.trailingBlocks) {
        rebuilt.push(trailing);
        cueCount += 1;
      }
      nextBlocks = rebuilt;
    }
  }

  const changed =
    state.compactedOut ||
    state.goalText !== undefined ||
    state.leadingCues.length > 0 ||
    state.userCues.length > 0 ||
    nextBlocks !== state.blocks;

  if (!changed) return { turn: state.base, cueCount };

  return {
    turn: {
      ...state.base,
      ...(state.goalText !== undefined && state.base.text.length === 0 ? { text: state.goalText } : {}),
      ...(state.compactedOut ? { debugCompactedOut: true } : {}),
      ...(state.leadingCues.length > 0 ? { debugLeadingCues: state.leadingCues } : {}),
      ...(state.userCues.length > 0 ? { debugUserCues: state.userCues } : {}),
      ...(nextBlocks !== state.blocks ? { blocks: nextBlocks } : {}),
    },
    cueCount,
  };
}

export function mergeDebugContextIntoTurns(
  input: MergeDebugContextInput,
): MergedDebugConversation {
  const loadingIds = input.loadingIds ?? new Set<string>();
  const systemItem = input.items[0]?.id === 'system' ? input.items[0] : undefined;
  const sequenceItems = systemItem ? input.items.slice(1) : input.items;

  const systemPrelude = buildSystemPrelude(
    systemItem,
    systemItem ? input.details.get(systemItem.id) : undefined,
    systemItem ? loadingIds.has(systemItem.id) : false,
  );
  const toolsPrelude = buildToolsPrelude(input.tools, input.details, loadingIds);

  let lastCompactionIdx = -1;
  for (let i = input.turns.length - 1; i >= 0; i -= 1) {
    const turn = input.turns[i]!;
    if (turn.role === 'compaction' && turn.compaction?.error === undefined) {
      lastCompactionIdx = i;
      break;
    }
  }

  const states: MutableTurnState[] = input.turns.map((turn, idx) => ({
    base: turn,
    compactedOut: lastCompactionIdx > 0 && idx < lastCompactionIdx,
    leadingCues: [],
    userCues: [],
    blocks: turn.blocks,
    insertedBeforeBlock: new Map(),
    trailingBlocks: [],
    toolOverrides: new Map(),
  }));

  const activeStart = lastCompactionIdx >= 0 ? lastCompactionIdx : 0;
  const promptIdToTurnIdx = new Map<string, number>();
  const toolIdToAnchor = new Map<string, { turnIdx: number; blockIdx: number; tool: ToolCall }>();

  for (let tIdx = activeStart; tIdx < states.length; tIdx += 1) {
    const turn = states[tIdx]!.base;
    for (const pid of turn.promptIds ?? []) {
      if (!promptIdToTurnIdx.has(pid)) promptIdToTurnIdx.set(pid, tIdx);
    }
    if (turn.role === 'assistant' && turn.blocks) {
      turn.blocks.forEach((blk, bIdx) => {
        if (blk.kind === 'tool') {
          toolIdToAnchor.set(blk.tool.id, { turnIdx: tIdx, blockIdx: bIdx, tool: blk.tool });
        }
      });
    }
  }

  const anchorsVisibleTurn = (item: SessionContextItemSummary, meta: DebugContextItemMeta): boolean => {
    if (item.role === 'assistant') return meta.callId !== undefined && toolIdToAnchor.has(meta.callId);
    if (item.role === 'tool') return meta.toolCallId !== undefined && toolIdToAnchor.has(meta.toolCallId);
    if (item.role === 'compaction') return lastCompactionIdx >= 0;
    return meta.promptId !== undefined && promptIdToTurnIdx.has(meta.promptId);
  };

  let unloadedThrough = -1;
  if (input.historyTruncated) {
    for (let i = 0; i < sequenceItems.length; i += 1) {
      const item = sequenceItems[i]!;
      const meta = extractDebugItemMeta(item, input.details.get(item.id));
      if (anchorsVisibleTurn(item, meta)) break;
      if (meta.originKind !== 'task_notification' && !isStandaloneHiddenContextItem(item, meta)) {
        unloadedThrough = i;
      }
    }
  }

  const matchedTurnIndices = new Set<number>();
  const pendingLeadingCues: DebugContextCue[] = [];
  const orphanCues: DebugContextCue[] = [];

  let cursorTurnIdx = activeStart;
  let currentAssistantIdx: number | undefined;
  let currentBlockCursor = 0;

  const pushBlockAtCursor = (turnIdx: number, blockCursor: number, block: TurnBlock): void => {
    const target = states[turnIdx]!;
    const blockLen = target.blocks?.length ?? 0;
    if (blockCursor < blockLen) {
      const bucket = target.insertedBeforeBlock.get(blockCursor) ?? [];
      bucket.push(block);
      target.insertedBeforeBlock.set(blockCursor, bucket);
    } else {
      target.trailingBlocks.push(block);
    }
  };

  const findNextVisibleTurn = (
    item: SessionContextItemSummary,
    meta: DebugContextItemMeta,
  ): number | undefined => {
    if (meta.promptId !== undefined) {
      const byPrompt = promptIdToTurnIdx.get(meta.promptId);
      if (byPrompt !== undefined) return byPrompt;
    }
    if (item.role === 'compaction') {
      return lastCompactionIdx >= 0 ? lastCompactionIdx : undefined;
    }
    if (meta.originKind === 'cron') {
      for (let i = cursorTurnIdx; i < states.length; i += 1) {
        if (!matchedTurnIndices.has(i) && states[i]!.base.role === 'cron') return i;
      }
    }
    if (meta.originKind === 'system_trigger' && meta.originName === 'goal_continuation') {
      for (let i = cursorTurnIdx; i < states.length; i += 1) {
        if (!matchedTurnIndices.has(i) && states[i]!.base.role === 'goal') return i;
      }
    }
    for (let i = cursorTurnIdx; i < states.length; i += 1) {
      if (!matchedTurnIndices.has(i) && states[i]!.base.role === 'user') return i;
    }
    return undefined;
  };

  const continuesAssistantTurn = (fromSeqIdx: number, assistantIdx: number): boolean => {
    for (let i = fromSeqIdx; i < sequenceItems.length; i += 1) {
      const later = sequenceItems[i]!;
      const laterMeta = extractDebugItemMeta(later, input.details.get(later.id));
      if (laterMeta.originKind === 'task_notification') continue;
      if (later.role === 'assistant' || later.role === 'tool') {
        const callId = laterMeta.callId ?? laterMeta.toolCallId;
        if (callId) return toolIdToAnchor.get(callId)?.turnIdx === assistantIdx;
        return true;
      }
      if (!isStandaloneHiddenContextItem(later, laterMeta)) return false;
    }
    return false;
  };

  const ensureAssistantTurnFromCursor = (): number | undefined => {
    if (currentAssistantIdx !== undefined) return currentAssistantIdx;
    for (let i = cursorTurnIdx; i < states.length; i += 1) {
      if (states[i]!.base.role === 'assistant') {
        currentAssistantIdx = i;
        currentBlockCursor = 0;
        return i;
      }
      if (i > cursorTurnIdx && states[i]!.base.role !== 'assistant') break;
    }
    return undefined;
  };

  sequenceItems.forEach((item, seqIdx) => {
    if (seqIdx <= unloadedThrough) return;
    const detail = input.details.get(item.id);
    const meta = extractDebugItemMeta(item, detail);
    const loading = loadingIds.has(item.id);

    if (meta.originKind === 'task_notification') {
      return;
    }

    if (item.role === 'assistant') {
      if (item.segment === 'tool_call' && meta.callId) {
        const anchor = toolIdToAnchor.get(meta.callId);
        if (anchor) {
          if (pendingLeadingCues.length > 0) {
            for (const cue of pendingLeadingCues.splice(0)) {
              pushBlockAtCursor(anchor.turnIdx, anchor.blockIdx, { kind: 'context', cue });
            }
          }
          currentAssistantIdx = anchor.turnIdx;
          cursorTurnIdx = Math.max(cursorTurnIdx, anchor.turnIdx);
          currentBlockCursor = anchor.blockIdx + 1;
          return;
        }
      }

      const aIdx = ensureAssistantTurnFromCursor();
      if (aIdx === undefined) return;
      const aState = states[aIdx]!;
      const blocks = aState.blocks ?? [];

      if (pendingLeadingCues.length > 0) {
        for (const cue of pendingLeadingCues.splice(0)) {
          pushBlockAtCursor(aIdx, currentBlockCursor, { kind: 'context', cue });
        }
      }

      if (item.segment === 'thinking') {
        if (meta.hiddenThinking) {
          const thinkText = debugContextItemText(item, detail);
          if (thinkText) {
            pushBlockAtCursor(aIdx, currentBlockCursor, {
              kind: 'thinking',
              thinking: thinkText,
              hidden: true,
            });
          }
          return;
        }
        for (let b = currentBlockCursor; b < blocks.length; b += 1) {
          if (blocks[b]?.kind === 'thinking') {
            currentBlockCursor = b + 1;
            break;
          }
        }
        return;
      }

      if (item.segment === 'reply') {
        for (let b = currentBlockCursor; b < blocks.length; b += 1) {
          if (blocks[b]?.kind === 'text') {
            currentBlockCursor = b + 1;
            break;
          }
        }
        return;
      }
      return;
    }

    if (item.role === 'tool') {
      const anchor = meta.toolCallId ? toolIdToAnchor.get(meta.toolCallId) : undefined;
      if (anchor) {
        const tState = states[anchor.turnIdx]!;
        const cues = buildToolDebugCues(anchor.tool, item, detail, meta, loading);
        tState.toolOverrides.set(anchor.tool.id, {
          tokens: item.tokens,
          cues,
        });
        currentAssistantIdx = anchor.turnIdx;
        cursorTurnIdx = Math.max(cursorTurnIdx, anchor.turnIdx);
        currentBlockCursor = anchor.blockIdx + 1;
      }
      return;
    }

    if (isStandaloneHiddenContextItem(item, meta)) {
      const cue = cueFromStandaloneItem(item, detail, meta, loading);
      if (currentAssistantIdx !== undefined && continuesAssistantTurn(seqIdx + 1, currentAssistantIdx)) {
        pushBlockAtCursor(currentAssistantIdx, currentBlockCursor, { kind: 'context', cue });
      } else {
        pendingLeadingCues.push(cue);
      }
      return;
    }

    const matchedIdx = findNextVisibleTurn(item, meta);
    if (matchedIdx !== undefined) {
      matchedTurnIndices.add(matchedIdx);
      const target = states[matchedIdx]!;
      if (pendingLeadingCues.length > 0) {
        target.leadingCues.push(...pendingLeadingCues.splice(0));
      }
      const turnCues = cuesFromVisibleTurnMessage(target.base, item, detail, meta, loading);
      if (target.base.role === 'goal' && target.base.text.length === 0) {
        const fullGoal = debugContextItemText(item, detail);
        if (fullGoal) target.goalText = fullGoal;
      }
      target.userCues.push(...turnCues);
      cursorTurnIdx = matchedIdx + 1;
      currentAssistantIdx = undefined;
      currentBlockCursor = 0;
      return;
    }

    pendingLeadingCues.push(cueFromStandaloneItem(item, detail, meta, loading));
  });

  if (pendingLeadingCues.length > 0) {
    if (currentAssistantIdx !== undefined && states[currentAssistantIdx]) {
      for (const cue of pendingLeadingCues.splice(0)) {
        pushBlockAtCursor(currentAssistantIdx, currentBlockCursor, { kind: 'context', cue });
      }
    } else if (states.length > 0) {
      const lastState = states[states.length - 1]!;
      if (lastState.base.role === 'assistant' && lastState.blocks !== undefined) {
        for (const cue of pendingLeadingCues.splice(0)) {
          lastState.trailingBlocks.push({ kind: 'context', cue });
        }
      } else {
        lastState.userCues.push(...pendingLeadingCues.splice(0));
      }
    } else {
      orphanCues.push(...pendingLeadingCues.splice(0));
    }
  }

  let hiddenCueCount = orphanCues.length + (systemPrelude ? 1 : 0) + (toolsPrelude ? 1 : 0);
  const mergedTurns = states.map((state) => {
    const finalized = finalizeTurnState(state);
    hiddenCueCount += finalized.cueCount;
    return finalized.turn;
  });

  const hasPrelude = Boolean(systemPrelude || toolsPrelude || orphanCues.length > 0);
  const prelude: DebugSessionPrelude | null = hasPrelude
    ? {
        model: input.summary?.model,
        tokensUsed: input.summary?.tokens.used,
        tokensMax: input.summary?.tokens.max,
        systemPrompt: systemPrelude,
        tools: toolsPrelude,
        orphanCues,
      }
    : null;

  return {
    prelude,
    turns: mergedTurns,
    hiddenCueCount,
  };
}
