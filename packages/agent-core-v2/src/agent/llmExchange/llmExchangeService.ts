import { Service } from '#/_base/di/service';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { IEventBus } from '#/app/event/eventBus';
import { IFlagService } from '#/app/flag/flag';
import { LifecycleScope } from '#/app/scopes';
import { ContextClear } from '#/agent/contextMemory/contextEvents';
import { IAgentConversationUndoParticipantRegistry } from '#/agent/contextMemory/conversationUndoParticipants';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { CONTEXT_INSPECTOR_FLAG_ID } from '#/features/tokenCounting/flag';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { ISessionLockService } from '#/persistence/interface/sessionLock';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import type { ToolSource } from '#/tool/toolContract';
import { IWireService } from '#/wire/wire';
import type { Message, ToolDescription } from '@moonshot-ai/core/llm/message';
import type { LlmOutcome, LlmTiming } from '@moonshot-ai/core/llm/response';
import type { TokenUsage } from '@moonshot-ai/core/llm/usage';

import {
  AGENT_LLM_EXCHANGES_RECORD_KEY,
  buildOutboundRequestHttpInfo,
  classifyExchangeKind,
  encodeRequestWireBody,
  IAgentLlmExchangeLogService,
  normalizeExchangeMessage,
  normalizeExchangeTool,
  redactHttpHeaders,
  sha256Json,
  sha256Text,
  type LlmExchangeCaptureInput,
  type LlmExchangeHttpInfo,
  type LlmExchangeKind,
  type LlmExchangeMessageEntry,
  type LlmExchangeNextPreview,
  type LlmExchangeRecord,
  type LlmExchangeResponse,
  type LlmExchangeResponseError,
  type LlmExchangeStatus,
  type LlmExchangeToolEntry,
} from './llmExchange';

const CHUNK_REF_KEY = '__chunk_ref';
const CHUNK_LIST_KEY = '__chunk_list';

interface ChunkLogEntry {
  readonly type: 'chunk';
  readonly hash: string;
  readonly value: unknown;
}

interface ExchangeLogEntry {
  readonly type: 'exchange';
  readonly id: string;
  readonly seq: number;
  readonly kind: LlmExchangeKind;
  readonly status: Exclude<LlmExchangeStatus, 'in_flight'>;
  readonly attempt: number;
  readonly mainLine: boolean;
  readonly recoveryProjection?: string;
  readonly turnId?: number;
  readonly step?: number;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly provider: string;
  readonly protocol: string;
  readonly model: string;
  readonly modelAlias: string;
  readonly maxContextTokens?: number;
  readonly maxOutputTokens?: number;
  readonly thinkingEffort?: string;
  readonly temperature?: number;
  readonly topP?: number;
  readonly systemPromptHash: string;
  readonly toolsHash: string;
  readonly messageHashes: readonly string[];
  readonly wireSkeleton?: unknown;
  readonly http?: LlmExchangeHttpInfo;
  readonly response?: LlmExchangeResponse;
}

interface ClearLogEntry {
  readonly type: 'clear';
  readonly time: number;
}

interface UndoLogEntry {
  readonly type: 'undo';
  readonly maxTurnId: number | null;
  readonly time: number;
}

type PersistedExchangeLogEntry = ChunkLogEntry | ExchangeLogEntry | ClearLogEntry | UndoLogEntry;

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function dehydrateWireBody(
  wireBody: unknown,
  emitChunk: (value: unknown) => string,
): unknown {
  if (!isRecordObject(wireBody)) return wireBody;
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(wireBody)) {
    if ((key === 'messages' || key === 'input' || key === 'contents') && Array.isArray(val)) {
      out[key] = { [CHUNK_LIST_KEY]: val.map((entry) => emitChunk(entry)) };
    } else if ((key === 'tools' || key === 'system' || key === 'instructions') && val !== undefined) {
      out[key] = { [CHUNK_REF_KEY]: emitChunk(val) };
    } else if (key === 'config' && isRecordObject(val)) {
      out[key] = dehydrateConfigNode(val, emitChunk);
    } else {
      out[key] = val;
    }
  }
  return out;
}

function dehydrateConfigNode(
  config: Record<string, unknown>,
  emitChunk: (value: unknown) => string,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(config)) {
    if ((key === 'tools' || key === 'systemInstruction') && val !== undefined) {
      out[key] = { [CHUNK_REF_KEY]: emitChunk(val) };
    } else {
      out[key] = val;
    }
  }
  return out;
}

function hydrateWireBody(skeleton: unknown, chunks: ReadonlyMap<string, unknown>): unknown {
  if (!isRecordObject(skeleton)) return skeleton;
  if (typeof skeleton[CHUNK_REF_KEY] === 'string' && Object.keys(skeleton).length === 1) {
    return chunks.get(skeleton[CHUNK_REF_KEY]) ?? null;
  }
  if (Array.isArray(skeleton[CHUNK_LIST_KEY]) && Object.keys(skeleton).length === 1) {
    return (skeleton[CHUNK_LIST_KEY] as readonly unknown[]).map((hash) =>
      typeof hash === 'string' ? (chunks.get(hash) ?? null) : null,
    );
  }
  return Object.fromEntries(
    Object.entries(skeleton).map(([key, val]) => [key, hydrateWireBody(val, chunks)]),
  );
}

function highestSurvivingTurnId(wire: IWireService): number | null {
  let maxTurnId: number | null = null;
  for (const { record } of wire.readLoopChain()) {
    if (record.type === 'turn.prompt' && typeof record['turnId'] === 'number') {
      maxTurnId = maxTurnId === null ? record['turnId'] : Math.max(maxTurnId, record['turnId']);
    } else if (record.type === 'context.append_loop_event' && isRecordObject(record['event'])) {
      const turnStr = record['event']['turnId'];
      if (typeof turnStr === 'string') {
        const parsed = Number.parseInt(turnStr, 10);
        if (Number.isInteger(parsed)) {
          maxTurnId = maxTurnId === null ? parsed : Math.max(maxTurnId, parsed);
        }
      }
    }
  }
  return maxTurnId;
}

export class AgentLlmExchangeLogService extends Service implements IAgentLlmExchangeLogService {
  declare readonly _serviceBrand: undefined;

  private readonly storageScope: string;
  private hydratedPromise: Promise<void> | undefined;
  private readonly chunks = new Map<string, unknown>();
  private readonly persistedHashes = new Set<string>();
  private readonly localExchangeKeys = new Set<string>();
  private completedExchanges: LlmExchangeRecord[] = [];
  private readonly inFlight = new Map<string, LlmExchangeRecord>();
  private nextSeq = 1;
  private hasEntries = false;

  constructor(
    @IAgentScopeContext scopeContext: IAgentScopeContext,
    @IAppendLogStore private readonly appendLog: IAppendLogStore,
    @ISessionLockService private readonly sessionLocks: ISessionLockService,
    @ISessionContext private readonly sessionContext: ISessionContext,
    @IAgentToolRegistryService private readonly toolRegistry: IAgentToolRegistryService,
    @IEventBus eventBus: IEventBus,
    @IAgentConversationUndoParticipantRegistry undoRegistry: IAgentConversationUndoParticipantRegistry,
    @IWireService private readonly wire: IWireService,
    @IFlagService private readonly flags: IFlagService,
  ) {
    super();
    this.storageScope = scopeContext.scope();
    const agentId = scopeContext.agentId;
    this._register(this.appendLog.acquire(this.storageScope, AGENT_LLM_EXCHANGES_RECORD_KEY));
    this._register(
      this.appendLog.bindWriteGuard(this.storageScope, AGENT_LLM_EXCHANGES_RECORD_KEY, () =>
        this.sessionLocks.tryHold(this.sessionContext.sessionId),
      ),
    );
    this._register(
      eventBus.subscribe(ContextClear, (event) => {
        if (event.agentId === agentId) this.handleClear();
      }),
    );
    this._register(
      undoRegistry.register({
        id: 'llmExchangeLog',
        reconcileAfterUndo: async () => {
          await this.ensureHydrated();
          if (!this.hasEntries) return;
          const maxTurnId = highestSurvivingTurnId(this.wire);
          this.applyUndoFilter(maxTurnId);
          this.appendEntry({ type: 'undo', maxTurnId, time: Date.now() });
        },
      }),
    );
  }

  private toolSourceMap(): ReadonlyMap<string, ToolSource> {
    const map = new Map<string, ToolSource>();
    for (const ref of this.toolRegistry.listReferences()) {
      map.set(ref.name, ref.source);
    }
    return map;
  }

  private ensureHydrated(): Promise<void> {
    this.hydratedPromise ??= this.hydrateFromDisk();
    return this.hydratedPromise;
  }

  private async hydrateFromDisk(): Promise<void> {
    const diskChunks = new Map<string, unknown>();
    let diskExchanges: LlmExchangeRecord[] = [];
    let maxSeq = 0;

    try {
      for await (const raw of this.appendLog.read<PersistedExchangeLogEntry>(
        this.storageScope,
        AGENT_LLM_EXCHANGES_RECORD_KEY,
        { onTruncate: () => {} },
      )) {
        if (!isRecordObject(raw) || typeof raw['type'] !== 'string') continue;
        this.hasEntries = true;
        if (raw.type === 'chunk' && typeof raw.hash === 'string') {
          diskChunks.set(raw.hash, raw.value);
          this.persistedHashes.add(raw.hash);
          continue;
        }
        if (raw.type === 'clear') {
          diskExchanges = [];
          continue;
        }
        if (raw.type === 'undo') {
          const maxTurnId = raw.maxTurnId;
          diskExchanges = diskExchanges.filter((entry) =>
            entry.turnId === undefined
              ? maxTurnId !== null
              : maxTurnId !== null && entry.turnId <= maxTurnId,
          );
          continue;
        }
        if (raw.type === 'exchange' && typeof raw.id === 'string' && typeof raw.seq === 'number') {
          const localKey = `${raw.startedAt}:${raw.finishedAt ?? ''}:${raw.systemPromptHash}:${raw.messageHashes.join(',')}`;
          if (this.localExchangeKeys.has(localKey)) {
            continue;
          }
          const effectiveSeq = raw.seq > maxSeq ? raw.seq : maxSeq + 1;
          const effectiveId = raw.seq > maxSeq ? raw.id : `req-${effectiveSeq}`;
          maxSeq = effectiveSeq;
          const systemPrompt = (diskChunks.get(raw.systemPromptHash) as string | undefined) ?? '';
          const tools = (diskChunks.get(raw.toolsHash) as readonly LlmExchangeToolEntry[] | undefined) ?? [];
          const messages = raw.messageHashes
            .map((hash) => diskChunks.get(hash) as LlmExchangeMessageEntry | undefined)
            .filter((msg): msg is LlmExchangeMessageEntry => msg !== undefined);
          const wireBody = raw.wireSkeleton === undefined
            ? undefined
            : hydrateWireBody(raw.wireSkeleton, diskChunks);
          diskExchanges.push({
            id: effectiveId,
            seq: effectiveSeq,
            kind: raw.kind,
            status: raw.status,
            attempt: raw.attempt,
            mainLine: raw.mainLine,
            ...(raw.recoveryProjection === undefined ? {} : { recoveryProjection: raw.recoveryProjection }),
            ...(raw.turnId === undefined ? {} : { turnId: raw.turnId }),
            ...(raw.step === undefined ? {} : { step: raw.step }),
            startedAt: raw.startedAt,
            finishedAt: raw.finishedAt,
            provider: raw.provider,
            protocol: raw.protocol,
            model: raw.model,
            modelAlias: raw.modelAlias,
            ...(raw.maxContextTokens === undefined ? {} : { maxContextTokens: raw.maxContextTokens }),
            ...(raw.maxOutputTokens === undefined ? {} : { maxOutputTokens: raw.maxOutputTokens }),
            ...(raw.thinkingEffort === undefined ? {} : { thinkingEffort: raw.thinkingEffort }),
            ...(raw.temperature === undefined ? {} : { temperature: raw.temperature }),
            ...(raw.topP === undefined ? {} : { topP: raw.topP }),
            systemPrompt,
            systemPromptHash: raw.systemPromptHash,
            tools,
            toolsHash: raw.toolsHash,
            messages,
            messageHashes: raw.messageHashes,
            wireBody,
            ...(raw.http === undefined ? {} : { http: raw.http }),
            ...(raw.response === undefined ? {} : { response: raw.response }),
          });
        }
      }
    } catch {
      return;
    }

    for (const [hash, val] of diskChunks) {
      if (!this.chunks.has(hash)) this.chunks.set(hash, val);
    }

    if (diskExchanges.length > 0) {
      if (this.completedExchanges.length === 0) {
        this.completedExchanges = diskExchanges;
        this.nextSeq = Math.max(this.nextSeq, maxSeq + 1);
      } else {
        const offset = maxSeq;
        const renumbered = this.completedExchanges.map((entry) => ({
          ...entry,
          seq: entry.seq + offset,
          id: `req-${entry.seq + offset}`,
        }));
        this.completedExchanges = [...diskExchanges, ...renumbered];
        this.nextSeq += offset;
      }
    }
  }

  private handleClear(): void {
    this.completedExchanges = [];
    this.inFlight.clear();
    const entry: ClearLogEntry = { type: 'clear', time: Date.now() };
    if (this.recording()) {
      this.appendEntry(entry);
      return;
    }
    void this.ensureHydrated().then(() => {
      if (!this.hasEntries) return;
      this.completedExchanges = [];
      this.appendEntry(entry);
    });
  }

  private recording(): boolean {
    return this.flags.enabled(CONTEXT_INSPECTOR_FLAG_ID);
  }

  private applyUndoFilter(maxTurnId: number | null): void {
    this.completedExchanges = this.completedExchanges.filter((entry) =>
      entry.turnId === undefined
        ? maxTurnId !== null
        : maxTurnId !== null && entry.turnId <= maxTurnId,
    );
  }

  private appendEntry(entry: PersistedExchangeLogEntry): void {
    try {
      this.appendLog.append(this.storageScope, AGENT_LLM_EXCHANGES_RECORD_KEY, entry);
      this.hasEntries = true;
    } catch {
      return;
    }
  }

  private persistChunk(hash: string, value: unknown): string {
    this.chunks.set(hash, value);
    if (!this.persistedHashes.has(hash)) {
      this.persistedHashes.add(hash);
      this.appendEntry({ type: 'chunk', hash, value });
    }
    return hash;
  }

  private persistValueChunk(value: unknown): string {
    const hash = typeof value === 'string' ? sha256Text(value) : sha256Json(value);
    return this.persistChunk(hash, value);
  }

  beginAttempt(input: LlmExchangeCaptureInput): string | undefined {
    if (!this.recording()) return undefined;
    void this.ensureHydrated();
    const sources = this.toolSourceMap();
    const kind = classifyExchangeKind(input.source);
    const systemPrompt = input.request.profile?.systemPrompt ?? '';
    const systemPromptHash = sha256Text(systemPrompt);
    const tools = (input.request.profile?.tools ?? []).map((tool) => normalizeExchangeTool(tool, sources));
    const toolsHash = sha256Json(tools);
    const messages = input.request.content.messages.map((msg) => normalizeExchangeMessage(msg, sources));
    const messageHashes = messages.map((msg) => sha256Json(msg));
    const wireBody = encodeRequestWireBody(input.request);
    const http = buildOutboundRequestHttpInfo(input.request, input.protocol, wireBody);

    const maxOutput = input.request.model.maxOutputTokens;
    const maxOutputTokens = typeof maxOutput === 'number' ? maxOutput : undefined;
    const maxContextTokens =
      input.maxContextTokens ??
      input.request.model.spec.maxInputSize ??
      input.request.model.spec.maxContextSize;
    const seq = this.nextSeq++;
    const id = `req-${seq}`;
    const turnId = input.source.turnId;
    const step = input.source.type === 'turn' ? input.source.step : undefined;
    const thinkingEffort = input.request.model.thinking?.effort;
    const temperature = input.request.model.sampling?.temperature;
    const topP = input.request.model.sampling?.topP;

    const record: LlmExchangeRecord = {
      id,
      seq,
      kind,
      status: 'in_flight',
      attempt: input.attempt,
      mainLine: kind === 'turn',
      ...(input.recoveryProjection === undefined ? {} : { recoveryProjection: input.recoveryProjection }),
      ...(turnId === undefined ? {} : { turnId }),
      ...(step === undefined ? {} : { step }),
      startedAt: input.startedAt,
      provider: input.request.model.spec.provider,
      protocol: input.protocol,
      model: input.request.model.spec.name,
      modelAlias: input.modelAlias,
      ...(maxContextTokens !== undefined && maxContextTokens > 0 ? { maxContextTokens } : {}),
      ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
      ...(thinkingEffort === undefined ? {} : { thinkingEffort }),
      ...(temperature === undefined ? {} : { temperature }),
      ...(topP === undefined ? {} : { topP }),
      systemPrompt,
      systemPromptHash,
      tools,
      toolsHash,
      messages,
      messageHashes,
      wireBody,
      http,
    };

    this.inFlight.set(id, record);
    const credProvider = input.request.endpoint?.credentials;
    if (credProvider !== undefined) {
      void Promise.resolve()
        .then(() => credProvider.resolve())
        .then((cred) => {
          const current = this.inFlight.get(id);
          if (current === undefined || cred?.headers === undefined) return;
          const mergedReqHeaders = {
            ...current.http?.requestHeaders,
            ...redactHttpHeaders(cred.headers),
          };
          this.inFlight.set(id, {
            ...current,
            http: {
              method: current.http?.method ?? 'POST',
              ...(current.http?.url === undefined ? {} : { url: current.http.url }),
              ...(current.http?.statusCode === undefined ? {} : { statusCode: current.http.statusCode }),
              requestHeaders: mergedReqHeaders,
              ...(current.http?.responseHeaders === undefined
                ? {}
                : { responseHeaders: current.http.responseHeaders }),
            },
          });
        })
        .catch(() => {});
    }
    return id;
  }

  recordResponseHeaders(
    exchangeId: string,
    headers: Readonly<Record<string, string>>,
  ): void {
    const active = this.inFlight.get(exchangeId);
    if (active === undefined) return;
    const redacted = redactHttpHeaders(headers);
    if (Object.keys(redacted).length === 0) return;
    this.inFlight.set(exchangeId, {
      ...active,
      http: {
        method: active.http?.method ?? 'POST',
        ...(active.http?.url === undefined ? {} : { url: active.http.url }),
        statusCode: active.http?.statusCode ?? 200,
        ...(active.http?.requestHeaders === undefined
          ? {}
          : { requestHeaders: active.http.requestHeaders }),
        responseHeaders: {
          ...active.http?.responseHeaders,
          ...redacted,
        },
      },
    });
  }

  completeAttempt(exchangeId: string, outcome: Extract<LlmOutcome, { type: 'done' }>): void {
    const active = this.inFlight.get(exchangeId);
    if (active === undefined) return;
    this.inFlight.delete(exchangeId);
    const sources = this.toolSourceMap();
    const responseMessage = normalizeExchangeMessage(outcome.message, sources);
    const mergedRespHeaders = {
      ...active.http?.responseHeaders,
      ...redactHttpHeaders(outcome.headers),
    };
    const hasRespHeaders = Object.keys(mergedRespHeaders).length > 0;
    const updatedHttp: LlmExchangeHttpInfo = {
      method: active.http?.method ?? 'POST',
      ...(active.http?.url === undefined ? {} : { url: active.http.url }),
      statusCode: 200,
      ...(active.http?.requestHeaders === undefined
        ? {}
        : { requestHeaders: active.http.requestHeaders }),
      ...(hasRespHeaders ? { responseHeaders: mergedRespHeaders } : {}),
    };
    const response: LlmExchangeResponse = {
      message: responseMessage,
      statusCode: 200,
      ...(hasRespHeaders ? { headers: mergedRespHeaders } : {}),
      ...(outcome.usage === undefined ? {} : { usage: outcome.usage }),
      ...(outcome.timing === undefined ? {} : { timing: outcome.timing }),
      ...(outcome.finish === undefined
        ? {}
        : {
            finishReason: outcome.finish.finishReason,
            rawFinishReason: outcome.finish.rawFinishReason,
          }),
      ...(outcome.requestId === undefined ? {} : { requestId: outcome.requestId }),
      ...(outcome.messageId === undefined ? {} : { messageId: outcome.messageId }),
    };

    this.finalizeAndPersist({ ...active, http: updatedHttp }, 'completed', active.kind === 'turn', response);
  }

  failAttempt(
    exchangeId: string,
    status: 'failed' | 'aborted',
    error?: LlmExchangeResponseError,
    requestId?: string,
    usage?: TokenUsage,
    timing?: LlmTiming,
    responseHeaders?: Readonly<Record<string, string>>,
  ): void {
    const active = this.inFlight.get(exchangeId);
    if (active === undefined) return;
    this.inFlight.delete(exchangeId);
    const mergedRespHeaders = {
      ...active.http?.responseHeaders,
      ...redactHttpHeaders(responseHeaders),
    };
    const hasRespHeaders = Object.keys(mergedRespHeaders).length > 0;
    const statusCode = error?.statusCode ?? active.http?.statusCode;
    const updatedHttp: LlmExchangeHttpInfo = {
      method: active.http?.method ?? 'POST',
      ...(active.http?.url === undefined ? {} : { url: active.http.url }),
      ...(statusCode === undefined ? {} : { statusCode }),
      ...(active.http?.requestHeaders === undefined
        ? {}
        : { requestHeaders: active.http.requestHeaders }),
      ...(hasRespHeaders ? { responseHeaders: mergedRespHeaders } : {}),
    };
    const response: LlmExchangeResponse = {
      ...(statusCode === undefined ? {} : { statusCode }),
      ...(hasRespHeaders ? { headers: mergedRespHeaders } : {}),
      ...(error === undefined ? {} : { error }),
      ...(requestId === undefined ? {} : { requestId }),
      ...(usage === undefined ? {} : { usage }),
      ...(timing === undefined ? {} : { timing }),
    };
    this.finalizeAndPersist({ ...active, http: updatedHttp }, status, false, response);
  }

  private finalizeAndPersist(
    active: LlmExchangeRecord,
    status: Exclude<LlmExchangeStatus, 'in_flight'>,
    mainLine: boolean,
    response: LlmExchangeResponse,
  ): void {
    const finishedAt = Date.now();
    const finalized: LlmExchangeRecord = {
      ...active,
      status,
      mainLine,
      finishedAt,
      response,
    };
    const localKey = `${finalized.startedAt}:${finishedAt}:${finalized.systemPromptHash}:${finalized.messageHashes.join(',')}`;
    this.localExchangeKeys.add(localKey);
    this.completedExchanges.push(finalized);

    this.persistChunk(finalized.systemPromptHash, finalized.systemPrompt);
    this.persistChunk(finalized.toolsHash, finalized.tools);
    for (let i = 0; i < finalized.messages.length; i++) {
      this.persistChunk(finalized.messageHashes[i]!, finalized.messages[i]!);
    }
    const wireSkeleton =
      finalized.wireBody === undefined
        ? undefined
        : dehydrateWireBody(finalized.wireBody, (val) => this.persistValueChunk(val));

    const entry: ExchangeLogEntry = {
      type: 'exchange',
      id: finalized.id,
      seq: finalized.seq,
      kind: finalized.kind,
      status,
      attempt: finalized.attempt,
      mainLine,
      ...(finalized.recoveryProjection === undefined ? {} : { recoveryProjection: finalized.recoveryProjection }),
      ...(finalized.turnId === undefined ? {} : { turnId: finalized.turnId }),
      ...(finalized.step === undefined ? {} : { step: finalized.step }),
      startedAt: finalized.startedAt,
      finishedAt,
      provider: finalized.provider,
      protocol: finalized.protocol,
      model: finalized.model,
      modelAlias: finalized.modelAlias,
      ...(finalized.maxContextTokens === undefined ? {} : { maxContextTokens: finalized.maxContextTokens }),
      ...(finalized.maxOutputTokens === undefined ? {} : { maxOutputTokens: finalized.maxOutputTokens }),
      ...(finalized.thinkingEffort === undefined ? {} : { thinkingEffort: finalized.thinkingEffort }),
      ...(finalized.temperature === undefined ? {} : { temperature: finalized.temperature }),
      ...(finalized.topP === undefined ? {} : { topP: finalized.topP }),
      systemPromptHash: finalized.systemPromptHash,
      toolsHash: finalized.toolsHash,
      messageHashes: finalized.messageHashes,
      ...(wireSkeleton === undefined ? {} : { wireSkeleton }),
      ...(finalized.http === undefined ? {} : { http: finalized.http }),
      response,
    };
    this.appendEntry(entry);
  }

  async readExchanges(): Promise<readonly LlmExchangeRecord[]> {
    await this.ensureHydrated();
    return [...this.completedExchanges, ...this.inFlight.values()];
  }

  buildNextPreview(input: {
    readonly provider?: string;
    readonly protocol?: string;
    readonly model?: string;
    readonly modelAlias?: string;
    readonly maxContextTokens?: number;
    readonly maxOutputTokens?: number;
    readonly thinkingEffort?: string;
    readonly systemPrompt: string;
    readonly tools: readonly ToolDescription[];
    readonly messages: readonly Message[];
    readonly wireBody?: unknown;
    readonly http?: LlmExchangeHttpInfo;
  }): LlmExchangeNextPreview {
    const sources = this.toolSourceMap();
    const tools = input.tools.map((tool) => normalizeExchangeTool(tool, sources));
    const toolsHash = sha256Json(tools);
    const messages = input.messages.map((msg) => normalizeExchangeMessage(msg, sources));
    const messageHashes = messages.map((msg) => sha256Json(msg));
    const systemPromptHash = sha256Text(input.systemPrompt);
    const resolvedWireBody =
      input.wireBody ??
      {
        ...(input.model ?? input.modelAlias ? { model: input.model ?? input.modelAlias } : {}),
        ...(input.systemPrompt ? { system: input.systemPrompt } : {}),
        messages,
        ...(tools.length > 0 ? { tools } : {}),
      };
    return {
      ...(input.provider === undefined ? {} : { provider: input.provider }),
      ...(input.protocol === undefined ? {} : { protocol: input.protocol }),
      ...(input.model === undefined ? {} : { model: input.model }),
      ...(input.modelAlias === undefined ? {} : { modelAlias: input.modelAlias }),
      ...(input.maxContextTokens === undefined ? {} : { maxContextTokens: input.maxContextTokens }),
      ...(input.maxOutputTokens === undefined ? {} : { maxOutputTokens: input.maxOutputTokens }),
      ...(input.thinkingEffort === undefined ? {} : { thinkingEffort: input.thinkingEffort }),
      systemPrompt: input.systemPrompt,
      systemPromptHash,
      tools,
      toolsHash,
      messages,
      messageHashes,
      wireBody: resolvedWireBody,
      ...(input.http === undefined ? {} : { http: input.http }),
    };
  }
}

registerScopedService(
  LifecycleScope.Agent,
  IAgentLlmExchangeLogService,
  AgentLlmExchangeLogService,
  ScopeActivation.OnScopeCreated,
  'llmExchangeLog',
);
