import { isAbsolute, join, resolve } from 'node:path';

import { ref, type LiveRef } from '#/_base/di/instantiation';
import { Disposable, toDisposable } from '#/_base/di/lifecycle';
import { type ISessionScopeHandle } from '#/_base/di/scope';
import { ILogService } from '#/_base/log/log';
import { userCancellationReason } from '#/_base/utils/abort';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { IAgentTodoService } from '#/features/todo/todoService';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { onCoreTurnLifecycle } from '#/agent/loop/coreLoopEvent';
import { IAgentLoopService, type LoopNotifyHandle } from '#/agent/loop/loop';
import { ToolsSettled, TurnEnded } from '#/agent/loop/turnOps';
import { IAgentModeMutexService } from '#/agent/modeMutex/modeMutex';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { WarningIssued } from '#/agent/profile/profileOps';
import { PromptSubmitted } from '#/agent/prompt/promptEvents';
import { ContextUndone } from '#/agent/undo/undoService';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import {
  denyToolExecution,
  IAgentToolApprovalService,
} from '#/agent/toolApproval/toolApproval';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import type { AgentTaskInfo } from '#/features/task/agent/types';
import { TaskTerminatedNotice } from '#/features/task/agent/taskOps';
import type { ToolCallRejection } from '@moonshot-ai/core/tool/types';
import { IAgentToolExecutorService, type AgentToolDecisionContext } from '#/agent/toolExecutor/toolExecutor';
import { rejectToolCall } from '#/agent/toolExecutor/toolResult';
import { toolExecutionMetadata } from '#/agent/toolExecutor/toolPrepared';
import { ToolSelectToolsChanged, toolSelectKey } from '#/features/toolSelect/toolSelectOps';
import { AgentStatusUpdated } from '#/features/usage/agent/usageEvents';
import { IConfigService } from '#/app/config/config';
import { IEventBus, ISessionEventBus } from '#/app/event/eventBus';
import { IFeatureManager } from '#/app/feature/featureManager';
import { IFlagService } from '#/app/flag/flag';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IBashParserService } from '#/app/bashParser/bashParser';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { ISessionActivityView } from '#/session/sessionActivity/sessionActivity';
import { isWithinDirectory } from '#/tool/path-access';
import type { ToolFileAccess } from '#/tool/toolContract';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import { isUntitled } from '#/session/sessionMetadata/promptMetadata';
import { SubagentStarted } from '#/features/subagent/session/mirrorAgentRun';
import { ISessionPermissionModeCoordinator } from '#/session/permissionMode/sessionPermissionModeCoordinator';
import { TowerModeInjection } from './injection/towerModeInjection';
import {
  BROADCAST_NAME,
  STATE_FILE,
  TOWER_NAME,
  TowerStore,
  WORKTREES_DIR,
  assertLocalBaseBranch,
  branchExists,
  checkoutNewLocalBranch,
  commitPaths,
  listBaseDirtyEntries,
  mapWithConcurrency,
  resolveTowerRepoRoot,
  selectMissionReview,
  TOWER_GIT_CONCURRENCY,
  TowerProtocolError,
  tryGit,
  TOWER_ROOT,
  type TowerState,
  type TowerHandoverState,
} from './protocol/index';
import {
  analyzeHandoverExternalCommand,
  analyzeTowerBashCommand,
  commandNeedsExternalGuard,
  commandNeedsTowerGuard,
  TOWER_BASH_GUARD_PARSE_OPTIONS,
  towerWorkspaceOwned,
} from './bashGuard';
import {
  hasPinnedPermissionMode,
  IAgentTowerService,
  REMOVED_TOWER_TOOL_API,
  TOWER_FLAG_ID,
  TOWER_EXEC_TOOL_NAME,
  TOWER_SANDBOX_OP_METADATA,
  TOWER_TOOL_NAMES,
  TOWER_WORKER_PROFILE,
  towerEnterFailureMessage,
  type TowerAutoWakeState,
  type TowerEnterResult,
  type TowerExitReason,
} from './tower';
import { isTowerFeatureAssembled } from './towerFeature';
import {
  isLegacyTowerToolName,
  migrateTowerToolNames,
  reconcileTowerBaselineTools,
  toTowerToolDescription,
} from './restoreToolsMigration';
import {
  collectTowerReconcileGaps,
  isTowerAgentStoppedByUser,
  TOWER_RECONCILE_ALERT_LIMIT,
  TOWER_RECONCILE_SENDER,
  TOWER_RECONCILE_TICK_MS,
  towerDeathWakeGap,
} from './reconcileWatch';
import { TowerInboxSent, TowerModeEnter, TowerModeExit, towerKey, towerOwnerKey } from './towerOps';
import { newTowerStore, runningTowerAgentIds } from './sandbox/ops/support';
import {
  readTowerWakeFailure,
  towerOverloadBackoffMs,
  towerQuotaBackoffMs,
  type TowerWakeFailureKind,
} from './wakeBackoff';
import {
  TOWER_HANDOVER_ORIGIN_NAME,
  HANDOVER_CLOSING_GRACE_MS,
  HANDOVER_IDLE_AFTER_MS,
  HANDOVER_IDLE_BACKOFF_MS,
  HANDOVER_IDLE_NO_PROGRESS_LIMIT,
  HANDOVER_JOURNAL_FILE,
  restoreHandoverPermissionMode,
  handoverAutoStopAtMs,
  isHumanPromptOrigin,
  handoverDeadlineMs,
  handoverProgressFingerprint,
  handoverScheduleMaxLateMs,
  handoverDeliveryLevel,
  handoverDeliveryLevelLabel,
  writeHandoverJournalSeed,
} from './handover';
import {
  emitHandoverReport,
  HANDOVER_REPORT_FILE,
  HANDOVER_STARTED_WARNING_CODE,
} from './handoverReport';

export const TOWER_MODE_TOOLS: readonly string[] = TOWER_TOOL_NAMES;
const TOWER_FLAG_VETO_TOOLS: ReadonlySet<string> = new Set(TOWER_TOOL_NAMES);

const TOWER_ACTIVE_MODE_VETO_REASONS: Readonly<Record<string, string>> = {
  TodoList:
    'TodoList is not available while tower mode is active — mission state lives in the tower protocol (tower.plan / tower.mission / tower.status, MISSIONS.md), and todo semantics would serialize the fleet. Spawn every dependency-unblocked mission now, then end your turn: worker completions wake you.',
  AgentSwarm:
    'AgentSwarm is not available while tower mode is active — swarm and tower modes are mutually exclusive, and the tower fleet runs through tower.spawn, one mission per worker in its own worktree. If the work genuinely needs a swarm instead, exit tower mode first.',
};

export const TOWER_INBOX_WAKE_VARIANT = 'tower_inbox';

export const TOWER_AUTO_WAKE_LIMIT = 8;
export const TOWER_AUTO_WAKE_COOLDOWN_MS = 5 * 60_000;

const WAKE_SUBJECT_PREVIEW_MAX = 120;
const WAKE_BATCH_LIMIT = 6;
const WAKE_DIGEST_LIMIT = 4;
const WAKE_TRACKED_KEY_LIMIT = 100;

interface InboxWakeItem {
  readonly key: string;
  readonly from: string;
  readonly subject: string;
  readonly messageId?: string;
  readonly file?: string;
  readonly sentAt?: string;
  readonly missionId?: string;
}

interface InboxWakeBatch {
  readonly items: readonly InboxWakeItem[];
  readonly omitted: number;
}

export class AgentTowerService extends Disposable implements IAgentTowerService {
  declare readonly _serviceBrand: undefined;

  constructor(
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IAgentStateService private readonly agentState: IAgentStateService,
    @IAgentToolApprovalService private readonly toolApproval: IAgentToolApprovalService,
    @IAgentToolPolicyService private readonly toolPolicy: IAgentToolPolicyService,
    @IAgentToolRegistryService private readonly toolRegistry: IAgentToolRegistryService,
    @IAgentToolExecutorService private readonly toolExecutor: IAgentToolExecutorService,
    @IAgentScopeContext private readonly agentCtx: IAgentScopeContext,
    @ISessionContext private readonly sessionCtx: ISessionContext,
    @IFlagService private readonly flags: IFlagService,
    @ISessionManager private readonly sessions: ISessionManager,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IFeatureManager featureManager: IFeatureManager,
    @IConfigService config: IConfigService,
    @IAgentReminderService reminder: IAgentReminderService,
    @IAgentLoopService context: IAgentLoopService,
    @IEventBus eventBus: IEventBus,
    @ILogService private readonly log: ILogService,
    @IAgentLoopService private readonly loop: IAgentLoopService,
    @ISessionEventBus sessionBus: ISessionEventBus,
    @IBashParserService private readonly bashParser: IBashParserService,
    @ISessionWorkspaceContext private readonly workspaceCtx: ISessionWorkspaceContext | undefined,
    @ref(IAgentModeMutexService) private readonly modeMutex: LiveRef<IAgentModeMutexService>,
    @IAgentLifecycleService private readonly agentLifecycle: IAgentLifecycleService | undefined,
    @ISessionPermissionModeCoordinator
    permissionModeCoordinator: ISessionPermissionModeCoordinator | undefined,
    @IAgentTodoService private readonly todo: IAgentTodoService | undefined,
    @IAgentPermissionModeService
    private readonly permissionMode: IAgentPermissionModeService,
  ) {
    super();
    this.agentState.contributeState(towerKey);
    this.agentState.contributeState(towerOwnerKey);
    if (permissionModeCoordinator !== undefined) {
      this._register(
        permissionModeCoordinator.pin((member) => hasPinnedPermissionMode(member.profileName)),
      );
    }
    this._register(this.loop.beforeStart('tower.restore-tools', () => this.reconcileRestoredTools()));
    this._register(
      this.dispatcher.afterRestore('tower', async () => {
        this.migrateRestoredActiveTools();
        await this.reconcileForeignTower();
        if (this.isActive) await this.restorePersistedHandoverState();
        this.restoreTowerTools();
        if (this.isActive) {
          await this.modeMutex.current?.beforeTowerEnter();
          await this.clearTodosForTowerSafely('restore');
        }
        this.reconcileTowerProjection();
      }),
    );
    if (featureManager !== undefined) {
      this._register(
        featureManager.onDidChangeUnits(() => {
          this.reconcileTowerProjection();
        }),
      );
    }
    if (config !== undefined) {
      this._register(
        config.onDidChangeConfiguration(() => {
          this.reconcileTowerProjection();
        }),
      );
    }
    this._register(new TowerModeInjection(reminder, this, context, this.flags));
    this._register(
      eventBus.subscribe(TaskTerminatedNotice, (event) => {
        if (this.agentCtx.agentId !== 'main') return;
        void this.recordTowerAgentDeath(event.info);
      }),
    );
    this._register(
      eventBus.subscribe(SubagentStarted, (event) => {
        if (this.agentCtx.agentId !== 'main') return;
        void this.clearTowerAgentDeath(event.subagentId);
      }),
    );
    this._register(
      eventBus.subscribe(ContextUndone, (event) => {
        if (this.agentCtx.agentId !== 'main' || event.agentId !== this.agentCtx.agentId) return;
        if (!this.isActive) return;
        void this.clearTodosForTowerSafely('undo');
      }),
    );
    if (sessionBus !== undefined) {
      this._register(
        sessionBus.subscribe(TowerInboxSent, (event) => {
          this.onTowerInboxSent(event);
        }),
      );
    }
    this._register(toDisposable(() => this.clearScheduledHandoverTimer()));
    this._register(
      onCoreTurnLifecycle(
        eventBus,
        {
          onStarted: (turnId, envelope, started) => {
            if (this.agentCtx.agentId !== 'main') return;
            if (envelope.agentId !== this.agentCtx.agentId) return;
            if (isHumanPromptOrigin(started.origin)) {
              this.humanTurnCount += 1;
              if (this.humanTurnCount !== this.handoverHandledHumanTurnCount) {
                void this.endHandoverForHumanInput();
              }
            }
            if (!this.isActive) return;
            const isInboxWake =
              started.origin.kind === 'injection' && started.origin.variant === TOWER_INBOX_WAKE_VARIANT;
            const isHandoverWake =
              started.origin.kind === 'system_trigger' &&
              started.origin.name === TOWER_HANDOVER_ORIGIN_NAME;
            if (!isInboxWake && !isHandoverWake) return;
            this.wakeTurnId = turnId;
            if (isHandoverWake) {
              this.handoverWakeTurnId = turnId;
            } else {
              this.wakeTurnBatch = this.inboxWakeLastNotified;
            }
            this.consecutiveAutoWakes += 1;
          },
        },
      ),
    );
    this._register(
      this.dispatcher.onDidDispatch(TurnEnded, (ended) => {
        if (this.agentCtx.agentId !== 'main') return;
        if (ended.agentId !== this.agentCtx.agentId) return;
        if (ended.turnId === this.wakeTurnId) {
          const isHandoverTurn = ended.turnId === this.handoverWakeTurnId;
          this.wakeTurnId = undefined;
          this.handoverWakeTurnId = undefined;
          if (!this.wakeAbortedForUserPrompt) {
            this.wakeTurnBatch = undefined;
            this.handoverAwaitingProgressCheck =
              isHandoverTurn && this.handover !== undefined && ended.reason === 'completed';
            this.settleWakeTurnOutcome(ended);
          }
          return;
        }
        if (!this.wakeAbortedForUserPrompt) return;
        if (this.loop === undefined || this.loop.snapshot().queue.length > 0) return;
        this.wakeAbortedForUserPrompt = false;
        const batch = this.wakeTurnBatch;
        this.wakeTurnBatch = undefined;
        if (batch !== undefined) this.requeueInboxWake(batch);
        this.scheduleInboxWake();
      }),
    );
    this._register(
      eventBus.subscribe(PromptSubmitted, (event) => {
        if (this.agentCtx.agentId !== 'main') return;
        if (!this.isActive) return;
        if (event.agentId !== this.agentCtx.agentId) return;
        const userInitiated =
          event.origin.kind === 'user' ||
          event.origin.kind === 'plugin_command' ||
          (event.origin.kind === 'skill_activation' && event.origin.trigger === 'user-slash');
        if (!userInitiated) return;
        this.consecutiveAutoWakes = 0;
        this.autoWakePaused = false;
        this.autoWakePausedAt = undefined;
        this.clearWakePause();
        void this.endHandoverForHumanInput();
        if (this.inboxWakeItems.length > 0) this.scheduleInboxWake();
        const turnId = this.wakeTurnId;
        if (turnId === undefined) return;
        queueMicrotask(() => {
          if (this.wakeDisposed || !this.isActive || this.loop === undefined) return;
          this.wakeAbortedForUserPrompt = true;
          if (!this.loop.cancel({ turnId }, userCancellationReason())) {
            this.wakeAbortedForUserPrompt = false;
          }
        });
      }),
    );
    this._register(
      toDisposable(() => {
        this.wakeDisposed = true;
        this.stopReconcileWatch();
      }),
    );
    this._register(
      toolExecutor.registerHook({
        starting: (context) => {
          if (!this.flags.enabled(TOWER_FLAG_ID)) {
            if (!TOWER_FLAG_VETO_TOOLS.has(context.call.name)) return undefined;
            return this.denyStarting(
              context,
              'The tower experiment is disabled — tower tools are inert. Re-enable the experiment (a restart is required if it was just turned on) before driving the tower protocol.',
            );
          }
          if (!this.isActive) return undefined;
          const reason = TOWER_ACTIVE_MODE_VETO_REASONS[context.call.name];
          if (reason === undefined) return undefined;
          return this.denyStarting(context, reason);
        },
      }),
    );
    this._register(
      toolExecutor.registerHook({
        starting: (context) => {
          if (!this.flags.enabled(TOWER_FLAG_ID)) return undefined;
          if (!this.isActive) return undefined;
          if (context.call.name === 'AskUserQuestion') {
            if (this.handover === undefined) return undefined;
            return rejectToolCall(
              context,
              denyToolExecution(
                this.toolApproval.formatDenyMessage(
                  'AskUserQuestion is disabled during handover — you hold product decision-making until handover exits. Decide from the charter and evidence, record trade-offs in .tower/HANDOVER.md, and continue; if human input is genuinely required, call tower.handover.stop first so the human can answer in normal conversation.',
                ),
              ),
            );
          }
          if (context.call.name === 'CreateGoal') {
            return rejectToolCall(
              context,
              denyToolExecution(
                this.toolApproval.formatDenyMessage(
                  'CreateGoal is not available while tower mode is active — tower mode and goals are mutually exclusive, and the previously active goal was paused when tower mode entered. If the work genuinely needs a goal instead, exit tower mode first.',
                ),
              ),
            );
          }
          if (context.call.name !== 'UpdateGoal') return undefined;
          const args: unknown = context.args;
          if (typeof args !== 'object' || args === null) return undefined;
          if ((args as { readonly status?: unknown }).status !== 'active') return undefined;
          return rejectToolCall(
            context,
            denyToolExecution(
              this.toolApproval.formatDenyMessage(
                'Resuming a goal is not available while tower mode is active — tower mode and goals are mutually exclusive. If the work genuinely needs the goal instead, exit tower mode first.',
              ),
            ),
          );
        },
      }),
    );
    this._register(
      toolExecutor.registerHook({
        starting: async (context) => {
          if (!this.flags.enabled(TOWER_FLAG_ID)) return undefined;
          if (!this.isActive) return undefined;
          if (context.call.name !== 'Agent') return undefined;
          const args: unknown = context.args;
          if (typeof args !== 'object' || args === null) return undefined;
          const resume = (args as { readonly resume?: unknown }).resume;
          if (typeof resume !== 'string') return undefined;
          const resumeId = resume.trim();
          if (resumeId.length === 0) return undefined;
          const store = newTowerStore(this.sessionCtx);
          const resolved = await store.load().then(
            (state) => {
              const entry = store.resolveAgent(state, resumeId);
              if (entry === undefined) return undefined;
              const branch =
                entry.branch ??
                entry.reviewTarget ??
                state.missions.find((mission) => mission.id === entry.missionId)?.branch;
              return { entry, branch };
            },
            () => undefined,
          );
          if (resolved === undefined) return undefined;
          if (resolved.branch !== undefined && this.isBranchLeased(resolved.branch)) {
            return rejectToolCall(
              context,
              denyToolExecution(
                this.toolApproval.formatDenyMessage(
                  `Cannot resume tower agent "${resolved.entry.name}" while branch "${resolved.branch}" is leased by a merge/rebase — no agent was started; retry after that operation finishes`,
                ),
              ),
            );
          }
          if ((args as { readonly run_in_background?: unknown }).run_in_background === true) return undefined;
          return rejectToolCall(
            context,
            denyToolExecution(
              this.toolApproval.formatDenyMessage(
                `Resuming tower agent "${resolved.entry.name}" in the foreground would freeze the tower until it finishes — pass run_in_background=true instead; its completion (and any inbox traffic) will wake you.`,
              ),
            ),
          );
        },
      }),
    );
    this._register(
      toolExecutor.registerHook({
        starting: async (context) => {
          if (this.loop.data().profileName !== TOWER_WORKER_PROFILE) return undefined;
          const toolName = context.call.name;
          if (toolName !== 'Write' && toolName !== 'Edit') return undefined;
          const execution = toolExecutionMetadata(context.prepared, toolName);
          if (execution === undefined) return undefined;

          const store = newTowerStore(this.sessionCtx);
          const entry = await store
            .load()
            .then(
              (state) => store.resolveAgent(state, this.agentCtx.agentId),
              () => undefined,
            );
          const slot = entry?.worktree;
          if (slot === undefined) return undefined;
          const worktree = store.abs(join(WORKTREES_DIR, slot));

          const escapes = (execution.accesses ?? [])
            .filter(
              (access): access is ToolFileAccess =>
                access.kind === 'file' &&
                (access.operation === 'write' || access.operation === 'readwrite'),
            )
            .filter((access) => !isWithinDirectory(access.path, worktree));
          if (escapes.length === 0) return undefined;
          return rejectToolCall(
            context,
            denyToolExecution(
              this.toolApproval.formatDenyMessage(
                `tower workers may only write inside their own worktree (${worktree}) — denied: ` +
                  `${escapes.map((access) => access.path).join(', ')}. ` +
                  'Out-of-scope changes are not yours to make: file them with tower.finding or ask the tower via tower.send.',
              ),
            ),
          );
        },
      }),
    );
    this._register(
      toolExecutor.registerHook({
        starting: async (context) => {
          if (context.call.name !== 'Bash') return undefined;
          const args: unknown = context.args;
          if (typeof args !== 'object' || args === null) return undefined;
          const command = (args as { readonly command?: unknown }).command;
          if (typeof command !== 'string' || !commandNeedsTowerGuard(command)) return undefined;
          const mainCheckout = resolveTowerRepoRoot(this.sessionCtx.cwd);
          if (!(await towerWorkspaceOwned(join(mainCheckout, STATE_FILE)))) return undefined;
          const cwdArg = (args as { readonly cwd?: unknown }).cwd;
          const cwd =
            typeof cwdArg === 'string'
              ? this.resolveBashGuardCwd(cwdArg)
              : (this.workspaceCtx?.workDir ?? this.sessionCtx.cwd);
          const reason = analyzeTowerBashCommand({ command, cwd, mainCheckout }, (source) =>
            this.bashParser.parse(source, TOWER_BASH_GUARD_PARSE_OPTIONS),
          );
          if (reason === undefined) return undefined;
          return rejectToolCall(context, denyToolExecution(this.toolApproval.formatDenyMessage(reason)));
        },
      }),
    );
    this._register(
      toolExecutor.registerHook({
        starting: async (context) => {
          if (context.call.name !== 'Bash') return undefined;
          if (!this.flags.enabled(TOWER_FLAG_ID)) return undefined;
          const args: unknown = context.args;
          if (typeof args !== 'object' || args === null) return undefined;
          const command = (args as { readonly command?: unknown }).command;
          if (typeof command !== 'string' || !commandNeedsExternalGuard(command)) return undefined;
          const store = newTowerStore(this.sessionCtx);
          const state = await store.load().catch(() => undefined);
          if (state?.handover === undefined || state.handover.allowExternalSideEffects === true) return undefined;
          if (state.sessionId !== undefined && state.sessionId !== this.sessionCtx.sessionId) return undefined;
          const reason = analyzeHandoverExternalCommand(command, (source) =>
            this.bashParser.parse(source, TOWER_BASH_GUARD_PARSE_OPTIONS),
          );
          if (reason === undefined) return undefined;
          const cwdArg = (args as { readonly cwd?: unknown }).cwd;
          const cwd =
            typeof cwdArg === 'string'
              ? this.resolveBashGuardCwd(cwdArg)
              : (this.workspaceCtx?.workDir ?? this.sessionCtx.cwd);
          const actor = store.resolveCallerName(state, this.agentCtx.agentId);
          await store.recordHandoverDeferredCommand({ command, cwd, actor }).catch(() => undefined);
          return rejectToolCall(context, denyToolExecution(this.toolApproval.formatDenyMessage(reason)));
        },
      }),
    );
    this._register(
      this.toolExecutor.registerHook({
        starting: (context) => {
          const replacement = REMOVED_TOWER_TOOL_API[context.call.name];
          if (replacement === undefined) return undefined;
          if (context.context.metadata === TOWER_SANDBOX_OP_METADATA) return undefined;
          return rejectToolCall(context, {
            output:
              `${context.call.name} is no longer a tool — tower orchestration now runs through TowerExec ` +
              `(${replacement} inside a script). Your existing .tower/ workspace is preserved; call TowerExec instead.`,
            isError: true,
          });
        },
      }),
    );
  }

  private denyStarting(context: AgentToolDecisionContext, message: string): ToolCallRejection {
    return rejectToolCall(context, denyToolExecution(this.toolApproval.formatDenyMessage(message)));
  }

  private resolveBashGuardCwd(cwdArg: string): string {
    if (this.workspaceCtx !== undefined) return this.workspaceCtx.resolve(cwdArg);
    return isAbsolute(cwdArg) ? resolve(cwdArg) : resolve(this.sessionCtx.cwd, cwdArg);
  }

  async enter(base?: string): Promise<TowerEnterResult> {
    const result = await this.resolveEnter(base);
    this.telemetry.track2('tower_mode_enter', {
      outcome: result.entered ? 'entered' : 'rejected',
      reason: result.entered ? undefined : result.reason,
    });
    return result;
  }

  private async resolveEnter(base?: string): Promise<TowerEnterResult> {
    if (this.agentCtx.agentId !== 'main') return { entered: false, reason: 'not-main-agent' };
    if (!this.flags.enabled(TOWER_FLAG_ID)) return { entered: false, reason: 'experiment-off' };
    if (!isTowerFeatureAssembled(this.flags)) return { entered: false, reason: 'feature-not-assembled' };
    if (!this.toolPolicy.isToolActive(TOWER_EXEC_TOOL_NAME)) return { entered: false, reason: 'tool-unavailable' };
    const owner = await this.resolveTowerOwner();
    if (owner !== undefined && owner !== this.sessionCtx.sessionId) {
      const ownerHandle = this.sessions.get(owner);
      if (ownerHandle !== undefined) {
        const activity = ownerHandle.accessor.get(ISessionActivityView).state();
        if (activity.busy || activity.pendingInteraction !== 'none') {
          const ownerTitle = await this.resolveOwnerTitle(ownerHandle);
          return { entered: false, reason: 'owned-by-live-session', owner, ownerTitle };
        }
        await ownerHandle.accessor
          .get(IAgentLifecycleService)
          .handleOf('main')
          ?.accessor.get(IAgentTowerService)
          .exit('takeover');
      }
    }
    if (base !== undefined) {
      await this.prepareUserBase(base);
    }
    if (this.isActive) {
      return { entered: true };
    }
    await this.adoptTowerRoster();
    await this.modeMutex.current?.beforeTowerEnter();
    await this.clearTodosForTower();
    this.lastPublished = true;
    this.dispatchEnter();
    return { entered: true };
  }

  private async clearTodosForTower(): Promise<void> {
    if (this.agentCtx.agentId !== 'main' || this.todo === undefined) return;
    if (this.todo.get().length === 0) return;
    await this.todo.clear();
  }

  private async clearTodosForTowerSafely(reason: 'restore' | 'undo'): Promise<void> {
    try {
      await this.clearTodosForTower();
    } catch (error) {
      this.log.warn(`tower: failed to clear todos after ${reason}`, { error });
    }
  }

  private async prepareUserBase(base: string): Promise<void> {
    const repoRoot = resolveTowerRepoRoot(this.sessionCtx.cwd);
    const store = newTowerStore(this.sessionCtx);
    await store.ensureRepository(base);
    if (await store.isInitialized()) {
      const state = await store.load();
      if (state.base === base) {
        await assertLocalBaseBranch(repoRoot, base);
        return;
      }
      if (!(await branchExists(repoRoot, base))) {
        await this.createBaseBranch(repoRoot, base);
      }
      await store.rebase(base);
      return;
    }
    if (await branchExists(repoRoot, base)) {
      await store.init(this.sessionCtx.sessionId, base);
      return;
    }
    await this.createBaseBranch(repoRoot, base);
    await store.init(this.sessionCtx.sessionId, base);
  }

  private async createBaseBranch(repoRoot: string, base: string): Promise<void> {
    const dirty = await listBaseDirtyEntries(repoRoot);
    if (dirty.some((entry) => entry.unmerged)) {
      throw new TowerProtocolError(
        'the checkout has unmerged paths (an in-progress merge, rebase, or cherry-pick) — finish or abort it before starting a tower on a new base',
      );
    }
    await checkoutNewLocalBranch(repoRoot, base);
    if (dirty.length === 0) return;
    try {
      await commitPaths(
        repoRoot,
        dirty.map((entry) => entry.path),
        `tower: snapshot of uncommitted base checkout changes (base ${base})`,
      );
    } catch (error) {
      throw new TowerProtocolError(
        `created and switched to "${base}", but committing the checkout's uncommitted changes onto it failed: ${error instanceof Error ? error.message : String(error)}. ` +
          `The changes are still uncommitted on "${base}" — commit or move them, then re-run /tower ${base}.`,
      );
    }
  }

  private dispatchEnter(): void {
    this.startReconcileWatch();
    void this.dispatcher.dispatch(
      new TowerModeEnter({
        agentId: this.agentCtx.agentId,
        sessionId: this.sessionCtx.sessionId,
      }),
    );
  }

  async exit(reason: TowerExitReason = 'user'): Promise<void> {
    if (!this.agentState.get(towerKey)) return;
    if (this.agentCtx.agentId === 'main') this.handoverExitNotice = undefined;
    this.lastPublished = false;
    this.dropInboxWake();
    void this.dispatcher.dispatch(new TowerModeExit({ agentId: this.agentCtx.agentId }));
    this.telemetry.track2('tower_mode_exit', { reason });
    if (this.agentCtx.agentId === 'main') {
      await this.stopPersistedHandover(`tower mode exited (${reason})`).catch(() => undefined);
    }
    await this.releaseTowerOwnership();
  }

  private dropInboxWake(): void {
    this.inboxWakeGeneration += 1;
    this.inboxWakeDiscarding = true;
    try {
      this.inboxWakeHandle?.drop();
    } finally {
      this.inboxWakeDiscarding = false;
    }
    this.inboxWakeHandle = undefined;
    this.inboxWakePending = false;
    this.inboxWakeItems = [];
    this.inboxWakeOmitted = 0;
    this.inboxWakeRecentKeys.clear();
    this.inboxWakeLastNotified = undefined;
    this.wakeTurnBatch = undefined;
    this.wakeTurnId = undefined;
    this.wakeAbortedForUserPrompt = false;
    this.consecutiveAutoWakes = 0;
    this.autoWakePaused = false;
    this.autoWakePausedAt = undefined;
    this.clearWakePause();
    this.dropHandoverWake();
    this.stopReconcileWatch();
  }

  private async adoptTowerRoster(): Promise<void> {
    const store = newTowerStore(this.sessionCtx);
    try {
      await store.adopt(this.sessionCtx.sessionId);
    } catch (error) {
      throw new TowerProtocolError(
        `failed to adopt the tower workspace roster: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async releaseTowerOwnership(): Promise<void> {
    const store = newTowerStore(this.sessionCtx);
    await store.release(this.sessionCtx.sessionId).then(
      () => undefined,
      (error: unknown) => {
        this.log.warn(
          `failed to release tower workspace ownership: ${error instanceof Error ? error.message : String(error)}`,
        );
      },
    );
  }

  get isActive(): boolean {
    return (
      this.agentCtx.agentId === 'main' &&
      this.flags.enabled(TOWER_FLAG_ID) &&
      isTowerFeatureAssembled(this.flags) &&
      this.agentState.get(towerKey)
    );
  }

  private readonly branchLeases = new Set<string>();

  isBranchLeased(branch: string): boolean {
    return this.branchLeases.has(branch);
  }

  async withBranchLease<T>(branch: string, execute: () => Promise<T>): Promise<T> {
    if (this.branchLeases.has(branch)) {
      throw new TowerProtocolError(
        `branch "${branch}" is leased by another tower merge/rebase — not waiting; retry after that operation finishes`,
      );
    }
    this.branchLeases.add(branch);
    try {
      return await execute();
    } finally {
      this.branchLeases.delete(branch);
    }
  }

  private async reconcileForeignTower(): Promise<void> {
    if (this.agentCtx.agentId !== 'main') return;
    if (!this.agentState.get(towerKey)) return;
    const owner = await this.resolveTowerOwner();
    if (owner === undefined || owner === this.sessionCtx.sessionId) return;
    if (this.sessions.get(owner) === undefined) {
      try {
        await this.adoptTowerRoster();
      } catch (error) {
        this.log.warn(
          `failed to adopt tower workspace roster on restore: ${error instanceof Error ? error.message : String(error)}`,
        );
        await this.exit('foreign-reconcile');
      }
      return;
    }
    void this.exit('foreign-reconcile');
  }

  private async resolveTowerOwner(): Promise<string | undefined> {
    const store = newTowerStore(this.sessionCtx);
    const storeOwner = await store.load().then(
      (state) => state.sessionId,
      () => undefined,
    );
    return storeOwner ?? this.agentState.get(towerOwnerKey);
  }

  private async resolveOwnerTitle(ownerHandle: ISessionScopeHandle): Promise<string | undefined> {
    try {
      const meta = await ownerHandle.accessor.get(ISessionMetadata).read();
      return isUntitled(meta.title) ? undefined : meta.title;
    } catch {
      return undefined;
    }
  }

  private async recordTowerAgentDeath(info: AgentTaskInfo): Promise<void> {
    if (info.kind !== 'agent') return;
    if (info.agentId === undefined) return;
    if (info.status === 'completed') return;
    if (!this.isActive) return;
    const store = newTowerStore(this.sessionCtx);
    const foreignOwner = await this.resolveForeignStoreOwner(store);
    if (foreignOwner !== undefined) {
      this.log.info('tower: skipping roster agent death mark — tower store is owned by another session', {
        event: 'TaskTerminatedNotice',
        agentId: info.agentId,
        sessionId: this.sessionCtx.sessionId,
        owner: foreignOwner,
        pid: process.pid,
      });
      return;
    }
    this.log.info('tower: marking roster agent died', {
      event: 'TaskTerminatedNotice',
      agentId: info.agentId,
      taskId: info.taskId,
      status: info.status,
      stopReason: info.stopReason,
      sessionId: this.sessionCtx.sessionId,
      pid: process.pid,
    });
    const entry = await store
      .markAgentDied(info.agentId, info.status, info.stopReason, this.sessionCtx.sessionId)
      .then(
        (recorded) => recorded,
        () => undefined,
      );
    if (entry === undefined || isTowerAgentStoppedByUser(entry)) return;
    if (this.wakeDisposed || !this.isActive) return;
    const missionId = entry.missionId ?? entry.reviewMissionId;
    const gap = towerDeathWakeGap(entry, missionId);
    if (gap === undefined) return;
    this.enqueueInboxWake({
      key: `reconcile:${gap.key}`,
      from: TOWER_RECONCILE_SENDER,
      subject: gap.subject,
      ...(gap.missionId === '' ? {} : { missionId: gap.missionId }),
    });
    this.scheduleInboxWake();
  }

  private async clearTowerAgentDeath(agentId: string): Promise<void> {
    if (!this.isActive) return;
    const store = newTowerStore(this.sessionCtx);
    const foreignOwner = await this.resolveForeignStoreOwner(store);
    if (foreignOwner !== undefined) {
      this.log.info('tower: skipping roster agent death clear — tower store is owned by another session', {
        event: 'SubagentStarted',
        agentId,
        sessionId: this.sessionCtx.sessionId,
        owner: foreignOwner,
        pid: process.pid,
      });
      return;
    }
    this.log.info('tower: clearing roster agent death mark', {
      event: 'SubagentStarted',
      agentId,
      sessionId: this.sessionCtx.sessionId,
      pid: process.pid,
    });
    await store.clearAgentDied(agentId, this.sessionCtx.sessionId).then(
      () => undefined,
      () => undefined,
    );
  }

  private async resolveForeignStoreOwner(store: TowerStore): Promise<string | undefined> {
    const owner = await store.load().then(
      (state) => state.sessionId,
      () => undefined,
    );
    return owner !== undefined && owner !== this.sessionCtx.sessionId ? owner : undefined;
  }

  private inboxWakeItems: InboxWakeItem[] = [];
  private inboxWakeOmitted = 0;
  private inboxWakeLegacySequence = 0;
  private inboxWakeGeneration = 0;
  private readonly inboxWakeRecentKeys = new Set<string>();
  private inboxWakeScheduled = false;
  private inboxWakePending = false;
  private inboxWakeHandle: LoopNotifyHandle | undefined;
  private inboxWakeLastNotified: InboxWakeBatch | undefined;
  private inboxWakeDiscarding = false;
  private wakeDisposed = false;
  private wakeTurnId: number | undefined;
  private wakeTurnBatch: InboxWakeBatch | undefined;
  private wakeAbortedForUserPrompt = false;
  private consecutiveAutoWakes = 0;
  private autoWakePaused = false;
  private autoWakePausedAt: number | undefined;
  private overloadWakeFailures = 0;
  private quotaWakeFailures = 0;
  private wakePause: { readonly reason: TowerWakeFailureKind; readonly until: number } | undefined;
  private readonly reconcileUnreadWokeIds = new Set<string>();
  private reconcileUnreadPending = false;
  private handover: TowerHandoverState | undefined;
  private handoverExitNotice: string | undefined;
  private handoverExitPersist: Promise<void> | undefined;
  private humanTurnCount = 0;
  private handoverHandledHumanTurnCount = 0;
  private handoverIdleSince: number | undefined;
  private handoverIdleNoProgress = 0;
  private handoverIdleBackoffUntil: number | undefined;
  private handoverLastWakeFingerprint: string | undefined;
  private handoverAwaitingProgressCheck = false;
  private handoverWakePending = false;
  private handoverWakeHandle: LoopNotifyHandle | undefined;
  private handoverWakeTurnId: number | undefined;

  autoWakeState(): TowerAutoWakeState {
    return {
      consecutive: this.consecutiveAutoWakes,
      limit: TOWER_AUTO_WAKE_LIMIT,
      paused: this.autoWakePaused,
      ...(this.autoWakePaused && this.autoWakePausedAt !== undefined
        ? { resumeAt: new Date(this.autoWakePausedAt + TOWER_AUTO_WAKE_COOLDOWN_MS).toISOString() }
        : {}),
    };
  }

  noteProgress(): void {
    if (this.agentCtx.agentId !== 'main') return;
    this.consecutiveAutoWakes = 0;
    const wasPaused = this.autoWakePaused || this.wakePause !== undefined;
    this.autoWakePaused = false;
    this.autoWakePausedAt = undefined;
    this.clearWakePause();
    if (wasPaused && this.inboxWakeItems.length > 0) this.scheduleInboxWake();
  }

  private clearWakePause(): void {
    this.overloadWakeFailures = 0;
    this.quotaWakeFailures = 0;
    this.wakePause = undefined;
  }

  private isProviderWakePaused(): boolean {
    return this.wakePause !== undefined && Date.now() < this.wakePause.until;
  }

  handoverState(): TowerHandoverState | undefined {
    return this.isActive ? this.handover : undefined;
  }

  takeHandoverExitNotice(): string | undefined {
    const notice = this.handoverExitNotice;
    this.handoverExitNotice = undefined;
    return notice;
  }

  needsHandoverReminderPrep(): boolean {
    return (
      this.agentCtx.agentId === 'main' &&
      (this.handover !== undefined ||
        this.handoverExitPersist !== undefined ||
        this.handoverExitNotice !== undefined ||
        (this.isActive && this.humanTurnCount !== this.handoverHandledHumanTurnCount))
    );
  }

  async prepareHandoverTurn(): Promise<void> {
    if (this.agentCtx.agentId !== 'main') return;
    if (this.humanTurnCount !== this.handoverHandledHumanTurnCount) {
      await this.endHandoverForHumanInput();
      return;
    }
    if (this.handoverExitPersist !== undefined) {
      await this.handoverExitPersist;
    }
  }

  private endHandoverForHumanInput(): Promise<void> {
    this.handoverHandledHumanTurnCount = this.humanTurnCount;
    if (!this.isActive) return Promise.resolve();
    const active = this.handover;
    let permissionRestored = true;
    let permissionAfter = this.permissionMode.mode;
    if (active !== undefined) {
      const restore = restoreHandoverPermissionMode(this.permissionMode, active);
      permissionAfter = restore.modeAfter;
      permissionRestored = restore.restored;
      const modeNote =
        permissionAfter === 'auto'
          ? 'Never Ask, automatic'
          : permissionAfter === 'yolo'
            ? 'Ask When Needed — risky actions and questions can still prompt the human'
            : 'Always Ask — human approval is required';
      const permissionPhrase = permissionRestored
        ? `restored main permission mode to "${permissionAfter}" (${modeNote})`
        : `left main permission mode at "${permissionAfter}" (${modeNote}; pre-handover mode was "${active.permissionModeBefore}")`;
      this.handoverExitNotice = [
        `[Handover mode (交接状态) ended — human message received. Handover is now OFF (only ordinary Tower remains on). The system has ALREADY exited handover mode, cancelled its pending handover wakes, and ${permissionPhrase}. Ordinary Tower inbox wakes can still run turns in this non-handover state${permissionAfter === 'auto' ? '' : ', and non-auto permission mode can show approval/question prompts to the human'}. The system has ALSO ALREADY shown a short code-generated summary in the TUI and saved the full report at ${join(TOWER_ROOT, HANDOVER_REPORT_FILE)} (per-run archive under .tower/handover-reports/).]`,
        `Do NOT call tower.handover.stop, do NOT repeat or rewrite the summary's statistics, and do NOT paste the full report file into chat. In your reply, state plainly in one short sentence in the human's language that handover has exited and what permission mode is now active ("${permissionAfter}" — ${modeNote}); do not imply handover is still running. Then respond normally to the human message below.`,
      ].join(' ');
      this.syncHandoverState(undefined);
    }
    if (this.handoverExitPersist === undefined) {
      const store = newTowerStore(this.sessionCtx);
      const activeIds = active === undefined ? undefined : this.activeAgentIds();
      this.handoverExitPersist = (async () => {
        const state = await store.load().catch(() => undefined);
        const ownsWorkspace =
          state !== undefined &&
          (state.sessionId === undefined || state.sessionId === this.sessionCtx.sessionId);
        if (ownsWorkspace && (state.handover !== undefined || state.handoverNeedsUserRestart === true)) {
          await store.stopHandover('human message received', { byUser: true });
        }
        if (ownsWorkspace) {
          await this.cancelScheduledHandoverWithNotice(
            store,
            '开始之前收到你的新消息（定时预约在开始前被人发消息取消）',
          );
        }
        if (active !== undefined) {
          await emitHandoverReport({
            store,
            dispatcher: this.dispatcher,
            agentId: this.agentCtx.agentId,
            handover: active,
            exitKind: 'human-message',
            permissionAfter,
            permissionRestored,
            ...(activeIds === undefined ? {} : { activeAgentIds: activeIds }),
          }).catch(() => undefined);
        }
      })()
        .catch((error: unknown) => {
          this.log.warn(
            `tower: failed to persist handover exit on user input: ${error instanceof Error ? error.message : String(error)}`,
          );
        })
        .finally(() => {
          this.handoverExitPersist = undefined;
        });
    }
    return this.handoverExitPersist;
  }

  syncHandoverState(handover: TowerHandoverState | undefined): void {
    if (this.agentCtx.agentId !== 'main') return;
    const sameRun =
      this.handover !== undefined && handover !== undefined && this.handover.startedAt === handover.startedAt;
    if (!sameRun) {
      this.dropHandoverWake();
      this.handoverIdleSince = undefined;
      this.handoverIdleNoProgress = 0;
      this.handoverIdleBackoffUntil = undefined;
      this.handoverLastWakeFingerprint = undefined;
      this.handoverAwaitingProgressCheck = false;
      this.handoverHandledHumanTurnCount = this.humanTurnCount;
    }
    this.handover = handover;
  }

  private async restorePersistedHandoverState(): Promise<void> {
    if (this.agentCtx.agentId !== 'main' || !this.isActive) return;
    const store = newTowerStore(this.sessionCtx);
    const state = await store.load().catch(() => undefined);
    const ownsWorkspace =
      state !== undefined &&
      (state.sessionId === undefined || state.sessionId === this.sessionCtx.sessionId);
    this.syncHandoverState(ownsWorkspace ? state.handover : undefined);
    if (ownsWorkspace) await this.tryActivateScheduledHandover(store, state);
  }

  private scheduledHandoverTimer: ReturnType<typeof setTimeout> | undefined;
  private scheduledHandoverTimerForMs: number | undefined;
  private scheduledHandoverActivating = false;

  private clearScheduledHandoverTimer(): void {
    if (this.scheduledHandoverTimer !== undefined) clearTimeout(this.scheduledHandoverTimer);
    this.scheduledHandoverTimer = undefined;
    this.scheduledHandoverTimerForMs = undefined;
  }

  private armScheduledHandoverTimer(startAtMs: number): void {
    if (!Number.isFinite(startAtMs)) return;
    if (this.scheduledHandoverTimer !== undefined && this.scheduledHandoverTimerForMs === startAtMs) {
      return;
    }
    this.clearScheduledHandoverTimer();
    this.scheduledHandoverTimerForMs = startAtMs;
    this.scheduledHandoverTimer = setTimeout(
      () => {
        this.scheduledHandoverTimer = undefined;
        this.scheduledHandoverTimerForMs = undefined;
        void this.tryActivateScheduledHandover().catch((error: unknown) => {
          this.log.warn(
            `tower: scheduled handover activation failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        });
      },
      Math.min(Math.max(0, startAtMs - Date.now()), 2_147_000_000),
    );
    this.scheduledHandoverTimer.unref?.();
  }

  private async cancelScheduledHandoverWithNotice(store: TowerStore, reason: string): Promise<boolean> {
    const cancelled = await store.cancelScheduledHandover(reason).catch(() => undefined);
    if (cancelled === undefined) return false;
    this.clearScheduledHandoverTimer();
    await this.dispatcher
      .dispatch(
        new WarningIssued({
          agentId: this.agentCtx.agentId,
          code: 'tower.handover_schedule_cancelled',
          message: `已取消定时交接（原定开始 ${cancelled.startAt}）：${reason}。如需交接请重新执行 /tower handover。`,
        }),
      )
      .catch(() => undefined);
    return true;
  }

  private notifyHandoverLoop(text: string): void {
    this.handoverWakePending = true;
    this.handoverWakeHandle = this.loop.notify({
      message: {
        role: 'user',
        content: [{ type: 'text', text }],
        origin: { kind: 'system_trigger', name: TOWER_HANDOVER_ORIGIN_NAME },
      },
      onConsume: () => {
        this.handoverWakeHandle = undefined;
        this.handoverWakePending = false;
      },
      onDrop: () => {
        this.handoverWakeHandle = undefined;
        this.handoverWakePending = false;
      },
    });
  }

  private async tryActivateScheduledHandover(
    knownStore?: TowerStore,
    knownState?: TowerState,
  ): Promise<boolean> {
    if (this.agentCtx.agentId !== 'main' || !this.isActive || this.scheduledHandoverActivating) {
      return false;
    }
    const store = knownStore ?? newTowerStore(this.sessionCtx);
    const state = knownState ?? (await store.load().catch(() => undefined));
    if (
      state === undefined ||
      (state.sessionId !== undefined && state.sessionId !== this.sessionCtx.sessionId)
    ) {
      return false;
    }
    const scheduled = state.scheduledHandover;
    if (scheduled === undefined) {
      this.clearScheduledHandoverTimer();
      return false;
    }
    const startMs = Date.parse(scheduled.startAt);
    if (!Number.isFinite(startMs)) {
      return this.cancelScheduledHandoverWithNotice(store, '预约开始时间格式无效');
    }
    const now = Date.now();
    if (now < startMs) {
      this.armScheduledHandoverTimer(startMs);
      return false;
    }

    this.scheduledHandoverActivating = true;
    try {
      if (now - startMs > handoverScheduleMaxLateMs(scheduled.hours)) {
        return await this.cancelScheduledHandoverWithNotice(
          store,
          '到点时进程未运行，恢复时已超过允许迟到窗口（最多 30 分钟或时长一半），为避免在不当时段误启动已取消',
        );
      }
      try {
        if (this.permissionMode.mode !== 'auto') this.permissionMode.setMode('auto');
      } catch (error) {
        return await this.cancelScheduledHandoverWithNotice(
          store,
          `到点启动时无法切换到 Never Ask (auto) 权限：${error instanceof Error ? error.message : String(error)}`,
        );
      }
      const openMissions = state.missions.filter(
        (mission) => mission.status !== 'merged' && mission.status !== 'abandoned',
      );
      const liveAgents = state.roster.agents.filter((agent) => agent.diedAt === undefined);
      const inbox = await store.inboxCounts(TOWER_NAME).catch(() => ({ unread: 0, total: 0 }));
      const baseTipAtStart = (await tryGit(store.repoRoot, ['rev-parse', state.base])) ?? undefined;
      const handover: TowerHandoverState = {
        vision: scheduled.vision,
        deliveryLevel: scheduled.deliveryLevel ?? 'demo',
        boundaries: scheduled.boundaries,
        directions: scheduled.directions,
        forbiddenScopes: scheduled.forbiddenScopes ?? [],
        verifyCommands: scheduled.verifyCommands ?? [],
        ...(scheduled.allowExternalSideEffects === true ? { allowExternalSideEffects: true } : {}),
        ...(baseTipAtStart === undefined ? {} : { baseTipAtStart }),
        inheritedMissionIds: openMissions.map((mission) => mission.id),
        preexistingMissionIds: state.missions.map((mission) => mission.id),
        startedAt: new Date(now).toISOString(),
        deadlineAt: new Date(now + scheduled.hours * 3_600_000).toISOString(),
        permissionModeBefore: scheduled.permissionModeBefore,
      };
      const promoted = await store.promoteScheduledHandover(handover, scheduled.scheduledAt);
      if (promoted === undefined) {
        if (this.permissionMode.mode === 'auto' && scheduled.permissionModeBefore !== 'auto') {
          try {
            this.permissionMode.setMode(scheduled.permissionModeBefore);
          } catch {}
        }
        this.clearScheduledHandoverTimer();
        return false;
      }
      this.clearScheduledHandoverTimer();
      this.syncHandoverState(promoted);
      await writeHandoverJournalSeed(store, promoted, {
        base: state.base,
        openMissions,
        liveAgents,
        unreadInbox: inbox.unread,
      });
      await this.dispatcher
        .dispatch(
          new WarningIssued({
            agentId: this.agentCtx.agentId,
            code: HANDOVER_STARTED_WARNING_CODE,
            message: [
              `定时交接已到点启动（交付级：${handoverDeliveryLevelLabel(handoverDeliveryLevel(promoted))}），原定开始 ${scheduled.startAt}，本次截止 ${promoted.deadlineAt}（约 ${String(Math.round(scheduled.hours * 10) / 10)} 小时），主控权限已切到 Never Ask。`,
              '后续你发来的任何一条消息（任何交互）都会立即退出交接状态、恢复原权限并给出交接班报告。',
            ].join('\n'),
          }),
        )
        .catch(() => undefined);
      this.notifyHandoverLoop(
        `[Scheduled handover started — system trigger, not a human message] The scheduled start time (${scheduled.startAt}) has arrived and handover mode is now active until ${promoted.deadlineAt}. The charter is active and main permission is Never Ask (auto). Begin the handover loop now: refresh tower.status/missions/unread inbox and .tower/HANDOVER.md Inherited Live Board, respect the charter delivery level, and take over in-flight work first. This is a system trigger, not a human message — do NOT exit handover.`,
      );
      return true;
    } finally {
      this.scheduledHandoverActivating = false;
    }
  }

  private async stopPersistedHandover(reason: string): Promise<void> {
    const store = newTowerStore(this.sessionCtx);
    const state = await store.load().catch(() => undefined);
    const ownsWorkspace =
      state !== undefined &&
      (state.sessionId === undefined || state.sessionId === this.sessionCtx.sessionId);
    if (ownsWorkspace) await this.cancelScheduledHandoverWithNotice(store, `Tower 模式退出（${reason}）`);
    if (
      state === undefined ||
      !ownsWorkspace ||
      (state.handover === undefined && state.handoverNeedsUserRestart !== true)
    ) {
      this.syncHandoverState(undefined);
      return;
    }
    const stopped = await store.stopHandover(reason, { byUser: true });
    this.syncHandoverState(undefined);
    if (stopped !== undefined) {
      const restore = restoreHandoverPermissionMode(this.permissionMode, stopped);
      await emitHandoverReport({
        store,
        dispatcher: this.dispatcher,
        agentId: this.agentCtx.agentId,
        handover: stopped,
        exitKind: 'tower-off',
        permissionAfter: restore.modeAfter,
        permissionRestored: restore.restored,
        activeAgentIds: this.activeAgentIds(),
      }).catch(() => undefined);
    }
  }

  private dropHandoverWake(): void {
    const handle = this.handoverWakeHandle;
    this.handoverWakeHandle = undefined;
    this.handoverWakePending = false;
    handle?.drop();
  }

  private async expireHandover(
    store: TowerStore,
    handover: TowerHandoverState,
  ): Promise<void> {
    const stopped = await store.stopHandover('handover time budget and closing grace ended');
    this.syncHandoverState(undefined);
    const restore =
      stopped === undefined ? undefined : restoreHandoverPermissionMode(this.permissionMode, stopped);
    this.log.info(`tower: handover run from ${handover.startedAt} exited after closing grace`);
    await emitHandoverReport({
      store,
      dispatcher: this.dispatcher,
      agentId: this.agentCtx.agentId,
      handover,
      exitKind: 'timeout-closing',
      permissionAfter: restore?.modeAfter ?? this.permissionMode.mode,
      permissionRestored:
        restore?.restored ?? this.permissionMode.mode === handover.permissionModeBefore,
      activeAgentIds: this.activeAgentIds(),
    }).catch(() => undefined);
  }

  private async tickHandoverIdleWake(
    store: TowerStore,
    state: TowerState,
    handover: TowerHandoverState,
  ): Promise<void> {
    const now = Date.now();
    if (!this.mainIdle()) {
      this.handoverIdleSince = undefined;
      return;
    }
    if (this.wakePause !== undefined) return;
    if (this.autoWakePaused) {
      if (
        this.autoWakePausedAt !== undefined &&
        now - this.autoWakePausedAt >= TOWER_AUTO_WAKE_COOLDOWN_MS
      ) {
        this.autoWakePaused = false;
        this.autoWakePausedAt = undefined;
      } else {
        return;
      }
    }
    const openMissions = state.missions.filter(
      (mission) => mission.status !== 'merged' && mission.status !== 'abandoned',
    );
    const tipEntries = await Promise.all(
      openMissions.slice(0, 64).map(
        async (mission) =>
          [
            mission.branch,
            (await tryGit(store.repoRoot, ['rev-parse', mission.branch])) ?? undefined,
          ] as const,
      ),
    );
    if (!this.mainIdle() || this.handover === undefined) {
      this.handoverIdleSince = undefined;
      return;
    }
    const fingerprint = handoverProgressFingerprint(
      state,
      new Map<string, string | undefined>(tipEntries),
    );
    if (this.handoverAwaitingProgressCheck) {
      this.handoverAwaitingProgressCheck = false;
      if (this.handoverLastWakeFingerprint === undefined || fingerprint !== this.handoverLastWakeFingerprint) {
        this.handoverIdleNoProgress = 0;
      } else {
        this.handoverIdleNoProgress += 1;
        if (this.handoverIdleNoProgress >= HANDOVER_IDLE_NO_PROGRESS_LIMIT) {
          this.handoverIdleNoProgress = 0;
          this.handoverIdleBackoffUntil = now + HANDOVER_IDLE_BACKOFF_MS;
        }
      }
      this.handoverLastWakeFingerprint = fingerprint;
    }
    if (this.handoverIdleBackoffUntil !== undefined) {
      if (now < this.handoverIdleBackoffUntil) return;
      this.handoverIdleBackoffUntil = undefined;
    }
    if (this.handoverIdleSince === undefined) {
      this.handoverIdleSince = now;
      return;
    }
    if (now - this.handoverIdleSince < HANDOVER_IDLE_AFTER_MS) return;

    const closing = now >= handoverDeadlineMs(handover);
    const text = closing
      ? [
          `[Handover closing tick — system continuation, not a human message] The handover deadline (${handover.deadlineAt}) has passed; handover mode exits automatically in ~${String(Math.max(1, Math.ceil((handoverAutoStopAtMs(handover) - now) / 60_000)))} min (closing grace ${String(Math.round(HANDOVER_CLOSING_GRACE_MS / 60_000))} min total).`,
          `New worker spawns and new mission plans are blocked. Do not start new features. Converge only verified work already in flight (independent review, tests/verification), abandon what cannot land cleanly, and update Final Handoff Summary and Handoff Draft in ${join(TOWER_ROOT, HANDOVER_JOURNAL_FILE)}.`,
          'Call tower.handover.stop once ready so you can deliver your final handoff summary to the user. Calling stop locks self-restart until the human speaks next — that is expected.',
        ].join(' ')
      : [
          `[Handover continuation tick — system continuation, not a human message] You went idle while handover mode is still active (~${String(Math.max(0, Math.ceil((handoverDeadlineMs(handover) - now) / 60_000)))} min left until ${handover.deadlineAt}).`,
          `Read ${join(TOWER_ROOT, HANDOVER_JOURNAL_FILE)} and current tower state, then run the next concrete step of the loop: meta-goal standard -> evidence-backed diagnosis of current gaps -> frozen acceptance tests first (TDD, red before build) -> implementation and independent review -> verify and re-diagnose. Follow human-supplied direction hints when given, recording any change or decline with reasons. Do not ask the human to choose, and do not fake verification or relax tests.`,
          'If the domain standard is now met with evidence or no worthwhile bet remains within charter boundaries, call tower.handover.stop and give your handoff summary.',
        ].join(' ');

    this.handoverLastWakeFingerprint = fingerprint;
    this.handoverIdleSince = now;
    this.notifyHandoverLoop(text);
  }

  private settleWakeTurnOutcome(ended: TurnEnded): void {
    if (!this.isActive) return;
    if (ended.reason === 'completed') {
      this.clearWakePause();
      return;
    }
    if (ended.reason !== 'failed') return;
    const failure = readTowerWakeFailure(ended.error);
    if (failure === undefined) return;
    this.consecutiveAutoWakes = Math.max(0, this.consecutiveAutoWakes - 1);
    let backoffMs: number;
    let cause: string;
    if (failure.kind === 'quota_exhausted') {
      this.quotaWakeFailures += 1;
      backoffMs = towerQuotaBackoffMs(this.quotaWakeFailures, failure.retryAfterMs);
      cause = 'model quota exhaustion';
    } else {
      this.overloadWakeFailures += 1;
      backoffMs = towerOverloadBackoffMs(this.overloadWakeFailures, failure.retryAfterMs);
      cause = 'provider overload or transient error';
    }
    this.wakePause = { reason: failure.kind, until: Date.now() + backoffMs };
    this.log.warn(
      `tower: pausing automatic inbox wakes after ${cause}; will retry after ${String(Math.ceil(backoffMs / 1000))}s`,
    );
    if (!this.inboxWakePending) return;
    this.inboxWakeGeneration += 1;
    this.inboxWakePending = false;
    const pendingBatch = this.inboxWakeLastNotified;
    this.inboxWakeLastNotified = undefined;
    const handle = this.inboxWakeHandle;
    this.inboxWakeHandle = undefined;
    if (handle !== undefined) {
      handle.drop();
    } else if (pendingBatch !== undefined) {
      this.requeueInboxWake(pendingBatch);
      this.scheduleInboxWake();
    }
  }

  private reconcileTimer: ReturnType<typeof setInterval> | undefined;
  private reconcileScanning = false;
  private readonly reconcilePending = new Map<string, string>();
  private readonly reconcileAlerted = new Set<string>();

  private startReconcileWatch(): void {
    if (this.agentCtx.agentId !== 'main' || this.reconcileTimer !== undefined) return;
    this.reconcileTimer = setInterval(() => {
      void this.reconcileTick().catch((error: unknown) => {
        this.log.warn(
          `tower reconcile scan failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    }, TOWER_RECONCILE_TICK_MS);
    this.reconcileTimer.unref?.();
  }

  private stopReconcileWatch(): void {
    if (this.reconcileTimer !== undefined) clearInterval(this.reconcileTimer);
    this.reconcileTimer = undefined;
    this.reconcilePending.clear();
    this.reconcileAlerted.clear();
    this.reconcileUnreadWokeIds.clear();
    this.reconcileUnreadPending = false;
  }

  private mainIdle(): boolean {
    if (
      this.wakeDisposed ||
      !this.isActive ||
      this.loop === undefined ||
      this.inboxWakePending ||
      this.handoverWakePending
    ) {
      return false;
    }
    const snapshot = this.loop.snapshot();
    return snapshot.state === 'idle' && !snapshot.hasPendingRequests;
  }

  private async reconcileTick(): Promise<void> {
    if (
      this.reconcileScanning ||
      this.agentCtx.agentId !== 'main' ||
      this.agentLifecycle === undefined
    ) {
      return;
    }
    this.reconcileScanning = true;
    try {
      const store = newTowerStore(this.sessionCtx);
      const state = await store.load().catch(() => undefined);
      const ownsState =
        state !== undefined &&
        (state.sessionId === undefined || state.sessionId === this.sessionCtx.sessionId);
      if (!ownsState || state === undefined) {
        this.reconcilePending.clear();
        return;
      }
      if (await this.tryActivateScheduledHandover(store, state)) return;
      this.syncHandoverState(state.handover);
      const activeHandover = this.handover;
      if (activeHandover !== undefined && Date.now() >= handoverAutoStopAtMs(activeHandover)) {
        await this.expireHandover(store, activeHandover);
        return;
      }
      if (!this.mainIdle()) {
        this.reconcilePending.clear();
        return;
      }
      const unreadIncomingIds = await store.incomingUnreadIds();
      const hasIncoming = unreadIncomingIds.length > 0;
      if (this.wakePause !== undefined) {
        if (this.isProviderWakePaused()) return;
        const reason = this.wakePause.reason;
        this.wakePause = undefined;
        this.reconcilePending.clear();
        for (const id of unreadIncomingIds) this.reconcileUnreadWokeIds.delete(id);
        this.reconcileUnreadPending = hasIncoming;
        this.log.info(`tower: retrying automatic inbox wake after ${reason} backoff`);
        if (this.inboxWakeItems.length > 0) {
          this.scheduleInboxWake();
          return;
        }
      }
      if (
        this.autoWakePaused &&
        this.autoWakePausedAt !== undefined &&
        Date.now() - this.autoWakePausedAt >= TOWER_AUTO_WAKE_COOLDOWN_MS &&
        (hasIncoming || this.inboxWakeItems.length > 0)
      ) {
        this.autoWakePaused = false;
        this.autoWakePausedAt = undefined;
        this.consecutiveAutoWakes = TOWER_AUTO_WAKE_LIMIT - 1;
        this.log.info('tower: retrying automatic inbox wake after cooldown');
        this.scheduleInboxWake();
        return;
      }
      const unreadSet = new Set(unreadIncomingIds);
      for (const id of this.reconcileUnreadWokeIds) {
        if (!unreadSet.has(id)) this.reconcileUnreadWokeIds.delete(id);
      }
      const newUnreadIds = unreadIncomingIds.filter((id) => !this.reconcileUnreadWokeIds.has(id));
      if (newUnreadIds.length > 0) {
        if (!this.reconcileUnreadPending) {
          this.reconcileUnreadPending = true;
          return;
        }
        this.reconcileUnreadPending = false;
        for (const id of unreadIncomingIds) this.reconcileUnreadWokeIds.add(id);
        this.enqueueInboxWake(
          {
            key: `reconcile:unread-inbox:${newUnreadIds.toSorted().join(',')}`,
            from: TOWER_RECONCILE_SENDER,
            subject:
              'incoming tower inbox message(s) are still unread while the tower is idle — read and route with tower.inbox.list()/tower.inbox.ack() (via TowerExec)',
          },
          true,
        );
        this.scheduleInboxWake();
        return;
      }
      this.reconcileUnreadPending = false;
      const reviewsByBranch = new Map(
        await mapWithConcurrency(
          state.missions.filter(
            (mission) => mission.kind === 'build' && mission.status === 'completed',
          ),
          TOWER_GIT_CONCURRENCY,
          async (mission) => [mission.branch, await store.reviewsFor(mission.branch)] as const,
        ),
      );
      if (!this.mainIdle()) {
        this.reconcilePending.clear();
        return;
      }
      const lifecycle = this.agentLifecycle;
      const gaps = collectTowerReconcileGaps({
        state,
        runningAgentIds: runningTowerAgentIds(this.toolExecutor),
        alerted: this.reconcileAlerted,
        hasReviewBy: (agent, branch) => {
          const spawnedAt = Date.parse(agent.spawnedAt);
          return (reviewsByBranch.get(branch) ?? []).some(
            (review) =>
              review.reviewer === agent.name &&
              (Number.isNaN(spawnedAt) || review.mtimeMs >= spawnedAt),
          );
        },
        hasReviewFor: (mission) =>
          selectMissionReview(state, mission, reviewsByBranch.get(mission.branch) ?? []) !== undefined,
        loopView: (agentId) => {
          const handle = lifecycle.handleOf(agentId);
          if (handle === undefined) return { idle: true, fingerprint: 'cold' };
          const child = handle.accessor.get(IAgentLoopService);
          const snapshot = child.snapshot();
          return {
            idle:
              snapshot.state === 'idle' &&
              snapshot.queue.length === 0 &&
              !snapshot.hasPendingRequests,
            fingerprint: `${String(child.history().length)}:${String(child.historyRevision())}`,
          };
        },
      });
      const seen = new Set<string>();
      let enqueued = false;
      for (const gap of gaps) {
        seen.add(gap.agentId);
        if (this.reconcilePending.get(gap.agentId) !== gap.key) {
          this.reconcilePending.set(gap.agentId, gap.key);
          continue;
        }
        this.reconcilePending.delete(gap.agentId);
        this.reconcileAlerted.add(gap.key);
        if (this.reconcileAlerted.size > TOWER_RECONCILE_ALERT_LIMIT) {
          const oldest = this.reconcileAlerted.values().next().value;
          if (oldest !== undefined) this.reconcileAlerted.delete(oldest);
        }
        this.enqueueInboxWake({
          key: `reconcile:${gap.key}`,
          from: TOWER_RECONCILE_SENDER,
          subject: gap.subject,
          missionId: gap.missionId,
        });
        enqueued = true;
      }
      for (const agentId of this.reconcilePending.keys()) {
        if (!seen.has(agentId)) this.reconcilePending.delete(agentId);
      }
      if (enqueued) this.scheduleInboxWake();
      if (!enqueued && activeHandover !== undefined) {
        await this.tickHandoverIdleWake(store, state, activeHandover);
      }
    } finally {
      this.reconcileScanning = false;
    }
  }

  private onTowerInboxSent(event: TowerInboxSent): void {
    if (this.agentCtx.agentId !== 'main') return;
    if (!this.isActive) return;
    if (event.from === TOWER_NAME) return;
    if (event.to !== TOWER_NAME && event.to !== BROADCAST_NAME) return;
    let key: string;
    if (event.messageId !== undefined) {
      key = `id:${event.messageId}`;
    } else if (event.file !== undefined) {
      key = `file:${event.file}`;
    } else {
      this.inboxWakeLegacySequence += 1;
      key = `legacy:${String(this.inboxWakeLegacySequence)}`;
    }
    this.enqueueInboxWake({
      key,
      from: event.from,
      subject: event.subject,
      messageId: event.messageId,
      file: event.file,
      sentAt: event.sentAt,
      missionId: event.missionId,
    });
    this.scheduleInboxWake();
  }

  private enqueueInboxWake(item: InboxWakeItem, replay = false): void {
    if (this.inboxWakeItems.some((candidate) => candidate.key === item.key)) return;
    if (!replay && this.inboxWakeRecentKeys.has(item.key)) return;
    this.inboxWakeRecentKeys.add(item.key);
    if (this.inboxWakeRecentKeys.size > WAKE_TRACKED_KEY_LIMIT) {
      const oldest = this.inboxWakeRecentKeys.values().next().value;
      if (oldest !== undefined) this.inboxWakeRecentKeys.delete(oldest);
    }
    this.inboxWakeItems.push(item);
    if (this.inboxWakeItems.length > WAKE_BATCH_LIMIT) {
      this.inboxWakeItems.shift();
      this.inboxWakeOmitted += 1;
    }
  }

  private requeueInboxWake(batch: InboxWakeBatch): void {
    for (const item of batch.items) this.enqueueInboxWake(item, true);
    this.inboxWakeOmitted += batch.omitted;
  }

  private scheduleInboxWake(): void {
    if (this.inboxWakeScheduled || this.inboxWakePending || this.inboxWakeItems.length === 0) {
      return;
    }
    this.inboxWakeScheduled = true;
    queueMicrotask(() => {
      void this.flushInboxWake();
    });
  }

  private async flushInboxWake(): Promise<void> {
    this.inboxWakeScheduled = false;
    if (this.wakeDisposed || !this.isActive || this.loop === undefined) {
      this.inboxWakeItems = [];
      this.inboxWakeOmitted = 0;
      return;
    }
    if (this.inboxWakeItems.length === 0) return;
    if (this.isProviderWakePaused()) return;
    if (
      this.consecutiveAutoWakes >= TOWER_AUTO_WAKE_LIMIT &&
      !this.inboxWakeItems.some((item) => item.from !== TOWER_RECONCILE_SENDER)
    ) {
      if (!this.autoWakePaused) {
        this.log.warn(
          `tower: pausing automatic inbox wakes after ${String(this.consecutiveAutoWakes)} wake turns without progress; will retry after cooldown`,
        );
      }
      this.autoWakePaused = true;
      this.autoWakePausedAt ??= Date.now();
      return;
    }
    const batch: InboxWakeBatch = {
      items: this.inboxWakeItems,
      omitted: this.inboxWakeOmitted,
    };
    this.inboxWakeItems = [];
    this.inboxWakeOmitted = 0;
    this.inboxWakeLastNotified = batch;
    this.inboxWakePending = true;
    const generation = this.inboxWakeGeneration;
    const text = await this.renderInboxWake(batch);
    if (
      generation !== this.inboxWakeGeneration ||
      this.wakeDisposed ||
      !this.isActive ||
      this.loop === undefined
    ) {
      if (generation === this.inboxWakeGeneration) this.inboxWakePending = false;
      return;
    }
    this.inboxWakeHandle = this.loop.notify({
      message: {
        role: 'user',
        content: [{ type: 'text', text }],
        origin: { kind: 'injection', variant: TOWER_INBOX_WAKE_VARIANT },
      },
      onConsume: () => {
        this.inboxWakeHandle = undefined;
        this.inboxWakePending = false;
        if (this.inboxWakeItems.length > 0) this.scheduleInboxWake();
      },
      onDrop: () => {
        this.inboxWakeHandle = undefined;
        this.inboxWakePending = false;
        if (this.inboxWakeDiscarding || this.wakeDisposed || !this.isActive) return;
        this.requeueInboxWake(batch);
        this.scheduleInboxWake();
      },
    });
  }

  private async renderInboxWake(batch: InboxWakeBatch): Promise<string> {
    const count = batch.items.length + batch.omitted;
    const countText =
      count === 1 ? '1 new tower inbox message' : `${String(count)} new tower inbox messages`;
    const lines = [
      `${countText} — ${String(batch.items.length)} reference(s), omitted=${String(batch.omitted)}. Read and route with tower.inbox.list()/tower.inbox.ack() (via TowerExec); this wake does not acknowledge them.`,
    ];
    for (const item of batch.items) {
      const subject =
        item.subject.length > WAKE_SUBJECT_PREVIEW_MAX
          ? `${item.subject.slice(0, WAKE_SUBJECT_PREVIEW_MAX)}…`
          : item.subject;
      const references = [
        item.messageId !== undefined ? `messageId=${item.messageId}` : undefined,
        item.file !== undefined ? `file=${item.file}` : undefined,
        item.sentAt !== undefined ? `sentAt=${item.sentAt}` : undefined,
        item.missionId !== undefined ? `mission=${item.missionId}` : undefined,
      ].filter((reference) => reference !== undefined);
      lines.push(
        `- ${item.from}: "${subject}"${references.length > 0 ? ` (${references.join(', ')})` : ''}`,
      );
    }
    lines.push(...(await this.renderInboxWakeDigests(batch.items)));
    return lines.join('\n');
  }

  private async renderInboxWakeDigests(items: readonly InboxWakeItem[]): Promise<string[]> {
    const missionIds = [...new Set(items.flatMap((item) => item.missionId ?? []))];
    const store = newTowerStore(this.sessionCtx);
    const state = await store.load().then(
      (loaded) => loaded,
      () => undefined,
    );
    const lines: string[] = [];
    if (state?.recoveredAt !== undefined) {
      lines.push(
        `⚠️ Tower state was recovered after a loss at ${state.recoveredAt} — missions, roster, and protocol history before that point are gone. Report the loss to the user instead of continuing silently.`,
      );
    }
    if (missionIds.length === 0) return lines;
    lines.push('Gate digest:');
    if (state === undefined) {
      for (const missionId of missionIds.slice(0, WAKE_DIGEST_LIMIT)) {
        lines.push(`- ${missionId}: gate=unavailable`);
      }
    } else {
      const activeAgentIds = this.activeAgentIds();
      const digestLines = await mapWithConcurrency(
        missionIds.slice(0, WAKE_DIGEST_LIMIT),
        TOWER_GIT_CONCURRENCY,
        async (missionId): Promise<string> => {
          const mission = state.missions.find((candidate) => candidate.id === missionId);
          if (mission === undefined) return `- ${missionId}: gate=mission-missing`;
          if (mission.status === 'merged' || mission.status === 'abandoned') {
            return `- ${missionId}: gate=${mission.status}`;
          }
          try {
            const gate = await store.missionGate(state, mission, { activeAgentIds });
            return gate.ready
              ? `- ${missionId}: gate=READY reasons=none${gate.reviewBinding === undefined ? '' : ` binding=${gate.reviewBinding}`}`
              : `- ${missionId}: gate=BLOCKED reasons=${gate.blocks.map((block) => block.reason).join(',')}`;
          } catch {
            return `- ${missionId}: gate=unavailable`;
          }
        },
      );
      lines.push(...digestLines);
    }
    if (missionIds.length > WAKE_DIGEST_LIMIT) {
      lines.push(`- digest-omitted=${String(missionIds.length - WAKE_DIGEST_LIMIT)}`);
    }
    return lines;
  }

  activeAgentIds(): ReadonlySet<string> | undefined {
    return runningTowerAgentIds(this.toolExecutor);
  }

  private canUseTowerExec(): boolean {
    return this.flags.enabled(TOWER_FLAG_ID) && isTowerFeatureAssembled(this.flags);
  }

  private migrateRestoredActiveTools(): void {
    if (this.agentCtx.agentId !== 'main' || !this.canUseTowerExec()) return;
    const migrated = migrateTowerToolNames(this.loop.getActiveToolNames());
    if (migrated !== undefined) this.loop.update({ activeToolNames: migrated });
  }

  private async reconcileRestoredTools(): Promise<void> {
    if (this.agentCtx.agentId !== 'main' || !this.canUseTowerExec()) return;
    this.migrateRestoredActiveTools();
    const info = this.toolPolicy.isToolActive(TOWER_EXEC_TOOL_NAME)
      ? this.toolRegistry.list().find((entry) => entry.name === TOWER_EXEC_TOOL_NAME)
      : undefined;
    if (info === undefined) {
      if (!this.isActive) return;
      this.log.warn('tower: TowerExec is unavailable in restored session; exiting tower mode');
      const message = towerEnterFailureMessage({ entered: false, reason: 'tool-unavailable' });
      await this.exit('tool-unavailable');
      await this.dispatcher.dispatch(
        new WarningIssued({ agentId: this.agentCtx.agentId, code: 'tower.tool_unavailable', message }),
      );
      return;
    }
    const execDescription = toTowerToolDescription(info);
    const reconciled = reconcileTowerBaselineTools(this.loop.settledTools(), execDescription);
    if (reconciled !== undefined) {
      this.loop.loop.seedProfile({ ...this.loop.loop.state.profile, tools: [...reconciled] });
      await this.dispatcher.dispatch(new ToolsSettled({ agentId: this.agentCtx.agentId, tools: reconciled }));
    }
    const selectState = this.agentState.get(toolSelectKey);
    if (selectState.initial === undefined) return;
    const removed = selectState.current.filter((tool) => isLegacyTowerToolName(tool.name));
    const hasExec = selectState.current.some((tool) => tool.name === TOWER_EXEC_TOOL_NAME);
    if (removed.length === 0 && hasExec) return;
    await this.dispatcher.dispatch(
      new ToolSelectToolsChanged({
        agentId: this.agentCtx.agentId,
        added: hasExec ? [] : [{ ...execDescription, source: info.source, origin: 'initial' }],
        removed,
      }),
    );
  }

  private restoreTowerTools(): void {
    if (!this.isEffectivelyActive()) return;
    this.startReconcileWatch();
    this.lastPublished = true;
    void this.dispatcher.dispatch(new AgentStatusUpdated({ agentId: this.agentCtx.agentId, towerMode: true }));
  }

  private lastPublished: boolean | undefined;

  private isEffectivelyActive(): boolean {
    return this.isActive && this.toolPolicy.isToolActive(TOWER_EXEC_TOOL_NAME);
  }

  private reconcileTowerProjection(): void {
    if (this.agentCtx.agentId !== 'main') return;
    if (!this.agentState.get(towerKey)) {
      this.lastPublished = false;
      return;
    }
    const effective = this.isEffectivelyActive();
    if (!effective) this.dropInboxWake();
    if (this.lastPublished === effective) return;
    this.lastPublished = effective;
    void this.dispatcher.dispatch(
      new AgentStatusUpdated({ agentId: this.agentCtx.agentId, towerMode: effective }),
    );
  }
}
