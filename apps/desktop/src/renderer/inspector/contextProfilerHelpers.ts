import { getKimiWebApi } from '@moonshot-ai/app-client/client';
import { formatTokens } from '@moonshot-ai/app-core/lib';
import type {
  ReadRequestOptions,
  SessionContextExchangeDelta,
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
