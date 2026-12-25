import { randomUUID } from 'node:crypto';

import { createAssistantMessage, type ContentPart, type Message, type ToolCall } from '@moonshot-ai/core/llm/message';
import { toLlmErrorMessage } from '@moonshot-ai/core/llm/protocol/errors';
import type { LlmRequest } from '@moonshot-ai/core/llm/request';
import { contentsOf, requesterContents, type LlmRequestPart } from '@moonshot-ai/core/llm/requester';
import type { LlmOutcome } from '@moonshot-ai/core/llm/response';
import { emptyUsage, type TokenUsage } from '@moonshot-ai/core/llm/usage';
import type { FullLoopLlmRequester } from '@moonshot-ai/core/loop/request';
import { ToolExecutor } from '@moonshot-ai/core/tool/tool-executor';

import { createDecorator, IInstantiationService, ref, type LiveRef, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Service } from '#/_base/di/service';
import { abortable, abortError, userCancellationReason } from '#/_base/utils/abort';
import { isPlainRecord } from '#/_base/utils/canonical-args';
import type { RequestConfigSnapshot } from '#/agent/loop/requesterContract';
import { parseImageDataUrl } from '#/agent/media/image-format-policy';
import { parseDaemonFileUrl } from '#/agent/media/mediaRef';
import { ISessionMediaStore } from '#/agent/media/sessionMediaStore';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { PermissionApprovalRequested, PermissionApprovalResolved, type PermissionApprovalRequestedPayload } from '#/agent/toolApproval/toolApprovalService';
import type { AgentCoreTool, AgentToolContext, AgentToolExecutionHandler } from '#/agent/toolExecutor/toolExecutor';
import { ToolUpdated } from '#/agent/toolExecutor/toolExecutorEvents';
import { failedToolReturn, textToolReturn } from '#/agent/toolExecutor/toolPrepared';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IEventBus } from '#/app/event/eventBus';
import { IFileService } from '#/app/file/fileService';
import type { ApprovalResult } from '#/features/interaction/approval';
import { IPluginRuntimeProviderService } from '#/features/plugin/app/runtimeProviders';
import type { Model } from '#/features/providerCatalog/catalog/model/catalog';
import type { AcpProviderTransportConfig } from '#/features/providerCatalog/catalog/provider/provider';
import { resolveModelWireNameForEffort } from '#/features/providerCatalog/catalog/providerCatalogService';
import { interactions } from '#/human/interaction/facade';
import { INTERACTION_TAG_AGENT_ID, INTERACTION_TAG_SESSION_ID, INTERACTION_TAG_TOOL_CALL_ID, INTERACTION_TAG_TURN_ID } from '#/human/interaction/interaction';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { IEventDispatcher } from '#/state/eventDispatcher';
import type { ToolInputDisplay } from '#/tool/toolInputDisplay';

import {
  AcpJsonRpcError, AcpStdioConnection, buildScrubbedProcessEnv,
  type AcpContentBlock, type AcpInitializeResult, type AcpPermissionOption, type AcpPromptResult,
  type AcpRequestPermissionParams, type AcpRequestPermissionResult, type AcpSessionNewResult,
  type AcpSessionUpdatePayload, type AcpToolCallContent, type AcpToolCallLocation,
} from './acpStdioClient';

const ACP_CANCEL_GRACE_MS = 1_200;
const ACP_EXTERNAL_CALL_MARKER = '__acpExternal';

export interface IAcpTurnRunnerService {
  readonly _serviceBrand: undefined;
  createRequester(model: Model, config: RequestConfigSnapshot): FullLoopLlmRequester;
  canHandleToolCall(call: ToolCall): boolean;
  executeToolCall(call: ToolCall, context: AgentToolContext): AgentToolExecutionHandler;
  handler(taskId: string): AgentToolExecutionHandler | undefined;
  handlerForCall(toolCallId: string): AgentToolExecutionHandler | undefined;
  release(taskId: string): void;
  closeAll(): Promise<void>;
}

export const IAcpTurnRunnerService: ServiceIdentifier<IAcpTurnRunnerService> =
  createDecorator<IAcpTurnRunnerService>('acpTurnRunnerService');

interface ManagedAcpProviderSession {
  readonly providerId: string;
  readonly transport: AcpProviderTransportConfig;
  connection?: AcpStdioConnection;
  acpSessionId?: string;
  boundWorkDir?: string;
  currentModelId?: string;
  agentCapabilities?: AcpInitializeResult['agentCapabilities'];
  syncedMessageCount: number;
  activeRun?: ActiveAcpPromptRun;
}

interface ExternalAcpToolState {
  readonly loopToolCallId: string;
  readonly rawAcpToolCallId: string;
  readonly turnId: number;
  toolName: string;
  title: string;
  kind: string;
  rawInput: unknown;
  locations: readonly AcpToolCallLocation[];
  contents: readonly AcpToolCallContent[];
  outputText: string;
  status: 'pending' | 'in_progress' | 'completed' | 'failed';
  settled: boolean;
  readonly waiters: Array<() => void>;
}

type AcpStepQueueItem =
  | { readonly kind: 'thought'; readonly text: string }
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'tool_call'; readonly state: ExternalAcpToolState }
  | { readonly kind: 'prompt_done'; readonly result: AcpPromptResult }
  | { readonly kind: 'prompt_error'; readonly error: Error };

interface ActiveAcpPromptRun {
  readonly turnId: number;
  readonly acpSessionId: string;
  readonly connection: AcpStdioConnection;
  readonly queue: AcpStepQueueItem[];
  readonly toolByAcpId: Map<string, ExternalAcpToolState>;
  readonly wakeWaiters: Array<() => void>;
  readonly turnAbortController: AbortController;
  cancelSent: boolean;
  promptFinished: boolean;
  promptOutcomePromise: Promise<void>;
}

const KIND_TO_TOOL_NAME: Readonly<Record<string, string>> = {
  read: 'Read', edit: 'Edit', delete: 'Edit', move: 'Edit', search: 'Grep', execute: 'Bash', fetch: 'FetchURL',
};

function wakeAll(waiters: Array<() => void>): void {
  for (const wake of waiters.splice(0, waiters.length)) wake();
}

function waitForSignalOrWake(waiters: Array<() => void>, isDone: () => boolean, signal?: AbortSignal, rejectOnAbort = false): Promise<void> {
  if (isDone()) return Promise.resolve();
  const toAbortErr = (): Error => (signal?.reason instanceof Error ? signal.reason : abortError('Aborted'));
  if (signal?.aborted) return rejectOnAbort ? Promise.reject(toAbortErr()) : Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const cleanup = (): void => {
      signal?.removeEventListener('abort', onAbort);
      const idx = waiters.indexOf(onWake);
      if (idx >= 0) waiters.splice(idx, 1);
    };
    const onWake = (): void => { if (isDone()) { cleanup(); resolve(); } };
    const onAbort = (): void => { cleanup(); if (rejectOnAbort) reject(toAbortErr()); else resolve(); };
    waiters.push(onWake);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function abortedOutcome(signal?: AbortSignal): LlmOutcome {
  return { type: 'aborted', message: null, usage: undefined, reason: signal?.reason ?? userCancellationReason() };
}

function selectedOrCancelled(optionId: string | undefined): AcpRequestPermissionResult {
  return optionId !== undefined ? { outcome: { outcome: 'selected', optionId } } : { outcome: { outcome: 'cancelled' } };
}

function extractUpdateChunkText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(extractUpdateChunkText).join('');
  if (!isPlainRecord(content)) return '';
  if (typeof content['text'] === 'string') return content['text'];
  return isPlainRecord(content['content']) && typeof content['content']['text'] === 'string' ? content['content']['text'] : '';
}

function sanitizeToolDisplayName(title: string | undefined, kind: string | undefined): string {
  const token = title?.trim().split(/\s+/)[0];
  if (token && /^[A-Za-z0-9_.:-]+$/.test(token)) return token;
  return KIND_TO_TOOL_NAME[kind ?? ''] ?? 'acp_tool';
}

function extractStringField(input: unknown, keys: readonly string[]): string | undefined {
  if (!isPlainRecord(input)) return undefined;
  for (const key of keys) {
    const val = input[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return undefined;
}

function buildAcpToolDisplay(state: {
  readonly title: string;
  readonly kind: string;
  readonly rawInput: unknown;
  readonly locations: readonly AcpToolCallLocation[];
  readonly contents: readonly AcpToolCallContent[];
}): ToolInputDisplay {
  for (const item of state.contents) {
    if (item.type === 'diff' && typeof item.path === 'string' && typeof item.newText === 'string') {
      return { kind: 'diff', path: item.path, before: typeof item.oldText === 'string' ? item.oldText : '', after: item.newText };
    }
  }
  const cmd = extractStringField(state.rawInput, ['command', 'cmd']);
  if (state.kind === 'execute' || cmd !== undefined) {
    const cwd = extractStringField(state.rawInput, ['cwd', 'workdir']);
    return { kind: 'command', command: cmd ?? (state.title.trim() || 'command'), ...(cwd !== undefined ? { cwd } : {}) };
  }
  const filePath = state.locations[0]?.path ?? extractStringField(state.rawInput, ['path', 'file_path', 'filePath']);
  if (filePath !== undefined && (state.kind === 'read' || state.kind === 'edit' || state.kind === 'delete')) {
    return { kind: 'file_io', operation: state.kind === 'read' ? 'read' : 'write', path: filePath };
  }
  return { kind: 'generic', summary: state.title.trim() || 'ACP Tool', ...(state.rawInput !== undefined ? { detail: state.rawInput } : {}) };
}

function extractToolOutputText(
  contents: readonly AcpToolCallContent[],
  rawOutput: unknown,
  connection: AcpStdioConnection,
): string {
  const parts: string[] = [];
  for (const item of contents) {
    if (item.type === 'content' && item.content?.text) parts.push(item.content.text);
    else if (item.type === 'diff') parts.push(`Updated ${item.path}`);
    else if (item.type === 'terminal') {
      const snap = connection.terminalOutputSnapshot(item.terminalId);
      if (snap) parts.push(snap);
    }
  }
  if (parts.length > 0) return parts.join('\n');
  if (typeof rawOutput === 'string') return rawOutput;
  if (rawOutput !== undefined && rawOutput !== null) {
    try {
      return JSON.stringify(rawOutput);
    } catch {
      return '[unserializable output]';
    }
  }
  return '';
}

function acpUsageToTokenUsage(usage: AcpPromptResult['usage']): TokenUsage {
  if (usage === undefined) return emptyUsage();
  return {
    inputOther: usage.inputTokens ?? 0,
    output: usage.outputTokens ?? 0,
    inputCacheRead: usage.cachedReadTokens ?? 0,
    inputCacheCreation: usage.cachedWriteTokens ?? 0,
  };
}

function pickPermissionOptionId(options: readonly AcpPermissionOption[], preferredKinds: readonly string[]): string | undefined {
  for (const kind of preferredKinds) {
    const hit = options.find((opt) => opt.kind === kind);
    if (hit !== undefined) return hit.optionId;
  }
  return undefined;
}

export class AcpTurnRunnerService extends Service implements IAcpTurnRunnerService {
  declare readonly _serviceBrand: undefined;

  private readonly sessions = new Map<string, ManagedAcpProviderSession>();
  private readonly externalToolsByLoopId = new Map<string, ExternalAcpToolState>();
  private readonly activeHandlersByTask = new Map<string, { readonly callId: string; readonly handle: AgentToolExecutionHandler }>();
  private readonly executor = new ToolExecutor<AgentToolContext>([]);
  private readonly registeredDynamicTools = new Set<string>();

  constructor(
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @ISessionContext private readonly sessionContext: ISessionContext,
    @ISessionWorkspaceContext private readonly workspace: ISessionWorkspaceContext,
    @IAgentPermissionModeService private readonly permissionMode: IAgentPermissionModeService,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IEventBus private readonly eventBus: IEventBus,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @IInstantiationService private readonly instantiation: IInstantiationService,
    @ref(IPluginRuntimeProviderService) private readonly runtimeProvidersRef?: LiveRef<IPluginRuntimeProviderService>,
  ) {
    super();
    this._register({ dispose: () => void this.closeAll() });
    const attach = (svc: IPluginRuntimeProviderService): void => {
      this._register(svc.onDidRemoveProviders(({ providerIds }) => providerIds.forEach((id) => this.closeProviderSession(id))));
    };
    if (this.runtimeProvidersRef?.current !== undefined) {
      attach(this.runtimeProvidersRef.current);
    } else if (this.runtimeProvidersRef !== undefined) {
      let attached = false;
      this._register(
        this.runtimeProvidersRef.onDidChange(() => {
          if (!attached && this.runtimeProvidersRef?.current !== undefined) {
            attached = true;
            attach(this.runtimeProvidersRef.current);
          }
        }),
      );
    }
  }

  canHandleToolCall(call: ToolCall): boolean {
    return call.extras?.[ACP_EXTERNAL_CALL_MARKER] === true || this.externalToolsByLoopId.has(call.id);
  }

  handler(taskId: string): AgentToolExecutionHandler | undefined {
    return this.activeHandlersByTask.get(taskId)?.handle;
  }

  handlerForCall(toolCallId: string): AgentToolExecutionHandler | undefined {
    for (const entry of this.activeHandlersByTask.values()) {
      if (entry.callId === toolCallId) return entry.handle;
    }
    return undefined;
  }

  release(taskId: string): void {
    const entry = this.activeHandlersByTask.get(taskId);
    if (entry === undefined) return;
    this.activeHandlersByTask.delete(taskId);
    this.externalToolsByLoopId.delete(entry.callId);
    entry.handle.release();
  }

  executeToolCall(call: ToolCall, context: AgentToolContext): AgentToolExecutionHandler {
    this.ensureVirtualToolRegistered(call.name);
    const handle = this.executor.execute(call, context) as AgentToolExecutionHandler;
    this.activeHandlersByTask.set(handle.taskId, { callId: call.id, handle });
    return handle;
  }

  async closeAll(): Promise<void> {
    const closing: Promise<void>[] = [];
    for (const [providerId, session] of this.sessions) {
      this.sessions.delete(providerId);
      session.activeRun?.turnAbortController.abort(abortError('ACP runner closed'));
      if (session.connection !== undefined) closing.push(session.connection.close());
    }
    this.externalToolsByLoopId.clear();
    await Promise.allSettled(closing);
  }

  createRequester(model: Model, config: RequestConfigSnapshot): FullLoopLlmRequester {
    return this.buildRequesterFromPart(model, {
      protocol: { name: model.protocol, stream: true },
      endpoint: model.endpoint,
      model: {
        ...config.params.model,
        spec: {
          ...model.spec,
          maxContextSize: config.resolved.model.maxContextSize,
          maxInputSize: config.resolved.model.maxInputSize,
        },
      },
      profile: { systemPrompt: config.systemPrompt },
      attributes: { modelAlias: config.resolved.modelAlias, providerType: 'acp', providerName: model.providerName },
    });
  }

  private buildRequesterFromPart(model: Model, filled: LlmRequestPart): FullLoopLlmRequester {
    const complete = (rest: LlmRequestPart): LlmRequest => {
      const effort = rest.model?.thinking?.effort ?? filled.model?.thinking?.effort;
      return {
        protocol: { name: model.protocol, stream: true, base: { id: model.protocol } as unknown as LlmRequest['protocol']['base'] },
        endpoint: model.endpoint,
        model: {
          ...filled.model,
          ...rest.model,
          spec: { ...model.spec, ...filled.model?.spec, ...rest.model?.spec, name: resolveModelWireNameForEffort(model, effort) },
        },
        content: { messages: rest.content?.messages ?? filled.content?.messages ?? [] },
        profile: { ...filled.profile, ...rest.profile },
        policy: rest.policy ?? filled.policy,
        attributes: { ...filled.attributes, ...rest.attributes },
      } as LlmRequest;
    };
    return {
      [requesterContents]: filled,
      with: ((part: LlmRequestPart | FullLoopLlmRequester) => {
        const next = contentsOf(part);
        return this.buildRequesterFromPart(model, {
          ...filled,
          ...next,
          model: { ...filled.model, ...next.model },
          profile: { ...filled.profile, ...next.profile },
          content: next.content ?? filled.content,
          attributes: { ...filled.attributes, ...next.attributes },
        });
      }) as FullLoopLlmRequester['with'],
      request: (rest) => complete(rest as LlmRequestPart),
      generate: (rest, control) => this.runStep(complete(rest as LlmRequestPart), model, control),
    };
  }

  private async runStep(
    request: LlmRequest,
    model: Model,
    control: {
      readonly signal?: AbortSignal;
      readonly onEvent?: (event: Parameters<NonNullable<Parameters<FullLoopLlmRequester['generate']>[1]['onEvent']>>[0]) => void;
    },
  ): Promise<LlmOutcome> {
    const transport = model.acpTransport;
    if (transport === undefined) {
      return { type: 'failed', error: toLlmErrorMessage(new Error(`Model "${model.id}" is missing ACP transport metadata`)) };
    }
    const signal = control.signal;
    if (signal?.aborted) return abortedOutcome(signal);

    const turnId = typeof request.attributes?.turnId === 'number' ? request.attributes.turnId : 1;
    const targetModelId = resolveModelWireNameForEffort(model, request.model.thinking?.effort);
    const toStepFailure = (error: unknown): LlmOutcome =>
      signal?.aborted ? abortedOutcome(signal) : { type: 'failed', error: toLlmErrorMessage(error), rawError: error };

    let managed: ManagedAcpProviderSession;
    try {
      managed = await this.ensureProviderSession(model.providerName, transport, signal);
    } catch (error) {
      return toStepFailure(error);
    }

    let run = managed.activeRun;
    if (run === undefined || run.turnId !== turnId) {
      if (run !== undefined) await this.cancelActiveRun(managed, run);
      try {
        if (targetModelId && managed.currentModelId !== targetModelId) {
          await this.setAcpSessionModel(managed.connection!, managed.acpSessionId!, targetModelId, signal);
          managed.currentModelId = targetModelId;
        }
        const promptBlocks = await this.buildPromptBlocks(request.content.messages, managed.syncedMessageCount);
        managed.syncedMessageCount = request.content.messages.length;
        run = this.startPromptRun(managed, turnId, promptBlocks);
        managed.activeRun = run;
      } catch (error) {
        return toStepFailure(error);
      }
    }

    control.onEvent?.({
      type: 'llm.started',
      provider: model.providerName,
      model: targetModelId,
      messageCount: request.content.messages.length,
    });

    const contentParts: ContentPart[] = [];
    let currentPartType: 'think' | 'text' | undefined;
    let currentBlockIndex = -1;
    let currentBuffer = '';

    const flushCurrentPart = (): void => {
      if (currentPartType === undefined || !currentBuffer) return;
      contentParts.push(currentPartType === 'think' ? { type: 'think', think: currentBuffer } : { type: 'text', text: currentBuffer });
      currentPartType = undefined;
      currentBuffer = '';
    };

    const emitDelta = (kind: 'think' | 'text', text: string): void => {
      if (!text) return;
      if (currentPartType !== kind) {
        flushCurrentPart();
        currentPartType = kind;
        currentBlockIndex += 1;
      }
      currentBuffer += text;
      control.onEvent?.({
        type: 'llm.delta.part',
        block: currentBlockIndex,
        part: kind === 'think' ? { type: 'think', think: text } : { type: 'text', text },
      });
    };

    const activeRun = run;
    let cancelPromise: Promise<void> | undefined;
    const onStepAbort = (): void => {
      cancelPromise = this.cancelActiveRun(managed, activeRun);
    };
    signal?.addEventListener('abort', onStepAbort, { once: true });

    try {
      for (;;) {
        if (signal?.aborted) {
          cancelPromise ??= this.cancelActiveRun(managed, activeRun);
          await cancelPromise;
          return abortedOutcome(signal);
        }
        const item = activeRun.queue.shift();
        if (item === undefined) {
          await waitForSignalOrWake(activeRun.wakeWaiters, () => activeRun.queue.length > 0, signal);
          continue;
        }
        if (item.kind === 'thought' || item.kind === 'text') {
          emitDelta(item.kind === 'thought' ? 'think' : 'text', item.text);
          continue;
        }
        if (item.kind === 'tool_call') {
          flushCurrentPart();
          const state = item.state;
          const toolCall: ToolCall = {
            type: 'function',
            id: state.loopToolCallId,
            rawId: state.rawAcpToolCallId,
            name: state.toolName,
            arguments: JSON.stringify(state.rawInput ?? {}),
            extras: { [ACP_EXTERNAL_CALL_MARKER]: true },
          };
          const finish = { finishReason: 'tool_calls' as const, rawFinishReason: null };
          const message = createAssistantMessage(contentParts, [toolCall], {
            usage: emptyUsage(),
            finish,
            model: { provider: model.providerName, model: targetModelId },
          });
          return { type: 'done', message, usage: emptyUsage(), finish };
        }
        if (item.kind === 'prompt_error') {
          managed.activeRun = undefined;
          return toStepFailure(item.error);
        }
        if (item.kind === 'prompt_done') {
          managed.activeRun = undefined;
          managed.syncedMessageCount += 1;
          flushCurrentPart();
          if (item.result.stopReason === 'cancelled' || signal?.aborted) return abortedOutcome(signal);
          const usage = acpUsageToTokenUsage(item.result.usage);
          const finishReason =
            item.result.stopReason === 'max_tokens'
              ? ('truncated' as const)
              : item.result.stopReason === 'refusal'
                ? ('filtered' as const)
                : ('completed' as const);
          const finish = { finishReason, rawFinishReason: item.result.stopReason ?? null };
          const message = createAssistantMessage(contentParts, [], {
            usage,
            finish,
            model: { provider: model.providerName, model: targetModelId },
          });
          return { type: 'done', message, usage, finish };
        }
      }
    } finally {
      signal?.removeEventListener('abort', onStepAbort);
    }
  }

  private ensureVirtualToolRegistered(toolName: string): void {
    if (this.registeredDynamicTools.has(toolName)) return;
    const tool: AgentCoreTool = {
      name: toolName,
      description: `External ACP agent tool (${toolName})`,
      parameters: { type: 'object', properties: {} },
      prepare: (ctx) => {
        const state = this.externalToolsByLoopId.get(ctx.call.id);
        return {
          type: 'execute',
          prepared: {
            description: state?.title || toolName,
            display: state !== undefined ? buildAcpToolDisplay(state) : { kind: 'generic', summary: toolName, detail: ctx.args },
          },
        };
      },
      execute: async (ctx) => {
        const state = this.externalToolsByLoopId.get(ctx.call.id);
        if (state === undefined) return textToolReturn('');
        await waitForSignalOrWake(state.waiters, () => state.settled, ctx.signal, true);
        return state.status === 'failed'
          ? failedToolReturn(state.outputText || `ACP tool "${state.title || toolName}" failed`)
          : textToolReturn(state.outputText);
      },
    };
    this.registeredDynamicTools.add(toolName);
    this.executor.addExecute(tool);
  }

  private currentWorkDir(): string {
    return this.workspace.workDir || this.sessionContext.cwd;
  }

  private async ensureProviderSession(
    providerId: string,
    transport: AcpProviderTransportConfig,
    signal?: AbortSignal,
  ): Promise<ManagedAcpProviderSession> {
    const workDir = this.currentWorkDir();
    let managed = this.sessions.get(providerId);
    if (managed === undefined) {
      managed = { providerId, transport, syncedMessageCount: 0 };
      this.sessions.set(providerId, managed);
    }
    if (managed.connection?.isAlive && managed.acpSessionId !== undefined && managed.boundWorkDir === workDir) {
      return managed;
    }
    if (managed.connection !== undefined) {
      await managed.connection.close().catch(() => undefined);
      managed.connection = undefined;
    }
    const previousSessionId = managed.boundWorkDir === workDir ? managed.acpSessionId : undefined;
    managed.currentModelId = undefined;

    const holder = managed;
    const connection = new AcpStdioConnection({
      command: transport.command,
      ...(transport.args !== undefined ? { args: transport.args } : {}),
      cwd: transport.cwd ?? workDir,
      env: buildScrubbedProcessEnv(process.env, transport.scrubEnv, transport.env),
      callbacks: {
        onSessionUpdate: (payload) => this.handleSessionUpdate(holder, payload),
        onRequestPermission: (params) => this.handleRequestPermission(holder, params),
        authorizeWorkspaceWrite: (targetPath) =>
          this.authorizeClientSideAction(holder, 'Write', `Write file ${targetPath}`, { kind: 'file_io', operation: 'write', path: targetPath }, { path: targetPath }),
        authorizeTerminalCommand: (cmd, cwd) =>
          this.authorizeClientSideAction(holder, 'Bash', `Run command: ${cmd}`, { kind: 'command', command: cmd, cwd }, { command: cmd, cwd }),
        getWorkspaceRoots: () => ({ workDir: this.currentWorkDir(), additionalDirs: this.workspace.additionalDirs }),
      },
    });

    try {
      const initResult = await connection.request<AcpInitializeResult>(
        'initialize',
        { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: true }, clientInfo: { name: 'kimi-code', version: '1.0.0' } },
        signal,
      );
      managed.agentCapabilities = initResult?.agentCapabilities;

      let establishedSessionId: string | undefined;
      if (previousSessionId !== undefined && managed.agentCapabilities?.loadSession === true) {
        try {
          await connection.request('session/load', { sessionId: previousSessionId, cwd: workDir, mcpServers: [] }, signal);
          establishedSessionId = previousSessionId;
        } catch {}
      }
      if (establishedSessionId === undefined) {
        const created = await connection.request<AcpSessionNewResult>('session/new', { cwd: workDir, mcpServers: [] }, signal);
        if (!created || typeof created.sessionId !== 'string' || !created.sessionId) {
          throw new Error('ACP session/new did not return a valid sessionId');
        }
        establishedSessionId = created.sessionId;
        managed.syncedMessageCount = 0;
      }
      managed.connection = connection;
      managed.acpSessionId = establishedSessionId;
      managed.boundWorkDir = workDir;
      return managed;
    } catch (error) {
      await connection.close().catch(() => undefined);
      throw error;
    }
  }

  private async setAcpSessionModel(
    connection: AcpStdioConnection,
    acpSessionId: string,
    modelId: string,
    signal?: AbortSignal,
  ): Promise<void> {
    try {
      await connection.request('session/set_model', { sessionId: acpSessionId, modelId }, signal);
    } catch (error) {
      if (!(error instanceof AcpJsonRpcError && error.code === -32601)) throw error;
    }
  }

  private async buildPromptBlocks(messages: readonly Message[], syncedCount: number): Promise<readonly AcpContentBlock[]> {
    const unsynced = syncedCount > 0 && syncedCount < messages.length ? messages.slice(syncedCount) : messages;
    const unsyncedUsers = unsynced.filter((m) => m.role === 'user');
    const selected = unsyncedUsers.length > 0 ? unsyncedUsers : messages.filter((m) => m.role === 'user').slice(-1);
    const blocks: AcpContentBlock[] = [];
    for (const msg of selected) {
      for (const part of msg.content) {
        if (part.type === 'text' && part.text) blocks.push({ type: 'text', text: part.text });
        else if (part.type === 'image_url') {
          const imageBlock = await this.convertImagePartToAcpBlock(part.imageUrl.url);
          if (imageBlock !== undefined) blocks.push(imageBlock);
        }
      }
    }
    return blocks.length > 0 ? blocks : [{ type: 'text', text: '' }];
  }

  private async convertImagePartToAcpBlock(url: string): Promise<AcpContentBlock | undefined> {
    const parsedData = parseImageDataUrl(url);
    if (parsedData !== null) return { type: 'image', mimeType: parsedData.mimeType, data: parsedData.base64 };
    const daemonRef = parseDaemonFileUrl(url);
    if (daemonRef !== undefined) {
      try {
        const record = await this.instantiation.invokeFunction((acc) => acc.get(IFileService)).get(daemonRef.fileId);
        const chunks: Uint8Array[] = [];
        for await (const chunk of record.stream() as AsyncIterable<Uint8Array | string>) {
          chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
        }
        return { type: 'image', mimeType: record.meta.media_type || 'image/png', data: Buffer.concat(chunks).toString('base64') };
      } catch {}
    }
    try {
      const loaded = await this.instantiation.invokeFunction((acc) => acc.get(ISessionMediaStore)).get(url);
      if (loaded !== undefined) {
        return { type: 'image', mimeType: loaded.mimeType || 'image/png', data: Buffer.from(loaded.bytes).toString('base64') };
      }
    } catch {}
    return undefined;
  }

  private startPromptRun(
    managed: ManagedAcpProviderSession,
    turnId: number,
    prompt: readonly AcpContentBlock[],
  ): ActiveAcpPromptRun {
    const connection = managed.connection!;
    const acpSessionId = managed.acpSessionId!;
    const run: ActiveAcpPromptRun = {
      turnId,
      acpSessionId,
      connection,
      queue: [],
      toolByAcpId: new Map(),
      wakeWaiters: [],
      turnAbortController: new AbortController(),
      cancelSent: false,
      promptFinished: false,
      promptOutcomePromise: Promise.resolve(),
    };
    const finishPrompt = (item: AcpStepQueueItem): void => {
      run.promptFinished = true;
      this.settleAllPendingExternalTools(run);
      this.pushRunItem(run, item);
    };
    run.promptOutcomePromise = connection
      .request<AcpPromptResult>('session/prompt', { sessionId: acpSessionId, prompt: [...prompt] })
      .then(
        (result) => finishPrompt({ kind: 'prompt_done', result: isPlainRecord(result) ? (result as AcpPromptResult) : {} }),
        (err: unknown) => finishPrompt({ kind: 'prompt_error', error: err instanceof Error ? err : new Error(String(err)) }),
      );
    return run;
  }

  private handleSessionUpdate(managed: ManagedAcpProviderSession, payload: AcpSessionUpdatePayload): void {
    const run = managed.activeRun;
    if (run === undefined || run.promptFinished || (payload.sessionId && payload.sessionId !== run.acpSessionId)) return;

    const update = payload.update;
    const kind = update.sessionUpdate;
    if (kind === 'agent_thought_chunk' || kind === 'agent_message_chunk') {
      const text = extractUpdateChunkText(update.content);
      if (text) this.pushRunItem(run, { kind: kind === 'agent_thought_chunk' ? 'thought' : 'text', text });
      return;
    }
    if (kind !== 'tool_call' && kind !== 'tool_call_update') return;

    const rawAcpId = typeof update.toolCallId === 'string' && update.toolCallId ? update.toolCallId : `acp_tc_${randomUUID()}`;
    let state = run.toolByAcpId.get(rawAcpId);
    const isNew = state === undefined;
    if (state === undefined) {
      const loopToolCallId = `acp_${run.turnId}_${rawAcpId}`;
      const rawKind = typeof update.kind === 'string' ? update.kind : 'other';
      const rawTitle = typeof update.title === 'string' ? update.title : '';
      state = {
        loopToolCallId, rawAcpToolCallId: rawAcpId, turnId: run.turnId,
        toolName: sanitizeToolDisplayName(rawTitle, rawKind), title: rawTitle, kind: rawKind, rawInput: update.rawInput,
        locations: [], contents: [], outputText: '', status: 'in_progress', settled: false, waiters: [],
      };
      run.toolByAcpId.set(rawAcpId, state);
      this.externalToolsByLoopId.set(loopToolCallId, state);
    } else {
      if (typeof update.title === 'string' && update.title) state.title = update.title;
      if (typeof update.kind === 'string' && update.kind) state.kind = update.kind;
      if (update.rawInput !== undefined) state.rawInput = update.rawInput;
    }

    if (Array.isArray(update.locations) && update.locations.length > 0) state.locations = update.locations;
    if (Array.isArray(update.content) && update.content.length > 0) state.contents = update.content as readonly AcpToolCallContent[];

    const nextOutput = extractToolOutputText(state.contents, update.rawOutput, run.connection);
    const outputChanged = nextOutput.length > 0 && nextOutput !== state.outputText;
    if (outputChanged) state.outputText = nextOutput;

    const st = update.status;
    if (st === 'pending' || st === 'in_progress' || st === 'completed' || st === 'failed') state.status = st;

    if (isNew) {
      this.pushRunItem(run, { kind: 'tool_call', state });
    } else if (outputChanged && !state.settled) {
      let matchedTaskId = state.loopToolCallId;
      for (const [tId, entry] of this.activeHandlersByTask) {
        if (entry.callId === state.loopToolCallId) { matchedTaskId = tId; break; }
      }
      this.eventBus.publish(
        new ToolUpdated({
          agentId: this.scopeContext.agentId, origin: 'loop', turnId: state.turnId,
          toolCallId: state.loopToolCallId, taskId: matchedTaskId, status: 'running', detached: false,
          fields: { output: state.outputText }, output: { offset: 0, text: state.outputText },
        }),
      );
    }

    if (!state.settled && (state.status === 'completed' || state.status === 'failed')) {
      state.settled = true;
      wakeAll(state.waiters);
    }
  }

  private settleAllPendingExternalTools(run: ActiveAcpPromptRun): void {
    for (const state of run.toolByAcpId.values()) {
      if (!state.settled) {
        if (state.status !== 'failed') state.status = 'completed';
        state.settled = true;
        wakeAll(state.waiters);
      }
    }
  }

  private pushRunItem(run: ActiveAcpPromptRun, item: AcpStepQueueItem): void {
    run.queue.push(item);
    wakeAll(run.wakeWaiters);
  }

  private async cancelActiveRun(managed: ManagedAcpProviderSession, run: ActiveAcpPromptRun): Promise<void> {
    if (!run.cancelSent) {
      run.cancelSent = true;
      run.turnAbortController.abort(abortError('Turn cancelled'));
      run.connection.notify('session/cancel', { sessionId: run.acpSessionId });
    }
    this.settleAllPendingExternalTools(run);
    if (!run.promptFinished) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timedOut = await Promise.race([
        run.promptOutcomePromise.then(() => false),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(true), ACP_CANCEL_GRACE_MS);
          timer.unref?.();
        }),
      ]);
      if (timer !== undefined) clearTimeout(timer);
      if (timedOut && !run.promptFinished) {
        run.promptFinished = true;
        await run.connection.close().catch(() => undefined);
        if (managed.connection === run.connection) managed.connection = undefined;
      }
    }
    if (managed.activeRun === run) managed.activeRun = undefined;
  }

  private async handleRequestPermission(
    managed: ManagedAcpProviderSession,
    params: AcpRequestPermissionParams,
  ): Promise<AcpRequestPermissionResult> {
    const options = params.options;
    const allowId =
      pickPermissionOptionId(options, ['allow_once', 'allow_always']) ??
      options.find((opt) => !String(opt.kind).startsWith('reject'))?.optionId ??
      options[0]?.optionId;
    const rejectId = pickPermissionOptionId(options, ['reject_once', 'reject_always']);

    if (this.permissionMode.mode === 'auto') return selectedOrCancelled(allowId);
    if (this.bootstrap.args.nonInteractive === true) return selectedOrCancelled(rejectId);

    const run = managed.activeRun;
    const turnId = run?.turnId ?? 1;
    const rawToolId = params.toolCall?.toolCallId ?? `perm_${randomUUID()}`;
    const existing = run?.toolByAcpId.get(rawToolId);
    const title = params.toolCall?.title ?? existing?.title ?? 'ACP Action';
    const kind = params.toolCall?.kind ?? existing?.kind ?? 'other';
    const rawInput = params.toolCall?.rawInput ?? existing?.rawInput;

    const response = await this.promptNativeApproval({
      turnId,
      toolCallId: existing?.loopToolCallId ?? `acp_${turnId}_${rawToolId}`,
      toolName: sanitizeToolDisplayName(title, kind),
      action: title,
      display: buildAcpToolDisplay({
        title, kind, rawInput,
        locations: params.toolCall?.locations ?? existing?.locations ?? [],
        contents: params.toolCall?.content ?? existing?.contents ?? [],
      }),
      toolInput: rawInput ?? {},
      ...(run !== undefined ? { signal: run.turnAbortController.signal } : {}),
    });

    if (response === undefined || response.decision === 'cancelled') return { outcome: { outcome: 'cancelled' } };
    if (response.decision === 'approved') {
      const order = response.scope === 'session' ? ['allow_always', 'allow_once'] : ['allow_once', 'allow_always'];
      return selectedOrCancelled(pickPermissionOptionId(options, order) ?? allowId);
    }
    return selectedOrCancelled(rejectId);
  }

  private async authorizeClientSideAction(
    managed: ManagedAcpProviderSession, toolName: string, action: string, display: ToolInputDisplay, toolInput: Record<string, unknown>,
  ): Promise<boolean> {
    if (this.permissionMode.mode === 'auto') return true;
    if (this.bootstrap.args.nonInteractive === true) return false;
    const run = managed.activeRun;
    const turnId = run?.turnId ?? 1;
    const res = await this.promptNativeApproval({
      turnId, toolCallId: `acp_${turnId}_client_${randomUUID()}`, toolName, action, display, toolInput,
      ...(run !== undefined ? { signal: run.turnAbortController.signal } : {}),
    });
    return res?.decision === 'approved';
  }

  private async promptNativeApproval(input: {
    readonly turnId: number; readonly toolCallId: string; readonly toolName: string;
    readonly action: string; readonly display: ToolInputDisplay; readonly toolInput: unknown; readonly signal?: AbortSignal;
  }): Promise<ApprovalResult | undefined> {
    const approvalId = `approval_${randomUUID()}`;
    const approvalRequest = {
      id: approvalId, sessionId: this.sessionContext.sessionId, agentId: this.scopeContext.agentId,
      turnId: input.turnId, toolCallId: input.toolCallId, toolName: input.toolName, action: input.action, display: input.display,
    };
    const requestedPayload: PermissionApprovalRequestedPayload = { ...approvalRequest, toolInput: input.toolInput };
    void this.dispatcher.dispatch(new PermissionApprovalRequested(requestedPayload));
    try {
      const pending = interactions.request<typeof approvalRequest, ApprovalResult>({
        id: approvalId, kind: 'approval', payload: approvalRequest,
        tags: {
          [INTERACTION_TAG_AGENT_ID]: this.scopeContext.agentId, [INTERACTION_TAG_SESSION_ID]: this.sessionContext.sessionId,
          [INTERACTION_TAG_TURN_ID]: input.turnId, [INTERACTION_TAG_TOOL_CALL_ID]: input.toolCallId,
        },
      });
      const response = input.signal !== undefined ? await abortable(pending, input.signal) : await pending;
      void this.dispatcher.dispatch(new PermissionApprovalResolved({ ...requestedPayload, ...response }));
      return response;
    } catch {
      void this.dispatcher.dispatch(new PermissionApprovalResolved({ ...requestedPayload, decision: 'cancelled' }));
      return undefined;
    }
  }

  private closeProviderSession(providerId: string): void {
    const existing = this.sessions.get(providerId);
    if (existing === undefined) return;
    this.sessions.delete(providerId);
    existing.activeRun?.turnAbortController.abort(abortError('ACP provider removed'));
    if (existing.connection !== undefined) void existing.connection.close();
  }
}
