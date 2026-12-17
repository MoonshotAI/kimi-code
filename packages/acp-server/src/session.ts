import { randomUUID } from 'node:crypto';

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
  type TurnEndAnswer,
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
const COMPACTION_FAILED_CODE = 'compaction.failed';
const SESSION_OCCUPIED_CODE = 'session.occupied';
const SESSION_STALE_CODE = 'session.stale';

const AGENT_STARTED_ORIGIN_KINDS: ReadonlySet<string> = new Set(['task', 'cron_job', 'cron_missed', 'system_trigger']);

function isAgentStartedOrigin(origin: unknown): boolean {
  if (typeof origin !== 'object' || origin === null || !('kind' in origin)) return false;
  return typeof origin.kind === 'string' && AGENT_STARTED_ORIGIN_KINDS.has(origin.kind);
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
      'Session was updated by another client. Close and reopen the session, then retry.',
    );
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
  resolve(response: PromptResponse): void;
  reject(error: unknown): void;
  turnId?: number;
  settled: boolean;
  cancelRequested?: boolean;
  awaitingSteer?: boolean;
  deferredEnd?: TurnEndAnswer;
  readonly steeredPromptIds: Set<string>;
  readonly pendingSteeredTurnIds: Set<number>;
  early: EarlyDispatch[];
}

export interface AcpSessionOptions {
  readonly elicitationForm?: boolean;
  readonly resolveMediaStore?: (sessionId: string) => ISessionMediaStore | undefined;
  readonly resolveMainAgentBus: (sessionId: string) => IEventBus | undefined;
  readonly hostCommands?: ReadonlyArray<AvailableCommand> | HostSlashCommandsSnapshot;
  readonly notices?: boolean;
  readonly compactionUpdates?: boolean;
}

export class AcpSession {
  private readonly klient: Klient;
  private readonly session: SessionHandle;
  private readonly agent: AgentHandle;
  private readonly resolveMediaStore: ((sessionId: string) => ISessionMediaStore | undefined) | undefined;
  private readonly resolveMainAgentBus: (sessionId: string) => IEventBus | undefined;
  private readonly hostCommands: ReadonlyArray<AvailableCommand> | HostSlashCommandsSnapshot;
  private readonly notices: boolean;
  private readonly compactionUpdates: boolean;

  private currentModelId: string = '';
  private currentThinkingLevel: string = 'off';
  private currentModeId: AcpModeId = DEFAULT_MODE_ID;
  private readMode: (() => AcpModeId | undefined) | undefined;
  private modeChangesInFlight = 0;
  private profileChangesInFlight = 0;
  private activeCompactionId: string | undefined;
  private lastCancelledCompactionId: string | undefined;
  private skills: readonly SkillSummary[] = [];
  private driver: TurnDriver | undefined;
  private readonly agentStartedTurnIds = new Set<number>();
  private readonly pendingPromptAborts = new Set<{ aborted: boolean }>();
  private readonly subscriptions: IDisposable[] = [];
  private readonly streamToolIds = new Map<number, Map<number, Map<number | string | undefined, string>>>();
  private readonly toolCallStreamArgs = new Map<string, { args: string }>();
  private readonly toolStatuses = new Map<string, string>();
  private readonly toolLocations = new Map<string, ToolCallLocation[]>();
  private readonly bashCallsAwaitingTerminal = new Map<string, string>();
  private readonly terminalBackedCalls = new Map<string, string>();
  private readonly terminalsAwaitingCall: AcpTerminalCreatedEvent[] = [];
  private readonly liveOutput = new LiveToolOutput((toolCallId, text) => {
    this.emit(liveToolOutputToSessionUpdate(this.sessionId, toolCallId, text));
  });
  private readonly interactionBridge: AcpInteractionBridge;

  constructor(
    conn: AcpClient,
    klient: Klient,
    sessionId: string,
    acpConnection: IAcpConnection,
    options: AcpSessionOptions,
  );
  /** @deprecated Pass an {@link AcpSessionOptions} object instead of positional flags. */
  constructor(
    conn: AcpClient,
    klient: Klient,
    sessionId: string,
    acpConnection: IAcpConnection,
    elicitationForm: boolean,
    resolveMediaStore: ((sessionId: string) => ISessionMediaStore | undefined) | undefined,
    resolveMainAgentBus: (sessionId: string) => IEventBus | undefined,
    hostCommands?: ReadonlyArray<AvailableCommand> | HostSlashCommandsSnapshot,
    notices?: boolean,
    compactionUpdates?: boolean,
  );
  constructor(
    private readonly conn: AcpClient,
    klient: Klient,
    readonly sessionId: string,
    private readonly acpConnection: IAcpConnection,
    optionsOrElicitationForm: AcpSessionOptions | boolean,
    resolveMediaStore?: (sessionId: string) => ISessionMediaStore | undefined,
    resolveMainAgentBus?: (sessionId: string) => IEventBus | undefined,
    hostCommands: ReadonlyArray<AvailableCommand> | HostSlashCommandsSnapshot = [],
    notices = false,
    compactionUpdates = false,
  ) {
    const options: AcpSessionOptions =
      typeof optionsOrElicitationForm === 'boolean'
        ? {
            elicitationForm: optionsOrElicitationForm,
            resolveMediaStore,
            resolveMainAgentBus: resolveMainAgentBus!,
            hostCommands,
            notices,
            compactionUpdates,
          }
        : optionsOrElicitationForm;
    this.resolveMediaStore = options.resolveMediaStore;
    this.resolveMainAgentBus = options.resolveMainAgentBus;
    this.hostCommands = options.hostCommands ?? [];
    this.notices = options.notices ?? false;
    this.compactionUpdates = options.compactionUpdates ?? false;
    this.klient = klient;
    this.session = klient.session(sessionId);
    this.agent = this.session.agent('main');
    this.interactionBridge = new AcpInteractionBridge(
      conn,
      this.session,
      sessionId,
      options.elicitationForm ?? false,
      (dispatch) => {
        this.dispatchUnscoped(dispatch);
      },
    );
  }

  async init(readMode?: () => AcpModeId | undefined): Promise<void> {
    this.readMode = readMode;
    this.currentModeId = readMode?.() ?? DEFAULT_MODE_ID;
    const events = this.agent.events;
    this.subscriptions.push(
      events.on('agent.status.updated', (event) => {
        if (this.profileChangesInFlight === 0) {
          const model = event['model'];
          const thinking = event['thinkingEffort'];
          const modelChanged = typeof model === 'string' && model.length > 0 && model !== this.currentModelId;
          const thinkingChanged =
            typeof thinking === 'string' && thinking.length > 0 && thinking !== this.currentThinkingLevel;
          if (modelChanged || thinkingChanged) {
            if (modelChanged) this.currentModelId = model;
            if (thinkingChanged) this.currentThinkingLevel = thinking;
            void this.emitConfigOptionUpdate();
          }
        }
        if (this.modeChangesInFlight > 0) return;
        if (typeof event['planMode'] !== 'boolean' && typeof event['permission'] !== 'string') return;
        const mode = this.readMode?.();
        if (mode !== undefined && mode !== this.currentModeId) void this.publishMode(mode);
      }),
      events.on('turn.started', ({ turnId, origin, promptId }) => {
        this.lastCancelledCompactionId = undefined;
        const driver = this.driver;
        if (
          promptId !== undefined &&
          driver !== undefined &&
          !driver.settled &&
          driver.steeredPromptIds.has(promptId)
        ) {
          this.attachSteeredTurn(driver, turnId, promptId);
          return;
        }
        if (isAgentStartedOrigin(origin)) this.agentStartedTurnIds.add(turnId);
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
        this.onCompactionCancelled();
      }),
      events.on('error', (event) => {
        const code = event['code'];
        if (typeof code !== 'string') return;
        if (
          code === COMPACTION_FAILED_CODE ||
          (this.lastCancelledCompactionId !== undefined && isAuthError({ code }))
        ) {
          this.onCompactionFailed(event.message);
        }
      }),
      events.on('compaction.blocked', () => {
        this.emitLocalChunk(
          'Compaction is blocked by the current turn; retry when the turn is idle.',
        );
      }),
    );
    const bus = this.resolveMainAgentBus(this.sessionId);
    if (bus === undefined) {
      throw new Error(`acp: main agent event bus is unavailable for session ${this.sessionId}`);
    }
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

  dispose(): void {
    this.cancel();
    const driver = this.driver;
    if (driver !== undefined) {
      this.settleDriver(driver, () => {
        driver.resolve({ stopReason: 'cancelled' });
      });
    }
    this.interactionBridge.dispose();
    this.liveOutput.dispose();
    this.activeCompactionId = undefined;
    this.lastCancelledCompactionId = undefined;
    this.streamToolIds.clear();
    for (const subscription of this.subscriptions.splice(0)) {
      subscription.dispose();
    }
  }

  async replayHistory(cwd?: string): Promise<void> {
    let messages: readonly ContextMessage[];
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
      return;
    }
    const updates = projectHistoryToSessionUpdates(this.sessionId, messages, {
      cwd,
      skillCommandMap: this.resolveCommands().skillCommandMap,
    });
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
      await this.conn.sessionUpdate(availableCommandsUpdateNotification(this.sessionId, commands));
    } catch (error) {
      log.warn('acp: failed to push available_commands_update', {
        sessionId: this.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async prompt(blocks: readonly ContentBlock[]): Promise<PromptResponse> {
    this.lastCancelledCompactionId = undefined;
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

  private isSteerableDriver(driver: TurnDriver): boolean {
    return this.driver === driver && !driver.settled && driver.cancelRequested !== true;
  }

  private steerableDriver(): TurnDriver | undefined {
    const driver = this.driver;
    return driver !== undefined && this.isSteerableDriver(driver) ? driver : undefined;
  }

  async steer(blocks: readonly ContentBlock[]): Promise<SteeringResponse> {
    const promptRequired: SteeringResponse = { outcome: 'promptRequired', reason: 'noRunningTurn' };
    const targetDriver = this.steerableDriver();
    if (targetDriver === undefined) {
      return promptRequired;
    }
    const content = await this.preparePromptContent(blocks);
    if (content === undefined || !this.isSteerableDriver(targetDriver)) {
      return promptRequired;
    }
    const promptId = `acp-steer-${randomUUID()}`;
    targetDriver.steeredPromptIds.add(promptId);
    try {
      const result = await this.agent.steer({ input: content, promptId });
      if (
        result.turn_id !== undefined &&
        (result.steered === true || (result.state === 'running' && this.isSteerableDriver(targetDriver)))
      ) {
        this.attachSteeredTurn(targetDriver, result.turn_id, promptId);
        return { outcome: 'injected' };
      }
      targetDriver.steeredPromptIds.delete(promptId);
      if (result.turn_id !== undefined) {
        void this.agent.cancel({ turnId: result.turn_id }).catch(() => {});
      } else if (result.state === 'queued') {
        void this.agent.cancel({ promptId }).catch(() => {});
      }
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

  private async driveUnknownCommand(name: string): Promise<PromptResponse> {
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
    return { stopReason: 'end_turn' };
  }

  private driveSkillActivation(skillName: string, args: string): Promise<PromptResponse> {
    this.assertNoActiveTurn();
    return this.driveLaunch(
      this.agent.activateSkill({ name: skillName, args: args.length > 0 ? args : undefined }),
    );
  }

  private async driveBuiltinCommand(
    name: AcpBuiltinSlashCommandName,
    args: string,
    availableCommands: readonly AvailableCommand[],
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
    await this.conn.sessionUpdate({
      sessionId: this.sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text },
      },
    });
    return { stopReason: 'end_turn' };
  }

  private skillCommandMap(): ReadonlyMap<string, string> {
    return buildAcpSkillSlashCommands(this.skills).commandMap;
  }

  private assertNoActiveTurn(): void {
    if (this.agentStartedTurnIds.size > 0 || (this.driver !== undefined && !this.driver.settled)) {
      throw RequestError.invalidRequest(
        { code: TURN_AGENT_BUSY_CODE },
        'another turn is already in progress',
      );
    }
  }

  private driveTurn(input: readonly ContentPart[]): Promise<PromptResponse> {
    this.assertNoActiveTurn();
    return this.driveLaunch(this.agent.prompt({ input, rejectIfBusy: true }));
  }

  private driveLaunch(launch: Promise<PromptLaunchResult>): Promise<PromptResponse> {
    return new Promise<PromptResponse>((resolve, reject) => {
      const driver: TurnDriver = {
        resolve,
        reject,
        settled: false,
        steeredPromptIds: new Set(),
        pendingSteeredTurnIds: new Set(),
        early: [],
      };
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
          if (driver.turnId !== undefined) return;
          const nextSteered = driver.pendingSteeredTurnIds.values().next().value;
          if (!driver.awaitingSteer || nextSteered !== undefined) {
            this.assignDriverTurn(driver, nextSteered ?? launched.turn_id);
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

  private assignDriverTurn(driver: TurnDriver, turnId: number): void {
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
    const { turnId, block, part } = event;
    if (part.type === 'text') {
      this.emit(assistantDeltaToSessionUpdate(this.sessionId, {
        type: 'assistant.delta',
        turnId,
        delta: part.text,
        block,
      }));
      return;
    }
    if (part.type === 'think') {
      if (part.hidden === true) return;
      this.emit(thinkingDeltaToSessionUpdate(this.sessionId, {
        type: 'thinking.delta',
        turnId,
        delta: part.think,
        block,
      }));
      return;
    }
    const toolCall = this.streamToolCallDelta(event);
    if (toolCall !== undefined) this.onToolCallDelta(toolCall);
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
    const mapped = event as unknown as ToolCallStartedEvent;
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
      const index = this.terminalsAwaitingCall.findIndex((terminal) => terminal.shellCommand.endsWith(command));
      const [terminal] = index < 0 ? [] : this.terminalsAwaitingCall.splice(index, 1);
      if (terminal !== undefined) this.attachTerminal(key, terminal.terminalId);
    }
  }

  private onToolCallDelta(event: AgentEventPayloads['tool.call.delta']): void {
    const mapped = event as unknown as ToolCallDeltaEvent;
    const key = acpToolCallId(event.turnId, event.toolCallId);
    const acc = this.toolCallStreamArgs.get(key);
    if (acc === undefined) {
      this.toolCallStreamArgs.set(key, { args: event.argumentsPart ?? '' });
      this.emit(toolCallLazyCreateToSessionUpdate(this.sessionId, mapped));
      return;
    }
    this.emit(toolCallDeltaToSessionUpdate(this.sessionId, mapped, acc));
  }

  private onToolUpdated(event: AgentEventPayloads['tool.updated']): void {
    const key = acpToolCallId(event.turnId, event.toolCallId);
    if (event.output !== undefined && this.toolCallStreamArgs.has(key) && !this.terminalBackedCalls.has(key)) {
      this.liveOutput.append(key, event.output.offset, event.output.text);
    }
    const status = event.fields['status'];
    if (typeof status !== 'string' || status.length === 0 || this.toolStatuses.get(key) === status) return;
    this.toolStatuses.set(key, status);
    // The klient payload mirrors `ToolUpdatedEvent` field-for-field; the
    this.emit(toolUpdatedToSessionUpdate(this.sessionId, event as unknown as ToolUpdatedEvent));
  }

  private onToolResult(event: AgentEventPayloads['tool.result']): void {
    const key = acpToolCallId(event.turnId, event.toolCallId);
    this.liveOutput.end(key);
    this.toolStatuses.delete(key);
    const locations = this.toolLocations.get(key);
    this.toolLocations.delete(key);
    this.bashCallsAwaitingTerminal.delete(key);
    this.toolCallStreamArgs.delete(key);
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

  private onTerminalCreated(event: AcpTerminalCreatedEvent): void {
    if (event.sessionId !== this.sessionId) return;
    for (const [key, command] of this.bashCallsAwaitingTerminal) {
      if (command.length === 0 || !event.shellCommand.endsWith(command)) continue;
      this.attachTerminal(key, event.terminalId);
      return;
    }
    this.terminalsAwaitingCall.push(event);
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
    this.lastCancelledCompactionId = undefined;
    if (this.compactionUpdates) {
      const compactionId = `compaction-${randomUUID()}`;
      this.activeCompactionId = compactionId;
      this.emit({
        sessionId: this.sessionId,
        update: { sessionUpdate: 'compaction_update', compactionId, status: 'in_progress' },
      });
      return;
    }
    if (event.trigger !== 'auto') return;
    this.emitLocalChunk(
      event.instruction === undefined
        ? 'Compacting conversation context…'
        : `Compacting conversation context with instruction: ${event.instruction}`,
    );
  }

  private onCompactionCompleted(event: AgentEventPayloads['compaction.completed']): void {
    const summaryText = formatCompactionCompleted(event.result);
    if (this.compactionUpdates) {
      const compactionId = this.activeCompactionId ?? `compaction-${randomUUID()}`;
      this.activeCompactionId = undefined;
      this.lastCancelledCompactionId = undefined;
      const retained = event.result.summary.trim();
      this.emit({
        sessionId: this.sessionId,
        update: {
          sessionUpdate: 'compaction_update',
          compactionId,
          status: 'completed',
          summary: [{ type: 'text', text: retained.length > 0 ? retained : summaryText }],
        },
      });
      return;
    }
    this.emitLocalChunk(summaryText);
  }

  private onCompactionCancelled(): void {
    if (this.compactionUpdates) {
      const compactionId = this.activeCompactionId;
      this.activeCompactionId = undefined;
      if (compactionId === undefined) return;
      this.lastCancelledCompactionId = compactionId;
      this.emit({
        sessionId: this.sessionId,
        update: { sessionUpdate: 'compaction_update', compactionId, status: 'cancelled', summary: null },
      });
      return;
    }
    this.emitLocalChunk('Compaction cancelled.');
  }

  private onCompactionFailed(message: string): void {
    if (!this.compactionUpdates) return;
    const compactionId = this.activeCompactionId ?? this.lastCancelledCompactionId;
    this.activeCompactionId = undefined;
    this.lastCancelledCompactionId = undefined;
    if (compactionId === undefined) return;
    this.emit({
      sessionId: this.sessionId,
      update: {
        sessionUpdate: 'compaction_update',
        compactionId,
        status: 'failed',
        summary: null,
        error: message,
      },
    });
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

  private onTurnEnded(event: AgentEventPayloads['turn.ended']): void {
    this.terminalsAwaitingCall.length = 0;
    this.driver?.pendingSteeredTurnIds.delete(event.turnId);
    if (this.agentStartedTurnIds.delete(event.turnId)) {
      void this.emitUsageUpdate();
      return;
    }
    const driver = this.driverFor(event.turnId);
    if (driver === undefined) return;
    const error = event.error as TurnEndError | undefined;
    const answer: TurnEndAnswer =
      event.reason === 'failed' && driver.cancelRequested === true
        ? { stopReason: 'cancelled' }
        : answerForTurnEnd(event.reason, error);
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

  private emit(notification: SessionNotification | null): void {
    if (notification === null) return;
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
    if (driver === undefined || driver.settled) return;
    driver.cancelRequested = true;
    for (const promptId of driver.steeredPromptIds) {
      void this.agent.cancel({ promptId }).catch(() => {});
    }
    const turnIds = new Set<number>(driver.pendingSteeredTurnIds);
    if (driver.turnId !== undefined) turnIds.add(driver.turnId);
    if (turnIds.size === 0) {
      if (this.agentStartedTurnIds.size > 0 && !driver.awaitingSteer) return;
      void this.agent.cancel().catch((error) => {
        log.warn('acp: cancel (unaddressed) failed', {
          sessionId: this.sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
      return;
    }
    for (const turnId of turnIds) {
      void this.agent.cancel({ turnId }).catch((error) => {
        log.warn('acp: cancel failed', {
          sessionId: this.sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }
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
    this.profileChangesInFlight += 1;
    try {
      await this.agent.setModel(baseId);
      this.currentModelId = baseId;
      if (hasSuffix) {
        const models = projectModelCatalog(await this.klient.global.kosong.listModels());
        const level = models.find((model) => model.id === baseId)?.defaultThinkingEffort ?? 'on';
        await this.agent.setThinking(level);
      }
      this.currentThinkingLevel = await this.agent.getThinking();
    } finally {
      this.profileChangesInFlight -= 1;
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
    this.profileChangesInFlight += 1;
    try {
      await this.agent.setThinking(level);
      this.currentThinkingLevel = await this.agent.getThinking();
    } finally {
      this.profileChangesInFlight -= 1;
    }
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
