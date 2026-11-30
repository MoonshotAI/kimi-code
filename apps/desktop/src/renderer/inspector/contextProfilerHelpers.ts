import { getKimiWebApi } from '@moonshot-ai/app-client/client';
import { formatTokens } from '@moonshot-ai/app-core/lib';
import type {
  ReadRequestOptions,
  SessionContextExchangeDetail,
  SessionContextExchangeSummary,
  SessionContextExchangesResponse,
  SessionContextLifecycleEvent,
  SessionContextProfilerItem,
  SessionContextToolAuditItem,
  SessionContextToolsAuditSummary,
} from '@moonshot-ai/app-core/api';

export function useContextExchangeClient() {
  return {
    hasExchangeEndpoints(): boolean {
      const api = getKimiWebApi();
      return typeof api.getSessionContextExchanges === 'function';
    },
    listExchanges(
      sessionId: string,
      options?: ReadRequestOptions,
    ): Promise<SessionContextExchangesResponse> {
      return getKimiWebApi().getSessionContextExchanges(sessionId, undefined, options);
    },
    async getExchangeDetail(
      sessionId: string,
      exchangeId: string,
      options?: ReadRequestOptions,
    ): Promise<SessionContextExchangeDetail | null> {
      const api = getKimiWebApi();
      if (typeof api.getSessionContextExchangeDetail !== 'function') return null;
      return api.getSessionContextExchangeDetail(sessionId, exchangeId, undefined, options);
    },
  };
}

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
  | { kind: 'tool'; tool: SessionContextToolAuditItem }
  | {
      kind: 'tools';
      tools: readonly SessionContextToolAuditItem[];
      audit: SessionContextToolsAuditSummary;
      totalTokens: number;
      showCallCounts?: boolean;
      addedToolNames?: ReadonlySet<string>;
    };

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

export const MIN_STREAM_MS_FOR_TPS = 50;

export function formatDurationMs(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)}s`;
  const totalSecs = Math.round(ms / 1000);
  if (totalSecs < 3600) {
    const mins = Math.floor(totalSecs / 60);
    const secs = totalSecs % 60;
    return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  }
  const hours = Math.floor(totalSecs / 3600);
  const remMins = Math.floor((totalSecs % 3600) / 60);
  return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
}

export function exchangeDurationMs(ex: SessionContextExchangeSummary): number | null {
  const dur = ex.timing?.duration_ms;
  if (dur !== undefined && Number.isFinite(dur) && dur >= 0) return dur;
  const ttft = ex.timing?.ttft_ms;
  const stream = ex.timing?.stream_ms;
  if (
    ttft !== undefined &&
    stream !== undefined &&
    Number.isFinite(ttft) &&
    Number.isFinite(stream) &&
    ttft >= 0 &&
    stream >= 0
  ) {
    return ttft + stream;
  }
  return null;
}

export function exchangeTps(ex: SessionContextExchangeSummary): number | null {
  const streamMs = ex.timing?.stream_ms;
  const output = ex.tokens.output;
  if (
    streamMs === undefined ||
    !Number.isFinite(streamMs) ||
    streamMs < MIN_STREAM_MS_FOR_TPS ||
    output === undefined ||
    !Number.isFinite(output) ||
    output <= 0
  ) {
    return null;
  }
  return output / (streamMs / 1000);
}

export function formatTps(tps: number | null | undefined): string {
  if (tps === null || tps === undefined || !Number.isFinite(tps) || tps <= 0) return '—';
  return tps >= 100 ? `${Math.round(tps)}` : tps.toFixed(1);
}

export interface MetricSparklineSample {
  id: string;
  value: number;
}

export interface MetricSparklineGeometry {
  width: number;
  height: number;
  linePath: string;
  areaPath: string;
  activePoint: { x: number; y: number } | null;
}

function roundCoord(n: number): number {
  return Math.round(n * 100) / 100;
}

export function buildMetricSparkline(
  samples: readonly MetricSparklineSample[],
  activeId?: string | null,
  options?: { width?: number; height?: number; maxBuckets?: number },
): MetricSparklineGeometry | null {
  const valid = samples.filter((s) => Number.isFinite(s.value) && s.value >= 0);
  if (valid.length < 2) return null;

  const width = options?.width ?? 26;
  const height = options?.height ?? 12;
  const maxBuckets = Math.max(2, options?.maxBuckets ?? 14);
  const bucketCount = Math.min(valid.length, maxBuckets);

  const buckets: { value: number; isActive: boolean }[] = [];
  for (let b = 0; b < bucketCount; b += 1) {
    const start = Math.floor((b * valid.length) / bucketCount);
    const end = Math.max(start + 1, Math.floor(((b + 1) * valid.length) / bucketCount));
    let sum = 0;
    let isActive = false;
    for (let i = start; i < end; i += 1) {
      const item = valid[i]!;
      sum += item.value;
      if (activeId && item.id === activeId) isActive = true;
    }
    buckets.push({ value: sum / (end - start), isActive });
  }

  const padX = 2;
  const topY = 2.2;
  const bottomY = height - 1.8;
  const baselineY = height - 1;
  const usableW = Math.max(2, width - padX * 2);
  const usableH = Math.max(2, bottomY - topY);
  const peak = Math.max(...buckets.map((b) => b.value));

  const coords = buckets.map((b, idx) => {
    const x = roundCoord(padX + (idx / (buckets.length - 1)) * usableW);
    const ratio = peak > 0 ? Math.min(1, Math.max(0, b.value / peak)) : 0;
    const y = roundCoord(bottomY - ratio * usableH);
    return { x, y, isActive: b.isActive };
  });

  const lineParts = coords.map((pt, idx) => `${idx === 0 ? 'M' : 'L'}${pt.x} ${pt.y}`);
  const first = coords[0]!;
  const last = coords[coords.length - 1]!;
  const areaPath = [
    `M${first.x} ${roundCoord(baselineY)}`,
    ...coords.map((pt) => `L${pt.x} ${pt.y}`),
    `L${last.x} ${roundCoord(baselineY)}`,
    'Z',
  ].join(' ');

  const activeCoord = coords.find((pt) => pt.isActive) ?? null;

  return {
    width,
    height,
    linePath: lineParts.join(' '),
    areaPath,
    activePoint: activeCoord ? { x: activeCoord.x, y: activeCoord.y } : null,
  };
}

export interface SessionTelemetrySummary {
  requestCount: number;
  cacheSampleCount: number;
  cacheHitPct: number | null;
  totalCacheRead: number;
  totalCacheCreation: number;
  totalCacheEligibleInput: number;
  cacheBreakCount: number;
  ttftSampleCount: number;
  avgTtftMs: number | null;
  minTtftMs: number | null;
  maxTtftMs: number | null;
  tpsSampleCount: number;
  avgTps: number | null;
  minTps: number | null;
  maxTps: number | null;
  outputSampleCount: number;
  totalOutputTokens: number;
  totalInputTokens: number;
  durationSampleCount: number;
  totalDurationMs: number | null;
  hasAnyMetric: boolean;
}

export function computeSessionTelemetrySummary(
  exchanges: readonly SessionContextExchangeSummary[],
): SessionTelemetrySummary {
  const recorded = exchanges.filter((ex) => ex.kind !== 'next');
  let cacheSampleCount = 0;
  let totalCacheRead = 0;
  let totalCacheCreation = 0;
  let totalCacheEligibleInput = 0;
  let cacheBreakCount = 0;

  let ttftSampleCount = 0;
  let sumTtftMs = 0;
  let minTtftMs = Number.POSITIVE_INFINITY;
  let maxTtftMs = 0;

  let tpsSampleCount = 0;
  let sumStreamOutputTokens = 0;
  let sumStreamMs = 0;
  let minTps = Number.POSITIVE_INFINITY;
  let maxTps = 0;

  let outputSampleCount = 0;
  let totalOutputTokens = 0;
  let totalInputTokens = 0;

  let durationSampleCount = 0;
  let sumDurationMs = 0;

  for (const ex of recorded) {
    totalInputTokens += ex.tokens.input;
    if (ex.cache_break) cacheBreakCount += 1;

    if (ex.tokens.measured && ex.tokens.cache_read !== undefined && ex.tokens.input > 0) {
      cacheSampleCount += 1;
      totalCacheRead += ex.tokens.cache_read;
      totalCacheCreation += ex.tokens.cache_creation ?? 0;
      totalCacheEligibleInput += ex.tokens.input;
    }

    if (ex.tokens.output !== undefined && Number.isFinite(ex.tokens.output)) {
      outputSampleCount += 1;
      totalOutputTokens += ex.tokens.output;
    }

    const dur = exchangeDurationMs(ex);
    if (dur !== null) {
      durationSampleCount += 1;
      sumDurationMs += dur;
    }

    if (ex.status === 'completed') {
      const ttft = ex.timing?.ttft_ms;
      if (ttft !== undefined && Number.isFinite(ttft) && ttft >= 0) {
        ttftSampleCount += 1;
        sumTtftMs += ttft;
        if (ttft < minTtftMs) minTtftMs = ttft;
        if (ttft > maxTtftMs) maxTtftMs = ttft;
      }

      const tps = exchangeTps(ex);
      if (tps !== null && ex.timing?.stream_ms !== undefined && ex.tokens.output !== undefined) {
        tpsSampleCount += 1;
        sumStreamOutputTokens += ex.tokens.output;
        sumStreamMs += ex.timing.stream_ms;
        if (tps < minTps) minTps = tps;
        if (tps > maxTps) maxTps = tps;
      }
    }
  }

  const cacheHitPct =
    cacheSampleCount > 0 && totalCacheEligibleInput > 0
      ? Math.min(100, Math.round((totalCacheRead / totalCacheEligibleInput) * 100))
      : null;
  const avgTtftMs = ttftSampleCount > 0 ? sumTtftMs / ttftSampleCount : null;
  const avgTps =
    tpsSampleCount > 0 && sumStreamMs > 0 ? sumStreamOutputTokens / (sumStreamMs / 1000) : null;
  const totalDurationMs = durationSampleCount > 0 ? sumDurationMs : null;

  return {
    requestCount: recorded.length,
    cacheSampleCount,
    cacheHitPct,
    totalCacheRead,
    totalCacheCreation,
    totalCacheEligibleInput,
    cacheBreakCount,
    ttftSampleCount,
    avgTtftMs,
    minTtftMs: ttftSampleCount > 0 ? minTtftMs : null,
    maxTtftMs: ttftSampleCount > 0 ? maxTtftMs : null,
    tpsSampleCount,
    avgTps,
    minTps: tpsSampleCount > 0 ? minTps : null,
    maxTps: tpsSampleCount > 0 ? maxTps : null,
    outputSampleCount,
    totalOutputTokens,
    totalInputTokens,
    durationSampleCount,
    totalDurationMs,
    hasAnyMetric:
      cacheHitPct !== null ||
      avgTtftMs !== null ||
      avgTps !== null ||
      outputSampleCount > 0 ||
      totalDurationMs !== null,
  };
}

export function formatCompactArgValue(val: unknown): string {
  if (typeof val === 'string') return val.length > 260 ? `${val.slice(0, 257)}…` : val;
  if (typeof val === 'number' || typeof val === 'boolean' || val === null) return String(val);
  const encoded = JSON.stringify(val);
  if (!encoded) return '';
  return encoded.length > 260 ? `${encoded.slice(0, 257)}…` : encoded;
}

const PATH_LIKE_ARG_KEYS = new Set([
  'file_path',
  'path',
  'filePath',
  'target_file',
  'target_directory',
  'working_directory',
  'cwd',
]);

const PRIMARY_TARGET_KEYS = [
  'file_path',
  'path',
  'filePath',
  'target_file',
  'pattern',
  'glob_pattern',
  'query',
  'url',
  'skill',
  'subagent_type',
] as const;

const KNOWN_CONTEXT_ENVELOPE_TAGS = new Set([
  'system-reminder',
  'system_reminder',
  'reminder',
  'skill',
  'context',
  'hook-output',
  'user-prompt-submit-hook',
]);

export function splitDisplayPath(rawPath: string): { dir: string; base: string } {
  const trimmed = rawPath.trim();
  if (!trimmed) return { dir: '', base: '' };
  const normalizedEnd =
    trimmed.length > 1 && (trimmed.endsWith('/') || trimmed.endsWith('\\'))
      ? trimmed.slice(0, -1)
      : trimmed;
  const slashIdx = Math.max(normalizedEnd.lastIndexOf('/'), normalizedEnd.lastIndexOf('\\'));
  if (slashIdx < 0) return { dir: '', base: trimmed };
  return {
    dir: trimmed.slice(0, slashIdx + 1),
    base: trimmed.slice(slashIdx + 1),
  };
}

export function unwrapContextEnvelope(rawText: string): { tag?: string; body: string } {
  const trimmed = rawText.trim();
  const match = /^<([a-zA-Z][a-zA-Z0-9_-]*)(?:\s[^>]*)?>([\s\S]*?)<\/\1>$/.exec(trimmed);
  if (!match) return { body: rawText };
  const tagName = match[1]!;
  const inner = match[2]!;
  if (!KNOWN_CONTEXT_ENVELOPE_TAGS.has(tagName.toLowerCase())) {
    return { body: rawText };
  }
  if (inner.includes(`</${tagName}>`)) {
    return { body: rawText };
  }
  const cleanBody = inner.trim();
  if (!cleanBody) return { body: rawText };
  return { tag: tagName, body: cleanBody };
}

export interface StructuredArgField {
  key: string;
  kind: 'scalar' | 'path' | 'multiline' | 'json';
  scalarText?: string;
  blockText?: string;
  jsonValue?: unknown;
}

export type ClassifiedToolCall =
  | {
      kind: 'shell';
      toolName: string;
      command: string;
      description?: string;
      restFields: StructuredArgField[];
    }
  | {
      kind: 'diff';
      toolName: string;
      filePath?: string;
      oldText: string;
      newText: string;
      replaceAll: boolean;
      restFields: StructuredArgField[];
    }
  | {
      kind: 'write';
      toolName: string;
      filePath: string;
      content: string;
      restFields: StructuredArgField[];
    }
  | {
      kind: 'structured';
      toolName: string;
      targetField?: StructuredArgField;
      fields: StructuredArgField[];
      rawFallback?: unknown;
    };

function toStructuredArgField(key: string, val: unknown): StructuredArgField {
  if (val === null || typeof val === 'boolean' || typeof val === 'number') {
    return { key, kind: 'scalar', scalarText: String(val) };
  }
  if (typeof val === 'string') {
    if (!val.includes('\n') && PATH_LIKE_ARG_KEYS.has(key) && val.length <= 260) {
      return { key, kind: 'path', scalarText: val };
    }
    if (!val.includes('\n') && val.length <= 160) {
      return { key, kind: 'scalar', scalarText: val };
    }
    return { key, kind: 'multiline', blockText: val };
  }
  if (Array.isArray(val) && val.every((v) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')) {
    const inline = JSON.stringify(val);
    if (inline && inline.length <= 100) {
      return { key, kind: 'scalar', scalarText: inline };
    }
  }
  return { key, kind: 'json', jsonValue: val };
}

function resolveRawToolArgs(item: SessionContextProfilerItem): unknown {
  if (item.tool_meta?.args !== undefined) return item.tool_meta.args;
  const fnPart = item.parts.find((p) => p.kind === 'function');
  if (fnPart?.data !== undefined) return fnPart.data;
  return undefined;
}

export function classifyToolCallPayload(item: SessionContextProfilerItem): ClassifiedToolCall {
  const toolName = item.tool_meta?.tool_name || item.name || item.title;
  const rawArgs = resolveRawToolArgs(item);
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    return {
      kind: 'structured',
      toolName,
      fields: [],
      ...(rawArgs !== undefined ? { rawFallback: rawArgs } : {}),
    };
  }

  const record = rawArgs as Record<string, unknown>;
  const cmdKey = typeof record['command'] === 'string' ? 'command' : typeof record['cmd'] === 'string' ? 'cmd' : null;
  if (cmdKey !== null) {
    const command = record[cmdKey] as string;
    const description =
      typeof record['description'] === 'string' && record['description'].trim().length > 0
        ? record['description'].trim()
        : undefined;
    const restFields = Object.entries(record)
      .filter(([k]) => k !== cmdKey && k !== 'description')
      .map(([k, v]) => toStructuredArgField(k, v));
    return {
      kind: 'shell',
      toolName,
      command,
      ...(description ? { description } : {}),
      restFields,
    };
  }

  const oldKey = typeof record['old_string'] === 'string' ? 'old_string' : typeof record['old_str'] === 'string' ? 'old_str' : null;
  const newKey = typeof record['new_string'] === 'string' ? 'new_string' : typeof record['new_str'] === 'string' ? 'new_str' : null;
  if (oldKey !== null && newKey !== null) {
    const pathKey = ['path', 'file_path', 'filePath', 'target_file'].find((k) => typeof record[k] === 'string');
    const filePath = pathKey ? (record[pathKey] as string) : item.tool_meta?.file_path;
    const excluded = new Set<string>([oldKey, newKey, 'replace_all', ...(pathKey ? [pathKey] : [])]);
    const restFields = Object.entries(record)
      .filter(([k]) => !excluded.has(k))
      .map(([k, v]) => toStructuredArgField(k, v));
    return {
      kind: 'diff',
      toolName,
      ...(filePath ? { filePath } : {}),
      oldText: record[oldKey] as string,
      newText: record[newKey] as string,
      replaceAll: record['replace_all'] === true,
      restFields,
    };
  }

  const writeContentKey =
    typeof record['contents'] === 'string'
      ? 'contents'
      : typeof record['content'] === 'string'
        ? 'content'
        : null;
  const writePathKey = ['path', 'file_path', 'filePath', 'target_file'].find(
    (k) => typeof record[k] === 'string' && (record[k] as string).trim().length > 0,
  );
  if (writeContentKey !== null && writePathKey !== undefined) {
    const restFields = Object.entries(record)
      .filter(([k]) => k !== writeContentKey && k !== writePathKey)
      .map(([k, v]) => toStructuredArgField(k, v));
    return {
      kind: 'write',
      toolName,
      filePath: record[writePathKey] as string,
      content: record[writeContentKey] as string,
      restFields,
    };
  }

  const allFields = Object.entries(record).map(([k, v]) => toStructuredArgField(k, v));
  const targetIdx = allFields.findIndex(
    (f) =>
      (f.kind === 'path' || f.kind === 'scalar') &&
      (PRIMARY_TARGET_KEYS as readonly string[]).includes(f.key) &&
      Boolean(f.scalarText?.trim()),
  );
  if (targetIdx >= 0) {
    const targetField = allFields[targetIdx]!;
    const fields = allFields.filter((_, idx) => idx !== targetIdx);
    return { kind: 'structured', toolName, targetField, fields };
  }
  return { kind: 'structured', toolName, fields: allFields };
}

export interface ToolResultProvenance {
  toolName: string;
  command?: string;
  inlineFields: StructuredArgField[];
  extraFields: StructuredArgField[];
}

export function buildToolResultProvenance(item: SessionContextProfilerItem): ToolResultProvenance {
  const toolName = item.tool_meta?.tool_name || item.name || item.title;
  const rawArgs = resolveRawToolArgs(item);
  if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
    const record = rawArgs as Record<string, unknown>;
    const cmdKey =
      typeof record['command'] === 'string'
        ? 'command'
        : typeof record['cmd'] === 'string'
          ? 'cmd'
          : null;
    if (cmdKey !== null) {
      const command = (record[cmdKey] as string).trim();
      const extraFields = Object.entries(record)
        .filter(([k]) => k !== cmdKey)
        .map(([k, v]) => toStructuredArgField(k, v));
      return { toolName, command, inlineFields: [], extraFields };
    }

    const allFields = Object.entries(record).map(([k, v]) => toStructuredArgField(k, v));
    const inlineFields: StructuredArgField[] = [];
    const extraFields: StructuredArgField[] = [];
    for (const field of allFields) {
      if (
        (field.kind === 'path' || field.kind === 'scalar') &&
        inlineFields.length < 3 &&
        (field.scalarText?.length ?? 0) <= 180
      ) {
        inlineFields.push(field);
      } else {
        extraFields.push(field);
      }
    }
    return { toolName, inlineFields, extraFields };
  }

  if (item.tool_meta?.command) {
    return { toolName, command: item.tool_meta.command, inlineFields: [], extraFields: [] };
  }
  if (item.tool_meta?.file_path) {
    return {
      toolName,
      inlineFields: [{ key: 'file_path', kind: 'path', scalarText: item.tool_meta.file_path }],
      extraFields: [],
    };
  }
  return { toolName, inlineFields: [], extraFields: [] };
}

const NATIVE_LINE_NUM_RE = /^\s*\d+(?:\t|\s*→\s?|\s*\|\s?)/;

export function analyzeOutputLines(rawText: string): {
  lines: string[];
  hasNativeLineNumbers: boolean;
  formattedText: string;
} {
  if (!rawText) return { lines: [], hasNativeLineNumbers: false, formattedText: '' };
  let working = rawText;
  const trimmed = rawText.trim();
  if (
    !trimmed.includes('\n') &&
    trimmed.length > 60 &&
    ((trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']')))
  ) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') {
        working = JSON.stringify(parsed, null, 2);
      }
    } catch {}
  }
  const normalized = working.endsWith('\n') ? working.slice(0, -1) : working;
  const lines = normalized.split('\n');
  if (lines.length <= 1) {
    return { lines, hasNativeLineNumbers: false, formattedText: working };
  }
  const sample = lines.filter((line) => line.trim().length > 0).slice(0, 24);
  if (sample.length < 2) {
    return { lines, hasNativeLineNumbers: false, formattedText: working };
  }
  const hits = sample.filter((line) => NATIVE_LINE_NUM_RE.test(line)).length;
  return {
    lines,
    hasNativeLineNumbers: hits >= Math.ceil(sample.length * 0.7),
    formattedText: working,
  };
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

export interface HighlightSegment {
  text: string;
  match: boolean;
}

export function splitHighlightSegments(text: string, query: string): HighlightSegment[] {
  if (!text) return [];
  const q = query.trim();
  if (!q) return [{ text, match: false }];
  const escaped = q
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replaceAll('\\\\', '/')
    .replaceAll('/', '[\\\\/]');
  const re = new RegExp(escaped, 'gi');
  const out: HighlightSegment[] = [];
  let lastIdx = 0;
  for (;;) {
    const m = re.exec(text);
    if (!m || m[0].length === 0) break;
    if (m.index > lastIdx) {
      out.push({ text: text.slice(lastIdx, m.index), match: false });
    }
    out.push({ text: m[0], match: true });
    lastIdx = m.index + m[0].length;
  }
  if (out.length === 0) return [{ text, match: false }];
  if (lastIdx < text.length) {
    out.push({ text: text.slice(lastIdx), match: false });
  }
  return out;
}

export interface ExchangeBriefDigest {
  isTurnStart: boolean;
  turnNumber?: number;
  stepNumber?: number;
  turnTotalSteps: number;
  turnPrompt?: string;
  stepEntered?: string;
  stepEnteredKind?: 'tool_result' | 'injected' | 'compaction';
  outputKind: 'tool_call' | 'reply' | 'pending' | 'failed' | 'none';
  outputText?: string;
}

const TOOL_CALL_REPLY_RE = /^[A-Za-z0-9_.:-]+\([^)]*\)(?:,\s*[A-Za-z0-9_.:-]+\([^)]*\))*(?:\s*\+\d+)?$/;
const TOOL_CALL_LOOSE_HEAD_RE = /^[A-Za-z0-9_.:-]+(?:\([\s\S]*|\s*·\s*[\s\S]+)?(?:\s*\+\d+)?$/;
const INTERNAL_MSG_COUNT_RE = /^\d+\s+msgs\s*\(/i;
const COMPACTION_ENTERED_RE = /^(?:✂|Context compaction|Rewritten\b)/i;
const INJECTED_ENTERED_RE = /^(?:↳\s|Skill\s*·)/i;

function compactShellCommand(rawCmd: string, maxChars: number): string {
  let cmd = rawCmd.replace(/\\n/g, '; ').replace(/\s+/g, ' ').trim();
  const stripBannerRe = /^(?:(?:printf|echo)\s+(?:'[^']*'|"[^"]*"|\S+)\s*(?:;|&&)\s*)+/i;
  cmd = cmd.replace(stripBannerRe, '').trim();
  const stripCdRe = /^cd\s+(?:'[^']*'|"[^"]*"|[^;&|]+)\s*&&\s*/i;
  cmd = cmd.replace(stripCdRe, '').trim();
  return truncateBriefSnippet(cmd || rawCmd, maxChars);
}

function compactPathOrTarget(toolName: string, rawTarget: string): string {
  const trimmed = rawTarget.trim();
  if (!trimmed) return '';
  const lower = toolName.toLowerCase();
  if (lower === 'bash' || lower === 'shell' || lower === 'exec' || lower === 'run_terminal_cmd') {
    return compactShellCommand(trimmed, 42);
  }
  if (/^[~./\\]|[/\\]/.test(trimmed) && !trimmed.includes(' ')) {
    const parts = trimmed.split(/[\\/]+/).filter(Boolean);
    const tail = parts.length <= 2 ? trimmed : parts.slice(-2).join('/');
    return truncateBriefSnippet(tail, 42);
  }
  return truncateBriefSnippet(trimmed, 42);
}

export function formatConciseToolBrief(raw: string): string {
  let rest = raw.trim();
  if (!rest) return '';
  let extraCount = 0;
  const plusMatch = /\s+\+(\d+)$/.exec(rest);
  if (plusMatch) {
    extraCount = Number(plusMatch[1]);
    rest = rest.slice(0, plusMatch.index).trim();
  }

  const dotMatch = /^([A-Za-z0-9_.:-]+)\s*·\s*(.+)$/.exec(rest);
  if (dotMatch) {
    const toolName = dotMatch[1]!;
    const target = compactPathOrTarget(toolName, dotMatch[2]!);
    const base = target ? `${toolName} · ${target}` : toolName;
    return extraCount > 0 ? `${base} +${extraCount}` : base;
  }

  const calls: Array<{ name: string; arg: string }> = [];
  let cursor = 0;
  while (cursor < rest.length) {
    while (cursor < rest.length && (rest[cursor] === ',' || rest[cursor] === ' ')) cursor += 1;
    const nameMatch = /^([A-Za-z0-9_.:-]+)/.exec(rest.slice(cursor));
    if (!nameMatch) break;
    const name = nameMatch[1]!;
    cursor += name.length;
    if (rest[cursor] === '(') {
      let depth = 0;
      const start = cursor + 1;
      let end = rest.length;
      let quote: string | null = null;
      for (let i = cursor; i < rest.length; i += 1) {
        const ch = rest[i]!;
        if (quote) {
          if (ch === quote && rest[i - 1] !== '\\') quote = null;
          continue;
        }
        if (ch === "'" || ch === '"') {
          quote = ch;
          continue;
        }
        if (ch === '(') depth += 1;
        else if (ch === ')') {
          depth -= 1;
          if (depth === 0) {
            end = i;
            cursor = i + 1;
            break;
          }
        }
        if (i === rest.length - 1) {
          end = rest.length;
          cursor = rest.length;
        }
      }
      calls.push({ name, arg: rest.slice(start, end) });
    } else {
      calls.push({ name, arg: '' });
    }
  }

  if (calls.length === 0) return truncateBriefSnippet(raw, 48);
  const first = calls[0]!;
  const target = compactPathOrTarget(first.name, first.arg);
  const base = target ? `${first.name} · ${target}` : first.name;
  const totalExtra = extraCount + Math.max(0, calls.length - 1);
  return totalExtra > 0 ? `${base} +${totalExtra}` : base;
}

export function resolveStepEnteredLabel(
  digest: Pick<ExchangeBriefDigest, 'stepEnteredKind'> | undefined,
  t: TranslateFn,
): string {
  if (digest?.stepEnteredKind === 'injected') {
    return t('inspector.profiler.briefInjected');
  }
  if (digest?.stepEnteredKind === 'compaction') {
    return t('inspector.profiler.briefCompaction');
  }
  return t('inspector.profiler.briefPrevResult');
}

function isDuplicatePromptEntered(prompt: string, entered: string): boolean {
  const normP = prompt.replace(/\s+/g, ' ').replace(/(?:…|\.\.\.)$/, '').trim();
  const normE = entered.replace(/\s+/g, ' ').replace(/(?:…|\.\.\.)$/, '').trim();
  const len = Math.min(24, normP.length, normE.length);
  if (len === 0) return false;
  return normP.startsWith(normE.slice(0, len)) || normE.startsWith(normP.slice(0, len));
}

export function truncateBriefSnippet(text: string, maxChars: number): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (compact.length <= maxChars) return compact;
  return `${compact.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

export function buildExchangeBriefDigests(
  exchanges: readonly SessionContextExchangeSummary[],
): Map<string, ExchangeBriefDigest> {
  const stepCountsByTurn = new Map<number, number>();
  for (const ex of exchanges) {
    if (ex.kind === 'next' || ex.turn_id === undefined) continue;
    const prevMax = stepCountsByTurn.get(ex.turn_id) ?? 0;
    stepCountsByTurn.set(ex.turn_id, Math.max(prevMax, ex.step ?? prevMax + 1));
  }

  const out = new Map<string, ExchangeBriefDigest>();
  let lastMainTurnId: number | undefined;
  let inheritedPrompt: string | undefined;

  for (const ex of exchanges) {
    const ownPrompt = ex.brief?.prompt?.trim() || undefined;
    if (ownPrompt) inheritedPrompt = ownPrompt;
    const effectivePrompt = ownPrompt ?? inheritedPrompt;

    const isTurnStart =
      ex.kind === 'turn' &&
      (ex.step === 1 ||
        (ex.step === undefined && ex.turn_id !== undefined && ex.turn_id !== lastMainTurnId) ||
        (ex.turn_id === undefined && lastMainTurnId === undefined && ex.seq === 1));

    if (ex.kind !== 'next' && ex.turn_id !== undefined) {
      lastMainTurnId = ex.turn_id;
    }

    const rawEntered = ex.brief?.entered?.trim() || undefined;
    let stepEntered: string | undefined;
    let stepEnteredKind: ExchangeBriefDigest['stepEnteredKind'];
    if (rawEntered && !INTERNAL_MSG_COUNT_RE.test(rawEntered)) {
      if (ex.kind === 'compaction' || !effectivePrompt || !isDuplicatePromptEntered(effectivePrompt, rawEntered)) {
        stepEntered = rawEntered;
        if (ex.kind === 'compaction' || COMPACTION_ENTERED_RE.test(rawEntered)) {
          stepEnteredKind = 'compaction';
        } else if (INJECTED_ENTERED_RE.test(rawEntered)) {
          stepEnteredKind = 'injected';
        } else {
          stepEnteredKind = 'tool_result';
        }
      }
    }

    const rawReply = ex.brief?.reply?.trim() || undefined;
    let outputKind: ExchangeBriefDigest['outputKind'] = 'none';
    let outputText: string | undefined;
    if (ex.kind === 'next') {
      outputKind = 'pending';
      outputText = stepEntered;
    } else if (rawReply) {
      const hasToolFinish =
        ex.finish_reason === 'tool_calls' || ex.finish_reason === 'tool_use';
      const isToolCall =
        TOOL_CALL_REPLY_RE.test(rawReply) ||
        (hasToolFinish && TOOL_CALL_LOOSE_HEAD_RE.test(rawReply));
      outputKind = isToolCall ? 'tool_call' : 'reply';
      outputText = isToolCall ? formatConciseToolBrief(rawReply) : rawReply;
    } else if (ex.status === 'failed') {
      outputKind = 'failed';
      outputText = ex.error?.message;
    }

    const effectiveTurnNumber = ex.turn_id ?? (ex.kind === 'next' ? lastMainTurnId : undefined);

    out.set(ex.id, {
      isTurnStart,
      ...(effectiveTurnNumber !== undefined ? { turnNumber: effectiveTurnNumber } : {}),
      ...(ex.step !== undefined ? { stepNumber: ex.step } : {}),
      turnTotalSteps: effectiveTurnNumber !== undefined ? (stepCountsByTurn.get(effectiveTurnNumber) ?? 1) : 1,
      ...(effectivePrompt ? { turnPrompt: effectivePrompt } : {}),
      ...(stepEntered ? { stepEntered } : {}),
      ...(stepEnteredKind ? { stepEnteredKind } : {}),
      outputKind,
      ...(outputText ? { outputText } : {}),
    });
  }

  return out;
}

export type ContextTocAnchor =
  | { kind: 'chapter'; chapterId: string }
  | { kind: 'seq'; seq: number; exchangeId: string }
  | { kind: 'exchange'; exchangeId: string };

export interface ContextTimelineChapter {
  id: string;
  kind: 'prefix' | 'compaction' | 'turn';
  turnId?: number;
  label: string;
  shortLabel: string;
  promptSnippet?: string;
  seqStart?: number;
  seqEnd?: number;
  seqRangeLabel?: string;
  exchangeIds: string[];
  targetExchangeId?: string;
  itemIds: string[];
  firstItemId?: string;
  tokens: number;
  sharePct: number;
  hasCacheBreak: boolean;
  cacheBreakReason?: NonNullable<SessionContextExchangeSummary['cache_break']>['reason'];
  dominantRole: string;
  model?: string;
  modelChanged?: boolean;
  cacheHitPct?: number;
  cacheReadTokens?: number;
  cacheEligibleTokens?: number;
  ttftMs?: number;
  avgTps?: number;
  stepCount?: number;
}

export interface BuildTimelineChaptersInput {
  systemItems: readonly SessionContextProfilerItem[];
  toolsTokens: number;
  toolsCount: number;
  streamItems: readonly SessionContextProfilerItem[];
  exchanges: readonly SessionContextExchangeSummary[];
  totalInputTokens: number;
  prefixLabel: string;
  prefixSubLabel?: string;
  compactionLabel: string;
  compactionShortLabel: string;
  nextShortLabel: string;
  turnLabel: (turnId: number) => string;
  turnShortLabel: (turnId: number) => string;
}

function cleanPromptPreviewNoise(raw: string): string {
  return raw
    .replace(/<system-reminder\b[^>]*>[\s\S]*?<\/system-reminder>/gi, ' ')
    .replace(/^<system-reminder\b[\s\S]*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildContextTimelineChapters(
  input: BuildTimelineChaptersInput,
): ContextTimelineChapter[] {
  const {
    systemItems,
    toolsTokens,
    toolsCount,
    streamItems,
    exchanges,
    totalInputTokens,
    prefixLabel,
    prefixSubLabel,
    compactionLabel,
    compactionShortLabel,
    nextShortLabel,
    turnLabel,
    turnShortLabel,
  } = input;

  const chapters: ContextTimelineChapter[] = [];
  const denom = Math.max(1, totalInputTokens);

  const exById = new Map<string, SessionContextExchangeSummary>();
  const exBySeq = new Map<number, SessionContextExchangeSummary>();
  const exsByTurn = new Map<number, SessionContextExchangeSummary[]>();
  for (const ex of exchanges) {
    exById.set(ex.id, ex);
    if (ex.seq !== undefined) exBySeq.set(ex.seq, ex);
    if (ex.turn_id !== undefined && ex.kind !== 'next') {
      const bucket = exsByTurn.get(ex.turn_id) ?? [];
      bucket.push(ex);
      exsByTurn.set(ex.turn_id, bucket);
    }
  }

  const sysTokens = systemItems.reduce((sum, it) => sum + Math.max(0, it.tokens), 0);
  const prefixTotal = sysTokens + Math.max(0, toolsTokens);
  if (systemItems.length > 0 || toolsCount > 0 || prefixTotal > 0) {
    const prefixItemIds = systemItems.map((it) => it.id);
    const firstId = systemItems[0]?.id ?? (toolsCount > 0 ? '__tools__' : undefined);
    chapters.push({
      id: 'prefix',
      kind: 'prefix',
      label: prefixLabel,
      shortLabel: prefixLabel,
      ...(prefixSubLabel ? { promptSnippet: prefixSubLabel } : {}),
      exchangeIds: exchanges[0] ? [exchanges[0].id] : [],
      ...(exchanges[0] ? { targetExchangeId: exchanges[0].id } : {}),
      itemIds: prefixItemIds,
      ...(firstId ? { firstItemId: firstId } : {}),
      tokens: prefixTotal,
      sharePct: Math.max(1, Math.round((prefixTotal / denom) * 100)),
      hasCacheBreak: false,
      dominantRole: toolsTokens >= sysTokens ? 'definition' : 'system',
    });
  }

  interface MutableBucket {
    key: string;
    kind: 'compaction' | 'turn';
    turnId?: number;
    items: SessionContextProfilerItem[];
    closingItemIds: Set<string>;
    hasUserItem: boolean;
  }

  const buckets: MutableBucket[] = [];
  let syntheticTurn = 0;

  for (const item of streamItems) {
    if (item.role === 'compaction') {
      const prev = buckets.at(-1);
      if (prev && prev.kind === 'compaction') {
        prev.items.push(item);
      } else {
        buckets.push({
          key: `compaction-${buckets.length}`,
          kind: 'compaction',
          items: [item],
          closingItemIds: new Set(),
          hasUserItem: false,
        });
      }
      continue;
    }

    const matchedEx =
      (item.entered_exchange_id ? exById.get(item.entered_exchange_id) : undefined) ??
      (item.entered_seq !== undefined ? exBySeq.get(item.entered_seq) : undefined);
    const explicitTurn = item.entered_turn_id ?? matchedEx?.turn_id;

    const prev = buckets.at(-1);
    if (
      explicitTurn !== undefined &&
      prev?.kind === 'turn' &&
      prev.turnId !== undefined &&
      explicitTurn !== prev.turnId &&
      item.role === 'assistant'
    ) {
      prev.items.push(item);
      prev.closingItemIds.add(item.id);
      continue;
    }

    let resolvedTurn: number;
    if (explicitTurn !== undefined) {
      resolvedTurn = explicitTurn;
      if (resolvedTurn > syntheticTurn) syntheticTurn = resolvedTurn;
    } else {
      if (item.role === 'user') {
        const cleaned = cleanPromptPreviewNoise(item.preview);
        if (!prev || prev.kind !== 'turn' || (prev.hasUserItem && cleaned.length > 0)) {
          syntheticTurn += 1;
        }
      } else if (syntheticTurn === 0) {
        syntheticTurn = 1;
      }
      resolvedTurn = syntheticTurn;
    }

    const key = `turn-${resolvedTurn}`;
    if (prev && prev.key === key) {
      prev.items.push(item);
      if (item.role === 'user' && cleanPromptPreviewNoise(item.preview).length > 0) {
        prev.hasUserItem = true;
      }
    } else {
      buckets.push({
        key,
        kind: 'turn',
        turnId: resolvedTurn,
        items: [item],
        closingItemIds: new Set(),
        hasUserItem:
          item.role === 'user' && cleanPromptPreviewNoise(item.preview).length > 0,
      });
    }
  }

  const rawTurnIds = buckets
    .filter((b) => b.kind === 'turn' && b.turnId !== undefined)
    .map((b) => b.turnId!);
  const turnDisplayOffset =
    rawTurnIds.length > 0 && Math.min(...rawTurnIds) === 0 ? 1 : 0;

  let prevTurnModel: string | undefined;

  for (const bucket of buckets) {
    const tokSum = bucket.items.reduce((sum, it) => sum + Math.max(0, it.tokens), 0);
    const roleTotals = new Map<string, number>();
    let userSnippet: string | undefined;
    let fallbackRawUserSnippet: string | undefined;
    const seqs: number[] = [];
    const exIdSet = new Set<string>();
    let hasNext = false;

    for (const it of bucket.items) {
      roleTotals.set(it.role, (roleTotals.get(it.role) ?? 0) + Math.max(0, it.tokens));
      if (it.role === 'user' && it.preview.trim()) {
        if (!fallbackRawUserSnippet) {
          fallbackRawUserSnippet = truncateBriefSnippet(it.preview, 28);
        }
        const cleaned = cleanPromptPreviewNoise(it.preview);
        if (!userSnippet && cleaned) {
          userSnippet = truncateBriefSnippet(cleaned, 28);
        }
      }
      if (!bucket.closingItemIds.has(it.id)) {
        if (it.entered_seq !== undefined) seqs.push(it.entered_seq);
        if (it.entered_exchange_id) {
          exIdSet.add(it.entered_exchange_id);
          if (it.entered_exchange_id === 'next') hasNext = true;
        }
      }
    }

    if (bucket.kind === 'turn' && bucket.turnId !== undefined) {
      const turnExs = exsByTurn.get(bucket.turnId) ?? [];
      for (const tex of turnExs) {
        exIdSet.add(tex.id);
        if (tex.seq !== undefined) seqs.push(tex.seq);
        if (!userSnippet && tex.brief?.prompt?.trim()) {
          const cleanedBrief = cleanPromptPreviewNoise(tex.brief.prompt);
          if (cleanedBrief) {
            userSnippet = truncateBriefSnippet(cleanedBrief, 28);
          }
        }
      }
    }
    if (!userSnippet && fallbackRawUserSnippet) {
      userSnippet = fallbackRawUserSnippet;
    }

    let dominantRole = bucket.kind === 'compaction' ? 'compaction' : 'user';
    let bestRoleTok = -1;
    for (const [role, rTok] of roleTotals) {
      if (rTok > bestRoleTok) {
        bestRoleTok = rTok;
        dominantRole = role;
      }
    }

    const minSeq = seqs.length > 0 ? Math.min(...seqs) : undefined;
    const maxSeq = seqs.length > 0 ? Math.max(...seqs) : undefined;
    let seqRangeLabel: string | undefined;
    if (minSeq !== undefined && maxSeq !== undefined) {
      seqRangeLabel = minSeq === maxSeq ? `#${minSeq}` : `#${minSeq}–#${maxSeq}`;
    } else if (hasNext) {
      seqRangeLabel = nextShortLabel;
    }

    const exchangeIds = [...exIdSet];
    const chapterExIdSet = new Set<string>();
    for (const id of exchangeIds) {
      const ex = exById.get(id);
      if (!ex || ex.kind === 'next') continue;
      if (
        bucket.kind === 'turn' &&
        bucket.turnId !== undefined &&
        ex.turn_id !== undefined &&
        ex.turn_id !== bucket.turnId
      ) {
        continue;
      }
      chapterExIdSet.add(ex.id);
    }
    for (const s of seqs) {
      const ex = exBySeq.get(s);
      if (!ex || ex.kind === 'next') continue;
      if (
        bucket.kind === 'turn' &&
        bucket.turnId !== undefined &&
        ex.turn_id !== undefined &&
        ex.turn_id !== bucket.turnId
      ) {
        continue;
      }
      chapterExIdSet.add(ex.id);
    }
    const chapterExs = exchanges.filter((ex) => chapterExIdSet.has(ex.id));

    const fallbackItemModel = bucket.items
      .toReversed()
      .find((it) => it.role === 'assistant' && it.model)?.model;
    const rawModel = chapterExs.at(-1)?.model ?? fallbackItemModel;
    const firstChapterEx = chapterExs[0];
    const firstExIdx = firstChapterEx ? exchanges.indexOf(firstChapterEx) : -1;
    const priorExchangeModel =
      firstExIdx > 0 ? exchanges[firstExIdx - 1]?.model : undefined;
    const refPrevModel = prevTurnModel ?? priorExchangeModel;
    let modelChanged = chapterExs.some((ex) => ex.cache_break?.reason === 'model_changed');
    if (bucket.kind === 'turn' && rawModel) {
      if (refPrevModel !== undefined && refPrevModel !== rawModel) {
        modelChanged = true;
      }
      prevTurnModel = rawModel;
    }

    let sumCacheRead = 0;
    let sumCacheEligible = 0;
    let sumTtftMs = 0;
    let ttftCount = 0;
    let sumOutTokens = 0;
    let sumStreamMs = 0;
    let cacheBreakReason:
      | NonNullable<SessionContextExchangeSummary['cache_break']>['reason']
      | undefined;

    for (const ex of chapterExs) {
      if (!cacheBreakReason && ex.cache_break?.reason) {
        cacheBreakReason = ex.cache_break.reason;
      }
      if (ex.tokens.measured && ex.tokens.cache_read !== undefined && ex.tokens.input > 0) {
        sumCacheRead += ex.tokens.cache_read;
        sumCacheEligible += ex.tokens.input;
      }
      if (ex.status === 'completed' && ex.timing?.ttft_ms !== undefined) {
        sumTtftMs += ex.timing.ttft_ms;
        ttftCount += 1;
      }
      if (
        ex.status === 'completed' &&
        ex.tokens.measured &&
        ex.tokens.output !== undefined &&
        ex.tokens.output > 0 &&
        ex.timing?.duration_ms !== undefined
      ) {
        const streamMs =
          ex.timing.ttft_ms !== undefined
            ? ex.timing.duration_ms - ex.timing.ttft_ms
            : ex.timing.duration_ms;
        if (streamMs >= 50) {
          sumOutTokens += ex.tokens.output;
          sumStreamMs += streamMs;
        }
      }
    }

    const cacheHitPct =
      sumCacheEligible > 0
        ? Math.min(100, Math.round((sumCacheRead / sumCacheEligible) * 100))
        : undefined;
    const ttftMs = ttftCount > 0 ? sumTtftMs / ttftCount : undefined;
    const avgTps = sumStreamMs > 0 ? sumOutTokens / (sumStreamMs / 1000) : undefined;
    const stepCount = chapterExs.length > 0 ? chapterExs.length : undefined;

    const hasCacheBreak =
      Boolean(cacheBreakReason) ||
      exchangeIds.some((id) => Boolean(exById.get(id)?.cache_break)) ||
      seqs.some((s) => Boolean(exBySeq.get(s)?.cache_break));

    const targetExchangeId =
      chapterExs.at(-1)?.id ??
      exchangeIds.at(-1) ??
      (maxSeq !== undefined ? exBySeq.get(maxSeq)?.id : undefined);

    if (bucket.kind === 'compaction') {
      chapters.push({
        id: bucket.key,
        kind: 'compaction',
        label: compactionLabel,
        shortLabel: compactionShortLabel,
        ...(seqRangeLabel ? { seqRangeLabel } : {}),
        exchangeIds,
        ...(targetExchangeId ? { targetExchangeId } : {}),
        itemIds: bucket.items.map((it) => it.id),
        ...(bucket.items[0] ? { firstItemId: bucket.items[0].id } : {}),
        tokens: tokSum,
        sharePct: Math.max(1, Math.round((tokSum / denom) * 100)),
        hasCacheBreak,
        ...(cacheBreakReason ? { cacheBreakReason } : {}),
        dominantRole: 'compaction',
        ...(rawModel ? { model: rawModel } : {}),
        ...(cacheHitPct !== undefined ? { cacheHitPct } : {}),
        ...(sumCacheEligible > 0
          ? { cacheReadTokens: sumCacheRead, cacheEligibleTokens: sumCacheEligible }
          : {}),
        ...(ttftMs !== undefined ? { ttftMs } : {}),
        ...(avgTps !== undefined ? { avgTps } : {}),
        ...(stepCount !== undefined ? { stepCount } : {}),
      });
      continue;
    }

    const rawTid = bucket.turnId ?? 1;
    const displayTid = rawTid + turnDisplayOffset;
    chapters.push({
      id: bucket.key,
      kind: 'turn',
      turnId: rawTid,
      label: turnLabel(displayTid),
      shortLabel: turnShortLabel(displayTid),
      ...(userSnippet ? { promptSnippet: userSnippet } : {}),
      ...(minSeq !== undefined ? { seqStart: minSeq } : {}),
      ...(maxSeq !== undefined ? { seqEnd: maxSeq } : {}),
      ...(seqRangeLabel ? { seqRangeLabel } : {}),
      exchangeIds,
      ...(targetExchangeId ? { targetExchangeId } : {}),
      itemIds: bucket.items.map((it) => it.id),
      ...(bucket.items[0] ? { firstItemId: bucket.items[0].id } : {}),
      tokens: tokSum,
      sharePct: Math.max(1, Math.round((tokSum / denom) * 100)),
      hasCacheBreak,
      ...(cacheBreakReason ? { cacheBreakReason } : {}),
      dominantRole,
      ...(rawModel ? { model: rawModel } : {}),
      ...(modelChanged ? { modelChanged: true } : {}),
      ...(cacheHitPct !== undefined ? { cacheHitPct } : {}),
      ...(sumCacheEligible > 0
        ? { cacheReadTokens: sumCacheRead, cacheEligibleTokens: sumCacheEligible }
        : {}),
      ...(ttftMs !== undefined ? { ttftMs } : {}),
      ...(avgTps !== undefined ? { avgTps } : {}),
      ...(stepCount !== undefined ? { stepCount } : {}),
    });
  }

  return chapters;
}

export interface ExchangeDeltaPulse {
  id: string;
  seq?: number;
  turnId?: number;
  isTurnStart: boolean;
  isNext: boolean;
  isCompacted: boolean;
  hasCacheBreak: boolean;
  deltaTokens: number;
  heightPct: number;
  heat: 'low' | 'mid' | 'high' | 'warn' | 'drop';
}

export function buildExchangeDeltaPulses(
  exchanges: readonly SessionContextExchangeSummary[],
  compactedIds: ReadonlySet<string>,
): ExchangeDeltaPulse[] {
  if (exchanges.length === 0) return [];

  const rawDeltas = exchanges.map((ex, idx) => {
    if (idx === 0) {
      const staticPrefix = ex.groups
        .filter((g) => g.role === 'system' || g.role === 'definition')
        .reduce((sum, g) => sum + Math.max(0, g.tokens), 0);
      const dynamicInit = ex.tokens.input - staticPrefix;
      return dynamicInit > 0 ? dynamicInit : ex.tokens.input;
    }
    const prev = exchanges[idx - 1]!;
    return ex.tokens.input - prev.tokens.input;
  });

  const maxAbs = Math.max(1, ...rawDeltas.map((d) => Math.abs(d)));
  let prevTurnId: number | undefined;

  return exchanges.map((ex, idx) => {
    const d = rawDeltas[idx]!;
    const isCompacted =
      ex.kind === 'compaction' ||
      compactedIds.has(ex.id) ||
      (ex.kind !== 'next' && ex.tokens.measured && d < -1000);
    const hasCacheBreak = Boolean(ex.cache_break);
    const heightPct = Math.max(14, Math.min(100, Math.round((Math.abs(d) / maxAbs) * 100)));
    const isTurnStart =
      idx > 0 &&
      ex.kind !== 'next' &&
      ex.turn_id !== undefined &&
      prevTurnId !== undefined &&
      ex.turn_id !== prevTurnId;
    if (ex.kind !== 'next' && ex.turn_id !== undefined) {
      prevTurnId = ex.turn_id;
    }

    let heat: ExchangeDeltaPulse['heat'] = 'low';
    if (isCompacted || d < 0) {
      heat = 'drop';
    } else if (hasCacheBreak) {
      heat = 'warn';
    } else if (d >= 8_000 || heightPct >= 68) {
      heat = 'high';
    } else if (d >= 1_500 || heightPct >= 32) {
      heat = 'mid';
    }

    return {
      id: ex.id,
      ...(ex.seq !== undefined ? { seq: ex.seq } : {}),
      ...(ex.turn_id !== undefined ? { turnId: ex.turn_id } : {}),
      isTurnStart,
      isNext: ex.kind === 'next',
      isCompacted,
      hasCacheBreak,
      deltaTokens: d,
      heightPct,
      heat,
    };
  });
}
