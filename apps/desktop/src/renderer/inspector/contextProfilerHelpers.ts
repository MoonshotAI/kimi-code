import { formatTokens } from '@moonshot-ai/app-core/lib';
import type {
  SessionContextCommandActivity,
  SessionContextExchangeDelta,
  SessionContextExchangeDetail,
  SessionContextExchangeSummary,
  SessionContextExchangesResponse,
  SessionContextFileActivity,
  SessionContextGroup,
  SessionContextItemDetail,
  SessionContextItemsResponse,
  SessionContextLifecycleEvent,
  SessionContextProfilerItem,
  SessionContextResponseMeta,
  SessionContextToolAuditItem,
  SessionContextToolParam,
} from '@moonshot-ai/app-core/api';

export const CONTEXT_ROLE_ORDER: readonly string[] = [
  'system',
  'definition',
  'compaction',
  'reminder',
  'skill',
  'user',
  'assistant',
  'tool',
  'unknown',
];

export type TranslateFn = (key: string, paramsOrDefault?: Record<string, unknown> | string) => string;

export type InspectableEntity =
  | { kind: 'item'; item: SessionContextProfilerItem; partIndex?: number }
  | { kind: 'tool'; tool: SessionContextToolAuditItem };

export interface PresentedProfilerItem {
  codeLabel?: string;
  primaryText: string;
  secondaryText?: string;
}

export function formatSignedTokens(delta: number): string {
  if (delta === 0) return '0';
  const sign = delta > 0 ? '+' : '−';
  return `${sign}${formatTokens(Math.abs(delta))}`;
}

export function formatDurationMs(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)}s`;
}

export function formatCompactArgValue(val: unknown): string {
  if (typeof val === 'string') return val.length > 260 ? `${val.slice(0, 257)}…` : val;
  if (typeof val === 'number' || typeof val === 'boolean' || val === null) return String(val);
  const encoded = JSON.stringify(val);
  if (!encoded) return '';
  return encoded.length > 260 ? `${encoded.slice(0, 257)}…` : encoded;
}

export function cacheHitPercent(ex: SessionContextExchangeSummary): number | null {
  const read = ex.tokens.cache_read;
  const input = ex.tokens.input;
  if (read === undefined || input <= 0 || !ex.tokens.measured) return null;
  return Math.min(100, Math.round((read / input) * 100));
}

function shortPathTail(rawPath: string): string {
  const segments = rawPath.split(/[\\/]+/).filter(Boolean);
  if (segments.length <= 3) return rawPath;
  return segments.slice(-3).join('/');
}

function extractPathFromArgs(args: Record<string, unknown>): string | undefined {
  const candidate =
    args['file_path'] ??
    args['path'] ??
    args['filePath'] ??
    args['target_file'] ??
    args['target_directory'];
  if (typeof candidate === 'string' && candidate.trim().length > 0) {
    return candidate.trim();
  }
  return undefined;
}

function extractCommandFromArgs(args: Record<string, unknown>): string | undefined {
  const candidate = args['command'] ?? args['cmd'];
  if (typeof candidate === 'string' && candidate.trim().length > 0) {
    return candidate.trim();
  }
  return undefined;
}

function summarizeArgsRecord(args: Record<string, unknown>): string {
  const pathVal = args['file_path'] ?? args['path'] ?? args['filePath'] ?? args['target_file'];
  if (typeof pathVal === 'string' && pathVal.trim().length > 0) {
    return shortPathTail(pathVal.trim());
  }
  const cmdVal = args['command'] ?? args['cmd'];
  if (typeof cmdVal === 'string' && cmdVal.trim().length > 0) {
    return cmdVal.trim();
  }
  const patVal = args['pattern'] ?? args['glob_pattern'] ?? args['query'] ?? args['url'];
  if (typeof patVal === 'string' && patVal.trim().length > 0) {
    const dir = typeof args['target_directory'] === 'string' && args['target_directory'].trim().length > 0
      ? ` · ${shortPathTail(args['target_directory'].trim())}`
      : '';
    return `${patVal.trim()}${dir}`;
  }
  const firstStr = Object.entries(args).find(([, v]) => typeof v === 'string' && v.trim().length > 0);
  if (firstStr) {
    return `${firstStr[0]}: ${String(firstStr[1]).trim()}`;
  }
  return '';
}

function tryParseJsonRecord(text: string): Record<string, unknown> | null {
  if (!text.startsWith('{') || !text.endsWith('}')) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {}
  return null;
}

function extractToolTarget(item: SessionContextProfilerItem, toolName: string): string {
  if (item.tool_meta?.file_path) return shortPathTail(item.tool_meta.file_path);
  if (item.tool_meta?.command) return item.tool_meta.command;
  if (item.tool_meta?.args && typeof item.tool_meta.args === 'object' && !Array.isArray(item.tool_meta.args)) {
    const fromArgs = summarizeArgsRecord(item.tool_meta.args as Record<string, unknown>);
    if (fromArgs) return fromArgs;
  }
  const prefix = `${toolName} · `;
  if (item.title.startsWith(prefix)) {
    return item.title.slice(prefix.length).trim();
  }
  const preview = item.preview.trim();
  if (!preview || preview === toolName) return '';
  const jsonObj = tryParseJsonRecord(preview);
  if (jsonObj) {
    const fromJson = summarizeArgsRecord(jsonObj);
    if (fromJson) return fromJson;
  }
  return preview;
}

const GENERIC_USER_TITLES = new Set(['User Message', 'user']);

function isTruncatedPrefixOf(title: string, preview: string): boolean {
  const stem = title.replace(/(?:\.{2,}|…)+$/, '').trim();
  if (!stem) return true;
  return preview.startsWith(stem);
}

export function presentProfilerItem(
  item: SessionContextProfilerItem,
  t: TranslateFn,
): PresentedProfilerItem {
  const preview = item.preview.trim();
  const rawTitle = item.title.trim();
  if (item.role === 'system') {
    const sections = item.parts.length > 1
      ? t('inspector.profiler.sectionsCount', { n: item.parts.length })
      : preview;
    return {
      primaryText: t('inspector.role.system'),
      ...(sections ? { secondaryText: sections } : {}),
    };
  }

  if (item.role === 'compaction') {
    return {
      primaryText: preview || t('inspector.role.compaction'),
    };
  }

  if (item.role === 'user') {
    if (item.name) {
      return {
        codeLabel: item.name,
        primaryText: preview || rawTitle,
      };
    }
    if (rawTitle && !GENERIC_USER_TITLES.has(rawTitle) && (!preview || !isTruncatedPrefixOf(rawTitle, preview))) {
      return {
        primaryText: rawTitle,
        ...(preview && preview !== rawTitle ? { secondaryText: preview } : {}),
      };
    }
    return {
      primaryText: preview || rawTitle || t('inspector.emptyMessage'),
    };
  }

  if (item.role === 'assistant') {
    if (item.segment === 'tool_call') {
      const toolName = item.tool_meta?.tool_name || item.name || item.title;
      const target = extractToolTarget(item, toolName);
      return {
        codeLabel: toolName,
        primaryText: '',
        ...(target ? { secondaryText: target } : {}),
      };
    }
    return {
      primaryText: preview || t('inspector.emptyMessage'),
    };
  }

  if (item.role === 'tool') {
    const toolName = item.tool_meta?.tool_name || item.name || item.title;
    const target = extractToolTarget(item, toolName);
    return {
      codeLabel: toolName,
      primaryText: '',
      ...(target ? { secondaryText: target } : {}),
    };
  }

  if (item.role === 'reminder' || item.role === 'skill') {
    return {
      ...(item.name ? { codeLabel: item.name } : {}),
      primaryText: preview || item.title,
    };
  }

  return {
    ...(item.name ? { codeLabel: item.name } : {}),
    primaryText: preview || item.title,
  };
}

export function localizeLifecycleEvent(
  ev: SessionContextLifecycleEvent,
  t: TranslateFn,
): { title: string; detail?: string } {
  const failedMatch = /^HTTP Request Failed \(attempt #(\d+)\)$/.exec(ev.title);
  if (failedMatch) {
    return {
      title: t('inspector.profiler.evFailed', { attempt: Number(failedMatch[1]) }),
      ...(ev.detail ? { detail: ev.detail } : {}),
    };
  }
  const recMatch = /^Recovered via (.+) \(attempt #(\d+)\)$/.exec(ev.title);
  if (recMatch) {
    return {
      title: t('inspector.profiler.evRecovered', {
        projection: recMatch[1],
        attempt: Number(recMatch[2]),
      }),
      ...(ev.detail ? { detail: ev.detail } : {}),
    };
  }
  const retryMatch = /^Retry Attempt #(\d+)$/.exec(ev.title);
  if (retryMatch) {
    return {
      title: t('inspector.profiler.evRetry', { attempt: Number(retryMatch[1]) }),
      ...(ev.detail ? { detail: ev.detail } : {}),
    };
  }
  if (ev.title === 'Compaction LLM Request') {
    return {
      title: t('inspector.profiler.evCompactionCall'),
      ...(ev.detail ? { detail: ev.detail } : {}),
    };
  }
  if (ev.title === 'Context Window Compacted') {
    const repMatch = ev.detail ? /^Replaced (\d+) messages with summary$/.exec(ev.detail) : null;
    return {
      title: t('inspector.profiler.evCompactedApply'),
      ...(repMatch
        ? { detail: t('inspector.profiler.evCompactedDetail', { count: Number(repMatch[1]) }) }
        : ev.detail
          ? { detail: ev.detail }
          : {}),
    };
  }
  const toolsMatch = /^Tool Schemas Updated \((\d+) → (\d+)\)$/.exec(ev.title);
  if (toolsMatch) {
    return {
      title: t('inspector.profiler.evToolsUpdated', {
        before: Number(toolsMatch[1]),
        after: Number(toolsMatch[2]),
      }),
      ...(ev.detail ? { detail: ev.detail } : {}),
    };
  }
  const cacheMatch = /^Prompt Cache Drop \((.+)\)$/.exec(ev.title);
  if (cacheMatch) {
    const reasonKey = `inspector.profiler.cacheBreakReason.${cacheMatch[1]}`;
    const reasonText = t(reasonKey, ev.detail ?? '');
    return {
      title: t('inspector.profiler.evCacheDrop'),
      ...(reasonText ? { detail: reasonText } : {}),
    };
  }
  const skillMatch = /^Skill Loaded · (.+)$/.exec(ev.title);
  if (skillMatch) {
    return {
      title: t('inspector.profiler.evSkillLoaded', { name: skillMatch[1] }),
      ...(ev.detail ? { detail: ev.detail } : {}),
    };
  }
  const injMatch = /^Runtime Injection · (.+)$/.exec(ev.title);
  if (injMatch) {
    return {
      title: t('inspector.profiler.evInjection', { name: injMatch[1] }),
      ...(ev.detail ? { detail: ev.detail } : {}),
    };
  }
  return {
    title: ev.title,
    ...(ev.detail ? { detail: ev.detail } : {}),
  };
}

function parseParamsFromRawTool(raw: unknown): SessionContextToolParam[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const obj = raw as Record<string, unknown>;
  const fnObj =
    obj['function'] && typeof obj['function'] === 'object' && !Array.isArray(obj['function'])
      ? (obj['function'] as Record<string, unknown>)
      : obj;
  const parameters =
    fnObj['parameters'] && typeof fnObj['parameters'] === 'object' && !Array.isArray(fnObj['parameters'])
      ? (fnObj['parameters'] as Record<string, unknown>)
      : {};
  const props =
    parameters['properties'] && typeof parameters['properties'] === 'object' && !Array.isArray(parameters['properties'])
      ? (parameters['properties'] as Record<string, unknown>)
      : {};
  const required = new Set(
    Array.isArray(parameters['required'])
      ? parameters['required'].filter((v): v is string => typeof v === 'string')
      : [],
  );
  return Object.entries(props).map(([name, val]) => {
    const spec = val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : {};
    const typeLabel = typeof spec['type'] === 'string'
      ? spec['type']
      : Array.isArray(spec['type'])
        ? spec['type'].join(' | ')
        : 'unknown';
    const desc = typeof spec['description'] === 'string' ? spec['description'].trim() : undefined;
    return {
      name,
      type: typeLabel,
      required: required.has(name),
      ...(desc ? { description: desc } : {}),
    };
  });
}

function extractRawMessageModel(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const attrs = (raw as Record<string, unknown>)['attributes'];
  if (!attrs || typeof attrs !== 'object' || Array.isArray(attrs)) return undefined;
  const modelObj = (attrs as Record<string, unknown>)['model'];
  if (!modelObj || typeof modelObj !== 'object' || Array.isArray(modelObj)) return undefined;
  const modelId = (modelObj as Record<string, unknown>)['model'];
  return typeof modelId === 'string' && modelId.length > 0 ? modelId : undefined;
}

function itemFullText(item: SessionContextProfilerItem): string {
  if (item.parts.length > 0) {
    const joined = item.parts
      .map((part) => (typeof part.text === 'string' ? part.text : ''))
      .filter((txt) => txt.length > 0)
      .join('\n\n');
    if (joined.length > 0) return joined;
  }
  return item.preview;
}

function explicitMessageGroupKey(
  item: SessionContextProfilerItem,
  sequenceById?: ReadonlyMap<string, number>,
): string | undefined {
  const seq = sequenceById?.get(item.id);
  if (seq !== undefined) return `seq:${seq}`;
  const exSegMatch = /^(?:.+-)?msg-(\d+)-seg-\d+$/.exec(item.id);
  if (exSegMatch) return `exmsg:${exSegMatch[1]}`;
  const exMsgMatch = /^(?:.+)-msg-(\d+)$/.exec(item.id);
  if (exMsgMatch) return `exmsg:${exMsgMatch[1]}`;
  const kapMatch = /^message-(\d+)(?:-(?:part|call)-\d+)?$/.exec(item.id);
  if (kapMatch) return `kmsg:${kapMatch[1]}`;
  return undefined;
}

interface ConversationMessageGroup {
  isAssistant: boolean;
  items: SessionContextProfilerItem[];
}

function groupConversationItems(
  convItems: readonly SessionContextProfilerItem[],
  sequenceById?: ReadonlyMap<string, number>,
): ConversationMessageGroup[] {
  const groups: ConversationMessageGroup[] = [];
  let currentKey: string | undefined;

  for (const item of convItems) {
    const key = explicitMessageGroupKey(item, sequenceById);
    const prev = groups.at(-1);

    if (key !== undefined) {
      if (prev && currentKey === key) {
        prev.items.push(item);
      } else {
        currentKey = key;
        groups.push({ isAssistant: item.role === 'assistant', items: [item] });
      }
      continue;
    }

    currentKey = undefined;
    if (item.role === 'assistant' && prev?.isAssistant) {
      const prevHasReply = prev.items.some((it) => it.segment === 'reply' || !it.segment);
      const currIsReplyOrThink = item.segment === 'thinking' || item.segment === 'reply' || !item.segment;
      if (!prevHasReply || !currIsReplyOrThink) {
        prev.items.push(item);
        continue;
      }
    }
    groups.push({ isAssistant: item.role === 'assistant', items: [item] });
  }

  return groups;
}

function buildWireMessageFromGroup(group: ConversationMessageGroup): Record<string, unknown> {
  if (group.isAssistant) {
    const thinkChunks: string[] = [];
    const replyChunks: string[] = [];
    const toolCalls: Array<Record<string, unknown>> = [];

    for (const it of group.items) {
      if (it.segment === 'thinking') {
        const txt = itemFullText(it);
        if (txt) thinkChunks.push(txt);
      } else if (it.segment === 'tool_call') {
        const toolName = it.tool_meta?.tool_name || it.name || it.title;
        const argsVal = it.tool_meta?.args ?? (it.parts[0]?.kind === 'function' ? it.parts[0].data : it.preview);
        toolCalls.push({
          type: 'function',
          function: {
            name: toolName,
            arguments: typeof argsVal === 'string' ? argsVal : JSON.stringify(argsVal ?? {}),
          },
        });
      } else {
        const txt = itemFullText(it);
        if (txt) replyChunks.push(txt);
      }
    }

    const replyText = replyChunks.join('\n\n');
    const thinkText = thinkChunks.join('\n\n');
    return {
      role: 'assistant',
      ...(thinkText ? { reasoning_content: thinkText } : {}),
      content: replyText || null,
      ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
    };
  }

  const first = group.items[0]!;
  const content = group.items.map(itemFullText).filter(Boolean).join('\n\n');
  if (first.role === 'tool') {
    const toolName = first.tool_meta?.tool_name || first.name;
    return {
      role: 'tool',
      ...(toolName ? { name: toolName } : {}),
      content,
    };
  }
  return {
    role: 'user',
    ...(first.role !== 'user' ? { origin: first.role } : {}),
    ...(first.name ? { name: first.name } : {}),
    content,
  };
}

function buildSynthesizedWireBody(
  model: string | undefined,
  items: readonly SessionContextProfilerItem[],
  tools: readonly SessionContextToolAuditItem[],
  sequenceById?: ReadonlyMap<string, number>,
): Record<string, unknown> {
  const sysItem = items.find((it) => it.role === 'system');
  const systemText = sysItem ? itemFullText(sysItem) : '';
  const convItems = items.filter((it) => it.role !== 'system' && it.role !== 'definition');
  const msgGroups = groupConversationItems(convItems, sequenceById);
  const wireMessages = msgGroups.map(buildWireMessageFromGroup);
  const wireTools = tools.map((tl) => {
    const rawObj = tl.raw_schema && typeof tl.raw_schema === 'object' && !Array.isArray(tl.raw_schema)
      ? (tl.raw_schema as Record<string, unknown>)
      : {};
    if (Object.keys(rawObj).length > 0) return rawObj;
    return {
      type: 'function',
      function: {
        name: tl.name,
        description: tl.description,
      },
    };
  });

  return {
    ...(model ? { model } : {}),
    ...(systemText ? { system: systemText } : {}),
    messages: wireMessages,
    ...(wireTools.length > 0 ? { tools: wireTools } : {}),
  };
}

function deriveLifecycleEventsFromItems(
  items: readonly SessionContextProfilerItem[],
): SessionContextLifecycleEvent[] {
  const events: SessionContextLifecycleEvent[] = [];
  for (const item of items) {
    const exchangeId = item.entered_exchange_id ?? 'next';
    const seqFields = {
      ...(item.entered_seq !== undefined ? { seq: item.entered_seq } : {}),
      ...(item.entered_turn_id !== undefined ? { turn_id: item.entered_turn_id } : {}),
      ...(item.entered_step !== undefined ? { step: item.entered_step } : {}),
    };

    if (item.role === 'compaction') {
      events.push({
        id: `ev-cmp-${item.id}`,
        exchange_id: exchangeId,
        ...seqFields,
        kind: 'compaction',
        title: 'Context Window Compacted',
        ...(item.preview ? { detail: item.preview } : {}),
        tokens_delta: item.tokens,
      });
    } else if (item.role === 'skill') {
      events.push({
        id: `ev-skill-${item.id}`,
        exchange_id: exchangeId,
        ...seqFields,
        kind: 'skill',
        title: `Skill Loaded · ${item.name ?? 'skill'}`,
        ...(item.preview ? { detail: item.preview } : {}),
        tokens_delta: item.tokens,
      });
    } else if (item.role === 'reminder') {
      events.push({
        id: `ev-rem-${item.id}`,
        exchange_id: exchangeId,
        ...seqFields,
        kind: 'injection',
        title: `Runtime Injection · ${item.name ?? 'system'}`,
        ...(item.preview ? { detail: item.preview } : {}),
        tokens_delta: item.tokens,
      });
    }

    if (item.is_error) {
      events.push({
        id: `ev-err-${item.id}`,
        exchange_id: exchangeId,
        ...seqFields,
        kind: 'retry_or_recovery',
        title: 'HTTP Request Failed (attempt #1)',
        ...(item.preview ? { detail: item.preview } : {}),
      });
    }
  }
  return events;
}

export function enrichFallbackDetailWithItem(
  detail: SessionContextExchangeDetail,
  fetched: SessionContextItemDetail,
): SessionContextExchangeDetail {
  if (fetched.role === 'definition') {
    const rawObj = fetched.raw && typeof fetched.raw === 'object' ? (fetched.raw as Record<string, unknown>) : {};
    const fullDesc = typeof rawObj['description'] === 'string' ? rawObj['description'] : undefined;
    const params = parseParamsFromRawTool(fetched.raw);
    const nextTools = detail.tools.map((tl) =>
      tl.id === fetched.id
        ? {
            ...tl,
            ...(fullDesc ? { description: fullDesc } : {}),
            params,
            raw_schema: fetched.raw,
          }
        : tl,
    );
    return {
      ...detail,
      tools: nextTools,
      wire_body: buildSynthesizedWireBody(detail.exchange.model, detail.items, nextTools),
    };
  }

  const rawModel = extractRawMessageModel(fetched.raw);
  const enrichItem = (it: SessionContextProfilerItem): SessionContextProfilerItem =>
    it.id === fetched.id
      ? {
          ...it,
          ...(rawModel ? { model: rawModel } : {}),
          parts: fetched.parts,
        }
      : it;
  const nextItems = detail.items.map(enrichItem);
  const nextDelta = detail.delta
    ? {
        ...detail.delta,
        added_items: detail.delta.added_items.map(enrichItem),
      }
    : null;
  return {
    ...detail,
    items: nextItems,
    delta: nextDelta,
    wire_body: buildSynthesizedWireBody(detail.exchange.model, nextItems, detail.tools),
  };
}

export function enrichEntityWithFallbackItem(
  entity: InspectableEntity,
  fetched: SessionContextItemDetail,
): InspectableEntity {
  if (entity.kind === 'tool') {
    if (entity.tool.id !== fetched.id || fetched.role !== 'definition') return entity;
    const rawObj = fetched.raw && typeof fetched.raw === 'object' ? (fetched.raw as Record<string, unknown>) : {};
    const fullDesc = typeof rawObj['description'] === 'string' ? rawObj['description'] : undefined;
    const params = parseParamsFromRawTool(fetched.raw);
    return {
      kind: 'tool',
      tool: {
        ...entity.tool,
        ...(fullDesc ? { description: fullDesc } : {}),
        params,
        raw_schema: fetched.raw,
      },
    };
  }

  if (entity.item.id !== fetched.id || fetched.role === 'definition') return entity;
  const rawModel = extractRawMessageModel(fetched.raw);
  return {
    ...entity,
    item: {
      ...entity.item,
      ...(rawModel ? { model: rawModel } : {}),
      parts: fetched.parts,
    },
  };
}

function classifyToolFileOp(toolName: string): 'read' | 'write' | 'search' | null {
  const lower = toolName.toLowerCase();
  if (lower === 'read' || lower === 'readfile' || lower === 'read_file' || lower === 'readmediafile') {
    return 'read';
  }
  if (
    lower === 'write' ||
    lower === 'edit' ||
    lower === 'multiedit' ||
    lower === 'strreplace' ||
    lower === 'writefile' ||
    lower === 'str_replace'
  ) {
    return 'write';
  }
  if (lower === 'grep' || lower === 'glob' || lower === 'search') {
    return 'search';
  }
  return null;
}

function deriveFilesAndCommands(items: readonly SessionContextProfilerItem[]): {
  files: SessionContextFileActivity[];
  commands: SessionContextCommandActivity[];
} {
  const fileMap = new Map<string, SessionContextFileActivity>();
  const commands: SessionContextCommandActivity[] = [];

  for (const item of items) {
    const meta = item.tool_meta;
    if (!meta) continue;
    const isCall = item.role === 'assistant' && item.segment === 'tool_call';
    const isResult = item.role === 'tool';
    if (!isCall && !isResult) continue;

    if (meta.file_path) {
      const op = classifyToolFileOp(meta.tool_name);
      const entry = fileMap.get(meta.file_path) ?? {
        path: meta.file_path,
        operations: [],
        read_count: 0,
        write_count: 0,
        search_count: 0,
        tokens: 0,
      };
      if (isCall) {
        if (!entry.operations.includes(meta.tool_name)) entry.operations.push(meta.tool_name);
        if (op === 'read') entry.read_count += 1;
        else if (op === 'write') entry.write_count += 1;
        else if (op === 'search') entry.search_count += 1;
      }
      entry.tokens += item.tokens;
      fileMap.set(meta.file_path, entry);
    }

    if (meta.command && isResult) {
      commands.push({
        command: meta.command,
        exchange_id: item.entered_exchange_id ?? 'next',
        ...(item.entered_seq !== undefined ? { seq: item.entered_seq } : {}),
        ...(item.entered_turn_id !== undefined ? { turn_id: item.entered_turn_id } : {}),
        ...(item.entered_step !== undefined ? { step: item.entered_step } : {}),
        tokens: item.tokens,
        is_error: Boolean(item.is_error),
        ...(meta.duration_ms !== undefined ? { duration_ms: meta.duration_ms } : {}),
      });
    }
  }

  return {
    files: [...fileMap.values()].toSorted((a, b) => b.tokens - a.tokens),
    commands: commands.toSorted((a, b) => b.tokens - a.tokens),
  };
}

function sumItemTokens(items: readonly SessionContextProfilerItem[]): number {
  let total = 0;
  for (const it of items) total += it.tokens;
  return total;
}

function buildRoleGroupsForItems(
  baseStaticGroups: readonly SessionContextGroup[],
  convItems: readonly SessionContextProfilerItem[],
): SessionContextGroup[] {
  const counts = new Map<string, { count: number; tokens: number }>();
  for (const it of convItems) {
    const cur = counts.get(it.role) ?? { count: 0, tokens: 0 };
    cur.count += 1;
    cur.tokens += it.tokens;
    counts.set(it.role, cur);
  }
  const convGroups: SessionContextGroup[] = [];
  for (const role of CONTEXT_ROLE_ORDER) {
    if (role === 'system' || role === 'definition') continue;
    const entry = counts.get(role);
    if (entry && entry.count > 0) {
      convGroups.push({ role, count: entry.count, tokens: entry.tokens });
    }
  }
  return [...baseStaticGroups, ...convGroups];
}

function buildToolsForPrefix(
  baseTools: readonly SessionContextToolAuditItem[],
  convItems: readonly SessionContextProfilerItem[],
  extraCallItems: readonly SessionContextProfilerItem[] = [],
): {
  tools: SessionContextToolAuditItem[];
  toolsAudit: SessionContextExchangeDetail['tools_audit'];
} {
  const callCounts = new Map<string, number>();
  for (const it of [...convItems, ...extraCallItems]) {
    if (it.role === 'assistant' && it.segment === 'tool_call') {
      const name = it.tool_meta?.tool_name || it.name;
      if (name) callCounts.set(name, (callCounts.get(name) ?? 0) + 1);
    }
  }
  const tools = baseTools.map((tl) => ({
    ...tl,
    call_count: callCounts.get(tl.name) ?? 0,
  }));
  const totalToolTokens = tools.reduce((s, tl) => s + tl.tokens, 0);
  const unusedTools = tools.filter((tl) => tl.call_count === 0);
  const mcpTools = tools.filter((tl) => tl.source === 'mcp');
  return {
    tools,
    toolsAudit: {
      total_count: tools.length,
      total_tokens: totalToolTokens,
      unused_count: unusedTools.length,
      unused_tokens: unusedTools.reduce((s, tl) => s + tl.tokens, 0),
      mcp_count: mcpTools.length,
      mcp_tokens: mcpTools.reduce((s, tl) => s + tl.tokens, 0),
    },
  };
}

function summarizeAssistantGroupBrief(group: ConversationMessageGroup): {
  reply?: string;
  tool_calls_out?: number;
} {
  const toolCalls = group.items.filter((it) => it.segment === 'tool_call');
  if (toolCalls.length > 0) {
    const first = toolCalls[0]!;
    const label = first.title || first.name || 'tool';
    return {
      reply: toolCalls.length > 1 ? `${label} +${toolCalls.length - 1}` : label,
      tool_calls_out: toolCalls.length,
    };
  }
  const replyItem = group.items.find((it) => it.segment === 'reply' || !it.segment);
  const replyText = replyItem?.preview.trim();
  return replyText ? { reply: replyText.slice(0, 80) } : {};
}

export interface SynthesizedTimelineResult {
  list: SessionContextExchangesResponse;
  detail: SessionContextExchangeDetail;
  detailsById: Record<string, SessionContextExchangeDetail>;
}

export function expandUnrecordedSessionTimeline(
  baseList: SessionContextExchangesResponse,
  baseDetail: SessionContextExchangeDetail,
  sequenceById?: ReadonlyMap<string, number>,
): SynthesizedTimelineResult {
  const systemItems = baseDetail.items.filter((it) => it.role === 'system');
  const rawConvItems = baseDetail.items.filter((it) => it.role !== 'system' && it.role !== 'definition');
  const msgGroups = groupConversationItems(rawConvItems, sequenceById);
  const assistantGroupIndices = msgGroups.flatMap((g, idx) => (g.isAssistant ? [idx] : []));

  if (assistantGroupIndices.length < 2) {
    const singleEx = baseList.exchanges[0]!;
    const stampedConv = rawConvItems.map((it) => ({
      ...it,
      entered_exchange_id: it.entered_exchange_id ?? singleEx.id,
      ...(it.entered_seq === undefined && singleEx.seq !== undefined ? { entered_seq: singleEx.seq } : {}),
    }));
    const allItems = [...systemItems, ...stampedConv];
    const { files, commands } = deriveFilesAndCommands(allItems);
    const events = baseList.events.length > 0 ? baseList.events : deriveLifecycleEventsFromItems(allItems);
    const wireBody =
      baseDetail.wire_body ??
      buildSynthesizedWireBody(singleEx.model, allItems, baseDetail.tools, sequenceById);
    let responseMeta = baseDetail.response_meta;
    if (!responseMeta && assistantGroupIndices.length === 1 && singleEx.kind !== 'next') {
      const asstGroup = msgGroups[assistantGroupIndices[0]!]!;
      responseMeta = {
        usage: {
          input_tokens: singleEx.tokens.input,
          output_tokens: sumItemTokens(asstGroup.items),
        },
        assistant_message: buildWireMessageFromGroup(asstGroup),
      };
    }
    const enrichedDetail: SessionContextExchangeDetail = {
      ...baseDetail,
      items: allItems,
      files: baseDetail.files.length > 0 ? baseDetail.files : files,
      commands: baseDetail.commands.length > 0 ? baseDetail.commands : commands,
      wire_body: wireBody,
      ...(responseMeta ? { response_meta: responseMeta } : {}),
    };
    return {
      list: {
        ...baseList,
        events,
      },
      detail: enrichedDetail,
      detailsById: {
        [singleEx.id]: enrichedDetail,
      },
    };
  }

  const totalConvTokens = sumItemTokens(rawConvItems);
  const explicitStaticTokens = sumItemTokens(systemItems) + baseDetail.tools_audit.total_tokens;
  const calibratedBaseTokens =
    baseDetail.exchange.tokens.input > totalConvTokens
      ? baseDetail.exchange.tokens.input - totalConvTokens
      : explicitStaticTokens;
  const maxTokens = baseDetail.exchange.tokens.max;
  const fallbackModel = baseDetail.exchange.model;

  const staticGroups = baseDetail.exchange.groups.filter(
    (g) => g.role === 'system' || g.role === 'definition',
  );
  const resolvedStaticGroups: SessionContextGroup[] =
    staticGroups.length > 0
      ? staticGroups
      : [
          ...(systemItems.length > 0
            ? [{ role: 'system', count: systemItems.length, tokens: sumItemTokens(systemItems) }]
            : []),
          ...(baseDetail.tools.length > 0
            ? [{ role: 'definition', count: baseDetail.tools.length, tokens: baseDetail.tools_audit.total_tokens }]
            : []),
        ];

  const stampedGroups: ConversationMessageGroup[] = msgGroups.map((g) => ({
    isAssistant: g.isAssistant,
    items: g.items.map((it) => ({ ...it })),
  }));

  let turnId = 0;
  let stepInTurn = 0;
  const stepMeta: Array<{ seq: number; id: string; turnId: number; step: number }> = [];

  for (let s = 1; s <= assistantGroupIndices.length; s++) {
    const asstIdx = assistantGroupIndices[s - 1]!;
    const prevAsstIdx = s === 1 ? -1 : assistantGroupIndices[s - 2]!;
    const incomingStart = s === 1 ? 0 : prevAsstIdx + 1;
    const incomingSlice = stampedGroups.slice(incomingStart, asstIdx);
    const hasNewUserPrompt = incomingSlice.some((g) => g.items.some((it) => it.role === 'user'));
    if (s === 1 || hasNewUserPrompt) {
      turnId += 1;
      stepInTurn = 1;
    } else {
      stepInTurn += 1;
    }
    const id = `step-${s}`;
    stepMeta.push({ seq: s, id, turnId, step: stepInTurn });

    const enteredSlice = s === 1 ? incomingSlice : stampedGroups.slice(prevAsstIdx, asstIdx);
    for (const grp of enteredSlice) {
      for (const it of grp.items) {
        it.entered_exchange_id = id;
        it.entered_seq = s;
        it.entered_turn_id = turnId;
        it.entered_step = stepInTurn;
      }
    }
  }

  const lastAsstIdx = assistantGroupIndices.at(-1)!;
  for (let gIdx = lastAsstIdx; gIdx < stampedGroups.length; gIdx++) {
    for (const it of stampedGroups[gIdx]!.items) {
      it.entered_exchange_id = 'next';
      delete it.entered_seq;
      delete it.entered_turn_id;
      delete it.entered_step;
    }
  }

  const exchanges: SessionContextExchangeSummary[] = [];
  const detailsById: Record<string, SessionContextExchangeDetail> = {};

  let prevInputTokens = 0;
  let prevOutputTokens: number | undefined;
  let prevConvCount = 0;

  for (let s = 1; s <= assistantGroupIndices.length; s++) {
    const meta = stepMeta[s - 1]!;
    const asstIdx = assistantGroupIndices[s - 1]!;
    const prevAsstIdx = s === 1 ? -1 : assistantGroupIndices[s - 2]!;
    const prefixConvItems = stampedGroups.slice(0, asstIdx).flatMap((g) => g.items);
    const asstGroup = stampedGroups[asstIdx]!;
    const incomingGroups = stampedGroups.slice(prevAsstIdx + 1, asstIdx);

    const stepInputTokens = calibratedBaseTokens + sumItemTokens(prefixConvItems);
    const stepOutputTokens = sumItemTokens(asstGroup.items);
    const stepModel = asstGroup.items.find((it) => it.model)?.model ?? fallbackModel;

    const lastUserItem = incomingGroups
      .flatMap((g) => g.items)
      .filter((it) => it.role === 'user')
      .at(-1);
    const lastToolItem = incomingGroups
      .flatMap((g) => g.items)
      .filter((it) => it.role === 'tool')
      .at(-1);
    const asstBrief = summarizeAssistantGroupBrief(asstGroup);

    const deltaInput = s > 1 ? stepInputTokens - prevInputTokens : undefined;
    const isCompactionStep = incomingGroups.some((g) => g.items.some((it) => it.role === 'compaction'));

    const stepSummary: SessionContextExchangeSummary = {
      id: meta.id,
      seq: meta.seq,
      kind: isCompactionStep ? 'compaction' : 'turn',
      status: 'completed',
      attempt: 1,
      main_line: true,
      turn_id: meta.turnId,
      step: meta.step,
      ...(stepModel ? { model: stepModel } : {}),
      tokens: {
        input: stepInputTokens,
        measured: false,
        output: stepOutputTokens,
        ...(maxTokens !== undefined ? { max: maxTokens } : {}),
        ...(deltaInput !== undefined ? { delta_input: deltaInput } : {}),
      },
      groups: buildRoleGroupsForItems(resolvedStaticGroups, prefixConvItems),
      brief: {
        ...(lastUserItem?.preview ? { prompt: lastUserItem.preview.trim().slice(0, 80) } : {}),
        ...(lastToolItem?.title ? { entered: lastToolItem.title } : {}),
        ...asstBrief,
      },
    };

    const stepItems = [...systemItems, ...prefixConvItems];
    const { tools: stepTools, toolsAudit: stepToolsAudit } = buildToolsForPrefix(
      baseDetail.tools,
      prefixConvItems,
      asstGroup.items,
    );
    const { files: stepFiles, commands: stepCommands } = deriveFilesAndCommands([
      ...stepItems,
      ...asstGroup.items,
    ]);

    const stepDelta: SessionContextExchangeDelta | null =
      s === 1
        ? null
        : {
            previous_exchange_id: stepMeta[s - 2]!.id,
            previous_seq: stepMeta[s - 2]!.seq,
            previous_input_tokens: prevInputTokens,
            previous_output_tokens: prevOutputTokens ?? 0,
            current_input_tokens: stepInputTokens,
            net_delta_tokens: stepInputTokens - prevInputTokens,
            prefix_intact: !isCompactionStep,
            system_changed: null,
            added_items: prefixConvItems.slice(prevConvCount),
            removed_items: [],
            tools_added: [],
            tools_removed: [],
          };

    const responseMeta: SessionContextResponseMeta = {
      usage: {
        input_tokens: stepInputTokens,
        output_tokens: stepOutputTokens,
      },
      assistant_message: buildWireMessageFromGroup(asstGroup),
    };

    exchanges.push(stepSummary);
    detailsById[meta.id] = {
      exchange: stepSummary,
      tools_audit: stepToolsAudit,
      tools: stepTools,
      items: stepItems,
      delta: stepDelta,
      files: stepFiles,
      commands: stepCommands,
      suggestions: [],
      wire_body: buildSynthesizedWireBody(stepModel, stepItems, stepTools, sequenceById),
      response_meta: responseMeta,
    };

    prevInputTokens = stepInputTokens;
    prevOutputTokens = stepOutputTokens;
    prevConvCount = prefixConvItems.length;
  }

  const allStampedConv = stampedGroups.flatMap((g) => g.items);
  const allStampedItems = [...systemItems, ...allStampedConv];
  const lastStepMeta = stepMeta.at(-1)!;
  const nextInputTokens = baseDetail.exchange.tokens.input;
  const trailingAddedItems = allStampedConv.slice(prevConvCount);
  const lastTrailingTool = trailingAddedItems.filter((it) => it.role === 'tool').at(-1);

  const nextSummary: SessionContextExchangeSummary = {
    ...baseDetail.exchange,
    id: 'next',
    kind: 'next',
    status: 'preview',
    attempt: 1,
    main_line: true,
    tokens: {
      ...baseDetail.exchange.tokens,
      input: nextInputTokens,
      delta_input: nextInputTokens - prevInputTokens,
    },
    brief: {
      ...baseDetail.exchange.brief,
      ...(lastTrailingTool?.title ? { entered: lastTrailingTool.title } : {}),
    },
  };

  const { files: nextFiles, commands: nextCommands } = deriveFilesAndCommands(allStampedItems);
  const nextDelta: SessionContextExchangeDelta = {
    previous_exchange_id: lastStepMeta.id,
    previous_seq: lastStepMeta.seq,
    previous_input_tokens: prevInputTokens,
    previous_output_tokens: prevOutputTokens ?? 0,
    current_input_tokens: nextInputTokens,
    net_delta_tokens: nextInputTokens - prevInputTokens,
    prefix_intact: true,
    system_changed: null,
    added_items: trailingAddedItems,
    removed_items: [],
    tools_added: [],
    tools_removed: [],
  };

  const nextDetail: SessionContextExchangeDetail = {
    ...baseDetail,
    exchange: nextSummary,
    items: allStampedItems,
    delta: nextDelta,
    files: baseDetail.files.length > 0 ? baseDetail.files : nextFiles,
    commands: baseDetail.commands.length > 0 ? baseDetail.commands : nextCommands,
    wire_body:
      baseDetail.wire_body ??
      buildSynthesizedWireBody(nextSummary.model, allStampedItems, baseDetail.tools, sequenceById),
  };

  exchanges.push(nextSummary);
  detailsById['next'] = nextDetail;

  const events =
    baseList.events.length > 0 ? baseList.events : deriveLifecycleEventsFromItems(allStampedItems);

  return {
    list: {
      ...baseList,
      exchanges,
      events,
    },
    detail: nextDetail,
    detailsById,
  };
}

export function synthesizeFallbackFromItems(
  res: SessionContextItemsResponse,
): SynthesizedTimelineResult {
  const { summary } = res;
  const pendingCallsByTool = new Map<string, Record<string, unknown>[]>();
  const toolCallCounts = new Map<string, number>();
  const sequenceById = new Map<string, number>();

  const profilerItems: SessionContextProfilerItem[] = [];

  for (const item of res.items) {
    if (item.role === 'definition') continue;
    if (item.sequence !== undefined) {
      sequenceById.set(item.id, item.sequence);
    }

    let resolvedArgs: Record<string, unknown> | null = null;
    if (item.role === 'assistant' && item.segment === 'tool_call') {
      resolvedArgs = item.preview ? tryParseJsonRecord(item.preview.trim()) : null;
      if (item.name) {
        toolCallCounts.set(item.name, (toolCallCounts.get(item.name) ?? 0) + 1);
        if (resolvedArgs) {
          const queue = pendingCallsByTool.get(item.name) ?? [];
          queue.push(resolvedArgs);
          pendingCallsByTool.set(item.name, queue);
        }
      }
    } else if (item.role === 'tool' && item.name) {
      const queue = pendingCallsByTool.get(item.name);
      if (queue && queue.length > 0) {
        resolvedArgs = queue.shift() ?? null;
      } else if (item.preview) {
        resolvedArgs = tryParseJsonRecord(item.preview.trim());
      }
    }

    const filePath = resolvedArgs ? extractPathFromArgs(resolvedArgs) : undefined;
    const command = resolvedArgs ? extractCommandFromArgs(resolvedArgs) : undefined;
    const targetSummary = resolvedArgs ? summarizeArgsRecord(resolvedArgs) : '';
    const toolMeta =
      item.name && (resolvedArgs || item.segment === 'tool_call' || item.role === 'tool')
        ? {
            tool_name: item.name,
            ...(resolvedArgs ? { args: resolvedArgs } : {}),
            ...(filePath ? { file_path: filePath } : {}),
            ...(command ? { command } : {}),
          }
        : undefined;

    const computedTitle =
      item.name && targetSummary && (item.segment === 'tool_call' || item.role === 'tool')
        ? `${item.name} · ${targetSummary}`
        : (item.name || item.role);

    const itemModel = item.role === 'assistant' && summary.model ? summary.model : undefined;

    profilerItems.push({
      id: item.id,
      hash: item.id,
      role: item.role,
      ...(item.segment ? { segment: item.segment } : {}),
      ...(item.name ? { name: item.name } : {}),
      ...(itemModel ? { model: itemModel } : {}),
      title: computedTitle,
      preview: item.preview,
      tokens: item.tokens,
      has_media: item.has_media,
      entered_exchange_id: 'next',
      ...(toolMeta ? { tool_meta: toolMeta } : {}),
      parts: item.preview
        ? [
            item.segment === 'thinking'
              ? { kind: 'think' as const, text: item.preview, tokens: item.tokens }
              : item.segment === 'tool_call' && resolvedArgs
                ? { kind: 'function' as const, name: item.name, data: resolvedArgs, tokens: item.tokens }
                : { kind: 'text' as const, text: item.preview, tokens: item.tokens },
          ]
        : [],
    });
  }

  const tools: SessionContextToolAuditItem[] = res.tools.map((tool) => {
    const name = tool.name || tool.id;
    return {
      id: tool.id,
      name,
      source: name.includes('__') || name.includes(':') ? 'mcp' : 'builtin',
      tokens: tool.tokens,
      call_count: toolCallCounts.get(name) ?? 0,
      description: tool.preview,
      params: [],
      raw_schema: {},
    };
  });

  const { files, commands } = deriveFilesAndCommands(profilerItems);
  const mcpTools = tools.filter((tl) => tl.source === 'mcp');
  const unusedTools = tools.filter((tl) => tl.call_count === 0);
  const totalToolTokens = tools.reduce((s, tl) => s + tl.tokens, 0);

  const exchange: SessionContextExchangeSummary = {
    id: 'next',
    kind: 'next',
    status: 'preview',
    attempt: 1,
    main_line: true,
    ...(summary.model ? { model: summary.model } : {}),
    tokens: {
      input: summary.tokens.used,
      measured: false,
      ...(summary.tokens.max !== undefined ? { max: summary.tokens.max } : {}),
    },
    groups: summary.groups,
    brief: {},
  };

  const baseList: SessionContextExchangesResponse = {
    session_id: summary.session_id,
    agent_id: summary.agent_id,
    captured_at: summary.captured_at,
    legacy_history: res.items.some((i) => i.role === 'user' || i.role === 'assistant'),
    auxiliary_count: 0,
    exchanges: [exchange],
    events: [],
  };

  const baseDetail: SessionContextExchangeDetail = {
    exchange,
    tools_audit: {
      total_count: tools.length,
      total_tokens: totalToolTokens,
      unused_count: unusedTools.length,
      unused_tokens: unusedTools.reduce((s, tl) => s + tl.tokens, 0),
      mcp_count: mcpTools.length,
      mcp_tokens: mcpTools.reduce((s, tl) => s + tl.tokens, 0),
    },
    tools,
    items: profilerItems,
    delta: null,
    files,
    commands,
    suggestions: [],
  };

  return expandUnrecordedSessionTimeline(baseList, baseDetail, sequenceById);
}

export interface CacheBarBreakdown {
  measured: boolean;
  hitTokens: number;
  writeTokens: number;
  missTokens: number;
  isInitialPrefix: boolean;
  hitPct: number | null;
}

export function computeCacheBreakdownByExchange(
  exchanges: readonly SessionContextExchangeSummary[],
): Map<string, CacheBarBreakdown> {
  const anyMeasured = exchanges.some(
    (ex) => ex.kind !== 'next' && ex.tokens.cache_read !== undefined,
  );
  const out = new Map<string, CacheBarBreakdown>();
  let prevMain: SessionContextExchangeSummary | null = null;

  for (const ex of exchanges) {
    const total = Math.max(0, ex.tokens.input);
    if (anyMeasured && ex.kind !== 'next' && ex.tokens.cache_read !== undefined) {
      const hitTokens = Math.min(total, ex.tokens.cache_read);
      const writeTokens = Math.min(total - hitTokens, ex.tokens.cache_creation ?? 0);
      const missTokens = Math.max(0, total - hitTokens - writeTokens);
      out.set(ex.id, {
        measured: true,
        hitTokens,
        writeTokens,
        missTokens,
        isInitialPrefix: false,
        hitPct: total > 0 ? Math.round((hitTokens / total) * 1000) / 10 : null,
      });
    } else if (!prevMain) {
      out.set(ex.id, {
        measured: false,
        hitTokens: 0,
        writeTokens: total,
        missTokens: 0,
        isInitialPrefix: true,
        hitPct: 0,
      });
    } else {
      const isRewritten =
        ex.kind === 'compaction' ||
        (ex.kind !== 'next' && (ex.tokens.delta_input ?? 0) < -1000);
      const staticTok = ex.groups
        .filter((g) => g.role === 'system' || g.role === 'definition')
        .reduce((s, g) => s + g.tokens, 0);
      const hitTokens = isRewritten
        ? Math.min(total, staticTok)
        : Math.min(total, prevMain.tokens.input);
      const missTokens = Math.max(0, total - hitTokens);
      out.set(ex.id, {
        measured: false,
        hitTokens,
        writeTokens: 0,
        missTokens,
        isInitialPrefix: false,
        hitPct: total > 0 ? Math.round((hitTokens / total) * 1000) / 10 : null,
      });
    }

    if (ex.main_line && ex.kind !== 'next' && ex.status !== 'failed') {
      prevMain = ex;
    }
  }

  return out;
}

export function computeArbitraryExchangeDelta(
  baseDetail: SessionContextExchangeDetail,
  targetDetail: SessionContextExchangeDetail,
): SessionContextExchangeDelta {
  if (
    targetDetail.delta &&
    targetDetail.delta.previous_exchange_id === baseDetail.exchange.id
  ) {
    return targetDetail.delta;
  }

  const baseSys = baseDetail.items.find((it) => it.role === 'system');
  const currSys = targetDetail.items.find((it) => it.role === 'system');
  const baseSysTok = baseSys?.tokens ?? 0;
  const currSysTok = currSys?.tokens ?? 0;
  const sysChanged =
    baseSysTok !== currSysTok || (baseSys?.preview ?? '') !== (currSys?.preview ?? '');

  const baseToolNames = new Set(baseDetail.tools.map((tl) => tl.name));
  const currToolNames = new Set(targetDetail.tools.map((tl) => tl.name));
  const toolsAdded = targetDetail.tools
    .filter((tl) => !baseToolNames.has(tl.name))
    .map((tl) => ({ name: tl.name, source: tl.source, tokens: tl.tokens }));
  const toolsRemoved = baseDetail.tools
    .filter((tl) => !currToolNames.has(tl.name))
    .map((tl) => ({ name: tl.name, source: tl.source, tokens: tl.tokens }));

  const baseConv = baseDetail.items.filter(
    (it) => it.role !== 'system' && it.role !== 'definition',
  );
  const currConv = targetDetail.items.filter(
    (it) => it.role !== 'system' && it.role !== 'definition',
  );

  const prefixIntact =
    baseConv.length <= currConv.length &&
    baseConv.every((it, idx) => it.hash === currConv[idx]?.hash);

  let addedItems: SessionContextProfilerItem[];
  let removedItems: SessionContextProfilerItem[];

  if (prefixIntact) {
    addedItems = currConv.slice(baseConv.length);
    removedItems = [];
  } else {
    const baseHashCounts = new Map<string, number>();
    for (const it of baseConv) {
      baseHashCounts.set(it.hash, (baseHashCounts.get(it.hash) ?? 0) + 1);
    }
    addedItems = [];
    for (const it of currConv) {
      const rem = baseHashCounts.get(it.hash) ?? 0;
      if (rem > 0) {
        baseHashCounts.set(it.hash, rem - 1);
      } else {
        addedItems.push(it);
      }
    }

    const currHashCounts = new Map<string, number>();
    for (const it of currConv) {
      currHashCounts.set(it.hash, (currHashCounts.get(it.hash) ?? 0) + 1);
    }
    removedItems = [];
    for (const it of baseConv) {
      const rem = currHashCounts.get(it.hash) ?? 0;
      if (rem > 0) {
        currHashCounts.set(it.hash, rem - 1);
      } else {
        removedItems.push(it);
      }
    }
  }

  return {
    previous_exchange_id: baseDetail.exchange.id,
    ...(baseDetail.exchange.seq !== undefined
      ? { previous_seq: baseDetail.exchange.seq }
      : {}),
    previous_input_tokens: baseDetail.exchange.tokens.input,
    previous_output_tokens: baseDetail.exchange.tokens.output ?? 0,
    current_input_tokens: targetDetail.exchange.tokens.input,
    net_delta_tokens:
      targetDetail.exchange.tokens.input - baseDetail.exchange.tokens.input,
    prefix_intact: prefixIntact,
    system_changed: sysChanged
      ? { before_tokens: baseSysTok, after_tokens: currSysTok }
      : null,
    tools_added: toolsAdded,
    tools_removed: toolsRemoved,
    added_items: addedItems,
    removed_items: removedItems,
  };
}
