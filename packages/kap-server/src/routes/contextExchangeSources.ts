import { createHash } from 'node:crypto';

import {
  collectLoopRequestSnapshots,
  IAgentLoopService,
  IAgentToolRegistryService,
  IManagedPolicyService,
  IWireService,
  withManagedInstructions,
  type IAgentScopeHandle,
  type LoopRequestSnapshot,
  type PromptOrigin,
  type ToolSource,
  type WireRecord,
} from '@moonshot-ai/agent-core-v2';
import type { ContentPart, Message, ToolCall, ToolDescription } from '@moonshot-ai/core/llm/message';
import type { LlmTiming } from '@moonshot-ai/core/llm/response';
import type { TokenUsage } from '@moonshot-ai/core/llm/usage';

import type { ContextExchangeKind, ContextExchangeStatus } from '../protocol/rest-context';

const MEDIA_MIN_REDACT_LEN = 512;

export interface ExchangeToolEntry {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly source: ToolSource;
}

export interface ExchangeMessageEntry {
  readonly role: 'system' | 'user' | 'assistant' | 'tool';
  readonly content: readonly ContentPart[];
  readonly model?: string;
  readonly toolCalls?: readonly ToolCall[];
  readonly toolCallId?: string;
  readonly tools?: readonly ExchangeToolEntry[];
  readonly origin?: PromptOrigin;
  readonly isError?: boolean;
  readonly note?: string;
  readonly durationMs?: number;
}

export interface ExchangeResponseError {
  readonly kind?: string;
  readonly message: string;
}

export interface ExchangeResponse {
  readonly message?: ExchangeMessageEntry;
  readonly usage?: TokenUsage;
  readonly timing?: LlmTiming;
  readonly finishReason?: string | null;
  readonly rawFinishReason?: string | null;
  readonly requestId?: string;
  readonly messageId?: string;
  readonly error?: ExchangeResponseError;
}

export interface ExchangeSourceContext {
  readonly records: readonly WireRecord[];
  readonly toolSources: ReadonlyMap<string, ToolSource>;
  readonly toolSourcesKey: string;
  readonly managedInstructions: string;
}

export interface ExchangeSource {
  readonly id: string;
  readonly kind: ContextExchangeKind;
  readonly status: ContextExchangeStatus;
  readonly attempt: number;
  readonly turnId?: number;
  readonly step?: number;
  readonly startedAt?: number;
  readonly finishedAt?: number;
  readonly provider?: string;
  readonly protocol?: string;
  readonly model?: string;
  readonly modelAlias?: string;
  readonly thinkingEffort?: string;
  readonly systemPrompt: string;
  readonly systemPromptHash: string;
  readonly tools: readonly ExchangeToolEntry[];
  readonly toolsHash: string;
  readonly toolsFromRequest: boolean;
  readonly messages: readonly ExchangeMessageEntry[];
  readonly response?: ExchangeResponse;
}

export function sha256Json(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function sha256Text(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function redactDataUrl(url: string): string {
  if (url.length <= MEDIA_MIN_REDACT_LEN) return url;
  const base64Idx = url.indexOf(';base64,');
  if (url.startsWith('data:') && base64Idx !== -1) {
    const prefix = url.slice(0, base64Idx + 8);
    return `${prefix}[encoded media · ${url.length - prefix.length} chars]`;
  }
  return `[encoded media · ${url.length} chars]`;
}

function redactContentPartMedia(part: ContentPart): ContentPart {
  if (part.type === 'image_url') return { ...part, imageUrl: { ...part.imageUrl, url: redactDataUrl(part.imageUrl.url) } };
  if (part.type === 'audio_url') return { ...part, audioUrl: { ...part.audioUrl, url: redactDataUrl(part.audioUrl.url) } };
  if (part.type === 'video_url') return { ...part, videoUrl: { ...part.videoUrl, url: redactDataUrl(part.videoUrl.url) } };
  return part;
}

function normalizeTool(tool: ToolDescription, sources: ReadonlyMap<string, ToolSource>): ExchangeToolEntry {
  return {
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters ?? {},
    source: sources.get(tool.name) ?? (tool.name.startsWith('mcp__') ? 'mcp' : 'builtin'),
  };
}

const normalizedMessageCache = new WeakMap<Message, ExchangeMessageEntry>();

function normalizeMessage(message: Message, sources: ReadonlyMap<string, ToolSource>): ExchangeMessageEntry {
  const usesToolSources = message.role === 'system' && message.tools !== undefined && message.tools.length > 0;
  if (usesToolSources) return normalizedMessageOf(message, sources);
  const cached = normalizedMessageCache.get(message);
  if (cached !== undefined) return cached;
  const entry = normalizedMessageOf(message, sources);
  normalizedMessageCache.set(message, entry);
  return entry;
}

function normalizedMessageOf(message: Message, sources: ReadonlyMap<string, ToolSource>): ExchangeMessageEntry {
  const attrs = message.attributes as Record<string, unknown> | undefined;
  const origin = attrs?.['origin'] as PromptOrigin | undefined;
  const note = typeof attrs?.['note'] === 'string' ? attrs['note'] : undefined;
  const durationMs = typeof attrs?.['durationMs'] === 'number' ? attrs['durationMs'] : undefined;
  const base = {
    role: message.role,
    content: message.content.map(redactContentPartMedia),
    ...(origin === undefined ? {} : { origin }),
    ...(attrs?.['isError'] === true ? { isError: true } : {}),
    ...(note === undefined ? {} : { note }),
    ...(durationMs === undefined ? {} : { durationMs }),
  };
  if (message.role === 'assistant') {
    const model = message.attributes?.model?.model;
    return {
      ...base,
      ...(model ? { model } : {}),
      ...(message.toolCalls.length > 0 ? { toolCalls: message.toolCalls } : {}),
    };
  }
  if (message.role === 'tool') return { ...base, toolCallId: message.toolCallId };
  if (message.role === 'system' && message.tools !== undefined && message.tools.length > 0) {
    return { ...base, tools: message.tools.map((tool) => normalizeTool(tool, sources)) };
  }
  return base;
}

function toolSourceMap(agent: IAgentScopeHandle): ReadonlyMap<string, ToolSource> {
  const map = new Map<string, ToolSource>();
  try {
    for (const ref of agent.accessor.get(IAgentToolRegistryService).listReferences()) map.set(ref.name, ref.source);
  } catch {
    return map;
  }
  return map;
}

function managedInstructionsOf(agent: IAgentScopeHandle): string {
  try {
    return agent.accessor.get(IManagedPolicyService).instructions;
  } catch {
    return '';
  }
}

function timingOf(end: NonNullable<LoopRequestSnapshot['end']>): LlmTiming | undefined {
  if (end.llmFirstTokenLatencyMs === undefined || end.llmStreamDurationMs === undefined) return undefined;
  return {
    firstTokenLatencyMs: end.llmFirstTokenLatencyMs,
    streamDurationMs: end.llmStreamDurationMs,
    serverDecodeMs: end.llmServerDecodeMs ?? 0,
    clientConsumeMs: end.llmClientConsumeMs ?? 0,
    ...(end.llmRequestBuildMs === undefined ? {} : { requestBuildMs: end.llmRequestBuildMs }),
    ...(end.llmServerFirstTokenMs === undefined ? {} : { serverFirstTokenMs: end.llmServerFirstTokenMs }),
    ...(end.llmClientBlockedMs === undefined ? {} : { clientBlockedMs: end.llmClientBlockedMs }),
  };
}

function responseOf(
  snapshot: LoopRequestSnapshot,
  sources: ReadonlyMap<string, ToolSource>,
): ExchangeResponse | undefined {
  const end = snapshot.end;
  const usage = end?.usage ?? snapshot.usage;
  const timing = end === undefined ? undefined : timingOf(end);
  const response: ExchangeResponse = {
    ...(snapshot.reply === undefined ? {} : { message: normalizeMessage(snapshot.reply, sources) }),
    ...(usage === undefined ? {} : { usage }),
    ...(timing === undefined ? {} : { timing }),
    ...(end?.finishReason === undefined ? {} : { finishReason: end.finishReason }),
    ...(end?.rawFinishReason === undefined ? {} : { rawFinishReason: end.rawFinishReason }),
    ...(end?.requestId === undefined ? {} : { requestId: end.requestId }),
    ...(end?.messageId === undefined ? {} : { messageId: end.messageId }),
    ...(snapshot.error === undefined
      ? {}
      : { error: { ...(snapshot.error.code === undefined ? {} : { kind: snapshot.error.code }), message: snapshot.error.message } }),
  };
  return Object.keys(response).length === 0 ? undefined : response;
}

interface SourceMemo {
  readonly prompts: Map<string, { readonly systemPrompt: string; readonly systemPromptHash: string }>;
  readonly tools: Map<readonly ToolDescription[], { readonly tools: readonly ExchangeToolEntry[]; readonly toolsHash: string }>;
}

function promptOf(memo: SourceMemo, rawPrompt: string, managedInstructions: string) {
  const cached = memo.prompts.get(rawPrompt);
  if (cached !== undefined) return cached;
  const systemPrompt = withManagedInstructions(rawPrompt, managedInstructions);
  const entry = { systemPrompt, systemPromptHash: sha256Text(systemPrompt) };
  memo.prompts.set(rawPrompt, entry);
  return entry;
}

function toolsOf(memo: SourceMemo, rawTools: readonly ToolDescription[], sources: ReadonlyMap<string, ToolSource>) {
  const cached = memo.tools.get(rawTools);
  if (cached !== undefined) return cached;
  const tools = rawTools.filter((tool) => tool.deferred !== true).map((tool) => normalizeTool(tool, sources));
  const entry = { tools, toolsHash: sha256Json(tools) };
  memo.tools.set(rawTools, entry);
  return entry;
}

function sourceOf(
  snapshot: LoopRequestSnapshot,
  context: ExchangeSourceContext,
  memo: SourceMemo,
): ExchangeSource {
  const sources = context.toolSources;
  const { systemPrompt, systemPromptHash } = promptOf(memo, snapshot.profile?.systemPrompt ?? '', context.managedInstructions);
  const { tools, toolsHash } = toolsOf(memo, snapshot.tools, sources);
  const response = responseOf(snapshot, sources);
  const protocol = snapshot.end?.provider;
  const modelAlias = snapshot.modelAlias ?? snapshot.profile?.modelAlias;
  return {
    id: snapshot.id,
    kind: snapshot.kind,
    status: snapshot.status,
    attempt: snapshot.attempt,
    ...(snapshot.turnId === undefined ? {} : { turnId: snapshot.turnId }),
    ...(snapshot.step === undefined ? {} : { step: snapshot.step }),
    ...(snapshot.startedAt === undefined ? {} : { startedAt: snapshot.startedAt }),
    ...(snapshot.finishedAt === undefined ? {} : { finishedAt: snapshot.finishedAt }),
    ...(protocol === undefined ? {} : { protocol }),
    ...(snapshot.end?.model === undefined ? {} : { model: snapshot.end.model }),
    ...(modelAlias === undefined ? {} : { modelAlias }),
    ...(snapshot.profile?.thinkingLevel === undefined ? {} : { thinkingEffort: snapshot.profile.thinkingLevel }),
    systemPrompt,
    systemPromptHash,
    tools,
    toolsHash,
    toolsFromRequest: snapshot.toolsFromRequest,
    messages: snapshot.messages.map((message) => normalizeMessage(message, sources)),
    ...(response === undefined ? {} : { response }),
  };
}

export async function readExchangeSourceContext(agent: IAgentScopeHandle): Promise<ExchangeSourceContext> {
  const wire = agent.accessor.get(IWireService);
  await wire.ensureOpened();
  const toolSources = toolSourceMap(agent);
  return {
    records: wire.readRestorableChain(),
    toolSources,
    toolSourcesKey: [...toolSources].map(([name, source]) => `${name}=${source}`).toSorted().join('\n'),
    managedInstructions: managedInstructionsOf(agent),
  };
}

export function recordedExchangeSources(context: ExchangeSourceContext): readonly ExchangeSource[] {
  const memo: SourceMemo = { prompts: new Map(), tools: new Map() };
  return collectLoopRequestSnapshots(context.records).map((snapshot) => sourceOf(snapshot, context, memo));
}

export function readNextExchangeSource(agent: IAgentScopeHandle, sources: ReadonlyMap<string, ToolSource>): ExchangeSource {
  const loop = agent.accessor.get(IAgentLoopService);
  const request = loop.previewRequestContent();
  const tools = request.tools.filter((tool) => tool.deferred !== true).map((tool) => normalizeTool(tool, sources));
  const data = loop.data();
  return {
    id: 'next',
    kind: 'next',
    status: 'preview',
    attempt: 1,
    ...(data.modelAlias ? { modelAlias: data.modelAlias } : {}),
    ...(data.thinkingLevel ? { thinkingEffort: data.thinkingLevel } : {}),
    systemPrompt: request.systemPrompt,
    systemPromptHash: sha256Text(request.systemPrompt),
    tools,
    toolsHash: sha256Json(tools),
    toolsFromRequest: true,
    messages: request.messages.map((message) => normalizeMessage(message, sources)),
  };
}
