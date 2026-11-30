import { STATUS_CODES } from 'node:http';

import {
  COMPACTION_CONTINUATION_VARIANT,
  COMPACTION_ELISION_VARIANT,
  IAgentLlmExchangeLogService,
  IAgentLoopService,
  IProviderCatalogService,
  ISessionTokenCountingService,
  missingConfiguredModelAlias,
  redactHttpHeaders,
  resolveProtocolEndpointUrl,
  sha256Json,
  type IAgentScopeHandle,
  type LlmExchangeHttpInfo,
  type LlmExchangeMessageEntry,
  type LlmExchangeNextPreview,
  type LlmExchangeRecord,
  type LlmExchangeToolEntry,
  type PromptOrigin,
} from '@moonshot-ai/agent-core-v2';
import type { ContentPart, Message } from '@moonshot-ai/core/llm/message';
import { inputTotal } from '@moonshot-ai/core/llm/usage';

import type {
  ContextCacheBreak,
  ContextCommandActivity,
  ContextExchangeBrief,
  ContextExchangeDelta,
  ContextExchangeDetail,
  ContextExchangeHttp,
  ContextExchangeKind,
  ContextExchangesResponse,
  ContextExchangeStatus,
  ContextExchangeSummary,
  ContextFileActivity,
  ContextGroup,
  ContextItemPart,
  ContextItemSegment,
  ContextLifecycleEvent,
  ContextProfilerItem,
  ContextProfilerToolMeta,
  ContextSuggestion,
  ContextToolAuditItem,
  ContextToolParam,
  ContextToolsAuditSummary,
} from '../protocol/rest-context';
import { userMessageOriginOf } from '../services/conversation/conversationItems';
import { readLegacyStatus } from '../services/legacyStatus/legacyStatus';

const PREVIEW_MAX_CHARS = 200;
const CACHE_BREAK_MIN_DROP_TOKENS = 4000;
const CACHE_BREAK_RETENTION_RATIO = 0.7;

interface UnifiedExchangeNode {
  readonly id: string;
  readonly seq?: number;
  readonly epoch: number;
  readonly kind: ContextExchangeKind;
  readonly status: ContextExchangeStatus;
  readonly attempt: number;
  readonly recoveryProjection?: string;
  readonly turnId?: number;
  readonly step?: number;
  readonly startedAt?: number;
  readonly finishedAt?: number;
  readonly provider?: string;
  readonly protocol?: string;
  readonly model?: string;
  readonly modelAlias?: string;
  readonly maxContextTokens?: number;
  readonly maxOutputTokens?: number;
  readonly thinkingEffort?: string;
  readonly systemPrompt: string;
  readonly systemPromptHash: string;
  readonly tools: readonly LlmExchangeToolEntry[];
  readonly toolsHash: string;
  readonly messages: readonly LlmExchangeMessageEntry[];
  readonly messageHashes: readonly string[];
  readonly wireBody?: unknown;
  readonly http?: LlmExchangeHttpInfo;
  readonly response?: LlmExchangeRecord['response'];
}

interface CalibratedExchange {
  readonly node: UnifiedExchangeNode;
  readonly summary: ContextExchangeSummary;
  readonly rawTotalEst: number;
  readonly systemTokens: number;
  readonly toolTokens: readonly number[];
  readonly messageTokens: readonly number[];
  readonly prevMainIndex?: number;
}

type ExchangeNodeDraft = Omit<UnifiedExchangeNode, 'epoch'>;

interface HashStamp {
  readonly exchangeId: string;
  readonly seq?: number;
  readonly turnId?: number;
  readonly step?: number;
}

interface MessageStamp {
  readonly entered: UnifiedExchangeNode;
  readonly origin?: UnifiedExchangeNode;
  readonly carried?: boolean;
}

interface ToolCallResolved {
  readonly name: string;
  readonly args: unknown;
}

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanPreview(chunks: readonly string[], maxLen = PREVIEW_MAX_CHARS): string {
  return chunks
    .map((chunk) => chunk.slice(0, maxLen * 2))
    .join(' ')
    .replaceAll(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function isMediaPart(part: ContentPart): boolean {
  return part.type === 'image_url' || part.type === 'audio_url' || part.type === 'video_url';
}

function partText(part: ContentPart): string {
  if (part.type === 'text') return part.text;
  if (part.type === 'think') return part.think;
  return `[${part.type}]`;
}

function lineCountOfParts(parts: readonly ContentPart[]): number | undefined {
  const texts = parts.filter((part) => part.type === 'text' || part.type === 'think').map(partText);
  if (texts.length === 0) return undefined;
  const joined = texts.join('\n');
  if (joined.length === 0) return 0;
  return joined.split('\n').length;
}

function parseJsonSafe(raw: string | null | undefined): unknown {
  if (raw === undefined || raw === null || raw.length === 0) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

function reminderNameOf(origin: PromptOrigin | undefined): string | undefined {
  if (origin === undefined) return undefined;
  if (origin.kind === 'injection') return origin.variant;
  if (origin.kind === 'system_trigger') return origin.name;
  if (origin.kind === 'hook_result') return origin.event;
  return origin.kind;
}

function classifyMessageRole(
  msg: LlmExchangeMessageEntry,
  toolCallLookup: ReadonlyMap<string, ToolCallResolved>,
): { role: string; name?: string } {
  if (msg.role === 'user') {
    const origin = msg.origin;
    if (origin?.kind === 'compaction_summary') return { role: 'compaction' };
    const presented = userMessageOriginOf(origin);
    switch (presented.kind) {
      case 'user':
        return { role: 'user' };
      case 'plugin_command':
        return { role: 'user', name: `/${presented.command}` };
      case 'skill':
        return { role: 'skill', name: presented.name };
      case 'cron':
      case 'goal':
      case 'hook':
      case 'retry':
      case 'system': {
        const remName = reminderNameOf(origin);
        return remName === undefined ? { role: 'reminder' } : { role: 'reminder', name: remName };
      }
    }
  }
  if (msg.role === 'tool') {
    const resolved = msg.toolCallId === undefined ? undefined : toolCallLookup.get(msg.toolCallId);
    const name = resolved?.name ?? msg.toolCallId;
    return name === undefined ? { role: 'tool' } : { role: 'tool', name };
  }
  if (msg.role === 'system' && msg.tools !== undefined && msg.tools.length > 0) {
    return { role: 'definition', name: msg.tools.map((tool) => tool.name).join(', ') };
  }
  if (msg.role === 'assistant') {
    const calls = msg.toolCalls ?? [];
    const joined = calls.map((call) => call.name).join(', ');
    return joined.length > 0 ? { role: 'assistant', name: joined } : { role: 'assistant' };
  }
  return { role: msg.role };
}

function shortPathLabel(rawPath: string): string {
  const parts = rawPath.split(/[\\/]+/).filter(Boolean);
  if (parts.length <= 3) return rawPath;
  return parts.slice(-3).join('/');
}

function extractToolMeta(
  toolName: string,
  args: unknown,
  durationMs?: number,
): ContextProfilerToolMeta {
  let filePath: string | undefined;
  let command: string | undefined;
  if (isRecordObject(args)) {
    const pathCandidate = args['file_path'] ?? args['path'] ?? args['filePath'] ?? args['target_directory'];
    if (typeof pathCandidate === 'string' && pathCandidate.trim().length > 0) {
      filePath = pathCandidate.trim();
    }
    const cmdCandidate = args['command'] ?? args['cmd'];
    if (typeof cmdCandidate === 'string' && cmdCandidate.trim().length > 0) {
      command = cmdCandidate.trim();
    }
  }
  return {
    tool_name: toolName,
    ...(args === undefined || args === null ? {} : { args }),
    ...(filePath === undefined ? {} : { file_path: filePath }),
    ...(command === undefined ? {} : { command }),
    ...(durationMs === undefined ? {} : { duration_ms: durationMs }),
  };
}

function summarizeToolTarget(toolName: string, args: unknown): string | undefined {
  if (!isRecordObject(args)) {
    return typeof args === 'string' && args.trim().length > 0 ? cleanPreview([args], 72) : undefined;
  }
  const pathVal = args['file_path'] ?? args['path'] ?? args['filePath'];
  if (typeof pathVal === 'string' && pathVal.trim().length > 0) {
    return shortPathLabel(pathVal.trim());
  }
  const cmdVal = args['command'] ?? args['cmd'];
  if (typeof cmdVal === 'string' && cmdVal.trim().length > 0) {
    return cleanPreview([cmdVal], 72);
  }
  const patVal = args['pattern'] ?? args['glob_pattern'] ?? args['query'] ?? args['url'];
  if (typeof patVal === 'string' && patVal.trim().length > 0) {
    const targetPath = typeof args['target_directory'] === 'string' ? ` in ${shortPathLabel(args['target_directory'])}` : '';
    return `${cleanPreview([patVal], 56)}${targetPath}`;
  }
  const firstStr = Object.entries(args).find(([, v]) => typeof v === 'string' && v.trim().length > 0);
  if (firstStr !== undefined) {
    return `${firstStr[0]}: ${cleanPreview([String(firstStr[1])], 52)}`;
  }
  if (toolName.length > 0 && Object.keys(args).length > 0) {
    return Object.keys(args).slice(0, 3).join(', ');
  }
  return undefined;
}

function toCoreMessageForEstimation(msg: LlmExchangeMessageEntry): Message {
  if (msg.role === 'assistant') {
    return {
      role: 'assistant',
      content: [...msg.content],
      toolCalls: msg.toolCalls ? [...msg.toolCalls] : [],
    };
  }
  if (msg.role === 'tool') {
    return {
      role: 'tool',
      toolCallId: msg.toolCallId ?? 'tool',
      content: [...msg.content],
    };
  }
  if (msg.role === 'system') {
    return {
      role: 'system',
      content: [...msg.content],
      ...(msg.tools !== undefined
        ? {
            tools: msg.tools.map((t) => ({
              name: t.name,
              description: t.description,
              parameters: t.parameters,
            })),
          }
        : {}),
    };
  }
  return {
    role: 'user',
    content: [...msg.content],
  };
}

function allocateProportional(estimates: readonly number[], targetTotal: number): number[] {
  if (estimates.length === 0) return [];
  if (targetTotal <= 0) return estimates.map(() => 0);
  const sum = estimates.reduce((acc, v) => acc + v, 0);
  if (sum <= 0) {
    const base = Math.floor(targetTotal / estimates.length);
    const out = estimates.map(() => base);
    out[0] = (out[0] ?? 0) + (targetTotal - base * estimates.length);
    return out;
  }
  const raw = estimates.map((v) => Math.round((v / sum) * targetTotal));
  const diff = targetTotal - raw.reduce((acc, v) => acc + v, 0);
  if (diff !== 0) {
    let maxIdx = 0;
    for (let i = 1; i < raw.length; i++) {
      if ((estimates[i] ?? 0) > (estimates[maxIdx] ?? 0)) maxIdx = i;
    }
    raw[maxIdx] = Math.max(0, (raw[maxIdx] ?? 0) + diff);
  }
  return raw;
}

function normalizeContentPartsForHash(parts: readonly ContentPart[]): readonly ContentPart[] {
  if (parts.length <= 1) return parts;
  const merged: ContentPart[] = [];
  for (const part of parts) {
    const prev = merged.at(-1);
    if (part.type === 'text' && prev?.type === 'text') {
      merged[merged.length - 1] = { type: 'text', text: `${prev.text}\n${part.text}` };
    } else {
      merged.push(part);
    }
  }
  return merged;
}

function canonicalMessageHash(msg: LlmExchangeMessageEntry): string {
  const sortedToolCalls =
    msg.toolCalls !== undefined && msg.toolCalls.length > 1
      ? msg.toolCalls.toSorted((a, b) => a.id.localeCompare(b.id))
      : msg.toolCalls;
  return sha256Json({
    role: msg.role,
    content: normalizeContentPartsForHash(msg.content),
    ...(sortedToolCalls !== undefined && sortedToolCalls.length > 0 ? { toolCalls: sortedToolCalls } : {}),
    ...(msg.toolCallId === undefined ? {} : { toolCallId: msg.toolCallId }),
    ...(msg.tools !== undefined && msg.tools.length > 0 ? { tools: msg.tools } : {}),
    ...(msg.origin === undefined ? {} : { origin: msg.origin }),
    ...(msg.isError === true ? { isError: true } : {}),
    ...(msg.note === undefined ? {} : { note: msg.note }),
  });
}

function hasPrefixHashes(prev: readonly string[], curr: readonly string[]): boolean {
  if (prev.length > curr.length) return false;
  for (let i = 0; i < prev.length; i++) {
    if (prev[i] !== curr[i]) return false;
  }
  return true;
}

function isCompactionHandoffEntry(msg: LlmExchangeMessageEntry): boolean {
  const origin = msg.origin;
  if (origin?.kind === 'compaction_summary') return true;
  return (
    origin?.kind === 'injection' &&
    (origin.variant === COMPACTION_CONTINUATION_VARIANT || origin.variant === COMPACTION_ELISION_VARIANT)
  );
}

function opensNewEpoch(prev: ExchangeNodeDraft, node: ExchangeNodeDraft): boolean {
  const prevHashes = new Set(prev.messageHashes);
  return node.messages.some(
    (msg, idx) => msg.origin?.kind === 'compaction_summary' && !prevHashes.has(node.messageHashes[idx] ?? ''),
  );
}

function assignEpochs(drafts: readonly ExchangeNodeDraft[]): UnifiedExchangeNode[] {
  let epoch = 1;
  return drafts.map((draft, idx) => {
    const prev = drafts[idx - 1];
    if (prev !== undefined && opensNewEpoch(prev, draft)) epoch += 1;
    return { ...draft, epoch };
  });
}

function resolveMessageStamps(calibrated: readonly CalibratedExchange[], targetIdx: number): MessageStamp[] {
  const nodes = calibrated.slice(0, targetIdx + 1).map((entry) => entry.node);
  const target = nodes.at(-1)!;
  const epochNodes = nodes.filter((node) => node.epoch === target.epoch);
  const opening = epochNodes[0]!;
  const closingCompaction = nodes.findLast((node) => node.epoch === target.epoch - 1 && node.kind === 'compaction');
  const handoffEnd = target.epoch > 1 ? opening.messages.findLastIndex(isCompactionHandoffEntry) : -1;

  return target.messages.map((msg, idx) => {
    const hash = target.messageHashes[idx];
    const enteredPos = Math.max(0, epochNodes.findIndex((node) => node.messageHashes[idx] === hash));
    const entered = epochNodes[enteredPos]!;
    if (entered === opening && idx <= handoffEnd) {
      if (!isCompactionHandoffEntry(msg)) return { entered, carried: true };
      return closingCompaction === undefined ? { entered } : { entered, origin: closingCompaction };
    }
    const isOutput = msg.role === 'assistant' || msg.role === 'tool';
    return { entered, origin: isOutput && enteredPos > 0 ? epochNodes[enteredPos - 1]! : entered };
  });
}

function detectCacheBreak(
  prev: CalibratedExchange | undefined,
  curr: UnifiedExchangeNode,
): ContextCacheBreak | undefined {
  if (prev === undefined || curr.kind !== 'turn') return undefined;
  const prevUsage = prev.node.response?.usage;
  const currUsage = curr.response?.usage;
  if (prevUsage?.inputCacheRead === undefined || currUsage?.inputCacheRead === undefined) return undefined;
  const prevTotal = inputTotal(prevUsage);
  const currTotal = inputTotal(currUsage);
  if (prevTotal === undefined || currTotal === undefined || prevTotal <= 0 || currTotal <= 0) {
    return undefined;
  }
  const prevRead = prevUsage.inputCacheRead;
  const currRead = currUsage.inputCacheRead;
  const expectedCacheable = Math.min(prevRead, currTotal);
  const missedCacheable = expectedCacheable - currRead;
  if (
    expectedCacheable < CACHE_BREAK_MIN_DROP_TOKENS ||
    missedCacheable < CACHE_BREAK_MIN_DROP_TOKENS ||
    currRead >= expectedCacheable * CACHE_BREAK_RETENTION_RATIO
  ) {
    return undefined;
  }
  let reason: ContextCacheBreak['reason'] = 'ttl_or_provider';
  if (prev.node.model !== curr.model) {
    reason = 'model_changed';
  } else if (prev.node.systemPromptHash !== curr.systemPromptHash) {
    reason = 'system_changed';
  } else if (prev.node.toolsHash !== curr.toolsHash) {
    reason = 'tools_changed';
  } else if (!hasPrefixHashes(prev.node.messageHashes, curr.messageHashes)) {
    reason = 'history_rewritten';
  }
  return {
    reason,
    prev_cache_read: prevRead,
    curr_cache_read: currRead,
  };
}

function buildBriefForNode(
  node: UnifiedExchangeNode,
  prevNode: UnifiedExchangeNode | undefined,
  messageTokens: readonly number[],
  toolCallLookup: ReadonlyMap<string, ToolCallResolved>,
): ContextExchangeBrief {
  if (node.kind === 'compaction') {
    const replyText = node.response?.message
      ? cleanPreview(node.response.message.content.map(partText), 100)
      : undefined;
    return {
      entered: `Context compaction (${node.messages.length} msgs)`,
      ...(replyText ? { reply: replyText } : {}),
    };
  }

  let latestUserPrompt: string | undefined;
  for (let i = node.messages.length - 1; i >= 0; i--) {
    const msg = node.messages[i]!;
    if (msg.role === 'user') {
      const roleInfo = classifyMessageRole(msg, toolCallLookup);
      if (roleInfo.role === 'user') {
        latestUserPrompt = cleanPreview(msg.content.map(partText), 96);
        break;
      }
    }
  }

  let entered: string | undefined;
  if (prevNode !== undefined && hasPrefixHashes(prevNode.messageHashes, node.messageHashes)) {
    const startIdx = prevNode.messages.length;
    const newEntries: string[] = [];
    for (let i = startIdx; i < node.messages.length; i++) {
      const msg = node.messages[i]!;
      if (msg.role === 'assistant') continue;
      const roleInfo = classifyMessageRole(msg, toolCallLookup);
      if (roleInfo.role === 'tool' && msg.toolCallId !== undefined) {
        const call = toolCallLookup.get(msg.toolCallId);
        const target = call ? summarizeToolTarget(call.name, call.args) : undefined;
        newEntries.push(target ? `${call?.name ?? 'tool'} · ${target}` : (call?.name ?? 'tool'));
      } else if (roleInfo.role === 'reminder') {
        newEntries.push(`↳ ${roleInfo.name ?? 'reminder'}`);
      } else if (roleInfo.role === 'skill') {
        newEntries.push(`Skill · ${roleInfo.name ?? 'skill'}`);
      } else if (roleInfo.role === 'user') {
        newEntries.push(cleanPreview(msg.content.map(partText), 64));
      }
    }
    if (newEntries.length > 0) {
      entered = newEntries.slice(0, 2).join(' · ') + (newEntries.length > 2 ? ` +${newEntries.length - 2}` : '');
    }
  } else if (prevNode !== undefined && !hasPrefixHashes(prevNode.messageHashes, node.messageHashes)) {
    const hasCompaction = node.messages.some((m) => m.origin?.kind === 'compaction_summary');
    entered = hasCompaction
      ? `✂ Compacted (${prevNode.messages.length} → ${node.messages.length} msgs)`
      : `Rewritten (${node.messages.length} msgs)`;
  } else if (node.messages.length > 0) {
    const totalMsgTok = messageTokens.reduce((a, b) => a + b, 0);
    entered = `${node.messages.length} msgs (${totalMsgTok.toLocaleString()} tok)`;
  }

  let reply: string | undefined;
  const respMsg = node.response?.message;
  if (respMsg !== undefined) {
    const calls = respMsg.toolCalls ?? [];
    if (calls.length > 0) {
      const labels = calls.slice(0, 2).map((call) => {
        const target = summarizeToolTarget(call.name, parseJsonSafe(call.arguments));
        return target ? `${call.name}(${target})` : call.name;
      });
      reply = labels.join(', ') + (calls.length > 2 ? ` +${calls.length - 2}` : '');
    } else {
      const textParts = respMsg.content.filter((p) => p.type === 'text').map(partText);
      const thinkParts = respMsg.content.filter((p) => p.type === 'think').map(partText);
      reply = cleanPreview(textParts.length > 0 ? textParts : thinkParts, 96);
    }
  }

  return {
    ...(latestUserPrompt ? { prompt: latestUserPrompt } : {}),
    ...(entered ? { entered } : {}),
    ...(reply ? { reply } : {}),
  };
}

function collectToolCallsFromMessages(messages: readonly LlmExchangeMessageEntry[]): Map<string, ToolCallResolved> {
  const map = new Map<string, ToolCallResolved>();
  for (const msg of messages) {
    if (msg.role !== 'assistant' || msg.toolCalls === undefined) continue;
    for (const call of msg.toolCalls) {
      map.set(call.id, { name: call.name, args: parseJsonSafe(call.arguments) });
    }
  }
  return map;
}

function splitSystemPromptSections(systemPrompt: string): ContextItemPart[] {
  if (!systemPrompt) return [];
  const sections: ContextItemPart[] = [];
  let fence: string | undefined;
  let currentName: string | undefined;
  let currentLines: string[] = [];

  for (const line of systemPrompt.split('\n')) {
    const fenceMatch = /^(`{3,}|~{3,})/.exec(line);
    if (fenceMatch !== null) {
      const marker = fenceMatch[1]!;
      if (fence === undefined) {
        fence = marker;
      } else if (marker[0] === fence[0] && marker.length >= fence.length && line.slice(marker.length).trim() === '') {
        fence = undefined;
      }
    } else if (fence === undefined && /^# \S/.test(line)) {
      const text = currentLines.join('\n').trim();
      if (text.length > 0 || currentName !== undefined) {
        sections.push({
          kind: 'text',
          ...(currentName === undefined ? {} : { name: currentName }),
          text,
        });
      }
      currentName = line.slice(2).trim();
      currentLines = [];
      continue;
    }
    currentLines.push(line);
  }
  const tail = currentLines.join('\n').trim();
  if (tail.length > 0 || currentName !== undefined) {
    sections.push({
      kind: 'text',
      ...(currentName === undefined ? {} : { name: currentName }),
      text: tail,
    });
  }
  return sections.length > 0 ? sections : [{ kind: 'text', text: systemPrompt }];
}

function calibrateNodes(
  nodes: readonly UnifiedExchangeNode[],
  tokenCounting: ISessionTokenCountingService,
  fallbackMaxTokens?: number,
): CalibratedExchange[] {
  const results: CalibratedExchange[] = [];
  let lastMainCompletedIdx: number | undefined;

  for (let idx = 0; idx < nodes.length; idx++) {
    const node = nodes[idx]!;
    const rawSysEst = node.systemPrompt.length > 0 ? tokenCounting.estimateText(node.systemPrompt) : 0;
    const rawToolEsts = node.tools.map((tool) =>
      tokenCounting.estimateTools([{ name: tool.name, description: tool.description, parameters: tool.parameters }]),
    );
    const rawMsgEsts = node.messages.map((msg) => {
      const baseEst = tokenCounting.estimateMessage(toCoreMessageForEstimation(msg));
      const dynToolsEst =
        msg.role === 'system' && msg.tools !== undefined && msg.tools.length > 0
          ? tokenCounting.estimateTools(
              msg.tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })),
            )
          : 0;
      return baseEst + dynToolsEst;
    });

    const usage = node.response?.usage;
    const measuredTotal = usage === undefined ? undefined : inputTotal(usage);
    const hasMeasured = measuredTotal !== undefined && measuredTotal > 0;
    const prevCalibrated = lastMainCompletedIdx === undefined ? undefined : results[lastMainCompletedIdx];
    const hasSameMessagePrefix =
      prevCalibrated !== undefined &&
      hasPrefixHashes(prevCalibrated.node.messageHashes, node.messageHashes);
    const sameBaseAndPrefix =
      hasSameMessagePrefix &&
      prevCalibrated.node.systemPromptHash === node.systemPromptHash &&
      prevCalibrated.node.toolsHash === node.toolsHash;

    const rawTotalEst =
      rawSysEst + rawToolEsts.reduce((a, b) => a + b, 0) + rawMsgEsts.reduce((a, b) => a + b, 0);
    let systemTokens = rawSysEst;
    let toolTokens: number[] = [...rawToolEsts];
    let messageTokens: number[] = [...rawMsgEsts];
    let totalInput = rawTotalEst;

    if (hasMeasured) {
      totalInput = measuredTotal;
      if (sameBaseAndPrefix && prevCalibrated !== undefined) {
        const prefixLen = prevCalibrated.node.messages.length;
        const prefixSum =
          prevCalibrated.systemTokens +
          prevCalibrated.toolTokens.reduce((a, b) => a + b, 0) +
          prevCalibrated.messageTokens.reduce((a, b) => a + b, 0);
        const tailBudget = measuredTotal - prefixSum;
        if (tailBudget >= 0 && node.messages.length > prefixLen) {
          systemTokens = prevCalibrated.systemTokens;
          toolTokens = [...prevCalibrated.toolTokens];
          const prevOutput = prevCalibrated.node.response?.usage?.output ?? 0;
          const tailSlice = node.messages.slice(prefixLen);
          const tailRawEsts = rawMsgEsts.slice(prefixLen);
          let tailAllocated: number[];
          if (
            prevOutput > 0 &&
            tailSlice[0]?.role === 'assistant' &&
            tailSlice.length > 1 &&
            tailBudget > prevOutput
          ) {
            const restAllocated = allocateProportional(tailRawEsts.slice(1), tailBudget - prevOutput);
            tailAllocated = [prevOutput, ...restAllocated];
          } else {
            tailAllocated = allocateProportional(tailRawEsts, tailBudget);
          }
          messageTokens = [...prevCalibrated.messageTokens, ...tailAllocated];
        } else {
          const allAllocated = allocateProportional([rawSysEst, ...rawToolEsts, ...rawMsgEsts], measuredTotal);
          systemTokens = allAllocated[0] ?? 0;
          toolTokens = allAllocated.slice(1, 1 + rawToolEsts.length);
          messageTokens = allAllocated.slice(1 + rawToolEsts.length);
        }
      } else {
        const allAllocated = allocateProportional([rawSysEst, ...rawToolEsts, ...rawMsgEsts], measuredTotal);
        systemTokens = allAllocated[0] ?? 0;
        toolTokens = allAllocated.slice(1, 1 + rawToolEsts.length);
        messageTokens = allAllocated.slice(1 + rawToolEsts.length);
      }
    } else if (hasSameMessagePrefix && prevCalibrated !== undefined) {
      const calScale =
        prevCalibrated.rawTotalEst > 0
          ? prevCalibrated.summary.tokens.input / prevCalibrated.rawTotalEst
          : 1;
      systemTokens =
        prevCalibrated.node.systemPromptHash === node.systemPromptHash
          ? prevCalibrated.systemTokens
          : Math.round(rawSysEst * calScale);

      if (prevCalibrated.node.toolsHash === node.toolsHash) {
        toolTokens = [...prevCalibrated.toolTokens];
      } else {
        const prevToolTokByHash = new Map<string, number>();
        for (let tIdx = 0; tIdx < prevCalibrated.node.tools.length; tIdx++) {
          const prevTool = prevCalibrated.node.tools[tIdx]!;
          prevToolTokByHash.set(sha256Json(prevTool), prevCalibrated.toolTokens[tIdx] ?? 0);
        }
        toolTokens = node.tools.map((tool, tIdx) => {
          const matched = prevToolTokByHash.get(sha256Json(tool));
          return matched ?? Math.round((rawToolEsts[tIdx] ?? 0) * calScale);
        });
      }

      const prefixLen = prevCalibrated.node.messages.length;
      const prevOutput = prevCalibrated.node.response?.usage?.output ?? 0;
      const tailSlice = node.messages.slice(prefixLen);
      const tailRawEsts = rawMsgEsts.slice(prefixLen);
      if (prevOutput > 0 && tailSlice[0]?.role === 'assistant' && tailRawEsts.length > 0) {
        tailRawEsts[0] = prevOutput;
      }
      messageTokens = [...prevCalibrated.messageTokens, ...tailRawEsts];
      totalInput =
        systemTokens +
        toolTokens.reduce((a, b) => a + b, 0) +
        messageTokens.reduce((a, b) => a + b, 0);
    }

    const toolCallLookup = collectToolCallsFromMessages(node.messages);
    const groupsMap = new Map<string, ContextGroup>();
    const addGroup = (role: string, tokens: number, count: number): void => {
      const existing = groupsMap.get(role) ?? { role, count: 0, tokens: 0 };
      existing.count += count;
      existing.tokens += tokens;
      groupsMap.set(role, existing);
    };

    if (node.systemPrompt.length > 0) addGroup('system', systemTokens, 1);
    for (const tok of toolTokens) addGroup('definition', tok, 1);
    for (let mIdx = 0; mIdx < node.messages.length; mIdx++) {
      const msg = node.messages[mIdx]!;
      const identity = classifyMessageRole(msg, toolCallLookup);
      const count = identity.role === 'definition' && msg.tools !== undefined ? Math.max(1, msg.tools.length) : 1;
      addGroup(identity.role, messageTokens[mIdx] ?? 0, count);
    }

    const deltaInput =
      prevCalibrated === undefined ? undefined : totalInput - prevCalibrated.summary.tokens.input;
    const maxTokens = node.maxContextTokens ?? fallbackMaxTokens;
    const cacheBreak = detectCacheBreak(prevCalibrated, node);
    const brief = buildBriefForNode(node, prevCalibrated?.node, messageTokens, toolCallLookup);
    const durationMs =
      node.startedAt !== undefined && node.finishedAt !== undefined && node.finishedAt >= node.startedAt
        ? node.finishedAt - node.startedAt
        : undefined;
    const timing =
      node.response?.timing !== undefined || durationMs !== undefined
        ? {
            ...(node.response?.timing?.firstTokenLatencyMs === undefined
              ? {}
              : { ttft_ms: node.response.timing.firstTokenLatencyMs }),
            ...(node.response?.timing?.streamDurationMs === undefined
              ? {}
              : { stream_ms: node.response.timing.streamDurationMs }),
            ...(durationMs === undefined ? {} : { duration_ms: durationMs }),
          }
        : undefined;

    const summary: ContextExchangeSummary = {
      id: node.id,
      ...(node.seq === undefined ? {} : { seq: node.seq }),
      epoch: node.epoch,
      kind: node.kind,
      status: node.status,
      attempt: node.attempt,
      ...(node.recoveryProjection === undefined ? {} : { recovery_projection: node.recoveryProjection }),
      ...(node.turnId === undefined ? {} : { turn_id: node.turnId }),
      ...(node.step === undefined ? {} : { step: node.step }),
      ...(node.startedAt === undefined ? {} : { started_at: node.startedAt }),
      ...(node.finishedAt === undefined ? {} : { finished_at: node.finishedAt }),
      ...(node.provider === undefined ? {} : { provider: node.provider }),
      ...(node.protocol === undefined ? {} : { protocol: node.protocol }),
      ...(node.model === undefined ? {} : { model: node.model }),
      ...(node.modelAlias === undefined ? {} : { model_alias: node.modelAlias }),
      ...(node.thinkingEffort === undefined ? {} : { thinking_effort: node.thinkingEffort }),
      tokens: {
        input: totalInput,
        measured: hasMeasured,
        ...(maxTokens !== undefined && maxTokens > 0 ? { max: maxTokens } : {}),
        ...(node.maxOutputTokens === undefined ? {} : { max_output: node.maxOutputTokens }),
        ...(usage?.output === undefined ? {} : { output: usage.output }),
        ...(usage?.inputCacheRead === undefined ? {} : { cache_read: usage.inputCacheRead }),
        ...(usage?.inputCacheCreation === undefined ? {} : { cache_creation: usage.inputCacheCreation }),
        ...(usage?.inputOther === undefined ? {} : { input_other: usage.inputOther }),
        ...(deltaInput === undefined ? {} : { delta_input: deltaInput }),
      },
      ...(timing === undefined ? {} : { timing }),
      ...(node.response?.finishReason === undefined ? {} : { finish_reason: node.response.finishReason }),
      ...(node.response?.requestId === undefined ? {} : { request_id: node.response.requestId }),
      ...(cacheBreak === undefined ? {} : { cache_break: cacheBreak }),
      groups: [...groupsMap.values()],
      brief,
      ...(node.response?.error === undefined
        ? {}
        : {
            error: {
              ...(node.response.error.kind === undefined ? {} : { kind: node.response.error.kind }),
              message: node.response.error.message,
              ...(node.response.error.statusCode === undefined
                ? {}
                : { status_code: node.response.error.statusCode }),
            },
          }),
    };

    const calibratedEntry: CalibratedExchange = {
      node,
      summary,
      rawTotalEst,
      systemTokens,
      toolTokens,
      messageTokens,
      ...(lastMainCompletedIdx === undefined
        ? {}
        : { prevMainIndex: lastMainCompletedIdx }),
    };
    results.push(calibratedEntry);

    if (node.status === 'completed' && node.kind === 'turn') {
      lastMainCompletedIdx = idx;
    }
  }

  return results;
}

function buildHashFirstSeenMap(calibrated: readonly CalibratedExchange[]): Map<string, HashStamp> {
  const stamps = new Map<string, HashStamp>();
  for (const entry of calibrated) {
    for (const hash of entry.node.messageHashes) {
      if (!stamps.has(hash)) {
        stamps.set(hash, {
          exchangeId: entry.node.id,
          ...(entry.node.seq === undefined ? {} : { seq: entry.node.seq }),
          ...(entry.node.turnId === undefined ? {} : { turnId: entry.node.turnId }),
          ...(entry.node.step === undefined ? {} : { step: entry.node.step }),
        });
      }
    }
  }
  return stamps;
}

function parseSchemaParams(parameters: Record<string, unknown>): ContextToolParam[] {
  const props = isRecordObject(parameters['properties']) ? parameters['properties'] : {};
  const requiredSet = new Set(
    Array.isArray(parameters['required'])
      ? parameters['required'].filter((v): v is string => typeof v === 'string')
      : [],
  );
  return Object.entries(props).map(([name, raw]) => {
    const spec = isRecordObject(raw) ? raw : {};
    let typeLabel = 'unknown';
    if (typeof spec['type'] === 'string') {
      typeLabel = spec['type'];
    } else if (Array.isArray(spec['type'])) {
      typeLabel = spec['type'].join(' | ');
    } else if (Array.isArray(spec['anyOf']) || Array.isArray(spec['oneOf'])) {
      typeLabel = 'union';
    }
    const desc = typeof spec['description'] === 'string' ? spec['description'].trim() : undefined;
    return {
      name,
      type: typeLabel,
      required: requiredSet.has(name),
      ...(desc ? { description: desc } : {}),
    };
  });
}

function buildItemPartsFromMessage(msg: LlmExchangeMessageEntry): ContextItemPart[] {
  const parts: ContextItemPart[] = msg.content.map((part): ContextItemPart => {
    if (part.type === 'text') return { kind: 'text', text: part.text };
    if (part.type === 'think') return { kind: 'think', text: part.think };
    return { kind: 'media', name: part.type, data: part };
  });
  if (msg.role === 'system' && msg.tools !== undefined) {
    for (const tool of msg.tools) {
      parts.push({ kind: 'definition', name: tool.name, data: tool });
    }
  }
  if (msg.role === 'assistant' && msg.toolCalls !== undefined) {
    for (const call of msg.toolCalls) {
      parts.push({ kind: 'function', name: call.name, data: parseJsonSafe(call.arguments) });
    }
  }
  return parts;
}

function buildProfilerItemsForExchange(
  entry: CalibratedExchange,
  stamps: readonly MessageStamp[],
  tokenCounting: ISessionTokenCountingService,
  idPrefix = 'item',
): ContextProfilerItem[] {
  const items: ContextProfilerItem[] = [];
  const { node, systemTokens, messageTokens } = entry;
  const toolCallLookup = collectToolCallsFromMessages(node.messages);

  if (node.systemPrompt.length > 0) {
    const rawSections = splitSystemPromptSections(node.systemPrompt);
    const secEsts = rawSections.map((sec) => tokenCounting.estimateText(sec.text ?? ''));
    const secTokens = allocateProportional(secEsts, systemTokens);
    const sectionParts = rawSections.map((sec, i) => ({
      ...sec,
      tokens: secTokens[i] ?? 0,
    }));
    items.push({
      id: `${idPrefix}-system`,
      hash: node.systemPromptHash,
      role: 'system',
      title: 'System Prompt',
      subtitle: `${sectionParts.length} sections`,
      preview: cleanPreview([node.systemPrompt]),
      tokens: systemTokens,
      has_media: false,
      line_count: node.systemPrompt.split('\n').length,
      parts: sectionParts,
    });
  }

  for (let mIdx = 0; mIdx < node.messages.length; mIdx++) {
    const msg = node.messages[mIdx]!;
    const msgHash = node.messageHashes[mIdx] ?? sha256Json(msg);
    const totalMsgTokens = messageTokens[mIdx] ?? 0;
    const stamp = stamps[mIdx];
    const stampFields = stamp === undefined
      ? {}
      : {
          entered_exchange_id: stamp.entered.id,
          ...(stamp.entered.seq === undefined ? {} : { entered_seq: stamp.entered.seq }),
          ...(stamp.origin === undefined ? {} : { origin_exchange_id: stamp.origin.id }),
          ...(stamp.carried === true ? { carried: true } : {}),
        };
    const producerModel = stamp?.origin?.modelAlias ?? stamp?.origin?.model ?? node.modelAlias ?? node.model;

    if (msg.role === 'assistant' && (msg.content.length + (msg.toolCalls?.length ?? 0)) > 0) {
      const segCandidates: Array<{
        segment: ContextItemSegment;
        name?: string;
        title: string;
        subtitle?: string;
        preview: string;
        hasMedia: boolean;
        lineCount?: number;
        toolMeta?: ContextProfilerToolMeta;
        parts: ContextItemPart[];
        estWeight: number;
      }> = [];

      for (const part of msg.content) {
        const segment: ContextItemSegment = part.type === 'think' ? 'thinking' : 'reply';
        const txt = partText(part);
        segCandidates.push({
          segment,
          title: segment === 'thinking' ? 'Thinking' : 'Assistant Reply',
          preview: cleanPreview([txt]),
          hasMedia: isMediaPart(part),
          ...(txt.length > 0 ? { lineCount: txt.split('\n').length } : {}),
          parts: [
            part.type === 'text'
              ? { kind: 'text', text: part.text }
              : part.type === 'think'
                ? { kind: 'think', text: part.think }
                : { kind: 'media', name: part.type, data: part },
          ],
          estWeight: Math.max(1, tokenCounting.estimateText(txt)),
        });
      }

      for (const call of msg.toolCalls ?? []) {
        const parsedArgs = parseJsonSafe(call.arguments);
        const target = summarizeToolTarget(call.name, parsedArgs);
        segCandidates.push({
          segment: 'tool_call',
          name: call.name,
          title: target ? `${call.name} · ${target}` : call.name,
          preview: cleanPreview([call.arguments ?? '']),
          hasMedia: false,
          toolMeta: extractToolMeta(call.name, parsedArgs),
          parts: [{ kind: 'function', name: call.name, data: parsedArgs }],
          estWeight: Math.max(1, tokenCounting.estimateText(`${call.name}:${call.arguments ?? ''}`)),
        });
      }

      const segTokens = allocateProportional(
        segCandidates.map((c) => c.estWeight),
        totalMsgTokens,
      );

      for (let sIdx = 0; sIdx < segCandidates.length; sIdx++) {
        const seg = segCandidates[sIdx]!;
        const segHash = sha256Json([msgHash, sIdx, seg.segment]);
        const itemModel = msg.model ?? producerModel;
        items.push({
          id: `${idPrefix}-msg-${mIdx}-seg-${sIdx}`,
          hash: segHash,
          role: 'assistant',
          segment: seg.segment,
          ...(seg.name === undefined ? {} : { name: seg.name }),
          ...(itemModel === undefined ? {} : { model: itemModel }),
          title: seg.title,
          ...(seg.subtitle === undefined ? {} : { subtitle: seg.subtitle }),
          preview: seg.preview,
          tokens: segTokens[sIdx] ?? 0,
          has_media: seg.hasMedia,
          ...(seg.lineCount === undefined ? {} : { line_count: seg.lineCount }),
          ...stampFields,
          ...(seg.toolMeta === undefined ? {} : { tool_meta: seg.toolMeta }),
          parts: seg.parts,
        });
      }
      continue;
    }

    const identity = classifyMessageRole(msg, toolCallLookup);
    const lines = lineCountOfParts(msg.content);
    let title = identity.name ?? identity.role;
    let subtitle: string | undefined;
    let toolMeta: ContextProfilerToolMeta | undefined;

    if (identity.role === 'tool') {
      const resolved = msg.toolCallId === undefined ? undefined : toolCallLookup.get(msg.toolCallId);
      const toolName = resolved?.name ?? identity.name ?? 'Tool';
      const target = resolved ? summarizeToolTarget(toolName, resolved.args) : undefined;
      title = target ? `${toolName} · ${target}` : toolName;
      const statusStr = msg.isError ? 'Error' : 'OK';
      subtitle = lines !== undefined ? `${statusStr} · ${lines} lines` : statusStr;
      toolMeta = extractToolMeta(toolName, resolved?.args, msg.durationMs);
    } else if (identity.role === 'user') {
      title = identity.name ?? (cleanPreview(msg.content.map(partText), 72) || 'User Message');
    } else if (identity.role === 'reminder') {
      title = identity.name ? `Injection · ${identity.name}` : 'System Injection';
    } else if (identity.role === 'skill') {
      title = identity.name ? `Skill · ${identity.name}` : 'Skill';
    } else if (identity.role === 'compaction') {
      title = 'Compaction Summary';
      if (lines !== undefined) subtitle = `${lines} lines`;
    } else if (identity.role === 'definition') {
      title = identity.name ? `Dynamic Tools · ${identity.name}` : 'Dynamic Tools';
    }

    const fallbackAssistantModel = identity.role === 'assistant' ? (msg.model ?? producerModel) : undefined;
    items.push({
      id: `${idPrefix}-msg-${mIdx}`,
      hash: msgHash,
      role: identity.role,
      ...(identity.name === undefined ? {} : { name: identity.name }),
      ...(fallbackAssistantModel === undefined ? {} : { model: fallbackAssistantModel }),
      title,
      ...(subtitle === undefined ? {} : { subtitle }),
      preview: cleanPreview(msg.content.map(partText)),
      tokens: totalMsgTokens,
      has_media: msg.content.some(isMediaPart),
      ...(msg.isError === true ? { is_error: true } : {}),
      ...(lines === undefined ? {} : { line_count: lines }),
      ...stampFields,
      ...(toolMeta === undefined ? {} : { tool_meta: toolMeta }),
      parts: buildItemPartsFromMessage(msg),
    });
  }

  return items;
}

function buildLifecycleEvents(
  calibrated: readonly CalibratedExchange[],
  firstSeen: ReadonlyMap<string, HashStamp>,
): ContextLifecycleEvent[] {
  const events: ContextLifecycleEvent[] = [];
  const emittedInjectionHashes = new Set<string>();
  let prevMain: CalibratedExchange | undefined;

  for (const entry of calibrated) {
    const { node, summary } = entry;

    if (node.status === 'failed' || node.recoveryProjection !== undefined || node.attempt > 1) {
      events.push({
        id: `ev-retry-${node.id}`,
        exchange_id: node.id,
        ...(node.seq === undefined ? {} : { seq: node.seq }),
        ...(node.turnId === undefined ? {} : { turn_id: node.turnId }),
        ...(node.step === undefined ? {} : { step: node.step }),
        ...(node.startedAt === undefined ? {} : { timestamp: node.startedAt }),
        kind: 'retry_or_recovery',
        title:
          node.status === 'failed'
            ? `HTTP Request Failed (attempt #${node.attempt})`
            : node.recoveryProjection
              ? `Recovered via ${node.recoveryProjection} (attempt #${node.attempt})`
              : `Retry Attempt #${node.attempt}`,
        ...(node.response?.error?.message ? { detail: cleanPreview([node.response.error.message], 140) } : {}),
      });
    }

    if (node.kind === 'compaction') {
      const durationMs =
        node.startedAt !== undefined && node.finishedAt !== undefined
          ? Math.max(0, node.finishedAt - node.startedAt)
          : undefined;
      events.push({
        id: `ev-compact-call-${node.id}`,
        exchange_id: node.id,
        ...(node.seq === undefined ? {} : { seq: node.seq }),
        ...(node.turnId === undefined ? {} : { turn_id: node.turnId }),
        ...(node.startedAt === undefined ? {} : { timestamp: node.startedAt }),
        kind: 'compaction',
        title: 'Compaction LLM Request',
        detail: summary.brief.reply ?? `${node.messages.length} source messages summarized`,
        tokens_before: summary.tokens.input,
        ...(summary.tokens.output === undefined ? {} : { tokens_after: summary.tokens.output }),
        ...(durationMs === undefined ? {} : { duration_ms: durationMs }),
      });
    }

    if (prevMain !== undefined) {
      if (prevMain.node.model !== node.model && node.model !== undefined && prevMain.node.model !== undefined) {
        events.push({
          id: `ev-model-${node.id}`,
          exchange_id: node.id,
          ...(node.seq === undefined ? {} : { seq: node.seq }),
          ...(node.turnId === undefined ? {} : { turn_id: node.turnId }),
          ...(node.step === undefined ? {} : { step: node.step }),
          ...(node.startedAt === undefined ? {} : { timestamp: node.startedAt }),
          kind: 'model_switched',
          title: `${prevMain.node.model} → ${node.model}`,
          ...(node.thinkingEffort ? { detail: `Thinking: ${node.thinkingEffort}` } : {}),
        });
      }

      if (prevMain.node.toolsHash !== node.toolsHash) {
        const prevNames = new Set(prevMain.node.tools.map((t) => t.name));
        const currNames = new Set(node.tools.map((t) => t.name));
        const added = node.tools.filter((t) => !prevNames.has(t.name)).map((t) => t.name);
        const removed = prevMain.node.tools.filter((t) => !currNames.has(t.name)).map((t) => t.name);
        const prevToolTok = prevMain.toolTokens.reduce((a, b) => a + b, 0);
        const currToolTok = entry.toolTokens.reduce((a, b) => a + b, 0);
        const parts: string[] = [];
        if (added.length > 0) parts.push(`+${added.slice(0, 4).join(', ')}${added.length > 4 ? ` +${added.length - 4}` : ''}`);
        if (removed.length > 0) parts.push(`−${removed.slice(0, 4).join(', ')}${removed.length > 4 ? ` +${removed.length - 4}` : ''}`);
        events.push({
          id: `ev-tools-${node.id}`,
          exchange_id: node.id,
          ...(node.seq === undefined ? {} : { seq: node.seq }),
          ...(node.turnId === undefined ? {} : { turn_id: node.turnId }),
          ...(node.step === undefined ? {} : { step: node.step }),
          ...(node.startedAt === undefined ? {} : { timestamp: node.startedAt }),
          kind: 'tools_changed',
          title: `Tool Schemas Updated (${prevMain.node.tools.length} → ${node.tools.length})`,
          ...(parts.length > 0 ? { detail: parts.join(' · ') } : {}),
          tokens_delta: currToolTok - prevToolTok,
        });
      }

      const prevMessageHashSet = new Set(prevMain.node.messageHashes);
      const hasNewCompactionSummary = node.messages.some(
        (m, idx) =>
          m.origin?.kind === 'compaction_summary' &&
          !prevMessageHashSet.has(node.messageHashes[idx] ?? ''),
      );
      if (
        node.kind !== 'compaction' &&
        !hasPrefixHashes(prevMain.node.messageHashes, node.messageHashes) &&
        hasNewCompactionSummary
      ) {
        const currHashes = new Set(node.messageHashes);
        const removedCount = prevMain.node.messageHashes.filter((h) => !currHashes.has(h)).length;
        events.push({
          id: `ev-compacted-apply-${node.id}`,
          exchange_id: node.id,
          ...(node.seq === undefined ? {} : { seq: node.seq }),
          ...(node.turnId === undefined ? {} : { turn_id: node.turnId }),
          ...(node.step === undefined ? {} : { step: node.step }),
          ...(node.startedAt === undefined ? {} : { timestamp: node.startedAt }),
          kind: 'compaction',
          title: 'Context Window Compacted',
          detail: `Replaced ${removedCount} messages with summary`,
          tokens_before: prevMain.summary.tokens.input,
          tokens_after: summary.tokens.input,
          tokens_delta: summary.tokens.input - prevMain.summary.tokens.input,
          removed_count: removedCount,
        });
      }
    }

    if (summary.cache_break !== undefined) {
      events.push({
        id: `ev-cache-${node.id}`,
        exchange_id: node.id,
        ...(node.seq === undefined ? {} : { seq: node.seq }),
        ...(node.turnId === undefined ? {} : { turn_id: node.turnId }),
        ...(node.step === undefined ? {} : { step: node.step }),
        ...(node.startedAt === undefined ? {} : { timestamp: node.startedAt }),
        kind: 'cache_break',
        title: `Prompt Cache Drop (${summary.cache_break.reason})`,
        detail: `Cache read ${summary.cache_break.prev_cache_read.toLocaleString()} → ${summary.cache_break.curr_cache_read.toLocaleString()} tokens`,
        tokens_delta: summary.cache_break.curr_cache_read - summary.cache_break.prev_cache_read,
      });
    }

    const lookup = collectToolCallsFromMessages(node.messages);
    for (let mIdx = 0; mIdx < node.messages.length; mIdx++) {
      const msg = node.messages[mIdx]!;
      const msgHash = node.messageHashes[mIdx] ?? sha256Json(msg);
      if (emittedInjectionHashes.has(msgHash)) continue;
      const identity = classifyMessageRole(msg, lookup);
      if (identity.role !== 'reminder' && identity.role !== 'skill') continue;
      emittedInjectionHashes.add(msgHash);
      const stamp = firstSeen.get(msgHash);
      events.push({
        id: `ev-msg-${node.id}-${mIdx}`,
        exchange_id: stamp?.exchangeId ?? node.id,
        ...(stamp?.seq === undefined ? {} : { seq: stamp.seq }),
        ...(stamp?.turnId === undefined ? {} : { turn_id: stamp.turnId }),
        ...(stamp?.step === undefined ? {} : { step: stamp.step }),
        ...(node.startedAt === undefined ? {} : { timestamp: node.startedAt }),
        kind: identity.role === 'skill' ? 'skill' : 'injection',
        title:
          identity.role === 'skill'
            ? `Skill Loaded · ${identity.name ?? 'skill'}`
            : `Runtime Injection · ${identity.name ?? 'system'}`,
        detail: cleanPreview(msg.content.map(partText), 140),
        tokens_delta: entry.messageTokens[mIdx] ?? 0,
      });
    }

    if (node.status === 'completed' && node.kind === 'turn') {
      prevMain = entry;
    }
  }

  return events;
}

function buildFilesAndCommands(
  items: readonly ContextProfilerItem[],
  nodeById: ReadonlyMap<string, UnifiedExchangeNode>,
): {
  files: ContextFileActivity[];
  commands: ContextCommandActivity[];
} {
  const fileMap = new Map<
    string,
    { ops: Set<string>; readCount: number; writeCount: number; searchCount: number; tokens: number }
  >();
  const commands: ContextCommandActivity[] = [];

  for (const item of items) {
    const meta = item.tool_meta;
    if (meta === undefined) continue;
    const lower = meta.tool_name.toLowerCase();

    if (meta.file_path !== undefined) {
      const acc = fileMap.get(meta.file_path) ?? {
        ops: new Set<string>(),
        readCount: 0,
        writeCount: 0,
        searchCount: 0,
        tokens: 0,
      };
      acc.tokens += item.tokens;
      if (item.role === 'tool' || item.segment === 'tool_call') {
        if (lower.includes('write') || lower.includes('edit') || lower.includes('replace')) {
          acc.ops.add('write');
          if (item.segment === 'tool_call') acc.writeCount += 1;
        } else if (lower.includes('grep') || lower.includes('glob') || lower.includes('search')) {
          acc.ops.add('search');
          if (item.segment === 'tool_call') acc.searchCount += 1;
        } else {
          acc.ops.add('read');
          if (item.segment === 'tool_call') acc.readCount += 1;
        }
      }
      fileMap.set(meta.file_path, acc);
    }

    if (meta.command !== undefined && item.role === 'tool') {
      const entered = item.entered_exchange_id === undefined ? undefined : nodeById.get(item.entered_exchange_id);
      commands.push({
        command: meta.command,
        exchange_id: item.entered_exchange_id ?? 'next',
        ...(item.entered_seq === undefined ? {} : { seq: item.entered_seq }),
        ...(entered?.turnId === undefined ? {} : { turn_id: entered.turnId }),
        ...(entered?.step === undefined ? {} : { step: entered.step }),
        tokens: item.tokens,
        is_error: item.is_error === true,
        ...(meta.duration_ms === undefined ? {} : { duration_ms: meta.duration_ms }),
      });
    }
  }

  const files: ContextFileActivity[] = [...fileMap.entries()]
    .map(([path, acc]) => ({
      path,
      operations: [...acc.ops],
      read_count: Math.max(acc.readCount, acc.ops.has('read') ? 1 : 0),
      write_count: acc.writeCount,
      search_count: acc.searchCount,
      tokens: acc.tokens,
    }))
    .toSorted((a, b) => b.tokens - a.tokens);

  return {
    files,
    commands: commands.toSorted((a, b) => b.tokens - a.tokens),
  };
}

function buildSuggestions(
  summary: ContextExchangeSummary,
  toolsAudit: ContextToolsAuditSummary,
  items: readonly ContextProfilerItem[],
  files: readonly ContextFileActivity[],
): ContextSuggestion[] {
  const suggestions: ContextSuggestion[] = [];

  if (toolsAudit.unused_count >= 5 && toolsAudit.unused_tokens >= 1500) {
    suggestions.push({
      id: 'unused-tools',
      severity: toolsAudit.unused_tokens >= 6000 ? 'warn' : 'info',
      title: `${toolsAudit.unused_count} unused tool schemas in every request`,
      detail: `${toolsAudit.mcp_count > 0 ? `${toolsAudit.mcp_count} MCP tools declared. ` : ''}Disabling unused MCP servers or deferring tools saves tokens on every step.`,
      savings_tokens: toolsAudit.unused_tokens,
    });
  }

  const heavyToolResults = items
    .filter((item) => item.role === 'tool' && item.tokens >= 8000)
    .toSorted((a, b) => b.tokens - a.tokens);
  if (heavyToolResults.length > 0) {
    const top = heavyToolResults[0]!;
    suggestions.push({
      id: `heavy-tool-${top.id}`,
      severity: top.tokens >= 20000 ? 'warn' : 'info',
      title: `Large tool result: ${top.title}`,
      detail: `Single tool output occupies ${top.tokens.toLocaleString()} tokens in active context.`,
      savings_tokens: top.tokens,
    });
  }

  const repeatedReads = files.filter((file) => file.read_count >= 3 && file.tokens >= 4000);
  if (repeatedReads.length > 0) {
    const top = repeatedReads[0]!;
    suggestions.push({
      id: `repeated-read-${top.path}`,
      severity: 'info',
      title: `File read ${top.read_count}× in context: ${shortPathLabel(top.path)}`,
      detail: `Multiple reads of ${top.path} remain in active messages (${top.tokens.toLocaleString()} tokens).`,
    });
  }

  if (summary.cache_break !== undefined) {
    suggestions.push({
      id: `cache-break-${summary.id}`,
      severity: 'warn',
      title: `Prompt cache invalidated (${summary.cache_break.reason})`,
      detail: `Cache hits dropped from ${summary.cache_break.prev_cache_read.toLocaleString()} to ${summary.cache_break.curr_cache_read.toLocaleString()} tokens on this request.`,
    });
  }

  return suggestions;
}

function synthesizeFallbackHttpInfo(
  catalog: IProviderCatalogService | undefined,
  modelAlias: string | undefined,
  protocol: string | undefined,
  modelName: string | undefined,
  wireBody: unknown,
): LlmExchangeHttpInfo {
  const effectiveProtocol = protocol ?? 'openai';
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'text/event-stream',
  };
  let url: string | undefined;
  let betaApi = false;

  if (catalog !== undefined && modelAlias) {
    try {
      const resolved = catalog.get(modelAlias);
      betaApi = resolved.providerOptions?.betaApi === true;
      url = resolveProtocolEndpointUrl(
        effectiveProtocol,
        resolved.endpoint.baseUrl,
        modelName ?? resolved.spec.name,
        true,
        betaApi,
      );
      if (resolved.endpoint.credentials !== undefined) {
        if (effectiveProtocol === 'anthropic') {
          headers['x-api-key'] = '••••••••';
        } else if (effectiveProtocol === 'google-genai' || effectiveProtocol === 'google_genai') {
          headers['x-goog-api-key'] = '••••••••';
        } else {
          headers['authorization'] = 'Bearer ••••••••';
        }
      }
      Object.assign(headers, redactHttpHeaders(resolved.endpoint.headers));
    } catch {
      url = undefined;
    }
  }

  if (
    effectiveProtocol === 'anthropic' &&
    !betaApi &&
    isRecordObject(wireBody) &&
    Array.isArray(wireBody['_betas'])
  ) {
    const betas = (wireBody['_betas'] as readonly unknown[]).filter(
      (b): b is string => typeof b === 'string' && b.length > 0,
    );
    if (betas.length > 0) {
      headers['anthropic-beta'] = betas.join(',');
    }
  }

  return {
    method: 'POST',
    ...(url === undefined ? {} : { url }),
    requestHeaders: headers,
  };
}

function buildExchangeHttpDetail(node: UnifiedExchangeNode): ContextExchangeHttp {
  const baseHttp = node.http;
  const rawRespHeaders = baseHttp?.responseHeaders ?? node.response?.headers;
  const responseHeaders = rawRespHeaders !== undefined ? { ...rawRespHeaders } : {};
  const headersCaptured = rawRespHeaders !== undefined && Object.keys(rawRespHeaders).length > 0;
  const statusCode =
    baseHttp?.statusCode ??
    node.response?.statusCode ??
    node.response?.error?.statusCode ??
    (node.status === 'completed' ? 200 : undefined);
  const statusText = statusCode === undefined ? undefined : STATUS_CODES[statusCode];

  return {
    method: baseHttp?.method ?? 'POST',
    ...(baseHttp?.url === undefined ? {} : { url: baseHttp.url }),
    ...(statusCode === undefined ? {} : { status_code: statusCode }),
    ...(statusText === undefined ? {} : { status_text: statusText }),
    request_headers: { ...baseHttp?.requestHeaders },
    response_headers: responseHeaders,
    headers_captured: headersCaptured,
  };
}

function isTimelineRecord(rec: LlmExchangeRecord): boolean {
  if (rec.mainLine) return true;
  return rec.kind === 'compaction' && rec.status !== 'failed' && rec.status !== 'aborted';
}

function collectAgentNodes(agent: IAgentScopeHandle): Promise<{
  readonly recordedCount: number;
  readonly nodes: readonly UnifiedExchangeNode[];
  readonly tokenCounting: ISessionTokenCountingService;
  readonly fallbackMaxTokens?: number;
}> {
  const loop = agent.accessor.get(IAgentLoopService);
  const tokenCounting = agent.accessor.get(ISessionTokenCountingService);
  const exchangeLog = agent.accessor.get(IAgentLlmExchangeLogService);
  let catalog: IProviderCatalogService | undefined;
  try {
    catalog = agent.accessor.get(IProviderCatalogService);
  } catch {
    catalog = undefined;
  }
  const legacyStatus = readLegacyStatus(agent);

  return exchangeLog.readExchanges().then((recorded) => {
    const previewInput = loop.previewNextRequest
      ? loop.previewNextRequest()
      : loop.previewRequestContent();
    const nextPreview: LlmExchangeNextPreview = exchangeLog.buildNextPreview(previewInput);

    const timelineRecords = recorded.filter(isTimelineRecord);
    const fallbackTurn =
      timelineRecords.length === 0
        ? recorded.filter((rec) => rec.kind === 'turn').at(-1)
        : undefined;
    const selectedRecords =
      timelineRecords.length > 0
        ? timelineRecords
        : fallbackTurn === undefined
          ? []
          : [fallbackTurn];

    const recordedNodes: ExchangeNodeDraft[] = selectedRecords.map((rec, idx) => ({
      id: rec.id,
      seq: idx + 1,
      kind: rec.kind,
      status: rec.status,
      attempt: rec.attempt,
      ...(rec.recoveryProjection === undefined ? {} : { recoveryProjection: rec.recoveryProjection }),
      ...(rec.turnId === undefined ? {} : { turnId: rec.turnId }),
      ...(rec.step === undefined ? {} : { step: rec.step }),
      startedAt: rec.startedAt,
      ...(rec.finishedAt === undefined ? {} : { finishedAt: rec.finishedAt }),
      provider: rec.provider,
      protocol: rec.protocol,
      model: rec.model,
      modelAlias: rec.modelAlias,
      ...(rec.maxContextTokens === undefined ? {} : { maxContextTokens: rec.maxContextTokens }),
      ...(rec.maxOutputTokens === undefined ? {} : { maxOutputTokens: rec.maxOutputTokens }),
      ...(rec.thinkingEffort === undefined ? {} : { thinkingEffort: rec.thinkingEffort }),
      systemPrompt: rec.systemPrompt,
      systemPromptHash: rec.systemPromptHash,
      tools: rec.tools,
      toolsHash: rec.toolsHash,
      messages: rec.messages,
      messageHashes: rec.messages.map(canonicalMessageHash),
      wireBody: rec.wireBody,
      http:
        rec.http ??
        synthesizeFallbackHttpInfo(catalog, rec.modelAlias, rec.protocol, rec.model, rec.wireBody),
      ...(rec.response === undefined ? {} : { response: rec.response }),
    }));

    const nextModel =
      nextPreview.model ??
      nextPreview.modelAlias ??
      loop.data().modelAlias ??
      legacyStatus?.model ??
      undefined;

    const lastRecordedMax = recordedNodes.at(-1)?.maxContextTokens;
    const nextMaxContextTokens = nextPreview.maxContextTokens ?? lastRecordedMax;
    const nextAlias = nextPreview.modelAlias ?? loop.data().modelAlias ?? undefined;
    const nextNode: ExchangeNodeDraft = {
      id: 'next',
      kind: 'next',
      status: 'preview',
      attempt: 1,
      ...(nextPreview.provider === undefined ? {} : { provider: nextPreview.provider }),
      ...(nextPreview.protocol === undefined ? {} : { protocol: nextPreview.protocol }),
      ...(nextModel === undefined || nextModel.length === 0 ? {} : { model: nextModel }),
      ...(nextPreview.modelAlias === undefined ? {} : { modelAlias: nextPreview.modelAlias }),
      ...(nextMaxContextTokens === undefined ? {} : { maxContextTokens: nextMaxContextTokens }),
      ...(nextPreview.maxOutputTokens === undefined ? {} : { maxOutputTokens: nextPreview.maxOutputTokens }),
      ...(nextPreview.thinkingEffort === undefined ? {} : { thinkingEffort: nextPreview.thinkingEffort }),
      systemPrompt: nextPreview.systemPrompt,
      systemPromptHash: nextPreview.systemPromptHash,
      tools: nextPreview.tools,
      toolsHash: nextPreview.toolsHash,
      messages: nextPreview.messages,
      messageHashes: nextPreview.messages.map(canonicalMessageHash),
      ...(nextPreview.wireBody === undefined ? {} : { wireBody: nextPreview.wireBody }),
      http:
        nextPreview.http ??
        synthesizeFallbackHttpInfo(
          catalog,
          nextAlias,
          nextPreview.protocol,
          nextModel,
          nextPreview.wireBody,
        ),
    };

    const resolvedFallbackMax =
      missingConfiguredModelAlias(agent) !== undefined
        ? (lastRecordedMax ?? legacyStatus?.maxContextTokens)
        : (legacyStatus?.maxContextTokens ?? nextPreview.maxContextTokens ?? lastRecordedMax);
    return {
      recordedCount: recorded.length,
      nodes: assignEpochs([...recordedNodes, nextNode]),
      tokenCounting,
      ...(resolvedFallbackMax === undefined ? {} : { fallbackMaxTokens: resolvedFallbackMax }),
    };
  });
}

export async function readSessionContextExchanges(
  sessionId: string,
  agentId: string,
  agent: IAgentScopeHandle,
): Promise<ContextExchangesResponse> {
  const { recordedCount, nodes, tokenCounting, fallbackMaxTokens } = await collectAgentNodes(agent);
  const calibrated = calibrateNodes(nodes, tokenCounting, fallbackMaxTokens);
  const firstSeen = buildHashFirstSeenMap(calibrated);
  const events = buildLifecycleEvents(calibrated, firstSeen);

  const nextNode = nodes.at(-1);
  const hasConversationHistory = (nextNode?.messages ?? []).some(
    (msg) => msg.origin?.kind !== 'injection',
  );
  const legacyHistory = recordedCount === 0 && hasConversationHistory;

  return {
    session_id: sessionId,
    agent_id: agentId,
    captured_at: Date.now(),
    legacy_history: legacyHistory,
    exchanges: calibrated.map((c) => c.summary),
    events,
  };
}

export async function readSessionContextExchangeDetail(
  agent: IAgentScopeHandle,
  exchangeId: string,
): Promise<ContextExchangeDetail | undefined> {
  const { nodes, tokenCounting, fallbackMaxTokens } = await collectAgentNodes(agent);
  const calibrated = calibrateNodes(nodes, tokenCounting, fallbackMaxTokens);
  const targetIdx = calibrated.findIndex((c) => c.node.id === exchangeId);
  if (targetIdx === -1) return undefined;

  const target = calibrated[targetIdx]!;
  const items = buildProfilerItemsForExchange(
    target,
    resolveMessageStamps(calibrated, targetIdx),
    tokenCounting,
    target.node.id,
  );

  const callCounts = new Map<string, number>();
  const seenCallIds = new Set<string>();
  const recordCall = (id: string, name: string): void => {
    if (seenCallIds.has(id)) return;
    seenCallIds.add(id);
    callCounts.set(name, (callCounts.get(name) ?? 0) + 1);
  };
  for (let i = 0; i <= targetIdx; i++) {
    const ex = calibrated[i]!;
    for (const msg of ex.node.messages) {
      if (msg.role === 'assistant' && msg.toolCalls !== undefined) {
        for (const call of msg.toolCalls) recordCall(call.id, call.name);
      }
    }
    for (const call of ex.node.response?.message?.toolCalls ?? []) {
      recordCall(call.id, call.name);
    }
  }

  const tools: ContextToolAuditItem[] = target.node.tools.map((tool, i) => ({
    id: `${target.node.id}-tool-${i}`,
    name: tool.name,
    source: tool.source,
    tokens: target.toolTokens[i] ?? 0,
    call_count: callCounts.get(tool.name) ?? 0,
    description: tool.description,
    params: parseSchemaParams(tool.parameters),
    raw_schema: tool,
  }));

  const totalToolTokens = tools.reduce((acc, t) => acc + t.tokens, 0);
  const unusedTools = tools.filter((t) => t.call_count === 0);
  const mcpTools = tools.filter((t) => t.source === 'mcp');
  const toolsAudit: ContextToolsAuditSummary = {
    total_count: tools.length,
    total_tokens: totalToolTokens,
    unused_count: unusedTools.length,
    unused_tokens: unusedTools.reduce((acc, t) => acc + t.tokens, 0),
    mcp_count: mcpTools.length,
    mcp_tokens: mcpTools.reduce((acc, t) => acc + t.tokens, 0),
  };

  let delta: ContextExchangeDelta | null = null;
  if (target.prevMainIndex !== undefined) {
    const prev = calibrated[target.prevMainIndex]!;
    const prevItems = buildProfilerItemsForExchange(
      prev,
      resolveMessageStamps(calibrated, target.prevMainIndex),
      tokenCounting,
      prev.node.id,
    );
    const prefixIntact = hasPrefixHashes(prev.node.messageHashes, target.node.messageHashes);
    const prevSysItems = prevItems.filter((it) => it.role !== 'system');
    const currNonSysItems = items.filter((it) => it.role !== 'system');

    let addedItems: ContextProfilerItem[];
    let removedItems: ContextProfilerItem[];
    if (prefixIntact) {
      const prevHashCounts = new Map<string, number>();
      for (const it of prevSysItems) {
        prevHashCounts.set(it.hash, (prevHashCounts.get(it.hash) ?? 0) + 1);
      }
      addedItems = [];
      for (const it of currNonSysItems) {
        const remaining = prevHashCounts.get(it.hash) ?? 0;
        if (remaining > 0) {
          prevHashCounts.set(it.hash, remaining - 1);
        } else {
          addedItems.push(it);
        }
      }
      removedItems = [];
    } else {
      const currHashes = new Set(currNonSysItems.map((it) => it.hash));
      const prevHashes = new Set(prevSysItems.map((it) => it.hash));
      addedItems = currNonSysItems.filter((it) => !prevHashes.has(it.hash));
      removedItems = prevSysItems.filter((it) => !currHashes.has(it.hash));
    }

    const prevToolMap = new Map(prev.node.tools.map((t, i) => [t.name, { tool: t, tokens: prev.toolTokens[i] ?? 0 }]));
    const currToolMap = new Map(target.node.tools.map((t, i) => [t.name, { tool: t, tokens: target.toolTokens[i] ?? 0 }]));

    const toolsAdded = target.node.tools
      .filter((t) => !prevToolMap.has(t.name))
      .map((t) => ({
        name: t.name,
        source: t.source,
        tokens: currToolMap.get(t.name)?.tokens ?? 0,
      }));
    const toolsRemoved = prev.node.tools
      .filter((t) => !currToolMap.has(t.name))
      .map((t) => ({
        name: t.name,
        source: t.source,
        tokens: prevToolMap.get(t.name)?.tokens ?? 0,
      }));

    delta = {
      previous_exchange_id: prev.node.id,
      ...(prev.node.seq === undefined ? {} : { previous_seq: prev.node.seq }),
      previous_input_tokens: prev.summary.tokens.input,
      previous_output_tokens: prev.summary.tokens.output ?? 0,
      current_input_tokens: target.summary.tokens.input,
      net_delta_tokens: target.summary.tokens.input - prev.summary.tokens.input,
      prefix_intact: prefixIntact,
      system_changed:
        prev.node.systemPromptHash === target.node.systemPromptHash
          ? null
          : { before_tokens: prev.systemTokens, after_tokens: target.systemTokens },
      tools_added: toolsAdded,
      tools_removed: toolsRemoved,
      added_items: addedItems,
      removed_items: removedItems,
    };
  }

  const { files, commands } = buildFilesAndCommands(
    items,
    new Map(calibrated.map((entry) => [entry.node.id, entry.node])),
  );
  const suggestions = buildSuggestions(target.summary, toolsAudit, items, files);

  const responseMeta =
    target.node.response === undefined
      ? undefined
      : {
          ...(target.node.response.usage === undefined ? {} : { usage: target.node.response.usage }),
          ...(target.node.response.timing === undefined ? {} : { timing: target.node.response.timing }),
          ...(target.node.response.finishReason === undefined
            ? {}
            : { finish_reason: target.node.response.finishReason }),
          ...(target.node.response.rawFinishReason === undefined
            ? {}
            : { raw_finish_reason: target.node.response.rawFinishReason }),
          ...(target.node.response.requestId === undefined ? {} : { request_id: target.node.response.requestId }),
          ...(target.node.response.messageId === undefined ? {} : { message_id: target.node.response.messageId }),
          ...(target.node.response.message === undefined
            ? {}
            : { assistant_message: target.node.response.message }),
          ...(target.node.response.error === undefined
            ? {}
            : {
                error: {
                  ...(target.node.response.error.kind === undefined
                    ? {}
                    : { kind: target.node.response.error.kind }),
                  message: target.node.response.error.message,
                  ...(target.node.response.error.statusCode === undefined
                    ? {}
                    : { status_code: target.node.response.error.statusCode }),
                },
              }),
        };

  const httpDetail = buildExchangeHttpDetail(target.node);

  return {
    exchange: target.summary,
    tools_audit: toolsAudit,
    tools,
    items,
    delta,
    files,
    commands,
    suggestions,
    http: httpDetail,
    ...(target.node.wireBody === undefined ? {} : { wire_body: target.node.wireBody }),
    ...(responseMeta === undefined ? {} : { response_meta: responseMeta }),
  };
}
