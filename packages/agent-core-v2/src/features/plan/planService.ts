import * as posixPath from 'node:path/posix';
import * as win32Path from 'node:path/win32';

import { createHash, randomUUID } from 'node:crypto';

import { ref, type LiveRef } from '#/_base/di/instantiation';
import { type IDisposable } from '#/_base/di/lifecycle';
import { Service } from '#/_base/di/service';
import { Error2, ErrorCodes } from '#/errors';
import { generateHeroSlug } from '#/_base/utils/hero-slug';
import type { ToolStartingDecision } from '@moonshot-ai/core/tool/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentModeMutexService } from '#/agent/modeMutex/modeMutex';
import {
  IAgentPermissionGate,
  type ToolAuthorizationDecision,
} from '#/agent/permissionGate/permissionGate';
import { toPermissionPolicyContext } from '#/agent/permissionPolicy/context';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { PlanModeInjection } from '#/features/plan/injection/planModeInjection';
import { IHostEnvironment } from '#/os/interface/hostEnvironment';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import {
  denyToolExecution,
  IAgentToolApprovalService,
} from '#/agent/toolApproval/toolApproval';
import { IAgentToolExecutorService, type AgentToolDecisionContext } from '#/agent/toolExecutor/toolExecutor';
import { rejectToolCall } from '#/agent/toolExecutor/toolResult';
import { toolExecutionMetadata } from '#/agent/toolExecutor/toolPrepared';
import { IEventBus } from '#/app/event/eventBus';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { isHostFsNotFound } from '#/os/interface/hostFsErrors';
import { IBlobStore } from '#/persistence/interface/blobStore';
import { realpathExistingPrefix } from '#/environment/environment';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { AgentStatusUpdated } from '#/features/usage/agent/usageEvents';
import { ContextUndone } from '#/agent/undo/undoService';
import type { ToolFileAccess } from '#/tool/toolContract';
import {
  IAgentPlanService,
  type PlanData,
  type PlanFileTarget,
} from './plan';
import { ExitPlanModeReview } from './exitPlanModeReview';
import {
  PlanModeCancel,
  PlanModeEnter,
  PlanModeExit,
  planKey,
  PlanRevision,
} from './planOps';

export class AgentPlanService extends Service implements IAgentPlanService {
  declare readonly _serviceBrand: undefined;

  private readonly review: ExitPlanModeReview;

  constructor(
    @IAgentLoopService private readonly context: IAgentLoopService,
    @IHostEnvironment private readonly hostEnvironment: IHostEnvironment,
    @IHostFileSystem private readonly hostFs: IHostFileSystem,
    @IBlobStore private readonly blobs: IBlobStore,
    @IAgentReminderService reminder: IAgentReminderService,
    @IEventBus eventBus: IEventBus,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IAgentScopeContext private readonly agentCtx: IAgentScopeContext,
    @ISessionContext private readonly sessionCtx: ISessionContext,
    @IAgentToolExecutorService toolExecutor: IAgentToolExecutorService,
    @IAgentPermissionGate permissionGate: IAgentPermissionGate,
    @IAgentToolApprovalService private readonly toolApproval: IAgentToolApprovalService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IAgentStateService private readonly agentState: IAgentStateService,
    @ref(IAgentModeMutexService) private readonly modeMutex: LiveRef<IAgentModeMutexService>,
    @ref(IAgentLifecycleService) private readonly agentLifecycle?: LiveRef<IAgentLifecycleService>,
  ) {
    super();
    this.agentState.contributeState(planKey);

    this.review = new ExitPlanModeReview(this, this.toolApproval, telemetry);

    this._register(
      this.dispatcher.afterRestore('plan', () => {
        this.restoreTelemetryMode();
      }),
    );
    this._register(
      eventBus.subscribe(ContextUndone, () => {
        this.restoreTelemetryMode();
        void this.dispatcher.dispatch(
          new AgentStatusUpdated({ agentId: this.agentCtx.agentId, planMode: this.isActive }),
        );
      }),
    );

    this._register(new PlanModeInjection(reminder, this, this.context, agentState));
    this._register(this.registerPlanGuard(toolExecutor));
    this._register(permissionGate.registerAuthorization((decisionContext) => this.authorizeToolExecution(decisionContext)));
  }

  private registerPlanGuard(toolExecutor: IAgentToolExecutorService): IDisposable {
    return toolExecutor.registerHook({
      starting: (context) => this.guardToolExecution(context),
    });
  }

  private async guardToolExecution(
    context: AgentToolDecisionContext,
  ): Promise<ToolStartingDecision | void> {
    const toolName = context.call.name;
    if (this.agentCtx.agentId !== MAIN_AGENT_ID) {
      if (!this.isMainAgentInPlanMode()) return undefined;
      if (toolName === 'Write' || toolName === 'Edit') {
        return rejectToolCall(
          context,
          denyToolExecution(
            this.toolApproval.formatDenyMessage(
              'Plan mode is active on the main agent. Subagents are read-only until the main agent exits plan mode via ExitPlanMode.',
            ),
          ),
        );
      }
      if (toolName === 'TaskStop') {
        return rejectToolCall(
          context,
          denyToolExecution(
            this.toolApproval.formatDenyMessage(
              'TaskStop is not available while plan mode is active on the main agent.',
            ),
          ),
        );
      }
      if (toolName === 'CronCreate' || toolName === 'CronDelete') {
        return rejectToolCall(
          context,
          denyToolExecution(
            this.toolApproval.formatDenyMessage(
              `${toolName} is not available while plan mode is active on the main agent.`,
            ),
          ),
        );
      }
      return undefined;
    }

    const plan = await this.status();
    if (plan === null) return undefined;

    if (toolName === 'Write' || toolName === 'Edit') {
      const target = this.planFileTarget(plan.id);
      if (target !== undefined && (await this.writesOnlyPlanFile(context, target))) return undefined;
      return rejectToolCall(
        context,
        denyToolExecution(this.toolApproval.formatDenyMessage(planModeWriteDeniedMessage(plan.path))),
      );
    }

    if (toolName === 'TaskStop') {
      return rejectToolCall(
        context,
        denyToolExecution(
          this.toolApproval.formatDenyMessage(
            'TaskStop is not available in plan mode. Call ExitPlanMode to exit plan mode before stopping a background task.',
          ),
        ),
      );
    }

    if (toolName === 'CronCreate' || toolName === 'CronDelete') {
      return rejectToolCall(
        context,
        denyToolExecution(
          this.toolApproval.formatDenyMessage(
            `${toolName} is not available in plan mode because it would mutate scheduled work that runs after plan exit. Call ExitPlanMode first.`,
          ),
        ),
      );
    }

    return undefined;
  }

  private async authorizeToolExecution(
    context: AgentToolDecisionContext,
  ): Promise<ToolAuthorizationDecision | void> {
    const plan = await this.status();
    if (plan === null) return undefined;
    const toolName = context.call.name;

    if (toolName === 'ExitPlanMode') {
      const decision = await this.review.requestApproval(toPermissionPolicyContext(context));
      if (decision?.kind === 'deny') return decision;
      if (decision?.executionMetadata !== undefined) {
        return { kind: 'approve', final: true, executionMetadata: decision.executionMetadata };
      }
      return undefined;
    }

    if (toolName !== 'Write' && toolName !== 'Edit') return undefined;
    const target = this.planFileTarget(plan.id);
    if (target !== undefined && (await this.writesOnlyPlanFile(context, target))) {
      return { kind: 'approve', final: true };
    }
    return undefined;
  }

  private get isActive(): boolean {
    return this.agentState.get(planKey).active;
  }

  private isMainAgentInPlanMode(): boolean {
    const main = this.agentLifecycle?.current?.handleOf(MAIN_AGENT_ID);
    return main?.accessor.get(IAgentStateService).get(planKey).active === true;
  }

  private restoreTelemetryMode(): void {
    this.telemetry.setContext({ mode: this.isActive ? 'plan' : 'agent' });
  }

  private createPlanId(): string {
    return generateHeroSlug(randomUUID(), new Set());
  }

  async enter(id = this.createPlanId(), createFile = false): Promise<void> {
    if (this.agentCtx.agentId !== MAIN_AGENT_ID) {
      throw new Error2(
        ErrorCodes.SESSION_PLAN_MODE_INVALID,
        'Plan mode is only available to the main agent',
      );
    }
    if (this.isActive) {
      throw new Error2(ErrorCodes.SESSION_PLAN_MODE_INVALID, 'Already in plan mode');
    }
    const target = this.planFileTarget(id);
    let enterRecorded = false;
    try {
      if (target !== undefined) {
        await this.ensurePlanDirectory(target);
      }
      await this.modeMutex.current?.beforePlanEnter();
      await this.dispatcher.dispatch(new PlanModeEnter({ agentId: this.agentCtx.agentId, id }));
      this.telemetry.setContext({ mode: 'plan' });
      enterRecorded = true;
      if (createFile && target !== undefined) {
        await this.writeEmptyPlanFile(target);
      }
    } catch (error) {
      if (enterRecorded) {
        this.cancel(id);
      }
      throw error;
    }
  }

  cancel(id?: string): void {
    void this.dispatcher.dispatch(new PlanModeCancel({ agentId: this.agentCtx.agentId, id }));
    this.telemetry.setContext({ mode: 'agent' });
  }

  async clear(): Promise<void> {
    const state = this.agentState.get(planKey);
    if (!state.active || state.id === undefined) return;
    const target = this.planFileTarget(state.id);
    if (target === undefined) return;
    await this.writeEmptyPlanFile(target);
  }

  exit(id?: string): void {
    void this.dispatcher.dispatch(new PlanModeExit({ agentId: this.agentCtx.agentId, id }));
    this.telemetry.setContext({ mode: 'agent' });
  }

  async recordRevision(): Promise<void> {
    const state = this.agentState.get(planKey);
    if (!state.active || state.id === undefined) return;
    const id = state.id;
    const target = this.planFileTarget(id);
    if (target === undefined) return;
    const content = await target.fs.readText(target.path);
    const bytes = Buffer.from(content, 'utf8');
    const version = (state.revisionCount?.[id] ?? 0) + 1;
    const scope = this.agentCtx.scope();
    const key = `plan/${id}/v${version}.md`;
    await this.blobs.put(scope, key, bytes);
    await this.dispatcher.dispatch(
      new PlanRevision({
        agentId: this.agentCtx.agentId,
        id,
        version,
        key,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        bytes: bytes.byteLength,
      }),
    );
  }

  async status(): Promise<PlanData> {
    const state = this.agentState.get(planKey);
    if (!state.active || state.id === undefined) return null;
    const target = this.planFileTarget(state.id);
    if (target === undefined) {
      return { id: state.id, content: '', path: null };
    }
    let content = '';
    try {
      content = await target.fs.readText(target.path);
    } catch (error) {
      if (!isHostFsNotFound(error)) throw error;
    }
    return {
      id: state.id,
      content,
      path: target.path,
    };
  }

  async resolveFile(path: string, operation: 'read' | 'write' = 'write'): Promise<PlanFileTarget | undefined> {
    if (path.includes('\0')) return undefined;
    const state = this.agentState.get(planKey);
    if (state.active && state.id !== undefined) {
      const target = this.planFileTarget(state.id);
      if (target.environmentPath.isAbsolute(path) && await this.isPlanFilePath(target, path)) return target;
    }
    if (operation !== 'read') return undefined;
    const target = this.planFileTarget('');
    if (!target.environmentPath.isAbsolute(path)) return undefined;
    const name = target.environmentPath.relative(target.environmentPath.dirname(target.path), path);
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/i.test(name)) return undefined;
    return this.planFileTarget(name.slice(0, -3));
  }

  private planFileTarget(id: string): PlanFileTarget {
    const environmentPath = this.hostEnvironment.pathClass === 'win32' ? win32Path : posixPath;
    const directory = environmentPath.join(this.sessionCtx.sessionDir, 'agents', this.agentCtx.agentId, 'plans');
    return {
      fs: this.hostFs,
      environmentPath: { ...environmentPath, separator: environmentPath.sep, delimiter: environmentPath.delimiter },
      pathClass: this.hostEnvironment.pathClass,
      path: environmentPath.join(directory, `${id}.md`),
    };
  }

  private async writesOnlyPlanFile(
    context: AgentToolDecisionContext,
    target: PlanFileTarget,
  ): Promise<boolean> {
    const execution = toolExecutionMetadata(context.prepared, context.call.name);
    if (execution === undefined) return false;
    const writeAccesses = (execution.accesses ?? []).filter(
      (access): access is ToolFileAccess =>
        access.kind === 'file' &&
        (access.operation === 'write' || access.operation === 'readwrite'),
    );
    if (writeAccesses.length === 0) return false;
    for (const access of writeAccesses) {
      if (await this.isPlanFilePath(target, access.path)) continue;
      return false;
    }
    return true;
  }

  private async isPlanFilePath(target: PlanFileTarget, path: string): Promise<boolean> {
    const normalize = (value: string): string => {
      const normalized = (target.pathClass === 'win32' ? win32Path : posixPath).normalize(value);
      return target.pathClass === 'win32' ? normalized.toLowerCase() : normalized;
    };
    if (normalize(path) === normalize(target.path)) return true;
    const [accessReal, planReal] = await Promise.all([
      canonicalizeExistingPrefix(target, path),
      canonicalizeExistingPrefix(target, target.path),
    ]);
    return normalize(accessReal) === normalize(planReal);
  }

  private async writeEmptyPlanFile(target: PlanFileTarget): Promise<void> {
    await this.ensurePlanDirectory(target);
    await target.fs.writeText(target.path, '');
  }

  private async ensurePlanDirectory(target: PlanFileTarget): Promise<void> {
    await target.fs.mkdir(target.environmentPath.dirname(target.path), { recursive: true });
  }
}

async function canonicalizeExistingPrefix(target: PlanFileTarget, path: string): Promise<string> {
  try {
    return await realpathExistingPrefix(target.fs, target.environmentPath, path, isHostFsNotFound);
  } catch {
    return path;
  }
}

function planModeWriteDeniedMessage(planFilePath: string | null): string {
  const target =
    planFilePath === null || planFilePath.length === 0
      ? '(no plan file selected yet)'
      : planFilePath;
  return (
    `Plan mode is active. You may only write to the current plan file: ${target}. ` +
    'Call ExitPlanMode to exit plan mode before editing other files.'
  );
}

export { AgentPlanService as Plan };
