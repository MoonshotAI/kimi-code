import type {
  AvailableCommand,
  ContentBlock,
  PromptResponse,
  SessionConfigOption,
  SessionModeState,
  SessionNotification,
  ToolCallLocation,
} from '@agentclientprotocol/sdk';
import { RequestError } from '@agentclientprotocol/sdk';
import { onCoreLoopEvent, type ContextMessage, type IEventBus, type ISessionMediaStore } from '@moonshot-ai/agent-core-v2';
import type { LoopEmitted } from '@moonshot-ai/core/loop/index';
import { toCoreMessage } from '@moonshot-ai/agent-core-v2/human/message';
import { toLlmMessage } from '@moonshot-ai/agent-core-v2/wire/message';
import {
  RPCError,
  type AgentEventPayloads,
  type AgentHandle,
  type ContentPart,
  type IDisposable,
  type Klient,
  type PromptLaunchResult,
  type SessionEventPayloads,
  type SessionHandle,
  type SkillSummary,
} from '@moonshot-ai/klient';
import type { ToolResultEvent } from '@moonshot-ai/agent-core-v2/events';
import type {
  ToolCallDeltaEvent,
  ToolCallStartedEvent,
  ToolUpdatedEvent,
} from '@moonshot-ai/agent-core-v2/agent/toolExecutor/toolExecutorEvents';
import type { ToolInputDisplay } from '@moonshot-ai/agent-core-v2/tool/toolInputDisplay';

import type { AcpClient } from './acp-client';
import type { AcpTerminalCreatedEvent, IAcpConnection } from './acp-fs';
import {
  ACP_BUILTIN_SLASH_COMMAND_NAMES,
  ACP_BUILTIN_SLASH_COMMANDS,
  type AcpBuiltinSlashCommandName,
  runBuiltinSlashCommand,
} from './builtin-commands';
import { buildSessionConfigOptions } from './config-options';
import { acpBlocksToContentParts, materializePromptImageParts } from './convert';
import {
  acpToolCallId,
  answerForTurnEnd,
  assistantDeltaToSessionUpdate,
  availableCommandsUpdateNotification,
  configOptionUpdateNotification,
  currentModeUpdateNotification,
  inferToolKind,
  liveToolOutputToSessionUpdate,
  planFromDisplayBlock,
  sessionInfoUpdateNotification,
  thinkingDeltaToSessionUpdate,
  retryingToSessionUpdate,
  toolCallDeltaToSessionUpdate,
  toolCallLazyCreateToSessionUpdate,
  toolCallLocations,
  toolCallStartedUpgradeToSessionUpdate,
  toolCallStartToSessionUpdate,
  toolUpdatedToSessionUpdate,
  toolResultToSessionUpdate,
  type TurnEndError,
  usageUpdateNotification,
  isAuthError,
  stringifyArgs,
} from './events-map';
import { AcpInteractionBridge } from './interaction-bridge';
import { LiveToolOutput } from './live-output';
import { log } from './log';
import { projectModelCatalog } from './model-catalog';
import { ACP_MODES, type AcpModeId, acpModeToToggles, DEFAULT_MODE_ID } from './modes';
import { projectHistoryToSessionUpdates } from './replay';
import { buildAcpSkillSlashCommands, detectSlashIntent } from './slash';

function leadingText(blocks: readonly ContentBlock[]): string | undefined {
  const first = blocks[0];
  if (first !== undefined && first.type === 'text') return first.text;
  return undefined;
}

const TURN_AGENT_BUSY_CODE = 'turn.agent_busy';
const SESSION_OCCUPIED_CODE = 'session.occupied';
const SESSION_STALE_CODE = 'session.stale';

const AGENT_STARTED_ORIGIN_KINDS: ReadonlySet<string> = new Set(['task', 'cron_job', 'cron_missed', 'system_trigger']);
const AGENT_STARTED_INJECTION_VARIANTS: ReadonlySet<string> = new Set(['tower_inbox', 'shell_command_backgrounded']);
const EMPTY_DISPATCHED_INTERACTION_IDS: ReadonlySet<string> = new Set();

export function isAgentStartedOrigin(origin: unknown): boolean {
  if (typeof origin !== 'object' || origin === null || !('kind' in origin)) return false;
  if (typeof origin.kind !== 'string') return false;
  if (AGENT_STARTED_ORIGIN_KINDS.has(origin.kind)) return true;
  return (
    origin.kind === 'injection' &&
    'variant' in origin &&
    typeof origin.variant === 'string' &&
    AGENT_STARTED_INJECTION_VARIANTS.has(origin.variant)
  );
}

function isTurnAgentBusyError(error: unknown): boolean {
  const code = (error as { readonly code?: unknown } | null | undefined)?.code;
  return (
    code === TURN_AGENT_BUSY_CODE ||
    (error instanceof RPCError &&
      (error.details as { readonly code?: unknown } | undefined)?.code === TURN_AGENT_BUSY_CODE)
  );
}

export function mapPromptLaunchError(error: unknown, sessionId: string): RequestError {
  const code = (error as { readonly code?: unknown } | null | undefined)?.code;
  const message = error instanceof Error ? error.message : String(error);
  if (typeof code === 'string' && isAuthError({ code })) {
    log.warn('acp: prompt launch rejected with an auth error; mapping to auth_required', {
      sessionId,
      error: message,
    });
    return RequestError.authRequired(undefined, message);
  }
  if (isTurnAgentBusyError(error)) {
    log.warn('acp: prompt rejected because another turn is active', { sessionId });
    return RequestError.invalidRequest({ code: TURN_AGENT_BUSY_CODE }, message);
  }
  if (code === SESSION_OCCUPIED_CODE) {
    log.warn('acp: prompt rejected because another client holds the session', { sessionId });
    return RequestError.invalidRequest({ code }, message);
  }
  if (code === SESSION_STALE_CODE) {
    log.warn('acp: prompt rejected because the session was updated elsewhere', { sessionId });
    return RequestError.invalidRequest(
      { code },
      'Session was updated by another client. Close and reopen the session, then retry.',
    );
  }
  log.error('acp: prompt launch failed', {
    sessionId,
    error: error instanceof Error ? { message: error.message, stack: error.stack } : String(error),
  });
  return RequestError.internalError(undefined, 'session prompt failed');
}

interface HostSlashCommandsSnapshot {
  readonly commands: ReadonlyArray<AvailableCommand>;
  readonly skillCommandMap?: ReadonlyMap<string, string>;
}

interface ResolvedCommands {
  readonly commands: AvailableCommand[];
  readonly skillCommandMap: ReadonlyMap<string, string>;
}

export interface AgentStartedTurnSeed {
  readonly turnId: number;
  readonly toolCalls?: ReadonlyArray<{
    readonly toolCallId: string;
    readonly name?: string;
    readonly command?: string;
  }>;
}

type EarlyDispatch =
  | { readonly kind: 'turnEvent'; readonly turnId: number; readonly dispatch: () => void }
  | { readonly kind: 'agentStartedTurnEvent'; readonly dispatch: () => void }
  | { readonly kind: 'unscoped'; readonly dispatch: () => void };

interface ReplayBufferEntry {
  readonly notification: SessionNotification;
  readonly assistantStep?: string;
}

type AppendedMessage = Extract<LoopEmitted, { type: 'message.appended' }>['message'];

interface ReplayAppendedEntry {
  readonly step?: string;
  readonly message: AppendedMessage;
}

interface ReplaySnapshotMessage {
  readonly role: string;
  readonly content: ReadonlyArray<{
    readonly type: string;
    readonly text?: string;
    readonly think?: string;
    readonly hidden?: boolean;
  }>;
  readonly id?: string;
  readonly toolCalls?: ReadonlyArray<{ readonly id: string }>;
  readonly providerMessageId?: string;
}

interface TurnDriver {
  resolve(response: PromptResponse): void;
  reject(error: unknown): void;
  turnId?: number;
  settled: boolean;
  cancelRequested?: boolean;
  early: EarlyDispatch[];
}

export class AcpSession {
  private readonly klient: Klient;
  private readonly session: SessionHandle;
  private readonly agent: AgentHandle;

  private currentModelId: string = '';
  private currentThinkingLevel: string = 'off';
  private currentModeId: AcpModeId = DEFAULT_MODE_ID;
  private readMode: (() => AcpModeId | undefined) | undefined;
  private modeChangesInFlight = 0;
  private skills: readonly SkillSummary[] = [];
  private driver: TurnDriver | undefined;
  private agentStartedTurnId: number | undefined;
  private readonly agentStartedToolCallIds = new Set<string>();
  private readonly seededToolCalls = new Map<string, string>();
  private readonly seededOutputOffsets = new Set<string>();
  private readonly agentStartedTurnWaiters = new Set<() => void>();
  private readonly pendingPromptAborts = new Set<{ aborted: boolean }>();
  private readonly subscriptions: IDisposable[] = [];
  private readonly streamToolIds = new Map<number, Map<number, Map<number | string | undefined, string>>>();
  private readonly toolCallStreamArgs = new Map<string, { args: string }>();
  private readonly toolStatuses = new Map<string, string>();
  private readonly toolLocations = new Map<string, ToolCallLocation[]>();
  private readonly bashCallsAwaitingTerminal = new Map<string, string>();
  private readonly terminalBackedCalls = new Map<string, string>();
  private readonly terminalsAwaitingCall: AcpTerminalCreatedEvent[] = [];
  private initBuffer: ReplayBufferEntry[] | undefined = [];
  private initInteractions: Array<() => void> | undefined = [];
  private initTerminalReleases: Set<string> | undefined = new Set();
  private attached = false;
  private replayBuffer: ReplayBufferEntry[] | undefined;
  private readonly replayAppendedMessages: ReplayAppendedEntry[] = [];
  private readonly replayToolCallTurnIds = new Map<string, number>();
  private readonly liveOutput = new LiveToolOutput((toolCallId, text) => {
    this.emit(liveToolOutputToSessionUpdate(this.sessionId, toolCallId, text));
  });
  private interactionBridge?: AcpInteractionBridge;

  constructor(
    private readonly conn: AcpClient,
    klient: Klient,
    readonly sessionId: string,
    private readonly acpConnection: IAcpConnection,
    private readonly elicitationForm: boolean,
    private readonly resolveMediaStore: ((sessionId: string) => ISessionMediaStore | undefined) | undefined,
    private readonly resolveMainAgentBus: (sessionId: string) => IEventBus | undefined,
    private hostCommands:
      | ReadonlyArray<AvailableCommand>
      | HostSlashCommandsSnapshot = [],
    private readonly notices = false,
    private readonly priorDispatchedInteractionIds?: ReadonlySet<string>,
    private readonly resolveMainAgentActiveTurn?: (sessionId: string) => AgentStartedTurnSeed | undefined,
    private muted = false,
    bufferReplay = false,
  ) {
    this.liveOutput.setPaused(this.muted);
    if (bufferReplay) this.replayBuffer = [];
    this.klient = klient;
    this.session = klient.session(sessionId);
    this.agent = this.session.agent('main');
  }

  private ensureInteractionBridge(): AcpInteractionBridge {
    this.interactionBridge ??= new AcpInteractionBridge(
      this.conn,
      this.session,
      this.sessionId,
      this.elicitationForm,
      (dispatch) => {
        this.dispatchUnscoped(dispatch);
      },
      this.priorDispatchedInteractionIds,
    );
    return this.interactionBridge;
  }

  attach(): void {
    if (this.attached || this.initBuffer === undefined) return;
    const bus = this.resolveMainAgentBus(this.sessionId);
    if (bus === undefined) return;
    this.attached = true;
    this.subscriptions.push(
      bus.subscribe('turn.started', (event) => {
        const { turnId, origin } = event as unknown as AgentEventPayloads['turn.started'];
        this.onTurnStarted(turnId, origin);
      }),
      bus.subscribe('turn.ended', (event) => {
        const ended = event as unknown as AgentEventPayloads['turn.ended'];
        if (this.finishAgentStartedTurn(ended.turnId)) return;
        this.dispatchTurnEvent(ended.turnId, () => {
          this.onTurnEnded(ended);
        });
      }),
    );
    const events = this.agent.events;
    this.subscriptions.push(
      events.on('agent.status.updated', (event) => {
        if (this.modeChangesInFlight > 0) return;
        if (typeof event['planMode'] !== 'boolean' && typeof event['permission'] !== 'string') return;
        const mode = this.readMode?.();
        if (mode !== undefined && mode !== this.currentModeId) void this.publishMode(mode);
      }),
      events.on('turn.started', ({ turnId, origin }) => {
        this.onTurnStarted(turnId, origin);
      }),
      events.on('turn.step.retrying', (event) => {
        this.dispatchTurnEvent(event.turnId, () => {
          this.onTurnStepRetrying(event);
        });
      }),
      events.on('tool.call.started', (event) => {
        this.dispatchTurnEvent(event.turnId, () => {
          this.onToolCallStarted(event);
        });
      }),
      events.on('tool.updated', (event) => {
        this.dispatchTurnEvent(event.turnId, () => {
          this.onToolUpdated(event);
        });
      }),
      events.on('tool.result', (event) => {
        this.dispatchTurnEvent(event.turnId, () => {
          this.onToolResult(event);
        });
      }),
      events.on('turn.ended', (event) => {
        if (this.finishAgentStartedTurn(event.turnId)) return;
        this.dispatchTurnEvent(event.turnId, () => {
          this.onTurnEnded(event);
        });
      }),
      events.on('compaction.started', (event) => {
        this.onCompactionStarted(event);
      }),
      events.on('compaction.completed', (event) => {
        this.onCompactionCompleted(event);
      }),
      events.on('compaction.cancelled', () => {
        this.emitLocalChunk('Compaction cancelled.');
      }),
      events.on('compaction.blocked', () => {
        this.emitLocalChunk(
          'Compaction is blocked by the current turn; retry when the turn is idle.',
        );
      }),
    );
    this.subscriptions.push(
      onCoreLoopEvent(bus, 'llm.delta.part', (event) => {
        this.dispatchTurnEvent(event.turnId, () => {
          this.onStreamPart(event);
        });
      }),
      onCoreLoopEvent(bus, 'llm.retry', (event) => {
        this.dispatchTurnEvent(event.turnId, () => {
          this.streamToolIds.get(event.turnId)?.delete(event.step);
        });
      }),
      onCoreLoopEvent(bus, 'step.ended', (event) => {
        this.dispatchTurnEvent(event.turnId, () => {
          this.streamToolIds.get(event.turnId)?.delete(event.step);
        });
      }),
      onCoreLoopEvent(bus, 'message.appended', (event) => {
        this.dispatchTurnEvent(event.turnId, () => {
          this.onMessageAppended(event);
        });
      }),
      onCoreLoopEvent(bus, 'turn.ended', (event) => {
        this.dispatchTurnEvent(event.turnId, () => {
          this.streamToolIds.delete(event.turnId);
        });
      }),
    );
    this.subscriptions.push(
      this.session.events.on('metadata.changed', (event) => {
        this.onMetadataChanged(event);
      }),
    );
    this.subscriptions.push(
      this.session.events.on('skills.changed', () => {
        void this.refreshSkills().then(() => this.emitAvailableCommandsUpdate());
      }),
    );
    const unsubscribeTerminal = this.acpConnection.onTerminalCreated((event) => {
      this.dispatchUnscoped(() => {
        this.onTerminalCreated(event);
      });
    });
    this.subscriptions.push({ dispose: unsubscribeTerminal });
    if (this.agentStartedTurnId === undefined) {
      const active = this.resolveMainAgentActiveTurn?.(this.sessionId);
      if (active !== undefined) {
        this.agentStartedTurnId = active.turnId;
        for (const call of active.toolCalls ?? []) {
          this.agentStartedToolCallIds.add(call.toolCallId);
          const key = acpToolCallId(active.turnId, call.toolCallId);
          if (call.name === 'Bash' && typeof call.command === 'string') {
            this.bashCallsAwaitingTerminal.set(key, call.command);
          }
          if (!this.toolCallStreamArgs.has(key)) {
            this.seededToolCalls.set(key, call.name ?? 'tool');
          }
        }
        for (const terminal of this.acpConnection.unattachedTerminals?.(this.sessionId) ?? []) {
          if (terminal.turnId !== undefined && terminal.turnId !== active.turnId) continue;
          if (terminal.exited === true) this.attachAwaitingBashCall(terminal);
          else this.onTerminalCreated(terminal);
        }
      }
    }
  }

  async init(
    readMode?: () => AcpModeId | undefined,
    prepare?: () => Promise<ReadonlyArray<AvailableCommand> | HostSlashCommandsSnapshot>,
  ): Promise<void> {
    this.attach();
    if (!this.attached) {
      throw new Error(`acp: main agent event bus is unavailable for session ${this.sessionId}`);
    }
    this.ensureInteractionBridge();
    this.readMode = readMode;
    this.currentModeId = readMode?.() ?? DEFAULT_MODE_ID;
    if (prepare !== undefined) {
      this.hostCommands = await prepare();
    }
    try {
      this.currentModelId = await this.agent.getModel();
      this.currentThinkingLevel = await this.agent.getThinking();
    } catch (error) {
      log.warn('acp: could not seed model/thinking state', {
        sessionId: this.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    await this.refreshSkills();
    const initInteractions = this.initInteractions ?? [];
    this.initInteractions = undefined;
    const initBuffer = this.initBuffer?.splice(0) ?? [];
    this.initBuffer = undefined;
    const initTerminalReleases = this.initTerminalReleases;
    this.initTerminalReleases = undefined;
    if (initTerminalReleases !== undefined) {
      for (const terminalId of initTerminalReleases) {
        this.acpConnection?.releaseTerminal?.(terminalId);
      }
    }
    for (const entry of initBuffer) this.emit(entry.notification, entry.assistantStep);
    for (const dispatch of initInteractions) dispatch();
  }

  private async refreshSkills(): Promise<void> {
    try {
      this.skills = await this.session.skills.list();
    } catch (error) {
      log.warn('acp: could not list session skills', {
        sessionId: this.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private onTurnStarted(turnId: number, origin: unknown): void {
    if (isAgentStartedOrigin(origin)) this.agentStartedTurnId = turnId;
  }

  get dispatchedInteractionIds(): ReadonlySet<string> {
    return this.interactionBridge?.dispatchedIds ?? EMPTY_DISPATCHED_INTERACTION_IDS;
  }

  transferAgentStartedTurnTo(next: AcpSession): void {
    this.interactionBridge?.handoffTo(next.ensureInteractionBridge());
    if (next.replayBuffer !== undefined && this.replayBuffer !== undefined) {
      next.replayBuffer.unshift(...this.replayBuffer.splice(0));
      next.replayAppendedMessages.unshift(...this.replayAppendedMessages.splice(0));
      for (const [id, turnId] of this.replayToolCallTurnIds) {
        if (!next.replayToolCallTurnIds.has(id)) next.replayToolCallTurnIds.set(id, turnId);
      }
      this.replayBuffer = undefined;
    }
    const driver = this.driver;
    if (driver === undefined || driver.settled) {
      if (this.agentStartedTurnId !== undefined) {
        next.agentStartedTurnId = this.agentStartedTurnId;
        for (const id of this.agentStartedToolCallIds) next.agentStartedToolCallIds.add(id);
        for (const [key, name] of this.seededToolCalls) next.seededToolCalls.set(key, name);
        for (const key of this.seededOutputOffsets) next.seededOutputOffsets.add(key);
        for (const [turnId, steps] of this.streamToolIds) next.streamToolIds.set(turnId, steps);
        for (const [key, args] of this.toolCallStreamArgs) {
          next.toolCallStreamArgs.set(key, args);
          next.seededToolCalls.delete(key);
        }
        for (const [key, status] of this.toolStatuses) next.toolStatuses.set(key, status);
        for (const [key, locations] of this.toolLocations) next.toolLocations.set(key, locations);
        for (const [key, command] of this.bashCallsAwaitingTerminal) {
          next.bashCallsAwaitingTerminal.set(key, command);
        }
        const transferredTerminalIds = new Set([
          ...this.terminalBackedCalls.values(),
          ...next.terminalBackedCalls.values(),
        ]);
        for (const [key, terminalId] of this.terminalBackedCalls) {
          next.terminalBackedCalls.set(key, terminalId);
        }
        const unmatchedTerminals = new Map<string, AcpTerminalCreatedEvent>();
        for (const terminal of [
          ...next.terminalsAwaitingCall,
          ...this.terminalsAwaitingCall.splice(0),
        ]) {
          if (transferredTerminalIds.has(terminal.terminalId)) continue;
          if (!unmatchedTerminals.has(terminal.terminalId)) {
            unmatchedTerminals.set(terminal.terminalId, terminal);
          }
        }
        next.terminalsAwaitingCall.length = 0;
        next.terminalsAwaitingCall.push(...unmatchedTerminals.values());
        this.liveOutput.transferTo(next.liveOutput);
      }
      this.agentStartedTurnId = undefined;
      this.agentStartedToolCallIds.clear();
      this.seededToolCalls.clear();
      this.seededOutputOffsets.clear();
    }
  }

  unmute(): void {
    this.muted = false;
    this.liveOutput.setPaused(false);
  }

  detach(): void {
    this.muted = true;
    this.liveOutput.setPaused(true);
    const driver = this.driver;
    if (driver !== undefined) {
      this.settleDriver(driver, () => {
        driver.resolve({ stopReason: 'cancelled' });
      });
    }
    for (const notify of this.agentStartedTurnWaiters) notify();
    this.agentStartedTurnWaiters.clear();
    this.initBuffer = undefined;
    this.initInteractions = undefined;
    this.initTerminalReleases = undefined;
    this.interactionBridge?.dispose();
    this.liveOutput.dispose();
    this.streamToolIds.clear();
    this.seededToolCalls.clear();
    this.seededOutputOffsets.clear();
    this.replayBuffer = undefined;
    this.replayAppendedMessages.length = 0;
    this.replayToolCallTurnIds.clear();
    for (const subscription of this.subscriptions.splice(0)) {
      subscription.dispose();
    }
  }

  dispose(): void {
    this.cancel();
    this.detach();
  }

  beginReplay(): void {
    this.replayBuffer ??= [];
  }

  abortReplay(): void {
    if (this.replayBuffer === undefined) return;
    this.flushReplayBuffer(new Set(), new Set(), new Set());
  }

  async replayHistory(cwd?: string | (() => Promise<string | undefined>)): Promise<void> {
    this.beginReplay();
    const replayedToolCalls = new Set<string>();
    const replayedToolResults = new Set<string>();
    const replayedAssistantSteps = new Set<string>();
    try {
      const resolvedCwd = typeof cwd === 'function' ? await cwd() : cwd;
      const updates = await this.historyReplayUpdates(
        resolvedCwd,
        replayedToolCalls,
        replayedToolResults,
        replayedAssistantSteps,
      );
      for (const update of updates) {
        try {
          await this.conn.sessionUpdate(update);
        } catch (error) {
          log.warn('acp: replayHistory failed to push a session/update; continuing', {
            sessionId: this.sessionId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    } finally {
      this.flushReplayBuffer(replayedToolCalls, replayedToolResults, replayedAssistantSteps);
    }
  }

  private async historyReplayUpdates(
    cwd: string | undefined,
    replayedToolCalls: Set<string>,
    replayedToolResults: Set<string>,
    replayedAssistantSteps: Set<string>,
  ): Promise<SessionNotification[]> {
    let messages: readonly ContextMessage[];
    const preSnapshotCount = this.replayAppendedMessages.length;
    try {
      messages = (await this.agent.getContext()).history.map((message) => ({
        ...toCoreMessage(toLlmMessage(message)),
        id: message.id,
        providerMessageId: message.providerMessageId,
        name: message.name,
        origin: message.origin,
        isError: message.isError,
        partial: message.partial,
        toolCallDisplays: message.toolCallDisplays,
        note: message.note,
        usage: message.usage,
        llmTiming: message.llmTiming,
        durationMs: message.durationMs,
      }));
    } catch (error) {
      log.warn('acp: replayHistory could not read context memory', {
        sessionId: this.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
    markReplayedAssistantSteps(
      messages,
      this.replayAppendedMessages,
      replayedAssistantSteps,
      preSnapshotCount,
    );
    this.replayAppendedMessages.length = 0;
    const liveToolCallTurnIds = this.liveAgentStartedToolCallTurnIds();
    const updates = projectHistoryToSessionUpdates(this.sessionId, messages, {
      cwd,
      skillCommandMap: this.resolveCommands().skillCommandMap,
      liveToolCallTurnIds,
    });
    for (const { update } of updates) {
      if (update.sessionUpdate === 'tool_call') {
        replayedToolCalls.add(update.toolCallId);
      } else if (
        update.sessionUpdate === 'tool_call_update' &&
        (update.status === 'completed' || update.status === 'failed')
      ) {
        replayedToolResults.add(update.toolCallId);
      }
    }
    return updates;
  }

  private flushReplayBuffer(
    replayedToolCalls: ReadonlySet<string>,
    replayedToolResults: ReadonlySet<string>,
    replayedAssistantSteps: ReadonlySet<string>,
  ): void {
    const buffered = this.replayBuffer?.splice(0) ?? [];
    this.replayBuffer = undefined;
    try {
      for (const key of replayedToolCalls) {
        if (!this.seededToolCalls.delete(key)) continue;
        this.seededOutputOffsets.add(key);
        if (!this.toolCallStreamArgs.has(key)) {
          this.toolCallStreamArgs.set(key, { args: '' });
        }
      }
      for (const entry of buffered) {
        if (
          entry.assistantStep !== undefined &&
          replayedAssistantSteps.has(entry.assistantStep)
        ) {
          continue;
        }
        const update = entry.notification.update;
        if (
          (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') &&
          replayedToolResults.has(update.toolCallId) &&
          !carriesTerminalPayload(update)
        ) {
          continue;
        }
        if (update.sessionUpdate === 'tool_call' && replayedToolCalls.has(update.toolCallId)) {
          continue;
        }
        this.emit(entry.notification);
      }
    } finally {
      this.replayAppendedMessages.length = 0;
      this.replayToolCallTurnIds.clear();
    }
  }

  private ensureSeededToolCall(key: string): boolean {
    const name = this.seededToolCalls.get(key);
    if (name === undefined) return false;
    this.seededToolCalls.delete(key);
    this.seededOutputOffsets.add(key);
    if (!this.toolCallStreamArgs.has(key)) {
      this.toolCallStreamArgs.set(key, { args: '' });
    }
    this.emit({
      sessionId: this.sessionId,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: key,
        title: name,
        kind: inferToolKind(name),
        status: 'in_progress',
        content: [],
      },
    });
    return true;
  }

  private liveAgentStartedToolCallTurnIds(): ReadonlyMap<string, number> | undefined {
    const ids = new Map<string, number>(this.replayToolCallTurnIds);
    const turnId = this.agentStartedTurnId;
    if (turnId !== undefined) {
      const prefix = `${turnId}:`;
      for (const id of this.agentStartedToolCallIds) ids.set(id, turnId);
      const sources: ReadonlyArray<ReadonlyMap<string, unknown>> = [
        this.toolCallStreamArgs,
        this.toolStatuses,
        this.terminalBackedCalls,
        this.toolLocations,
        this.bashCallsAwaitingTerminal,
      ];
      for (const source of sources) {
        for (const key of source.keys()) {
          if (key.startsWith(prefix)) ids.set(key.slice(prefix.length), turnId);
        }
      }
    }
    return ids.size > 0 ? ids : undefined;
  }

  private resolveCommands(): ResolvedCommands {
    const skillSnapshot = buildAcpSkillSlashCommands(this.skills);
    const hostSnapshot = Array.isArray(this.hostCommands)
      ? { commands: this.hostCommands, skillCommandMap: new Map<string, string>() }
      : (this.hostCommands as HostSlashCommandsSnapshot);
    const commands: AvailableCommand[] = [];
    const names = new Set<string>();
    for (const command of [
      ...ACP_BUILTIN_SLASH_COMMANDS,
      ...skillSnapshot.commands,
      ...hostSnapshot.commands,
    ]) {
      if (names.has(command.name)) continue;
      names.add(command.name);
      commands.push(command);
    }
    const commandMap = new Map(skillSnapshot.commandMap);
    for (const [alias, skillName] of hostSnapshot.skillCommandMap ?? []) {
      if (ACP_BUILTIN_SLASH_COMMAND_NAMES.has(alias)) continue;
      if (!names.has(alias) || commandMap.has(alias)) continue;
      commandMap.set(alias, skillName);
    }
    return { commands, skillCommandMap: commandMap };
  }

  availableCommands(): AvailableCommand[] {
    return this.resolveCommands().commands;
  }

  async emitAvailableCommandsUpdate(): Promise<void> {
    try {
      const { commands } = this.resolveCommands();
      await this.sendWhenReady(availableCommandsUpdateNotification(this.sessionId, commands));
    } catch (error) {
      log.warn('acp: failed to push available_commands_update', {
        sessionId: this.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async prompt(blocks: readonly ContentBlock[]): Promise<PromptResponse> {
    this.assertNoActiveTurn();
    const text = leadingText(blocks);
    if (text !== undefined) {
      const commands = this.resolveCommands();
      const intent = detectSlashIntent(text, commands.skillCommandMap);
      if (intent.kind === 'builtin') {
        return this.driveBuiltinCommand(intent.name, intent.args, commands.commands);
      }
      if (intent.kind === 'skill') {
        return this.driveSkillActivation(intent.skillName, intent.args);
      }
      if (intent.kind === 'unknown') {
        return this.driveUnknownCommand(intent.name);
      }
    }

    const content = await this.preparePromptContent(blocks);
    if (content === undefined) {
      return { stopReason: 'cancelled' };
    }
    return this.driveTurn(content);
  }

  private async preparePromptContent(
    blocks: readonly ContentBlock[],
  ): Promise<readonly ContentPart[] | undefined> {
    const pending = { aborted: false };
    this.pendingPromptAborts.add(pending);
    let content: readonly ContentPart[];
    try {
      content = await materializePromptImageParts(
        acpBlocksToContentParts(blocks),
        this.resolveMediaStore?.(this.sessionId),
      );
    } finally {
      this.pendingPromptAborts.delete(pending);
    }
    return pending.aborted ? undefined : content;
  }

  private driveUnknownCommand(name: string): Promise<PromptResponse> {
    return this.driveLocalCommand(async (isAborted) => {
      if (isAborted()) return;
      await this.conn.sessionUpdate({
        sessionId: this.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: {
            type: 'text',
            text: `Unknown ACP command: /${name}. Use /help to see available commands.`,
          },
        },
      });
    });
  }

  private driveSkillActivation(skillName: string, args: string): Promise<PromptResponse> {
    this.assertNoActiveTurn();
    return this.driveLaunch(
      this.launchAfterPreemption(() =>
        this.agent.activateSkill({ name: skillName, args: args.length > 0 ? args : undefined }),
      ),
    );
  }

  private driveBuiltinCommand(
    name: AcpBuiltinSlashCommandName,
    args: string,
    availableCommands: readonly AvailableCommand[],
  ): Promise<PromptResponse> {
    return this.driveLocalCommand(async (isAborted) => {
      let text: string;
      try {
        text = await runBuiltinSlashCommand(
          name,
          {
            klient: this.klient,
            session: this.session,
            agent: this.agent,
            sessionId: this.sessionId,
            modelId: this.currentModelId,
            thinkingEnabled: this.currentThinkingLevel !== 'off',
            modeId: this.currentModeId,
            availableCommands,
          },
          args,
        );
      } catch (error) {
        log.warn('acp: builtin slash command failed', {
          sessionId: this.sessionId,
          command: name,
          error: error instanceof Error ? error.message : String(error),
        });
        text = `/${name} failed: ${error instanceof Error ? error.message : String(error)}`;
      }
      if (isAborted()) return;
      await this.conn.sessionUpdate({
        sessionId: this.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text },
        },
      });
    });
  }

  private async driveLocalCommand(
    run: (isAborted: () => boolean) => Promise<void>,
  ): Promise<PromptResponse> {
    const pending = { aborted: false };
    this.pendingPromptAborts.add(pending);
    try {
      await run(() => pending.aborted);
    } finally {
      this.pendingPromptAborts.delete(pending);
    }
    return { stopReason: pending.aborted ? 'cancelled' : 'end_turn' };
  }

  private skillCommandMap(): ReadonlyMap<string, string> {
    return buildAcpSkillSlashCommands(this.skills).commandMap;
  }

  private assertNoActiveTurn(): void {
    if ((this.driver !== undefined && !this.driver.settled) || this.pendingPromptAborts.size > 0) {
      throw RequestError.invalidRequest(
        { code: TURN_AGENT_BUSY_CODE },
        'another turn is already in progress',
      );
    }
  }

  private driveTurn(input: readonly ContentPart[]): Promise<PromptResponse> {
    this.assertNoActiveTurn();
    return this.driveLaunch(
      this.launchAfterPreemption(() => this.agent.prompt({ input, rejectIfBusy: true })),
    );
  }

  private async launchAfterPreemption(
    launch: () => Promise<PromptLaunchResult>,
  ): Promise<PromptLaunchResult> {
    for (;;) {
      if (this.agentStartedTurnId !== undefined) {
        const turnId: number = this.agentStartedTurnId;
        let notifyEnded!: () => void;
        const ended = new Promise<void>((resolve) => {
          notifyEnded = resolve;
        });
        this.agentStartedTurnWaiters.add(notifyEnded);
        try {
          await this.agent.cancel({ turnId });
          if (this.agentStartedTurnId === turnId) await ended;
        } finally {
          this.agentStartedTurnWaiters.delete(notifyEnded);
        }
        const driver = this.driver;
        if (driver === undefined || driver.settled || driver.cancelRequested === true) {
          return undefined;
        }
        continue;
      }
      try {
        return await launch();
      } catch (error) {
        const driver = this.driver;
        if (driver === undefined || driver.settled || driver.cancelRequested === true) {
          return undefined;
        }
        if (this.agentStartedTurnId === undefined || !isTurnAgentBusyError(error)) {
          throw error;
        }
      }
    }
  }

  private driveLaunch(launch: Promise<PromptLaunchResult>): Promise<PromptResponse> {
    return new Promise<PromptResponse>((resolve, reject) => {
      const driver: TurnDriver = { resolve, reject, settled: false, early: [] };
      this.driver = driver;
      launch.then(
        (launched) => {
          if (driver.settled) return;
          if (launched === undefined) {
            this.settleDriver(driver, () => {
              resolve({ stopReason: driver.cancelRequested === true ? 'cancelled' : 'end_turn' });
            });
            return;
          }
          driver.turnId = launched.turn_id;
          if (driver.cancelRequested === true) {
            void this.agent.cancel({ turnId: launched.turn_id }).catch((error) => {
              log.warn('acp: deferred cancel failed', {
                sessionId: this.sessionId,
                error: error instanceof Error ? error.message : String(error),
              });
            });
          }
          for (const early of driver.early.splice(0)) {
            if (early.kind !== 'turnEvent' || early.turnId === driver.turnId) early.dispatch();
          }
        },
        (error) => {
          this.settleDriver(driver, () => {
            reject(mapPromptLaunchError(error, this.sessionId));
          });
        },
      );
    });
  }

  private dispatchTurnEvent(turnId: number, dispatch: () => void): void {
    const driver = this.driver;
    if (this.agentStartedTurnId === turnId) {
      if (driver !== undefined && !driver.settled && driver.turnId === undefined && driver.early.length > 0) {
        driver.early.push({ kind: 'agentStartedTurnEvent', dispatch });
        return;
      }
      dispatch();
      return;
    }
    if (driver === undefined || driver.settled) return;
    if (driver.turnId === undefined) {
      driver.early.push({ kind: 'turnEvent', turnId, dispatch });
      return;
    }
    if (driver.turnId === turnId) dispatch();
  }

  private dispatchUnscoped(dispatch: () => void): void {
    if (this.initInteractions !== undefined) {
      this.initInteractions.push(dispatch);
      return;
    }
    const driver = this.driver;
    if (driver === undefined || driver.settled || driver.turnId !== undefined) {
      dispatch();
      return;
    }
    driver.early.push({ kind: 'unscoped', dispatch });
  }

  private settleDriver(driver: TurnDriver, action: () => void): void {
    if (driver.settled) return;
    driver.settled = true;
    if (this.driver === driver) this.driver = undefined;
    for (const early of driver.early.splice(0)) {
      if (early.kind !== 'turnEvent') early.dispatch();
    }
    action();
  }

  private driverFor(turnId: number): TurnDriver | undefined {
    const driver = this.driver;
    if (driver === undefined || driver.turnId === undefined || driver.turnId !== turnId) {
      return undefined;
    }
    return driver;
  }

  private onStreamPart(event: Extract<LoopEmitted, { type: 'llm.delta.part' }>): void {
    const { turnId, step, block, part } = event;
    if (part.type === 'text') {
      this.emit(assistantDeltaToSessionUpdate(this.sessionId, {
        type: 'assistant.delta',
        turnId,
        delta: part.text,
        block,
      }), `${turnId}:${step}`);
      return;
    }
    if (part.type === 'think') {
      if (part.hidden === true) return;
      this.emit(thinkingDeltaToSessionUpdate(this.sessionId, {
        type: 'thinking.delta',
        turnId,
        delta: part.think,
        block,
      }), `${turnId}:${step}`);
      return;
    }
    const toolCall = this.streamToolCallDelta(event);
    if (toolCall !== undefined) this.onToolCallDelta(toolCall);
  }

  private onMessageAppended(event: Extract<LoopEmitted, { type: 'message.appended' }>): void {
    if (this.replayBuffer === undefined || this.muted) return;
    const { message } = event;
    if (message.role === 'assistant') {
      this.replayAppendedMessages.push({ step: `${event.turnId}:${event.step}`, message });
      for (const call of message.toolCalls) {
        this.replayToolCallTurnIds.set(call.id, event.turnId);
      }
      return;
    }
    if (message.role === 'user') {
      this.replayAppendedMessages.push({ message });
      return;
    }
    if (message.role === 'tool') {
      this.replayToolCallTurnIds.set(message.toolCallId, event.turnId);
    }
  }

  private trackReplayToolCall(turnId: number, toolCallId: string): void {
    if (this.replayBuffer !== undefined && !this.muted) {
      this.replayToolCallTurnIds.set(toolCallId, turnId);
    }
  }

  private streamToolCallDelta(
    event: Extract<LoopEmitted, { type: 'llm.delta.part' }>,
  ): AgentEventPayloads['tool.call.delta'] | undefined {
    const { turnId, step, part } = event;
    if (part.type === 'function') {
      const steps = this.streamToolIds.get(turnId) ?? new Map<number, Map<number | string | undefined, string>>();
      const ids = steps.get(step) ?? new Map<number | string | undefined, string>();
      ids.set(part._streamIndex, part.id);
      steps.set(step, ids);
      this.streamToolIds.set(turnId, steps);
      return {
        type: 'tool.call.delta',
        turnId,
        toolCallId: part.id,
        name: part.name,
        argumentsPart: part.arguments ?? undefined,
      };
    }
    if (part.type !== 'tool_call_part') return undefined;
    const toolCallId = this.streamToolIds.get(turnId)?.get(step)?.get(part.index);
    if (toolCallId === undefined) return undefined;
    return {
      type: 'tool.call.delta',
      turnId,
      toolCallId,
      argumentsPart: part.argumentsPart ?? undefined,
    };
  }

  private onTurnStepRetrying(event: AgentEventPayloads['turn.step.retrying']): void {
    if (this.driverFor(event.turnId) === undefined) return;
    this.emit(retryingToSessionUpdate(this.sessionId, event, this.notices));
  }

  private onToolCallStarted(event: AgentEventPayloads['tool.call.started']): void {
    this.trackReplayToolCall(event.turnId, event.toolCallId);
    const mapped = event as unknown as ToolCallStartedEvent;
    if (event.turnId === this.agentStartedTurnId) {
      this.agentStartedToolCallIds.add(event.toolCallId);
    }
    const key = acpToolCallId(event.turnId, event.toolCallId);
    const locations = toolCallLocations(mapped.name, mapped.args, mapped.display);
    if (locations !== undefined) {
      this.toolLocations.set(key, locations);
    }
    const command = mapped.name === 'Bash' ? (mapped.args as { command?: unknown } | undefined)?.command : undefined;
    if (typeof command === 'string') {
      this.bashCallsAwaitingTerminal.set(key, command);
    }
    const streamArgs = { args: stringifyArgs(mapped.args) };
    const lazyCreated = this.toolCallStreamArgs.has(key);
    if (lazyCreated) this.ensureSeededToolCall(key);
    else this.seededToolCalls.delete(key);
    this.seededOutputOffsets.delete(key);
    this.toolCallStreamArgs.set(key, streamArgs);
    this.emit(
      lazyCreated
        ? toolCallStartedUpgradeToSessionUpdate(this.sessionId, mapped)
        : toolCallStartToSessionUpdate(this.sessionId, mapped),
    );
    if (event.display !== undefined) {
      this.emit(
        planFromDisplayBlock(this.sessionId, event.turnId, event.display as ToolInputDisplay),
      );
    }
    if (typeof command === 'string' && command.length > 0) {
      const index = this.terminalsAwaitingCall.findIndex(
        (terminal) =>
          (terminal.turnId === undefined || terminal.turnId === event.turnId) &&
          terminal.shellCommand.endsWith(command),
      );
      const [terminal] = index < 0 ? [] : this.terminalsAwaitingCall.splice(index, 1);
      if (terminal !== undefined) this.attachTerminal(key, terminal.terminalId);
    }
  }

  private onToolCallDelta(event: AgentEventPayloads['tool.call.delta']): void {
    this.trackReplayToolCall(event.turnId, event.toolCallId);
    const mapped = event as unknown as ToolCallDeltaEvent;
    if (event.turnId === this.agentStartedTurnId) {
      this.agentStartedToolCallIds.add(event.toolCallId);
    }
    const key = acpToolCallId(event.turnId, event.toolCallId);
    const seeded = this.ensureSeededToolCall(key);
    const acc = this.toolCallStreamArgs.get(key);
    if (acc === undefined) {
      this.toolCallStreamArgs.set(key, { args: event.argumentsPart ?? '' });
      if (!seeded) this.emit(toolCallLazyCreateToSessionUpdate(this.sessionId, mapped));
      return;
    }
    this.emit(toolCallDeltaToSessionUpdate(this.sessionId, mapped, acc));
  }

  private onToolUpdated(event: AgentEventPayloads['tool.updated']): void {
    this.trackReplayToolCall(event.turnId, event.toolCallId);
    const key = acpToolCallId(event.turnId, event.toolCallId);
    const seeded = this.ensureSeededToolCall(key);
    if (event.output !== undefined && this.toolCallStreamArgs.has(key) && !this.terminalBackedCalls.has(key)) {
      const startAtOffset = seeded || this.seededOutputOffsets.has(key);
      this.liveOutput.append(key, event.output.offset, event.output.text, startAtOffset);
      if (event.output.text.length > 0) this.seededOutputOffsets.delete(key);
    }
    const status = event.fields['status'];
    if (typeof status !== 'string' || status.length === 0 || this.toolStatuses.get(key) === status) return;
    this.toolStatuses.set(key, status);
    // The klient payload mirrors `ToolUpdatedEvent` field-for-field; the
    this.emit(toolUpdatedToSessionUpdate(this.sessionId, event as unknown as ToolUpdatedEvent));
  }

  private onToolResult(event: AgentEventPayloads['tool.result']): void {
    this.trackReplayToolCall(event.turnId, event.toolCallId);
    const key = acpToolCallId(event.turnId, event.toolCallId);
    this.ensureSeededToolCall(key);
    this.liveOutput.end(key);
    this.toolStatuses.delete(key);
    const locations = this.toolLocations.get(key);
    this.toolLocations.delete(key);
    this.bashCallsAwaitingTerminal.delete(key);
    this.toolCallStreamArgs.delete(key);
    this.seededOutputOffsets.delete(key);
    const terminalId = this.terminalBackedCalls.get(key);
    this.terminalBackedCalls.delete(key);
    if (terminalId !== undefined) {
      this.emit({
        sessionId: this.sessionId,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: key,
          status: event.isError === true ? 'failed' : 'completed',
          content: [{ type: 'terminal', terminalId }],
          locations,
        },
      });
      return;
    }
    this.emit(
      toolResultToSessionUpdate(this.sessionId, event as unknown as ToolResultEvent, locations),
    );
  }

  private attachAwaitingBashCall(event: AcpTerminalCreatedEvent): boolean {
    for (const [key, command] of this.bashCallsAwaitingTerminal) {
      if (event.turnId !== undefined && !key.startsWith(`${event.turnId}:`)) continue;
      if (command.length === 0 || !event.shellCommand.endsWith(command)) continue;
      this.attachTerminal(key, event.terminalId);
      return true;
    }
    return false;
  }

  private onTerminalCreated(event: AcpTerminalCreatedEvent): void {
    if (event.sessionId !== this.sessionId) return;
    if (this.attachAwaitingBashCall(event)) return;
    if (!this.terminalsAwaitingCall.some((terminal) => terminal.terminalId === event.terminalId)) {
      this.terminalsAwaitingCall.push(event);
    }
  }

  private attachTerminal(key: string, terminalId: string): void {
    if (!this.muted) this.ensureSeededToolCall(key);
    if (this.initTerminalReleases !== undefined) {
      this.initTerminalReleases.add(terminalId);
    } else {
      this.acpConnection?.releaseTerminal?.(terminalId);
    }
    this.liveOutput.end(key);
    this.seededOutputOffsets.delete(key);
    this.bashCallsAwaitingTerminal.delete(key);
    this.terminalBackedCalls.set(key, terminalId);
    this.emit({
      sessionId: this.sessionId,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: key,
        content: [{ type: 'terminal', terminalId }],
      },
    });
  }

  private onCompactionStarted(event: AgentEventPayloads['compaction.started']): void {
    if (event.trigger !== 'auto') return;
    this.emitLocalChunk(
      event.instruction === undefined
        ? 'Compacting conversation context…'
        : `Compacting conversation context with instruction: ${event.instruction}`,
    );
  }

  private onCompactionCompleted(event: AgentEventPayloads['compaction.completed']): void {
    this.emitLocalChunk(formatCompactionCompleted(event.result));
  }

  private emitLocalChunk(text: string): void {
    this.emit({
      sessionId: this.sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text },
      },
    });
  }

  private finishAgentStartedTurn(turnId: number): boolean {
    if (turnId !== this.agentStartedTurnId) return false;
    this.terminalsAwaitingCall.length = 0;
    if (this.replayBuffer !== undefined && !this.muted) {
      for (const id of this.agentStartedToolCallIds) {
        this.replayToolCallTurnIds.set(id, turnId);
      }
    }
    this.agentStartedTurnId = undefined;
    this.agentStartedToolCallIds.clear();
    this.seededToolCalls.clear();
    this.seededOutputOffsets.clear();
    this.streamToolIds?.delete(turnId);
    for (const notify of this.agentStartedTurnWaiters) notify();
    this.agentStartedTurnWaiters.clear();
    void this.emitUsageUpdate();
    return true;
  }

  private onTurnEnded(event: AgentEventPayloads['turn.ended']): void {
    if (this.finishAgentStartedTurn(event.turnId)) return;
    this.terminalsAwaitingCall.length = 0;
    const driver = this.driverFor(event.turnId);
    if (driver === undefined) return;
    const error = event.error as TurnEndError | undefined;
    const answer =
      event.reason === 'failed' && driver.cancelRequested === true
        ? { stopReason: 'cancelled' as const }
        : answerForTurnEnd(event.reason, error);
    if ('error' in answer) {
      log.warn('acp: turn failed', {
        sessionId: this.sessionId,
        code: error?.code,
        error: error?.message,
      });
    }
    this.settleDriver(driver, () => {
      if ('error' in answer) {
        driver.reject(answer.error);
        return;
      }
      driver.resolve({ stopReason: answer.stopReason });
    });
    void this.emitUsageUpdate();
  }

  private async emitUsageUpdate(): Promise<void> {
    try {
      const size = (await this.klient.global.kosong.listModels()).find(
        (item) => item.model === this.currentModelId,
      )?.max_context_size;
      if (size === undefined) return;
      const context = await this.agent.getContext();
      this.emit(usageUpdateNotification(this.sessionId, context.tokenCount, size));
    } catch (error) {
      log.warn('acp: failed to push usage_update', {
        sessionId: this.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private onMetadataChanged(event: SessionEventPayloads['metadata.changed']): void {
    if (!event.changed.includes('title')) return;
    void this.emitSessionInfoUpdate();
  }

  private async emitSessionInfoUpdate(): Promise<void> {
    try {
      const meta = await this.session.get();
      this.emit(sessionInfoUpdateNotification(this.sessionId, meta.title ?? null));
    } catch (error) {
      log.warn('acp: failed to push session_info_update', {
        sessionId: this.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private emit(notification: SessionNotification | null, assistantStep?: string): void {
    if (notification === null || this.muted) return;
    if (this.initBuffer !== undefined) {
      this.initBuffer.push(
        assistantStep === undefined ? { notification } : { notification, assistantStep },
      );
      return;
    }
    if (this.replayBuffer !== undefined) {
      this.replayBuffer.push(
        assistantStep === undefined ? { notification } : { notification, assistantStep },
      );
      return;
    }
    void this.conn.sessionUpdate(notification).catch((error) => {
      log.warn('acp: failed to push session/update', {
        sessionId: this.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }

  cancel(): void {
    for (const pending of this.pendingPromptAborts) {
      pending.aborted = true;
    }
    const driver = this.driver;
    if (driver === undefined || driver.settled) {
      if (this.pendingPromptAborts.size > 0) return;
      const turnId = this.agentStartedTurnId;
      if (turnId === undefined) return;
      void this.agent.cancel({ turnId }).catch((error: unknown) => {
        log.warn('acp: cancel (agent-started turn) failed', {
          sessionId: this.sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
      return;
    }
    driver.cancelRequested = true;
    const turnId = driver.turnId;
    if (turnId === undefined) {
      if (this.agentStartedTurnId !== undefined) return;
      void this.agent.cancel().catch((error) => {
        log.warn('acp: cancel (unaddressed) failed', {
          sessionId: this.sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
      return;
    }
    void this.agent.cancel({ turnId }).catch((error) => {
      log.warn('acp: cancel failed', {
        sessionId: this.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }

  async configOptions(): Promise<SessionConfigOption[]> {
    const models = projectModelCatalog(await this.klient.global.kosong.listModels());
    return buildSessionConfigOptions(
      models,
      this.currentModelId,
      this.currentThinkingLevel,
      this.currentModeId,
    );
  }

  modeState(): SessionModeState {
    return { currentModeId: this.currentModeId, availableModes: [...ACP_MODES] };
  }

  async setModel(id: string): Promise<void> {
    const suffix = ',thinking';
    const hasSuffix = id.endsWith(suffix);
    const baseId = hasSuffix ? id.slice(0, -suffix.length) : id;
    await this.agent.setModel(baseId);
    this.currentModelId = baseId;
    if (hasSuffix) {
      const models = projectModelCatalog(await this.klient.global.kosong.listModels());
      const level = models.find((model) => model.id === baseId)?.defaultThinkingEffort ?? 'on';
      await this.agent.setThinking(level);
      this.currentThinkingLevel = level;
    }
    await this.emitConfigOptionUpdate();
  }

  async setThinking(value: string): Promise<boolean> {
    const models = projectModelCatalog(await this.klient.global.kosong.listModels());
    const entry = models.find((model) => model.id === this.currentModelId);
    const efforts = entry?.supportEfforts;
    const alwaysThinking = entry?.alwaysThinking === true;
    const allowed =
      efforts !== undefined
        ? alwaysThinking
          ? efforts
          : ['off', ...efforts]
        : alwaysThinking
          ? ['on']
          : ['off', 'on'];
    let level: string;
    if (allowed.includes(value)) {
      level = value;
    } else if (value === 'on' && efforts !== undefined) {
      level = entry?.defaultThinkingEffort ?? 'on';
    } else {
      return false;
    }
    await this.agent.setThinking(level);
    this.currentThinkingLevel = level;
    await this.emitConfigOptionUpdate();
    return true;
  }

  async setMode(id: AcpModeId): Promise<void> {
    const { plan, permission } = acpModeToToggles(id);
    let requestedMode: AcpModeId | undefined;
    this.modeChangesInFlight += 1;
    try {
      if (plan) {
        await this.agent.enterPlan();
      } else {
        await this.agent.cancelPlan();
      }
      await this.agent.setPermission(permission);
      requestedMode = id;
    } finally {
      this.modeChangesInFlight -= 1;
      const mode = this.readMode?.() ?? requestedMode;
      if (mode !== undefined && (requestedMode !== undefined || mode !== this.currentModeId)) {
        await this.publishMode(mode);
      }
    }
  }

  private async publishMode(id: AcpModeId): Promise<void> {
    this.currentModeId = id;
    this.emit(currentModeUpdateNotification(this.sessionId, id));
    await this.emitConfigOptionUpdate();
  }

  private async emitConfigOptionUpdate(): Promise<void> {
    try {
      await this.sendWhenReady(
        configOptionUpdateNotification(this.sessionId, await this.configOptions()),
      );
    } catch (error) {
      log.warn('acp: failed to push config_option_update', {
        sessionId: this.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async sendWhenReady(notification: SessionNotification): Promise<void> {
    if (this.muted || this.initBuffer !== undefined || this.replayBuffer !== undefined) {
      this.emit(notification);
      return;
    }
    await this.conn.sessionUpdate(notification);
  }
}

function visibleAssistantContentKey(parts: ReplaySnapshotMessage['content']): string {
  return JSON.stringify(
    parts.flatMap((part) => {
      if (part.type === 'text' && part.text !== undefined && part.text !== '') {
        return [['text', part.text]];
      }
      if (
        part.type === 'think' &&
        part.think !== undefined &&
        part.think !== '' &&
        part.hidden !== true
      ) {
        return [['think', part.think]];
      }
      return [];
    }),
  );
}

function nonEmptyId(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function carriesTerminalPayload(update: SessionNotification['update']): boolean {
  return (
    (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') &&
    update.content?.some((item) => item.type === 'terminal') === true
  );
}

function hasSnapshotIdentity(entry: ReplayAppendedEntry): boolean {
  const { message } = entry;
  if (message.role === 'assistant') {
    return (
      nonEmptyId((message.attributes as { readonly messageId?: unknown } | undefined)?.messageId) !==
        undefined || message.toolCalls.length > 0
    );
  }
  if (message.role === 'user') {
    return (
      nonEmptyId((message.attributes as { readonly promptId?: unknown } | undefined)?.promptId) !==
      undefined
    );
  }
  return false;
}

function sameSnapshotIdentity(
  candidate: ReplaySnapshotMessage,
  entry: ReplayAppendedEntry,
): boolean {
  const { message } = entry;
  if (candidate.role !== message.role) return false;
  if (message.role === 'assistant') {
    const providerMessageId = nonEmptyId(
      (message.attributes as { readonly messageId?: unknown } | undefined)?.messageId,
    );
    if (providerMessageId !== undefined) return candidate.providerMessageId === providerMessageId;
    if (nonEmptyId(candidate.providerMessageId) !== undefined) return false;
    return (
      message.toolCalls.length > 0 &&
      message.toolCalls.every((call) => candidate.toolCalls?.some((item) => item.id === call.id))
    );
  }
  if (message.role === 'user') {
    const promptId = nonEmptyId(
      (message.attributes as { readonly promptId?: unknown } | undefined)?.promptId,
    );
    return promptId !== undefined && candidate.id === promptId;
  }
  return false;
}

function matchesTextOnlyCandidate(
  candidate: ReplaySnapshotMessage | undefined,
  role: 'assistant' | 'user',
  contentKey: string,
): boolean {
  return (
    candidate !== undefined &&
    candidate.role === role &&
    nonEmptyId(candidate.providerMessageId) === undefined &&
    nonEmptyId(candidate.id) === undefined &&
    (candidate.toolCalls?.length ?? 0) === 0 &&
    contentKey !== '[]' &&
    visibleAssistantContentKey(candidate.content) === contentKey
  );
}

function hasSpareTextOnlyOccurrence(
  conversation: readonly ReplaySnapshotMessage[],
  cursor: number,
  appended: readonly ReplayAppendedEntry[],
  runStart: number,
  index: number,
  preSnapshotCount: number,
  role: 'assistant' | 'user',
  contentKey: string,
): boolean {
  let needed = 0;
  const preEnd = Math.min(index, preSnapshotCount);
  for (let j = runStart; j < preEnd; j++) {
    const older = appended[j]!.message;
    if (older.role === role && visibleAssistantContentKey(older.content) === contentKey) {
      needed += 1;
    }
  }
  if (needed === 0) return true;
  let available = 0;
  for (
    let i = cursor;
    i >= 0 && available <= needed && matchesTextOnlyCandidate(conversation[i], role, contentKey);
    i--
  ) {
    available += 1;
  }
  return available > needed;
}

function markReplayedAssistantSteps(
  messages: readonly ReplaySnapshotMessage[],
  appended: readonly ReplayAppendedEntry[],
  replayedSteps: Set<string>,
  preSnapshotCount: number,
): void {
  const conversation = messages.filter(
    (message) => message.role === 'assistant' || message.role === 'user',
  );
  let cursor = conversation.length - 1;
  let runStart = 0;
  let tentativeSteps: Array<{ readonly step: string; readonly preSnapshot: boolean }> = [];
  for (let index = appended.length - 1; index >= 0; index--) {
    const entry = appended[index]!;
    const { message } = entry;
    if (message.role !== 'assistant' && message.role !== 'user') continue;
    if (hasSnapshotIdentity(entry)) {
      let matched = -1;
      for (let i = cursor; i >= 0; i--) {
        if (sameSnapshotIdentity(conversation[i]!, entry)) {
          matched = i;
          break;
        }
      }
      if (matched >= 0) {
        if (entry.step !== undefined) replayedSteps.add(entry.step);
        for (const tentative of tentativeSteps) replayedSteps.add(tentative.step);
        cursor = matched - 1;
      }
      tentativeSteps = [];
      runStart = index + 1;
      continue;
    }
    const contentKey = visibleAssistantContentKey(message.content);
    if (matchesTextOnlyCandidate(conversation[cursor], message.role, contentKey)) {
      if (
        index >= preSnapshotCount &&
        !hasSpareTextOnlyOccurrence(
          conversation,
          cursor,
          appended,
          runStart,
          index,
          preSnapshotCount,
          message.role,
          contentKey,
        )
      ) {
        continue;
      }
      if (entry.step !== undefined) {
        tentativeSteps.push({ step: entry.step, preSnapshot: index < preSnapshotCount });
      }
      cursor -= 1;
    } else {
      tentativeSteps = [];
    }
  }
  for (const tentative of tentativeSteps) {
    if (tentative.preSnapshot) replayedSteps.add(tentative.step);
  }
}

function formatCompactionCompleted(result: {
  readonly compactedCount: number;
  readonly tokensBefore: number;
  readonly tokensAfter: number;
}): string {
  return [
    'Compaction completed.',
    `- Messages compacted: ${result.compactedCount.toLocaleString('en-US')}`,
    `- Tokens before: ${result.tokensBefore.toLocaleString('en-US')}`,
    `- Tokens after: ${result.tokensAfter.toLocaleString('en-US')}`,
  ].join('\n');
}
