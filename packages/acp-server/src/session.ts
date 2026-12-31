import { randomUUID } from 'node:crypto';

import type {
  AvailableCommand,
  ContentBlock,
  PromptResponse,
  SessionConfigOption,
  SessionMode,
  SessionModeState,
  SessionNotification,
  ToolCall,
  ToolCallContent,
  ToolCallLocation,
} from '@agentclientprotocol/sdk';
import { RequestError } from '@agentclientprotocol/sdk';
import { HookResult, McpServerStatusChanged, promptDisplayTextFromContentParts, toKimiErrorPayload, type IEventBus, type ISessionMediaStore, type PermissionMode, type SentPrompt, type TodoItem } from '@moonshot-ai/agent-core-v2';
import type { LoopEmitted, TurnOutcome } from '@moonshot-ai/core/loop/index';
import { retryErrorFields, turnOutcomeReason, type LoopTurn, type TurnEndReason } from '@moonshot-ai/kimi-code-sdk/v2-host';
import {
  RPCError,
  type AgentEventPayloads,
  type AgentHandle,
  type ContentPart,
  type IDisposable,
  type Klient,
  type McpServerEntry,
  type SessionEventPayloads,
  type SessionHandle,
  type SkillSummary,
} from '@moonshot-ai/klient';
import type { ToolResultEvent } from '@moonshot-ai/kimi-code-sdk';
import type {
  ToolCallDeltaEvent,
  ToolCallStartedEvent,
  ToolUpdatedEvent,
} from '@moonshot-ai/agent-core-v2/agent/toolExecutor/toolExecutorEvents';
import type { ToolInputDisplay } from '@moonshot-ai/agent-core-v2/tool/toolInputDisplay';

import type { AcpClient } from './acp-client';
import type { AcpTerminalCreatedEvent, IAcpConnection } from './acp-fs';
import { replacedModelMessage, unavailableModelMessage, type ReplacedModel, type UnavailableModel } from './available-model';
import {
  ACP_BUILTIN_SLASH_COMMAND_NAMES,
  ACP_BUILTIN_SLASH_COMMANDS,
  type AcpBuiltinSlashCommandName,
  runBuiltinSlashCommand,
  type TakenBack,
} from './builtin-commands';
import { buildSessionConfigOptions } from './config-options';
import { acpBlocksToContentParts, displayBlockToDiff, imageUrls, materializePromptImageParts, unreadableAttachments } from './convert';
import {
  acpToolCallId,
  answerForTurnEnd,
  assistantDeltaToSessionUpdate,
  availableCommandsUpdateNotification,
  configOptionUpdateNotification,
  currentModeUpdateNotification,
  liveToolOutputToSessionUpdate,
  planFromDisplayBlock,
  sessionInfoUpdateNotification,
  thinkingDeltaToSessionUpdate,
  todoListToSessionUpdate,
  retryingToSessionUpdate,
  type RetryProgress,
  toolCallAbandonedToSessionUpdate,
  toolCallDeltaToSessionUpdate,
  toolCallLazyCreateToSessionUpdate,
  toolCallLocations,
  toolCallStartedUpgradeToSessionUpdate,
  toolCallStartToSessionUpdate,
  toolUpdatedToSessionUpdate,
  toolResultToSessionUpdate,
  type TurnEndAnswer,
  type TurnEndError,
  usageUpdateNotification,
  isAuthError,
  stringifyArgs,
} from './events-map';
import type { EngineChoices } from './engine-choices';
import { AcpInteractionBridge } from './interaction-bridge';
import { LiveToolArgs } from './live-args';
import { LiveToolOutput } from './live-output';
import { log } from './log';
import { mcpFailureMessage } from './mcp-failures';
import { projectModelCatalog } from './model-catalog';
import { ACP_MODES, type AcpModeId, acpModeToToggles, DEFAULT_MODE_ID } from './modes';
import { projectHistoryToSessionUpdates, readImages, readShownImages, sentTexts, type AcpHistoryMessage } from './replay';
import { buildAcpSkillSlashCommands, detectSlashIntent } from './slash';

interface AcpToolCallDeltaInput {
  readonly type: 'tool.call.delta';
  readonly turnId: number;
  readonly toolCallId: string;
  readonly name?: string;
  readonly argumentsPart?: string;
}

interface AcpTurnEndInput {
  readonly turnId: number;
  readonly reason: TurnEndReason;
  readonly error?: TurnEndError;
}

function turnEndErrorOf(outcome: TurnOutcome): TurnEndError | undefined {
  if (outcome.type === 'failed') {
    return toKimiErrorPayload(outcome.error ?? new Error('Turn failed'));
  }
  if (outcome.type === 'blocked') {
    return { code: 'internal', message: outcome.cause.message ?? outcome.cause.reason };
  }
  return undefined;
}

const MCP_START_WAIT_MS = 1000;
const MCP_RECONNECT_WAIT_MS = 10_000;
const MCP_PENDING_POLL_MS = 2000;

function leadingText(blocks: readonly ContentBlock[]): string | undefined {
  const first = blocks[0];
  if (first !== undefined && first.type === 'text') return first.text;
  return undefined;
}

/** The text and the names of the files that follow a command, as the user reads them. */
function attachedText(blocks: readonly ContentBlock[]): string {
  return promptDisplayTextFromContentParts(acpBlocksToContentParts(blocks).filter(({ type }) => type === 'text')).trim();
}

function busy(): RequestError {
  return RequestError.invalidRequest({ code: TURN_AGENT_BUSY_CODE }, 'another turn is already in progress');
}

function isBlankText(block: ContentBlock): boolean {
  return block.type === 'text' && block.text.trim().length === 0;
}

const CONTENT_REJECTION = /\brequest was rejected because it was considered high risk\b/i;
const MISSING_MODEL_FAILURE = /Model (not set|".*" is not configured)/;
const TURN_AGENT_BUSY_CODE = 'turn.agent_busy';
const PROMPT_BLOCKED_CODE = 'prompt.blocked';

function promptBlockedErrorCode(error: unknown): string | undefined {
  const direct = (error as { readonly code?: unknown } | null | undefined)?.code;
  if (direct === PROMPT_BLOCKED_CODE) return PROMPT_BLOCKED_CODE;
  const details = (error as { readonly details?: { readonly code?: unknown } } | null | undefined)?.details;
  return details?.code === PROMPT_BLOCKED_CODE ? PROMPT_BLOCKED_CODE : undefined;
}
const SESSION_OCCUPIED_CODE = 'session.occupied';
const SESSION_FORK_BUSY_CODE = 'session.fork_active_turn';
const SESSION_STALE_CODE = 'session.stale';
const SESSION_STALE_MESSAGE = 'Session was updated by another client. Close and reopen the session, then retry.';

const AGENT_STARTED_ORIGIN_KINDS: ReadonlySet<string> = new Set(['task', 'cron_job', 'cron_missed', 'system_trigger']);

function isAgentStartedOrigin(origin: unknown): boolean {
  if (typeof origin !== 'object' || origin === null || !('kind' in origin)) return false;
  return typeof origin.kind === 'string' && AGENT_STARTED_ORIGIN_KINDS.has(origin.kind);
}

function parseArgs(args: string | undefined): unknown {
  if (args === undefined) return undefined;
  try {
    return JSON.parse(args);
  } catch {
    return undefined;
  }
}

export function rethrowSessionBusy(error: unknown): never {
  const codes = [error, error instanceof RPCError ? error.details : undefined]
    .map((source) => (source as { readonly code?: unknown } | null | undefined)?.code);
  const code = [SESSION_OCCUPIED_CODE, SESSION_FORK_BUSY_CODE, SESSION_STALE_CODE].find((busy) => codes.includes(busy));
  if (code === undefined) throw error;
  if (code === SESSION_STALE_CODE) throw RequestError.invalidRequest({ code }, SESSION_STALE_MESSAGE);
  throw RequestError.invalidRequest({ code }, error instanceof Error ? error.message : undefined);
}

const HANDOFF_REASONS = new Set(['notify', 'prompt_only']);

function continuesInNextTurn({ outcome, continuation }: Extract<LoopEmitted, { type: 'turn.ended' }>): boolean {
  return continuation === 'turn' && outcome.type === 'done' && outcome.cause?.by === 'loop' && HANDOFF_REASONS.has(outcome.cause.reason);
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
  if (
    code === TURN_AGENT_BUSY_CODE ||
    (error instanceof RPCError && (error.details as { readonly code?: unknown } | undefined)?.code === TURN_AGENT_BUSY_CODE)
  ) {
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
      SESSION_STALE_MESSAGE,
    );
  }
  if (promptBlockedErrorCode(error) === PROMPT_BLOCKED_CODE) {
    return RequestError.invalidRequest({ code: PROMPT_BLOCKED_CODE }, message);
  }
  log.error('acp: prompt launch failed', {
    sessionId,
    error: error instanceof Error ? { message: error.message, stack: error.stack } : String(error),
  });
  return RequestError.internalError(undefined, 'session prompt failed');
}

export type SteeringResponse =
  | { readonly outcome: 'injected' }
  | { readonly outcome: 'promptRequired'; readonly reason: 'noRunningTurn' };

interface HostSlashCommandsSnapshot {
  readonly commands: ReadonlyArray<AvailableCommand>;
  readonly skillCommandMap?: ReadonlyMap<string, string>;
}

interface ResolvedCommands {
  readonly commands: AvailableCommand[];
  readonly skillCommandMap: ReadonlyMap<string, string>;
}

type EarlyDispatch =
  | { readonly kind: 'turnEvent'; readonly turnId: number; readonly dispatch: () => void }
  | { readonly kind: 'agentStartedTurnEvent'; readonly dispatch: () => void }
  | { readonly kind: 'unscoped'; readonly dispatch: () => void };

interface TurnDriver {
  readonly promptId: string;
  resolve(response: PromptResponse): void;
  reject(error: unknown): void;
  turnId?: number;
  settled: boolean;
  cancelRequested?: boolean;
  awaitingSteer?: boolean;
  deferredEnd?: TurnEndAnswer;
  handedOffTurnId?: number;
  awaitingHandoff?: boolean;
  readonly steeredPromptIds: Set<string>;
  readonly pendingSteeredTurnIds: Set<number>;
  early: EarlyDispatch[];
}

interface CompactionPrompt {
  promptId: string;
  cancelRequested: boolean;
}

const REPLAYED_CALL_ID_PREFIX = 'replayed:';

export class AcpSession {
  private readonly klient: Klient;
  private readonly session: SessionHandle;
  private readonly agent: AgentHandle;

  private currentModelId: string = '';
  private knownToClient = false;
  private modelCatalogStale = false;
  private unavailableModel: UnavailableModel | undefined;
  private chosenModelId = '';
  private currentModelName = '';
  private replacedModel: ReplacedModel | undefined;
  private disposed = false;
  private readonly mcpFailures = new Map<string, NodeJS.Timeout | undefined>();
  private readonly connectedMcpServers = new Set<string>();
  private readonly shownMcpFailures = new Set<string>();
  private mcpWarningsHeld = false;
  private pendingMcpPoll: NodeJS.Timeout | undefined;
  private configWarnings: readonly string[] = [];
  private shownConfigWarnings: ReadonlySet<string> = new Set();
  private reportedUnavailableModelId: string | undefined;
  private currentThinkingLevel: string = 'off';
  private currentModeId: AcpModeId = DEFAULT_MODE_ID;
  private readMode: (() => AcpModeId | undefined) | undefined;
  private modeChangesInFlight = 0;
  private modeChange?: Promise<void>;
  private skills: readonly SkillSummary[] = [];
  private driver: TurnDriver | undefined;
  private readonly agentStartedTurnIds = new Set<number>();
  private readonly notifyTurnCandidates = new Set<number>();
  private readonly finishedCalls = new Map<string, SessionNotification>();
  private readonly compactionPrompts = new Set<CompactionPrompt>();
  private compacting = false;
  private stoppedCompaction: 'just stopped' | 'during a turn' | undefined;
  private readonly pendingPromptAborts = new Set<{ aborted: boolean; preparing?: Promise<unknown> }>();
  private ending = false;
  private readonly subscriptions: IDisposable[] = [];
  private readonly streamAttempts = new Map<string, number>();
  private readonly toolCallStreamArgs = new Map<string, { args: string }>();
  private readonly announcedCalls = new Map<string, number>();
  private readonly droppedCalls = new Set<string>();
  private readonly inheritedCalls = new Set<string>();
  private readonly openCards = new Map<string, { card: ToolCall; shown: boolean }>();
  private readonly toolStatuses = new Map<string, string>();
  private readonly toolLocations = new Map<string, ToolCallLocation[]>();
  private readonly toolDiffs = new Map<string, ToolCallContent>();
  private readonly detachedCalls = new Set<string>();
  private sentCommands: string | undefined;
  private truncatedTurnId: number | undefined;
  private readonly bashCallsAwaitingTerminal = new Map<string, string>();
  private readonly terminalBackedCalls = new Map<string, string>();
  private readonly terminalsAwaitingCall: AcpTerminalCreatedEvent[] = [];
  private readonly heldTerminals = new Map<string, () => void>();
  private promptAnswered: Promise<void> = Promise.resolve();
  private readonly liveArgs = new LiveToolArgs();
  private readonly liveOutput = new LiveToolOutput((toolCallId, text) => {
    this.emit(liveToolOutputToSessionUpdate(this.sessionId, toolCallId, text));
  });
  private readonly interactionBridge: AcpInteractionBridge;

  constructor(
    private readonly conn: AcpClient,
    klient: Klient,
    readonly sessionId: string,
    private readonly acpConnection: IAcpConnection,
    elicitationForm: boolean,
    private readonly resolveMediaStore: ((sessionId: string) => ISessionMediaStore | undefined) | undefined,
    private readonly resolveMainAgentBus: (sessionId: string) => IEventBus | undefined,
    private readonly hostCommands:
      | ReadonlyArray<AvailableCommand>
      | HostSlashCommandsSnapshot = [],
    private readonly notices = false,
    private readonly resolveTranscript?: (sessionId: string) => Promise<readonly AcpHistoryMessage[] | undefined>,
    private readonly choices?: EngineChoices,
    private readonly sentPrompts: (sessionId: string) => readonly SentPrompt[] = () => [],
    private readonly undoTurns?: (sessionId: string, turns: number) => Promise<readonly TodoItem[] | undefined>,
  ) {
    this.klient = klient;
    this.session = klient.session(sessionId);
    this.agent = this.session.agent('main');
    this.interactionBridge = new AcpInteractionBridge(conn, this.session, sessionId, elicitationForm, (dispatch) => {
      this.dispatchUnscoped(dispatch);
    }, (turnId, toolCallId) => {
      const callId = this.cardCallId(turnId, toolCallId);
      return { callId, args: parseArgs(this.toolCallStreamArgs.get(acpToolCallId(turnId, callId))?.args) };
    }, (...call) => {
      this.followSubagentCall(...call);
    });
  }

  async init(readMode?: () => AcpModeId | undefined): Promise<void> {
    this.readMode = readMode;
    this.currentModeId = readMode?.() ?? DEFAULT_MODE_ID;
    const events = this.agent.events;
    this.subscriptions.push(
      events.on('agent.status.updated', (event) => {
        if (this.modeChangesInFlight > 0) return;
        if (typeof event['planMode'] !== 'boolean' && typeof event['permission'] !== 'string') return;
        const mode = this.readMode?.();
        if (mode !== undefined && mode !== this.currentModeId) void this.publishMode(mode);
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
        if (this.detachedCalls.has(acpToolCallId(event.turnId, this.cardCallId(event.turnId, event.toolCallId)))) {
          this.onToolResult(event);
          return;
        }
        this.dispatchTurnEvent(event.turnId, () => {
          this.onToolResult(event);
        });
      }),
      events.on('compaction.started', (event) => {
        this.onCompactionStarted(event);
      }),
      events.on('compaction.completed', (event) => {
        this.onCompactionCompleted(event);
      }),
      events.on('compaction.cancelled', () => {
        this.onCompactionStopped();
      }),
      events.on('error', (event) => {
        if (event['code'] !== 'compaction.failed' && this.stoppedCompaction !== 'just stopped') return;
        this.stoppedCompaction = undefined;
        this.emitLocalChunk(`Compaction failed: ${this.explainFailure(event.message)}`);
      }),
      events.on('warning', (event) => {
        if (event.code !== 'auto_review_unavailable') return;
        this.emitWarning('Tool approval review unavailable', event.message);
      }),
    );
    const bus = this.resolveMainAgentBus(this.sessionId);
    if (bus === undefined) {
      throw new Error(`acp: main agent event bus is unavailable for session ${this.sessionId}`);
    }
    this.subscriptions.push(
      bus.subscribe(HookResult, ({ hookEvent, content, blocked, failed }) => {
        if (blocked !== true && failed !== true) return;
        const title = `${hookEvent} hook ${blocked === true ? 'blocked' : 'failed'}`;
        this.emitWarning(title, content, blocked === true ? `${title}: ${content}` : undefined);
      }),
      bus.subscribe(McpServerStatusChanged, ({ server }) => {
        this.noteMcpServer(server);
        this.reportWarnings();
      }),
      events.on('agent.loop.event', ({ event, turn }) => {
        this.onCanonicalLoopEvent(event, turn);
      }),
    );
    this.subscriptions.push(
      this.session.events.on('metadata.changed', (event) => {
        this.onMetadataChanged(event);
      }),
    );
    this.subscriptions.push(
      this.session.events.on('skills.changed', () => {
        void this.refreshSkills().then(() => this.emitAvailableCommandsUpdate({ onlyIfChanged: true }));
      }),
      this.klient.events.on('kosong.model.retired', ({ from, to, fromDisplayName }) => {
        if (from !== this.chosenModelId && from !== this.replacedModel?.to) return;
        this.replacedModel = { from: this.replacedModel?.from ?? fromDisplayName, to };
        void this.modelCatalogChanged();
      }),
      this.klient.events.on('config.diagnosticsChanged', (diagnostics) => {
        this.configWarnings = diagnostics.map(({ message }) => message);
        this.reportWarnings();
      }),
      this.klient.events.on('kosong.changed', () => {
        void this.modelCatalogChanged();
      }),
      this.klient.events.on('kosong.models.changed', () => {
        void this.modelsConfigured();
      }),
      this.klient.events.on('config.sectionChanged', ({ domain }) => {
        if (domain === 'defaultModel') void this.modelsConfigured();
      }),
    );
    const unsubscribeTerminal = this.acpConnection.onTerminalCreated((event) => {
      this.dispatchUnscoped(() => {
        this.onTerminalCreated(event);
      });
    }, (terminalId) => this.holdTerminal(terminalId));
    this.subscriptions.push({ dispose: unsubscribeTerminal });
    await this.readModelSelection();
    this.chosenModelId = this.currentModelId;
    await this.refreshSkills();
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

  adoptAgentStartedTurns(previous: AcpSession): void {
    for (const name of previous.connectedMcpServers) this.connectedMcpServers.add(name);
    this.replacedModel = previous.replacedModel;
    for (const turnId of previous.agentStartedTurnIds) this.agentStartedTurnIds.add(turnId);
    for (const [key, result] of previous.finishedCalls) this.finishedCalls.set(key, result);
    for (const key of previous.detachedCalls) this.detachedCalls.add(key);
    for (const [key, { card }] of previous.openCards) this.openCards.set(key, { card: withoutTerminals(card), shown: false });
  }

  holdMcpWarnings(hold: boolean): void {
    this.mcpWarningsHeld = hold;
    if (!hold) this.reportWarnings();
  }

  adoptReportedMcpServers(previous: AcpSession): void {
    for (const name of previous.shownMcpFailures) this.shownMcpFailures.add(name);
  }

  adoptCards(previous: AcpSession): void {
    for (const key of [...previous.toolCallStreamArgs.keys(), ...previous.inheritedCalls]) this.inheritedCalls.add(key);
    for (const [key, count] of previous.announcedCalls) this.announcedCalls.set(key, count);
    for (const key of previous.droppedCalls) this.droppedCalls.add(key);
  }

  dispose(): void {
    this.disposed = true;
    for (const wait of this.mcpFailures.values()) clearTimeout(wait);
    clearTimeout(this.pendingMcpPoll);
    this.cancelPrompt();
    const driver = this.driver;
    if (driver !== undefined) {
      this.settleDriver(driver, () => {
        driver.resolve({ stopReason: 'cancelled' });
      });
    }
    this.interactionBridge.dispose();
    this.liveArgs.dispose();
    this.liveOutput.dispose();
    this.streamAttempts.clear();
    for (const subscription of this.subscriptions.splice(0)) {
      subscription.dispose();
    }
    for (const terminalId of this.heldTerminals.keys()) this.letGoOfTerminal(terminalId);
  }

  async replayHistory(cwd?: string): Promise<void> {
    this.detachedCalls.clear();
    let messages: readonly AcpHistoryMessage[];
    try {
      const history: readonly AcpHistoryMessage[] = (await this.agent.getContext()).history;
      messages = await this.resolveReplayMessages(history);
    } catch (error) {
      log.warn('acp: replayHistory could not read context memory', {
        sessionId: this.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      this.emitWarning('Earlier messages not shown', 'The earlier messages of this session could not be shown here. You can still continue the session.');
      return;
    }
    const updates = projectHistoryToSessionUpdates(this.sessionId, messages, {
      cwd,
      skillCommandMap: this.resolveCommands().skillCommandMap,
      images: await readShownImages(messages, this.resolveMediaStore?.(this.sessionId)),
      callIdPrefix: REPLAYED_CALL_ID_PREFIX,
      runningTurnId: [...this.agentStartedTurnIds].at(-1),
    });
    for (const update of updates) {
      try {
        await this.conn.sessionUpdate(this.withWholeCard(update));
      } catch (error) {
        log.warn('acp: replayHistory failed to push a session/update; continuing', {
          sessionId: this.sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    this.emitFinishedCalls(updates);
  }

  private emitFinishedCalls(replayed: readonly SessionNotification[]): void {
    for (const { update } of replayed) {
      if (update.sessionUpdate !== 'tool_call') continue;
      const result = this.finishedCalls.get(update.toolCallId);
      if (result !== undefined) this.emit(result);
    }
  }

  private async resolveReplayMessages(history: readonly AcpHistoryMessage[]): Promise<readonly AcpHistoryMessage[]> {
    if (this.resolveTranscript === undefined) return history;
    const compacted = history.some((message) => message.origin?.kind === 'compaction_summary');
    const turnActive = this.agentStartedTurnIds.size > 0 || (this.driver !== undefined && !this.driver.settled);
    if (!turnActive) {
      try {
        const transcript = await this.resolveTranscript(this.sessionId);
        if (transcript !== undefined && (transcript.length > 0 || history.length === 0)) return transcript;
      } catch (error) {
        log.warn('acp: could not read session transcript for replay', {
          sessionId: this.sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (compacted) {
      this.emitWarning('Some earlier messages not shown', 'Some earlier messages of this session could not be shown here. You can still continue the session.');
    }
    return history;
  }

  async replayPlan(todos: readonly TodoItem[]): Promise<void> {
    if (todos.length === 0) return;
    await this.conn.sessionUpdate(todoListToSessionUpdate(this.sessionId, todos)).catch((error: unknown) => {
      log.warn('acp: failed to push the plan of a loaded session', {
        sessionId: this.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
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

  async announced(policyWarnings: readonly string[] = []): Promise<void> {
    if (this.disposed) return;
    this.knownToClient = true;
    await this.emitAvailableCommandsUpdate();
    for (const warning of policyWarnings) this.emitWarning('Managed policy', warning);
    await this.readConfigWarnings();
    await this.readMcpFailures();
    if (this.modelCatalogStale) await this.modelCatalogChanged();
    this.reportWarnings();
  }

  private async modelCatalogChanged(): Promise<void> {
    this.modelCatalogStale = !this.knownToClient;
    if (this.modelCatalogStale) return;
    await this.readModelSelection();
    await this.emitConfigOptionUpdate();
    this.reportWarnings();
  }

  private async modelsConfigured(): Promise<void> {
    if (!this.knownToClient) {
      this.modelCatalogStale = true;
      return;
    }
    const wasAvailable = this.unavailableModel === undefined;
    await this.readModelSelection();
    if (wasAvailable && this.unavailableModel === undefined) return;
    await this.emitConfigOptionUpdate();
    this.reportWarnings();
  }

  private reportWarnings(): void {
    if (this.disposed || !this.knownToClient) return;
    if (!this.notices && (this.hasRunningTurn() || this.compacting || this.compactionPrompts.size > 0)) return;
    this.reportReplacedModel();
    this.reportUnavailableModel();
    this.reportConfigWarnings();
    this.reportMcpFailures();
  }

  private async readConfigWarnings(): Promise<void> {
    try {
      this.configWarnings = (await this.klient.global.config.diagnostics()).map(({ message }) => message);
    } catch (error) {
      log.warn('acp: could not read the configuration warnings', {
        sessionId: this.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async readMcpFailures(): Promise<void> {
    if (!this.knownToClient) return;
    try {
      for (const server of await this.agent.getMcpServers()) this.noteMcpServer(server);
    } catch (error) {
      if (!this.knownToClient) return;
      log.warn('acp: could not read the MCP server status', {
        sessionId: this.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private noteMcpServer({ name, status }: Pick<McpServerEntry, 'name' | 'status'>): void {
    if (this.disposed) return;
    if (status === 'pending') {
      if (!this.shownMcpFailures.has(name)) this.pollPendingMcpServers();
      return;
    }
    if (status === 'connected') this.connectedMcpServers.add(name);
    if (status !== 'failed') {
      clearTimeout(this.mcpFailures.get(name));
      this.mcpFailures.delete(name);
      return;
    }
    if (this.mcpFailures.has(name)) return;
    const wait = this.connectedMcpServers.has(name) ? MCP_RECONNECT_WAIT_MS : MCP_START_WAIT_MS;
    this.mcpFailures.set(name, setTimeout(() => {
      this.mcpFailures.set(name, undefined);
      this.reportWarnings();
    }, wait));
  }

  private pollPendingMcpServers(): void {
    this.pendingMcpPoll ??= setTimeout(() => {
      this.pendingMcpPoll = undefined;
      void this.readMcpFailures();
    }, MCP_PENDING_POLL_MS);
  }

  private reportMcpFailures(): void {
    if (this.mcpWarningsHeld) return;
    const unseen = [...this.mcpFailures].filter(([name]) => !this.shownMcpFailures.has(name));
    if (unseen.every(([, wait]) => wait !== undefined)) return;
    const names = unseen.filter(([name, wait]) => wait === undefined || !this.connectedMcpServers.has(name)).map(([name]) => name);
    for (const name of names) this.shownMcpFailures.add(name);
    this.emitWarning('MCP server not connected', mcpFailureMessage(names));
  }

  private reportConfigWarnings(): void {
    const shown = this.shownConfigWarnings;
    this.shownConfigWarnings = new Set(this.configWarnings);
    for (const warning of this.shownConfigWarnings) {
      if (!shown.has(warning)) this.emitWarning('Configuration', warning);
    }
  }

  private reportReplacedModel(): void {
    const model = this.replacedModel;
    if (model === undefined || model.to !== this.currentModelId) return;
    this.replacedModel = undefined;
    this.chosenModelId = model.to;
    this.emitWarning('Model replaced', replacedModelMessage({ ...model, to: this.currentModelName }));
  }

  private reportUnavailableModel(): void {
    const model = this.unavailableModel;
    if (model?.id === this.reportedUnavailableModelId) return;
    if (model?.id === '' && !model.alternatives) return;
    this.reportedUnavailableModelId = model?.id;
    if (model !== undefined) this.emitWarning('Model unavailable', unavailableModelMessage(model));
  }

  private explainFailure(message: string): string {
    const model = this.unavailableModel;
    return model !== undefined && MISSING_MODEL_FAILURE.test(message) ? unavailableModelMessage(model) : message;
  }

  private emitWarning(title: string, description: string, text = `Warning: ${description}`): void {
    if (this.notices) {
      this.emit({
        sessionId: this.sessionId,
        update: { sessionUpdate: 'notice', severity: 'warning', title, description },
      });
      return;
    }
    this.emitLocalChunk(`\n\n${text}\n\n`);
  }

  async emitAvailableCommandsUpdate({ onlyIfChanged = false } = {}): Promise<void> {
    try {
      const { commands } = this.resolveCommands();
      const serialized = JSON.stringify(commands);
      if (onlyIfChanged && serialized === this.sentCommands) return;
      this.sentCommands = serialized;
      await this.conn.sessionUpdate(availableCommandsUpdateNotification(this.sessionId, commands));
    } catch (error) {
      log.warn('acp: failed to push available_commands_update', {
        sessionId: this.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async prompt(blocks: readonly ContentBlock[]): Promise<PromptResponse> {
    const text = leadingText(blocks);
    if (text !== undefined) {
      const commands = this.resolveCommands();
      const intent = detectSlashIntent(text, commands.skillCommandMap);
      if (intent.kind === 'builtin') {
        return intent.name === 'compact'
          ? this.driveCompaction([intent.args, attachedText(blocks.slice(1))].filter((part) => part !== '').join(' '))
          : this.driveBuiltinCommand(intent.name, commands.commands, intent.args);
      }
      if (intent.kind === 'skill') {
        const attached = await this.preparePromptContent(blocks.slice(1).filter((block) => !isBlankText(block)));
        if (attached === undefined || !(await this.compactionBetweenTurnsEnded())) {
          return { stopReason: 'cancelled' };
        }
        return this.driveSkillActivation(intent.skillName, intent.args, attached);
      }
      if (intent.kind === 'unknown') {
        return this.driveUnknownCommand(intent.name);
      }
    }

    const content = await this.preparePromptContent(blocks);
    if (content === undefined || !(await this.compactionBetweenTurnsEnded())) {
      return { stopReason: 'cancelled' };
    }
    return this.driveTurn(content);
  }

  private isSteerableDriver(driver: TurnDriver): boolean {
    return this.driver === driver && !driver.settled && driver.cancelRequested !== true;
  }

  private waitsBehindAgent(driver: TurnDriver): boolean {
    return driver.turnId === undefined && driver.awaitingSteer !== true && driver.awaitingHandoff !== true && this.agentStartedTurnIds.size > 0;
  }

  private steerableDriver(): TurnDriver | undefined {
    const driver = this.driver;
    if (driver === undefined || this.waitsBehindAgent(driver)) return undefined;
    return this.isSteerableDriver(driver) ? driver : undefined;
  }

  async steer(blocks: readonly ContentBlock[]): Promise<SteeringResponse> {
    const promptRequired: SteeringResponse = { outcome: 'promptRequired', reason: 'noRunningTurn' };
    const targetDriver = this.steerableDriver();
    if (targetDriver === undefined) {
      return promptRequired;
    }
    const content = await this.preparePromptContent(blocks);
    if (content === undefined || this.steerableDriver() !== targetDriver) {
      return promptRequired;
    }
    const promptId = `acp-steer-${randomUUID()}`;
    targetDriver.steeredPromptIds.add(promptId);
    try {
      const result = await this.agent.steer({ input: content, promptId });
      if (result.steered || (result.state === 'running' && this.isSteerableDriver(targetDriver))) {
        return { outcome: 'injected' };
      }
      targetDriver.steeredPromptIds.delete(promptId);
      void this.agent.cancel({ promptId }).catch(() => {});
      this.settleAbandonedSteerDriver(targetDriver);
      return promptRequired;
    } catch (error) {
      targetDriver.steeredPromptIds.delete(promptId);
      this.settleAbandonedSteerDriver(targetDriver);
      throw mapPromptLaunchError(error, this.sessionId);
    }
  }

  private async preparePromptContent(
    blocks: readonly ContentBlock[],
  ): Promise<readonly ContentPart[] | undefined> {
    const preparing = materializePromptImageParts(
      acpBlocksToContentParts(blocks),
      this.resolveMediaStore?.(this.sessionId),
    );
    const pending = { aborted: false, preparing };
    this.pendingPromptAborts.add(pending);
    let content: readonly ContentPart[];
    try {
      content = await preparing;
    } finally {
      this.pendingPromptAborts.delete(pending);
    }
    if (pending.aborted) return undefined;
    const unreadable = unreadableAttachments(blocks);
    if (unreadable.length > 0) {
      this.emitWarning('Attachment left out', `Kimi cannot read this kind of attachment, so it was left out of the message: ${unreadable.join(', ')}`);
    }
    return content;
  }

  private async compactionBetweenTurnsEnded(): Promise<boolean> {
    if (!this.compacting || this.compactionPrompts.size > 0) return true;
    this.assertNoUnansweredPrompt();
    const pending = { aborted: false };
    this.pendingPromptAborts.add(pending);
    try {
      await this.agent.compactionSettled();
    } finally {
      this.pendingPromptAborts.delete(pending);
    }
    return !pending.aborted;
  }

  private async driveUnknownCommand(name: string): Promise<PromptResponse> {
    await this.conn.sessionUpdate(this.localMessage(`Unknown ACP command: /${name}. Use /help to see available commands.`));
    return { stopReason: 'end_turn' };
  }

  private driveSkillActivation(
    skillName: string,
    args: string,
    content: readonly ContentPart[],
  ): Promise<PromptResponse> {
    if (this.hasRunningTurn()) throw busy();
    const promptId = randomUUID();
    return this.driveLaunch(promptId, () =>
      this.agent.activateSkill({
        name: skillName,
        ...(args.length > 0 ? { args } : {}),
        ...(content.length > 0 ? { content } : {}),
        promptId,
      }),
    );
  }

  private async driveBuiltinCommand(
    name: Exclude<AcpBuiltinSlashCommandName, 'compact'>,
    availableCommands: readonly AvailableCommand[],
    args: string,
  ): Promise<PromptResponse> {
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
          args,
          takeBack: (count) => this.takeBack(count),
        },
      );
    } catch (error) {
      log.warn('acp: builtin slash command failed', {
        sessionId: this.sessionId,
        command: name,
        error: error instanceof Error ? error.message : String(error),
      });
      text = builtinCommandFailure(name, error);
    }
    await this.conn.sessionUpdate(this.localMessage(text));
    return { stopReason: 'end_turn' };
  }

  private async takeBack(count: number): Promise<TakenBack> {
    if (this.undoTurns === undefined) throw new Error('This host cannot take back messages.');
    const messages = this.sentPrompts(this.sessionId);
    const turns = count - messages.slice(-count).filter(({ outcome }) => outcome === 'blocked').length;
    if (turns === 0) {
      const reached = messages.findLastIndex(({ outcome }) => outcome !== 'blocked');
      return { enough: reached < 0 ? undefined : messages.length - reached };
    }
    const { skillCommandMap } = this.resolveCommands();
    const sent = async (): Promise<string[]> => {
      const { history } = await this.agent.getContext();
      return sentTexts(history, skillCommandMap);
    };
    const before = await sent();
    const modeBefore = this.currentModeId;
    const todos = await this.undoTurns(this.sessionId, turns);
    if (todos !== undefined) this.emit(todoListToSessionUpdate(this.sessionId, todos));
    const mode = this.readMode?.();
    if (mode === 'plan' && modeBefore !== 'plan') await this.setMode('plan');
    else if (mode !== undefined && mode !== this.currentModeId) await this.publishMode(mode);
    void this.emitUsageUpdate();
    return { first: before[(await sent()).length] ?? '' };
  }

  private adviceOnRejection(message: string): string {
    if (!CONTENT_REJECTION.test(message)) return message;
    const sent = this.sentPrompts(this.sessionId);
    const accepted = sent.findLastIndex(({ outcome, error }) => outcome === 'ended' || (outcome === 'failed' && !CONTENT_REJECTION.test(error ?? '')));
    const count = sent.length - 1 - accepted;
    const kept = `${message.replace(/\.?\s*$/, '')}. The rejected content stays in this session, so later messages can be rejected too.`;
    if (count === 0) return `${kept} Start a new session to go on.`;
    return `${kept} Send ${count > 1 ? `/undo ${count}` : '/undo'} to go back to before it. If messages are still rejected after that, ${accepted < 0 ? '' : `take back more with /undo ${count + 1}, or `}start a new session.`;
  }

  private async driveCompaction(instruction: string): Promise<PromptResponse> {
    const compaction: CompactionPrompt = { promptId: randomUUID(), cancelRequested: false };
    this.compactionPrompts.add(compaction);
    try {
      const accepted = await this.agent.compact({
        promptId: compaction.promptId,
        ...(instruction === '' ? {} : { instruction }),
      });
      compaction.promptId = accepted.promptId;
      if (accepted.acceptedAs === 'queue') {
        this.emitLocalChunk('Context compaction scheduled — it will run right after the current turn finishes.');
      }
      await this.agent.compactionSettled();
    } catch (error) {
      log.warn('acp: builtin slash command failed', {
        sessionId: this.sessionId,
        command: 'compact',
        error: error instanceof Error ? error.message : String(error),
      });
      if (!compaction.cancelRequested) this.emitLocalChunk(builtinCommandFailure('compact', error));
    } finally {
      this.compactionPrompts.delete(compaction);
      this.reportWarnings();
    }
    return { stopReason: compaction.cancelRequested ? 'cancelled' : 'end_turn' };
  }

  private cancelCompaction(compaction: CompactionPrompt): void {
    void this.agent.cancel({ promptId: compaction.promptId }).catch((error: unknown) => {
      log.info('acp: compaction to cancel is not running', {
        sessionId: this.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }

  private skillCommandMap(): ReadonlyMap<string, string> {
    return buildAcpSkillSlashCommands(this.skills).commandMap;
  }

  private assertNoUnansweredPrompt(): void {
    if (this.driver !== undefined && !this.driver.settled) throw busy();
  }

  private driveTurn(input: readonly ContentPart[]): Promise<PromptResponse> {
    this.assertNoUnansweredPrompt();
    const promptId = randomUUID();
    return this.driveLaunch(promptId, () =>
      this.agent.prompt({ input, promptId }),
    );
  }

  private driveLaunch(promptId: string, launch: () => Promise<unknown>): Promise<PromptResponse> {
    const answer = new Promise<PromptResponse>((resolve, reject) => {
      const driver: TurnDriver = {
        promptId,
        resolve,
        reject,
        settled: false,
        steeredPromptIds: new Set(),
        pendingSteeredTurnIds: new Set(),
        early: [],
      };
      this.driver = driver;
      let launchPromise: Promise<unknown>;
      try {
        launchPromise = launch();
      } catch (error) {
        this.settleDriver(driver, () => { reject(mapPromptLaunchError(error, this.sessionId)); });
        return;
      }
      launchPromise.then(
        () => {
          if (driver.cancelRequested === true && !driver.settled && driver.turnId === undefined) {
            void this.agent.cancel({ promptId }).catch(() => {});
          }
        },
        (error: unknown) => {
          if (this.ending || (driver.cancelRequested === true && error instanceof Error && error.name === 'AbortError')) {
            this.finishDriverTurn(driver, { stopReason: 'cancelled' }, undefined);
            return;
          }
          if (promptBlockedErrorCode(error) === PROMPT_BLOCKED_CODE) {
            this.finishDriverTurn(driver, { stopReason: 'refusal' }, toKimiErrorPayload(error));
            return;
          }
          this.settleDriver(driver, () => { reject(mapPromptLaunchError(error, this.sessionId)); });
        },
      );
    });
    this.promptAnswered = answer.then(() => {}, () => {});
    return answer;
  }

  private bindCoreTurnPromptIds(turnId: number, promptIds: readonly string[]): void {
    const driver = this.driver;
    if (driver === undefined || driver.settled) return;
    for (const promptId of promptIds) {
      if (!driver.steeredPromptIds.has(promptId)) continue;
      this.attachSteeredTurn(driver, turnId, promptId);
      return;
    }
    if (driver.turnId !== undefined || driver.awaitingSteer === true || !promptIds.includes(driver.promptId)) return;
    const nextSteered = driver.pendingSteeredTurnIds.values().next().value;
    this.assignDriverTurn(driver, nextSteered ?? turnId);
  }

  private attachSteeredTurn(driver: TurnDriver, turnId: number, promptId: string): void {
    if (!driver.steeredPromptIds.delete(promptId)) return;
    if (driver.settled || this.driver !== driver || driver.cancelRequested === true) {
      void this.agent.cancel({ turnId }).catch(() => {});
      this.settleAbandonedSteerDriver(driver);
      return;
    }
    if (driver.turnId === turnId) return;
    if (driver.turnId === undefined || driver.awaitingSteer) {
      this.assignDriverTurn(driver, turnId);
      return;
    }
    driver.pendingSteeredTurnIds.add(turnId);
  }

  private continueHandedOffTurn(turnId: number): boolean {
    const driver = this.driver;
    if (driver === undefined || driver.settled) return false;
    if (driver.awaitingHandoff === true) this.assignDriverTurn(driver, turnId);
    return driver.turnId === turnId;
  }

  private assignDriverTurn(driver: TurnDriver, turnId: number): void {
    driver.awaitingHandoff = false;
    driver.pendingSteeredTurnIds.delete(turnId);
    this.agentStartedTurnIds.delete(turnId);
    driver.awaitingSteer = false;
    driver.deferredEnd = undefined;
    driver.turnId = turnId;
    if (driver.cancelRequested === true) {
      void this.agent.cancel({ turnId }).catch((error) => {
        log.warn('acp: deferred cancel failed', {
          sessionId: this.sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }
    const remaining: EarlyDispatch[] = [];
    for (const early of driver.early.splice(0)) {
      if (early.kind !== 'turnEvent' || early.turnId === turnId) {
        early.dispatch();
      } else if (driver.pendingSteeredTurnIds.has(early.turnId)) {
        remaining.push(early);
      }
    }
    if (remaining.length > 0) driver.early.unshift(...remaining);
  }

  private settleAbandonedSteerDriver(driver: TurnDriver): void {
    if (
      this.driver !== driver ||
      driver.settled ||
      !driver.awaitingSteer ||
      driver.steeredPromptIds.size > 0 ||
      driver.pendingSteeredTurnIds.size > 0
    ) {
      return;
    }
    const answer = driver.cancelRequested === true
      ? { stopReason: 'cancelled' as const }
      : (driver.deferredEnd ?? { stopReason: 'end_turn' as const });
    this.finishDriverTurn(driver, answer, undefined);
  }

  private dispatchTurnEvent(turnId: number, dispatch: () => void): void {
    const driver = this.driver;
    if (this.agentStartedTurnIds.has(turnId)) {
      if (driver !== undefined && !driver.settled && driver.turnId === undefined) {
        if (driver.early.some((early) => early.kind === 'turnEvent')) {
          driver.early.push({ kind: 'agentStartedTurnEvent', dispatch });
          return;
        }
        for (const early of driver.early.splice(0)) early.dispatch();
      }
      dispatch();
      return;
    }
    if (driver === undefined || driver.settled) return;
    if (driver.turnId === undefined) {
      driver.early.push({ kind: 'turnEvent', turnId, dispatch });
      return;
    }
    if (driver.turnId === turnId) {
      dispatch();
      return;
    }
    if (driver.pendingSteeredTurnIds.has(turnId)) {
      driver.early.push({ kind: 'turnEvent', turnId, dispatch });
    }
  }

  private dispatchUnscoped(dispatch: () => void): void {
    const driver = this.driver;
    const heldBack = driver?.early.length !== 0 || this.agentStartedTurnIds.size === 0;
    if (driver === undefined || driver.settled || driver.turnId !== undefined || !heldBack) {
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
    this.reportWarnings();
    action();
  }

  private driverFor(turnId: number): TurnDriver | undefined {
    const driver = this.driver;
    if (driver === undefined || driver.turnId === undefined || driver.turnId !== turnId) {
      return undefined;
    }
    return driver;
  }

  private onCanonicalLoopEvent(event: LoopEmitted, turn?: LoopTurn): void {
    const ownedByDriver = (turnId: number): boolean =>
      this.driverFor(turnId) !== undefined || this.driver?.pendingSteeredTurnIds.has(turnId) === true;
    switch (event.type) {
      case 'llm.delta.part':
        this.dispatchTurnEvent(event.turnId, () => {
          this.onStreamPart(event);
        });
        return;
      case 'llm.retry':
        this.dispatchTurnEvent(event.turnId, () => {
          this.dropUnfinishedCalls(event.turnId);
          const key = `${event.turnId}:${event.step}`;
          this.streamAttempts.set(key, (this.streamAttempts.get(key) ?? 0) + 1);
          if (event.reason !== 'recovery') {
            this.onTurnStepRetrying({ ...event, ...retryErrorFields(event.error) });
          }
        });
        return;
      case 'llm.ended': {
        const { turnId, outcome } = event;
        const truncated = outcome.type === 'done' && outcome.finish?.finishReason === 'truncated';
        if (truncated) this.truncatedTurnId = turnId;
        else if (this.truncatedTurnId === turnId) this.truncatedTurnId = undefined;
        this.dispatchTurnEvent(turnId, () => {
          if (outcome.type !== 'done') this.dropUnfinishedCalls(turnId);
          this.closeDroppedCalls(turnId);
        });
        return;
      }
      case 'step.started':
        this.finishedCalls.clear();
        return;
      case 'step.ended':
        this.dispatchTurnEvent(event.turnId, () => {
          this.streamAttempts.delete(`${event.turnId}:${event.step}`);
        });
        return;
      case 'turn.started': {
        if (this.continueHandedOffTurn(event.turnId)) return;
        const promptIds = coreEventPromptIds(event);
        const driver = this.driver;
        if (driver !== undefined && !driver.settled) {
          const steered = promptIds.find((id) => driver.steeredPromptIds.has(id));
          if (steered !== undefined) this.attachSteeredTurn(driver, event.turnId, steered);
        }
        if (event.trigger === 'notify') {
          this.notifyTurnCandidates.add(event.turnId);
        }
        if (!ownedByDriver(event.turnId) && isAgentStartedOrigin(turn?.origin)) {
          this.agentStartedTurnIds.add(event.turnId);
        }
        this.bindCoreTurnPromptIds(event.turnId, promptIds);
        return;
      }
      case 'turn.resumed':
        if (this.continueHandedOffTurn(event.turnId)) return;
        this.bindCoreTurnPromptIds(event.turnId, turn?.promptIds ?? coreEventPromptIds(event));
        if (!ownedByDriver(event.turnId) && isAgentStartedOrigin(turn?.origin)) {
          this.agentStartedTurnIds.add(event.turnId);
        }
        return;
      case 'message.appended': {
        if (
          (event.source === 'normal' || event.source === 'notify') &&
          event.message.role === 'user' &&
          !ownedByDriver(event.turnId) &&
          (isAgentStartedOrigin(event.message.attributes?.origin) ||
            (event.source === 'notify' && event.message.content.length === 0 && this.notifyTurnCandidates.has(event.turnId)))
        ) {
          this.agentStartedTurnIds.add(event.turnId);
        }
        if (event.source !== 'notify') return;
        const { promptId } = event;
        if (promptId === undefined) return;
        const driver = this.driver;
        if (driver === undefined || driver.settled || !driver.steeredPromptIds.has(promptId)) return;
        this.attachSteeredTurn(driver, event.turnId, promptId);
        return;
      }
      case 'turn.ended': {
        this.notifyTurnCandidates.delete(event.turnId);
        const driver = this.driver;
        if (
          driver !== undefined &&
          !driver.settled &&
          driver.turnId === event.turnId &&
          turn !== undefined &&
          !turn.gatePassed
        ) {
          if (turn.promptIds.includes(driver.promptId)) {
            this.finishDriverTurn(driver, { stopReason: 'cancelled' }, undefined);
          } else {
            driver.turnId = undefined;
          }
          return;
        }
        if (continuesInNextTurn(event) && this.driver !== undefined) this.driver.handedOffTurnId = event.turnId;
        const reason = turnOutcomeReason(event.outcome);
        if (reason === 'failed') this.stoppedCompaction = undefined;
        this.reportCancelledCompaction();
        const error = turnEndErrorOf(event.outcome);
        this.dispatchTurnEvent(event.turnId, () => {
          for (const key of this.streamAttempts.keys()) {
            if (key.startsWith(`${event.turnId}:`)) this.streamAttempts.delete(key);
          }
          if (reason !== 'completed') this.closeUnfinishedCalls(event.turnId);
          this.onTurnEnded({ turnId: event.turnId, reason, ...(error === undefined ? {} : { error }) });
        });
        return;
      }
      case 'prompt.canceled': {
        if (!event.canceled) return;
        const driver = this.driver;
        if (driver === undefined || driver.settled) return;
        if (driver.steeredPromptIds.delete(event.promptId)) {
          this.settleAbandonedSteerDriver(driver);
          return;
        }
        if (event.promptId !== driver.promptId) return;
        this.finishDriverTurn(driver, { stopReason: 'cancelled' }, undefined);
        return;
      }
      case 'context.rejected':
      case 'context.settled':
      case 'hook.failed':
      case 'llm.delta.finish':
      case 'llm.delta.message_id':
      case 'llm.delta.request_id':
      case 'llm.delta.response_header':
      case 'llm.delta.timing':
      case 'llm.delta.tool_call_end':
      case 'llm.delta.usage':
      case 'llm.notice':
      case 'llm.requested':
      case 'llm.started':
      case 'prompt.notified':
      case 'prompt.reminded':
      case 'prompt.steered':
      case 'prompt.submitted':
      case 'system_prompt.settled':
      case 'tool.async_ended':
      case 'tool.delta':
      case 'tool.ended':
      case 'tool.started':
      case 'tools.settled':
        return;
    }
  }

  private onStreamPart(event: Extract<LoopEmitted, { type: 'llm.delta.part' }>): void {
    const { turnId, step, block, part } = event;
    if ((part.type === 'text' && part.text === '') || (part.type === 'think' && part.think === '')) return;
    const attempt = this.streamAttempts.get(`${turnId}:${step}`) ?? 0;
    const suffix = attempt === 0 ? '' : `_${attempt}`;
    if (part.type === 'text') {
      this.emit(assistantDeltaToSessionUpdate(this.sessionId, {
        type: 'assistant.delta',
        turnId,
        delta: part.text,
        block,
      }, `msg_${turnId}_${step}${suffix}`));
      return;
    }
    if (part.type === 'think') {
      if (part.hidden === true) return;
      this.emit(thinkingDeltaToSessionUpdate(this.sessionId, {
        type: 'thinking.delta',
        turnId,
        delta: part.think,
        block,
      }, `thought_${turnId}_${step}${suffix}_${block ?? 0}`));
      return;
    }
    const toolCall = this.streamToolCallDelta(event);
    if (toolCall !== undefined) this.onToolCallDelta(toolCall);
  }

  private streamToolCallDelta(
    event: Extract<LoopEmitted, { type: 'llm.delta.part' }>,
  ): AcpToolCallDeltaInput | undefined {
    const { turnId, part } = event;
    if (part.type === 'function') {
      return {
        type: 'tool.call.delta',
        turnId,
        toolCallId: part.id,
        name: part.name,
        argumentsPart: part.arguments ?? undefined,
      };
    }
    if (part.type !== 'tool_call_part' || part.toolCallId === undefined) return undefined;
    return {
      type: 'tool.call.delta',
      turnId,
      toolCallId: part.toolCallId,
      argumentsPart: part.argumentsPart ?? undefined,
    };
  }

  private onTurnStepRetrying(event: RetryProgress & { readonly turnId: number }): void {
    if (this.driverFor(event.turnId) === undefined) return;
    this.emit(retryingToSessionUpdate(this.sessionId, event, this.notices));
  }

  private cardCallId(turnId: number, toolCallId: string): string {
    const announced = this.announcedCalls.get(acpToolCallId(turnId, toolCallId)) ?? 1;
    return announced === 1 ? toolCallId : `${toolCallId}:${announced}`;
  }

  private announceCall(turnId: number, toolCallId: string): string {
    const card = acpToolCallId(turnId, this.cardCallId(turnId, toolCallId));
    const dropped = this.droppedCalls.delete(card);
    if (this.inheritedCalls.delete(card)) return this.cardCallId(turnId, toolCallId);
    if (dropped) {
      this.toolCallStreamArgs.set(card, { args: '' });
    } else if (!this.toolCallStreamArgs.has(card)) {
      const key = acpToolCallId(turnId, toolCallId);
      this.announcedCalls.set(key, (this.announcedCalls.get(key) ?? 0) + 1);
    }
    return this.cardCallId(turnId, toolCallId);
  }

  private onToolCallStarted(event: AgentEventPayloads['tool.call.started']): void {
    const mapped = { ...(event as unknown as ToolCallStartedEvent), toolCallId: this.announceCall(event.turnId, event.toolCallId) };
    const key = acpToolCallId(mapped.turnId, mapped.toolCallId);
    const locations = toolCallLocations(mapped.name, mapped.args, mapped.display);
    if (locations !== undefined) {
      this.toolLocations.set(key, locations);
    }
    const diff = displayBlockToDiff(mapped.display);
    if (diff !== undefined) this.toolDiffs.set(key, diff);
    this.liveArgs.end(key);
    const command = mapped.name === 'Bash' ? (mapped.args as { command?: unknown } | undefined)?.command : undefined;
    if (typeof command === 'string') {
      this.bashCallsAwaitingTerminal.set(key, command);
    }
    const streamArgs = { args: stringifyArgs(mapped.args) };
    const lazyCreated = this.toolCallStreamArgs.has(key);
    this.toolCallStreamArgs.set(key, streamArgs);
    this.emit(
      lazyCreated
        ? toolCallStartedUpgradeToSessionUpdate(this.sessionId, mapped)
        : toolCallStartToSessionUpdate(this.sessionId, mapped),
    );
    if (event.display !== undefined) {
      this.emit(
        planFromDisplayBlock(this.sessionId, event.display as ToolInputDisplay),
      );
    }
    if (typeof command === 'string' && command.length > 0) {
      const index = this.terminalsAwaitingCall.findIndex((terminal) => terminal.shellCommand.endsWith(command));
      const [terminal] = index < 0 ? [] : this.terminalsAwaitingCall.splice(index, 1);
      if (terminal !== undefined) this.attachTerminal(key, terminal.terminalId);
    }
  }

  private onToolCallDelta(event: AcpToolCallDeltaInput): void {
    const mapped = { ...(event as unknown as ToolCallDeltaEvent), toolCallId: this.announceCall(event.turnId, event.toolCallId) };
    const key = acpToolCallId(mapped.turnId, mapped.toolCallId);
    const acc = this.toolCallStreamArgs.get(key);
    if (acc === undefined) {
      const started = { args: '' };
      this.toolCallStreamArgs.set(key, started);
      const update = toolCallDeltaToSessionUpdate(this.sessionId, mapped, started);
      this.emit(mapped.name === undefined && this.openCards.has(key) ? update : toolCallLazyCreateToSessionUpdate(this.sessionId, mapped));
      return;
    }
    const update = toolCallDeltaToSessionUpdate(this.sessionId, mapped, acc);
    this.liveArgs.showArgs(key, acc.args.length, () => { this.emit(update); });
  }

  private onToolUpdated(event: AgentEventPayloads['tool.updated']): void {
    const toolCallId = this.cardCallId(event.turnId, event.toolCallId);
    const key = acpToolCallId(event.turnId, toolCallId);
    if (event.detached && (this.toolCallStreamArgs.has(key) || this.inheritedCalls.has(key))) this.detachedCalls.add(key);
    if (event.output !== undefined && this.toolCallStreamArgs.has(key) && !this.terminalBackedCalls.has(key)) {
      this.liveOutput.append(key, event.output.offset, event.output.text);
    }
    const status = event.fields['status'];
    if (typeof status !== 'string' || status.length === 0 || this.toolStatuses.get(key) === status) return;
    this.toolStatuses.set(key, status);
    // The klient payload mirrors `ToolUpdatedEvent` field-for-field; the
    this.emit(toolUpdatedToSessionUpdate(this.sessionId, { ...(event as unknown as ToolUpdatedEvent), toolCallId }));
  }

  private onToolResult(event: AgentEventPayloads['tool.result']): void {
    const toolCallId = this.cardCallId(event.turnId, event.toolCallId);
    const key = acpToolCallId(event.turnId, toolCallId);
    const locations = this.toolLocations.get(key);
    const diff = this.toolDiffs.get(key);
    this.forgetCall(key);
    const terminalId = this.terminalBackedCalls.get(key);
    this.terminalBackedCalls.delete(key);
    if (terminalId !== undefined) {
      this.emitToolResult(event.turnId, key, {
        sessionId: this.sessionId,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: key,
          status: event.isError === true ? 'failed' : 'completed',
          content: [{ type: 'terminal', terminalId }],
          locations,
        },
      });
      this.letGoOfTerminal(terminalId);
      return;
    }
    const result = { ...(event as unknown as ToolResultEvent), toolCallId };
    this.emitToolResult(event.turnId, key, toolResultToSessionUpdate(this.sessionId, result, locations, diff));
    void this.showResultImages(event.turnId, key, result, locations, diff);
  }

  private async showResultImages(
    turnId: number,
    key: string,
    result: ToolResultEvent,
    locations: ToolCallLocation[] | undefined,
    diff: ToolCallContent | undefined,
  ): Promise<void> {
    const urls = imageUrls(result.output);
    if (urls.length === 0) return;
    const images = await readImages(urls, this.resolveMediaStore?.(this.sessionId));
    if (this.disposed || images.size === 0) return;
    this.emitToolResult(turnId, key, toolResultToSessionUpdate(this.sessionId, result, locations, diff, images));
  }

  private emitToolResult(turnId: number, key: string, result: SessionNotification): void {
    if (this.agentStartedTurnIds.has(turnId)) this.finishedCalls.set(key, result);
    this.emit(result);
  }

  private forgetCall(key: string): void {
    this.liveArgs.drop(key);
    this.liveOutput.end(key);
    this.toolStatuses.delete(key);
    this.toolLocations.delete(key);
    this.toolDiffs.delete(key);
    this.detachedCalls.delete(key);
    this.droppedCalls.delete(key);
    this.inheritedCalls.delete(key);
    this.bashCallsAwaitingTerminal.delete(key);
    this.toolCallStreamArgs.delete(key);
  }

  private followSubagentCall(agentId: string, turnId: number, toolCallId: string, cardId: string): void {
    const { events } = this.session.agent(agentId);
    const finish = (status: 'completed' | 'failed'): void => {
      for (const subscription of following) subscription.dispose();
      this.dispatchUnscoped(() => {
        this.emit({ sessionId: this.sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: cardId, status } });
      });
    };
    const following = [
      events.on('tool.result', (event) => {
        if (event.turnId === turnId && event.toolCallId === toolCallId) finish(event.isError === true ? 'failed' : 'completed');
      }),
      events.on('agent.loop.event', ({ event }) => {
        if (event.type === 'turn.ended' && event.turnId === turnId) finish('failed');
      }),
    ];
    this.subscriptions.push(...following);
  }

  private dropUnfinishedCalls(turnId: number): void {
    for (const key of this.unfinishedCalls(turnId)) {
      this.liveArgs.drop(key);
      this.droppedCalls.add(key);
    }
  }

  private closeDroppedCalls(turnId: number): void {
    this.closeCalls([...this.droppedCalls].filter((key) => key.startsWith(`${turnId}:`)));
  }

  private closeUnfinishedCalls(turnId: number): void {
    this.closeCalls(this.unfinishedCalls(turnId));
  }

  private unfinishedCalls(turnId: number): string[] {
    return [...this.toolCallStreamArgs.keys(), ...this.inheritedCalls].filter((key) => key.startsWith(`${turnId}:`) && !this.detachedCalls.has(key));
  }

  private closeCalls(keys: readonly string[]): void {
    for (const key of keys) {
      this.forgetCall(key);
      const terminalId = this.terminalBackedCalls.get(key);
      this.terminalBackedCalls.delete(key);
      this.emit(toolCallAbandonedToSessionUpdate(this.sessionId, key));
      if (terminalId !== undefined) this.letGoOfTerminal(terminalId);
    }
  }

  private onTerminalCreated(event: AcpTerminalCreatedEvent): void {
    if (event.sessionId !== this.sessionId) return;
    for (const [key, command] of this.bashCallsAwaitingTerminal) {
      if (command.length === 0 || !event.shellCommand.endsWith(command)) continue;
      this.attachTerminal(key, event.terminalId);
      return;
    }
    this.terminalsAwaitingCall.push(event);
  }

  private holdTerminal(terminalId: string): Promise<void> | undefined {
    const held = new Promise<void>((resolve) => {
      this.heldTerminals.set(terminalId, resolve);
    });
    this.dispatchUnscoped(() => {
      if ([...this.terminalBackedCalls.values()].includes(terminalId)) return;
      const awaiting = this.terminalsAwaitingCall.findIndex((terminal) => terminal.terminalId === terminalId);
      if (awaiting >= 0) this.terminalsAwaitingCall.splice(awaiting, 1);
      this.letGoOfTerminal(terminalId);
    });
    return this.heldTerminals.has(terminalId) ? held : undefined;
  }

  private letGoOfTerminal(terminalId: string): void {
    this.heldTerminals.get(terminalId)?.();
    this.heldTerminals.delete(terminalId);
  }

  private attachTerminal(key: string, terminalId: string): void {
    this.liveOutput.end(key);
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
    this.reportCancelledCompaction();
    this.compacting = true;
    this.emitLocalChunk(
      event.instruction === undefined
        ? 'Compacting conversation context…'
        : `Compacting conversation context with instruction: ${event.instruction}`,
    );
  }

  private onCompactionCompleted(event: AgentEventPayloads['compaction.completed']): void {
    this.compacting = false;
    this.emitLocalChunk(formatCompactionCompleted(event.result));
    void this.emitUsageUpdate();
    this.reportWarnings();
  }

  private onCompactionStopped(): void {
    this.compacting = false;
    this.stoppedCompaction = 'just stopped';
    if (this.driver?.cancelRequested === true) {
      this.reportCancelledCompaction();
      return;
    }
    queueMicrotask(() => {
      if (this.stoppedCompaction !== 'just stopped') return;
      if (this.hasRunningTurn()) this.stoppedCompaction = 'during a turn';
      else this.reportCancelledCompaction();
    });
  }

  private reportCancelledCompaction(): void {
    if (this.stoppedCompaction === undefined) return;
    this.stoppedCompaction = undefined;
    this.emitLocalChunk('Compaction cancelled.');
    this.reportWarnings();
  }

  private hasRunningTurn(): boolean {
    return this.agentStartedTurnIds.size > 0 || (this.driver !== undefined && !this.driver.settled);
  }

  private emitLocalChunk(text: string): void {
    this.emit(this.localMessage(text));
  }

  private localMessage(text: string): SessionNotification {
    return {
      sessionId: this.sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        messageId: `local_${randomUUID()}`,
        content: { type: 'text', text },
      },
    };
  }

  private onTurnEnded(event: AcpTurnEndInput): void {
    this.terminalsAwaitingCall.length = 0;
    this.driver?.pendingSteeredTurnIds.delete(event.turnId);
    if (this.agentStartedTurnIds.delete(event.turnId)) {
      void this.emitUsageUpdate();
      this.reportWarnings();
      return;
    }
    const driver = this.driverFor(event.turnId);
    if (driver === undefined) return;
    const error = event.error as TurnEndError | undefined;
    const answer: TurnEndAnswer =
      event.reason === 'failed' && driver.cancelRequested === true
        ? { stopReason: 'cancelled' }
        : answerForTurnEnd(event.reason, error, this.truncatedTurnId === event.turnId);
    if (
      event.reason === 'completed' &&
      driver.cancelRequested !== true &&
      (driver.steeredPromptIds.size > 0 || driver.pendingSteeredTurnIds.size > 0)
    ) {
      const nextTurnId = driver.pendingSteeredTurnIds.values().next().value;
      if (nextTurnId !== undefined) {
        this.assignDriverTurn(driver, nextTurnId);
      } else {
        driver.turnId = undefined;
        driver.awaitingSteer = true;
        driver.deferredEnd = answer;
      }
      return;
    }
    if (event.reason === 'completed' && driver.cancelRequested !== true && driver.handedOffTurnId === event.turnId) {
      driver.turnId = undefined;
      driver.awaitingHandoff = true;
      void this.emitUsageUpdate();
      return;
    }
    this.finishDriverTurn(driver, answer, error);
  }

  private finishDriverTurn(
    driver: TurnDriver,
    answer: TurnEndAnswer,
    error: TurnEndError | undefined,
  ): void {
    for (const promptId of driver.steeredPromptIds) {
      void this.agent.cancel({ promptId }).catch(() => {});
    }
    for (const turnId of driver.pendingSteeredTurnIds) {
      void this.agent.cancel({ turnId }).catch(() => {});
    }
    driver.pendingSteeredTurnIds.clear();
    if ('error' in answer) {
      log.warn('acp: turn failed', {
        sessionId: this.sessionId,
        code: error?.code,
        error: error?.message,
      });
    }
    this.settleDriver(driver, () => {
      if ('error' in answer) {
        const { code, message, data } = answer.error;
        driver.reject(new RequestError(code, this.adviceOnRejection(this.explainFailure(message)), data));
        return;
      }
      driver.resolve({ stopReason: answer.stopReason });
    });
    void this.emitUsageUpdate();
  }

  async emitUsageUpdate(): Promise<void> {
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

  private withWholeCard(notification: SessionNotification): SessionNotification {
    const { update } = notification;
    if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') return notification;
    const open = this.openCards.get(update.toolCallId);
    if (open === undefined && update.sessionUpdate === 'tool_call_update') return notification;
    const { sessionUpdate, ...changes } = update;
    const card = { ...open?.card, ...withoutEmptyFields(changes) } as ToolCall;
    if (card.status === 'completed' || card.status === 'failed') this.openCards.delete(card.toolCallId);
    else this.openCards.set(card.toolCallId, { card, shown: true });
    if (sessionUpdate === 'tool_call' || open?.shown === true) return notification;
    return { ...notification, update: { ...card, sessionUpdate: 'tool_call' } };
  }

  private emit(notification: SessionNotification | null): void {
    if (notification === null) return;
    void this.conn.sessionUpdate(this.withWholeCard(notification)).catch((error) => {
      log.warn('acp: failed to push session/update', {
        sessionId: this.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }

  cancel(): void {
    this.cancelPrompt();
    for (const turnId of this.agentStartedTurnIds) this.cancelTurn(turnId);
  }

  async stopPrompt(): Promise<void> {
    this.knownToClient = false;
    const driver = this.driver;
    this.cancelPrompt();
    if (driver?.turnId !== undefined) await this.promptAnswered;
  }

  stopWork(): void {
    this.ending = true;
    this.cancel();
  }

  async prepareToEnd(): Promise<void> {
    this.ending = true;
    this.abortPendingPrompts();
    await Promise.allSettled([...this.pendingPromptAborts].flatMap((pending) => pending.preparing ?? []));
  }

  keepOpen(): void {
    this.ending = false;
  }

  private abortPendingPrompts(): void {
    for (const pending of this.pendingPromptAborts) {
      pending.aborted = true;
    }
  }

  cancelPrompt(): void {
    this.abortPendingPrompts();
    for (const compaction of this.compactionPrompts) {
      compaction.cancelRequested = true;
      this.cancelCompaction(compaction);
    }
    const compactsBetweenTurns = this.compacting && (this.driver === undefined || this.driver.settled);
    if ((this.compactionPrompts.size > 0 || compactsBetweenTurns) && this.agentStartedTurnIds.size === 0) {
      void this.agent.cancelCompaction().catch((error: unknown) => {
        log.warn('acp: cancel of the running compaction failed', {
          sessionId: this.sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }
    const driver = this.driver;
    if (driver === undefined || driver.settled) return;
    const alreadyStopping = this.ending && driver.cancelRequested;
    if (alreadyStopping) return;
    driver.cancelRequested = true;
    for (const promptId of driver.steeredPromptIds) {
      void this.agent.cancel({ promptId }).catch(() => {});
    }
    const turnIds = new Set<number>(driver.pendingSteeredTurnIds);
    if (driver.turnId !== undefined) turnIds.add(driver.turnId);
    if (turnIds.size === 0) {
      void this.agent.cancel({ promptId: driver.promptId }).catch((error) => {
        log.warn('acp: cancel by promptId failed', {
          sessionId: this.sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
      return;
    }
    for (const turnId of turnIds) this.cancelTurn(turnId);
  }

  private cancelTurn(turnId: number): void {
    void this.agent.cancel({ turnId }).catch((error) => {
      log.warn('acp: cancel failed', {
        sessionId: this.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }

  private async readModelSelection(): Promise<void> {
    try {
      this.currentModelId = await this.agent.getModel();
      this.currentThinkingLevel = await this.agent.getThinking();
      const models = await this.klient.global.kosong.listModels();
      const listed = models.find((item) => item.model === this.currentModelId);
      this.currentModelName = listed?.display_name ?? this.currentModelId;
      this.unavailableModel = listed !== undefined ? undefined : { id: this.currentModelId, alternatives: models.length > 0 };
    } catch (error) {
      log.warn('acp: could not read model/thinking state', {
        sessionId: this.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async configOptions(): Promise<SessionConfigOption[]> {
    const models = projectModelCatalog(await this.klient.global.kosong.listModels());
    return buildSessionConfigOptions(
      models.filter(({ id }) => id === this.currentModelId || this.choices?.allowsModel(id) !== false),
      this.currentModelId,
      this.currentThinkingLevel,
      this.currentModeId,
      this.offeredModes(),
    );
  }

  modeState(): SessionModeState {
    return { currentModeId: this.currentModeId, availableModes: this.offeredModes() };
  }

  private offeredModes(): SessionMode[] {
    return ACP_MODES.filter(
      ({ id }) => id === 'plan' || id === this.currentModeId || this.allowsPermission(acpModeToToggles(id).permission),
    );
  }

  private allowsPermission(permission: PermissionMode): boolean {
    return this.choices?.allowsPermission(permission) !== false;
  }

  async setModel(id: string): Promise<void> {
    const suffix = ',thinking';
    const hasSuffix = id.endsWith(suffix);
    const baseId = hasSuffix ? id.slice(0, -suffix.length) : id;
    const changed = baseId !== (await this.agent.getModel());
    await this.agent.setModel(baseId);
    this.chosenModelId = baseId;
    this.replacedModel = undefined;
    this.unavailableModel = undefined;
    this.reportedUnavailableModelId = undefined;
    this.currentModelId = baseId;
    const starting = changed && !hasSuffix ? this.choices?.startingThinking(baseId) : undefined;
    if (starting !== undefined) await this.agent.setThinking(starting);
    this.currentThinkingLevel = await this.agent.getThinking();
    if (hasSuffix) {
      const models = projectModelCatalog(await this.klient.global.kosong.listModels());
      const level = models.find((model) => model.id === baseId)?.defaultThinkingEffort ?? 'on';
      await this.agent.setThinking(level);
      this.currentThinkingLevel = level;
    }
    await this.emitConfigOptionUpdate();
    void this.emitUsageUpdate();
  }

  async offersModel(id: string): Promise<boolean> {
    const baseId = id.endsWith(',thinking') ? id.slice(0, -',thinking'.length) : id;
    return (await this.klient.global.kosong.listModels()).some((item) => item.model === baseId);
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

  setMode(id: AcpModeId): Promise<void> {
    const change = (this.modeChange ?? Promise.resolve()).then(() => this.applyMode(id));
    this.modeChange = change.catch(() => {});
    return change;
  }

  private async applyMode(id: AcpModeId): Promise<void> {
    const { plan, permission } = acpModeToToggles(id);
    let requestedMode: AcpModeId | undefined;
    this.modeChangesInFlight += 1;
    try {
      if (plan) {
        if (this.readMode?.() !== 'plan') await this.agent.enterPlan();
      } else {
        await this.agent.cancelPlan();
      }
      // Planning works under any permission mode. When policy rules out manual approvals, the current mode is set
      // again, because setting it is also what rejects a session that another client uses or has changed.
      const kept = plan && !this.allowsPermission(permission) ? this.choices?.currentPermission(this.sessionId) : undefined;
      await this.agent.setPermission(kept ?? permission);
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
      await this.conn.sessionUpdate(
        configOptionUpdateNotification(this.sessionId, await this.configOptions()),
      );
    } catch (error) {
      log.warn('acp: failed to push config_option_update', {
        sessionId: this.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

function builtinCommandFailure(name: AcpBuiltinSlashCommandName, error: unknown): string {
  return `/${name} failed: ${error instanceof Error ? error.message : String(error)}`;
}

function coreEventPromptIds(event: {
  readonly promptId?: string;
  readonly promptIds?: readonly string[];
  readonly message?: { readonly attributes?: { readonly promptId?: string } };
}): string[] {
  const ids = [...(event.promptIds ?? [])];
  if (event.promptId !== undefined) ids.push(event.promptId);
  const messagePromptId = event.message?.attributes?.promptId;
  if (typeof messagePromptId === 'string') ids.push(messagePromptId);
  return ids;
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

function withoutTerminals(card: ToolCall): ToolCall {
  const { content, ...rest } = card;
  const kept = content?.filter((part) => part.type !== 'terminal') ?? [];
  return kept.length === 0 ? rest : { ...rest, content: kept };
}

function withoutEmptyFields<T extends object>(fields: T): Partial<T> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined && value !== null)) as Partial<T>;
}
