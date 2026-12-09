import { IInstantiationService, type ServicesAccessor } from '#/_base/di/instantiation';
import { Disposable, toDisposable, type IDisposable } from '#/_base/di/lifecycle';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { ILogService } from '#/_base/log/log';
import { IAgentContextMemoryService } from '#/agent/contextMemory/contextMemory';
import { IAgentProfileService } from '#/agent/profile/profile';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import type { AnyAgentTool } from '#/agent/toolRegistry/toolContribution';
import {
  IAgentToolRegistryService,
  type ToolRegistration,
} from '#/agent/toolRegistry/toolRegistry';
import { IFlagService } from '#/app/flag/flag';
import { LifecycleScope } from '#/app/scopes';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionToolPolicy } from '#/session/sessionToolPolicy/sessionToolPolicy';
import type { ToolCall } from '@moonshot-ai/core/llm/message';
import { IEventDispatcher } from '#/state/eventDispatcher';

import { CoordinatorRoundBudget } from '../bunny/roundBudget';
import { ISuperAgentService } from '../execution/superAgentService';
import { SUPERAGENT_FLAG_ID } from '../flag';
import { IAgentSuperAgentModeService, type SuperAgentModeEnterResult } from './superAgentMode';
import { isSuperAgentFeatureAssembled } from './superAgentModeAssembled';
import {
  SuperAgentModeInjection,
  type SuperAgentModeState,
} from './superAgentModeInjection';
import { SuperAgentModeEnter, SuperAgentModeExit, superAgentModeKey } from './superAgentModeOps';
import {
  SUPERAGENT_MODE_ALLOWED_TOOLS,
  SUPERAGENT_MODE_TOOL_CONTRIBUTIONS,
  SUPERAGENT_MODE_TOOL_NAMES,
  superAgentModeDenialReason,
} from './superAgentModeTools';

function detailOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class AgentSuperAgentModeService extends Disposable implements IAgentSuperAgentModeService {
  declare readonly _serviceBrand: undefined;

  private readonly registrations = new Map<string, ToolRegistration>();
  private readonly addedTools: string[] = [];
  private applied = false;
  private guard: IDisposable | undefined;
  private roundBudgetGuard: IDisposable | undefined;
  private readonly roundBudget = new CoordinatorRoundBudget();
  private readonly stepIds = new WeakMap<readonly ToolCall[], number>();
  private nextStepId = 1;
  private readonly injection: SuperAgentModeInjection;

  constructor(
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IAgentStateService private readonly agentState: IAgentStateService,
    @IAgentToolPolicyService private readonly toolPolicy: IAgentToolPolicyService,
    @IAgentToolExecutorService private readonly toolExecutor: IAgentToolExecutorService,
    @IAgentProfileService private readonly profile: IAgentProfileService,
    @IAgentScopeContext private readonly agentCtx: IAgentScopeContext,
    @ISessionContext private readonly sessionCtx: ISessionContext,
    @IFlagService private readonly flags: IFlagService,
    @IInstantiationService private readonly instantiation: IInstantiationService,
    @IAgentToolRegistryService private readonly toolRegistry: IAgentToolRegistryService,
    @IAgentReminderService private readonly reminder: IAgentReminderService,
    @IAgentContextMemoryService context: IAgentContextMemoryService,
    @ISessionToolPolicy private readonly sessionToolPolicy: ISessionToolPolicy,
    @ILogService private readonly log: ILogService,
  ) {
    super();
    this.agentState.contributeState(superAgentModeKey);
    this.injection = new SuperAgentModeInjection(reminder, this, context, () => this.modeState());
    this._register(this.injection);
    this._register(
      toDisposable(() => {
        this.unregisterTools();
        this.clearGuard();
      }),
    );
    this._register(
      this.dispatcher.hooks.onDidRestore.register('superagent-mode', async (_ctx, next) => {
        if (this.isActive) await this.restoreMode();
        await next();
      }),
    );
  }

  get isActive(): boolean {
    return this.agentCtx.agentId === MAIN_AGENT_ID && this.agentState.get(superAgentModeKey);
  }

  async enter(): Promise<SuperAgentModeEnterResult> {
    if (this.agentCtx.agentId !== MAIN_AGENT_ID) {
      return { entered: false, reason: 'not-main-agent' };
    }
    if (!this.flags.enabled(SUPERAGENT_FLAG_ID)) {
      return { entered: false, reason: 'experiment-off' };
    }
    if (!isSuperAgentFeatureAssembled(this.flags)) {
      return { entered: false, reason: 'feature-not-assembled' };
    }
    if (this.isActive) return { entered: true };
    if (!this.toolsAvailable()) return { entered: false, reason: 'tools-disabled' };
    const superAgent = this.resolveSuperAgent();
    if (superAgent === undefined) {
      return { entered: false, reason: 'runtime-unavailable' };
    }
    try {
      await superAgent.ensureStarted();
    } catch {
      return { entered: false, reason: 'runtime-unavailable' };
    }
    try {
      await this.applyMode();
    } catch (error) {
      this.rollbackMode();
      throw error;
    }
    void this.dispatcher
      .dispatch(
        new SuperAgentModeEnter({
          agentId: this.agentCtx.agentId,
          sessionId: this.sessionCtx.sessionId,
        }),
      )
      .catch((error: unknown) => {
        this.log.error('superagent mode could not dispatch its enter event', {
          error: detailOf(error),
        });
      });
    return { entered: true };
  }

  async exit(): Promise<void> {
    if (!this.applied && !this.agentState.get(superAgentModeKey)) return;
    await this.releaseMode();
    this.dispatchExit();
  }

  private resolveSuperAgent(): ISuperAgentService | undefined {
    try {
      return this.instantiation.invokeFunction((accessor: ServicesAccessor) =>
        accessor.get(ISuperAgentService),
      );
    } catch {
      return undefined;
    }
  }

  private modeState(): SuperAgentModeState | undefined {
    const superAgent = this.resolveSuperAgent();
    if (superAgent === undefined) return undefined;
    let counts: SuperAgentModeState['counts'];
    try {
      counts = superAgent.status().tickets;
    } catch {
      return undefined;
    }
    let views: SuperAgentModeState['views'] = [];
    try {
      views = superAgent.tickets({ limit: 50 });
    } catch {
      views = [];
    }
    let spaces: SuperAgentModeState['spaces'] = [];
    try {
      spaces = superAgent.spaces().map((view) => ({
        id: view.space.id,
        name: view.space.name,
        open: view.counts.open,
      }));
    } catch {
      spaces = [];
    }
    return { counts, views, spaces };
  }

  private toolsAvailable(): boolean {
    const data = this.profile.data();
    const activeToolNames =
      data.activeToolNames === undefined
        ? undefined
        : [...new Set([...data.activeToolNames, ...SUPERAGENT_MODE_TOOL_NAMES])];
    return SUPERAGENT_MODE_TOOL_NAMES.every((name) =>
      this.toolPolicy.isToolActiveForProfile(
        { tools: activeToolNames, disallowedTools: data.disallowedTools },
        name,
      ),
    );
  }

  private async applyMode(): Promise<void> {
    this.registerTools();
    this.activateProfileTools();
    this.installGuard();
    await this.toolPolicy.setSessionAllowedTools(SUPERAGENT_MODE_ALLOWED_TOOLS);
    this.applied = true;
  }

  private async releaseMode(): Promise<void> {
    await this.clearAllowedTools();
    this.rollbackMode();
  }

  private rollbackMode(): void {
    this.applied = false;
    this.injection.reset();
    this.unregisterTools();
    this.deactivateProfileTools();
    this.clearGuard();
  }

  private async restoreMode(): Promise<void> {
    if (!this.flags.enabled(SUPERAGENT_FLAG_ID) || !isSuperAgentFeatureAssembled(this.flags)) {
      await this.abandonMode();
      return;
    }
    this.registerTools();
    this.activateProfileTools();
    this.installGuard();
    this.applied = true;
    try {
      await this.toolPolicy.setSessionAllowedTools(SUPERAGENT_MODE_ALLOWED_TOOLS);
    } catch (error) {
      this.log.warn('superagent mode could not restore the session tool allowlist', {
        error: detailOf(error),
      });
    }
  }

  private async abandonMode(): Promise<void> {
    this.rollbackMode();
    try {
      await this.clearAllowedTools();
    } catch (error) {
      this.log.error(
        'superagent mode could not clear the persisted session tool allowlist while leaving the mode',
        { error: detailOf(error) },
      );
    }
    this.dispatchExit();
  }

  private async clearAllowedTools(): Promise<void> {
    try {
      await this.toolPolicy.setSessionAllowedTools([]);
    } catch (error) {
      this.log.warn(
        'superagent mode could not clear the session tool allowlist through the agent policy; retrying on the session policy',
        { error: detailOf(error) },
      );
      await this.sessionToolPolicy.setAllowedTools([]);
    }
  }

  private dispatchExit(): void {
    void this.dispatcher
      .dispatch(new SuperAgentModeExit({ agentId: this.agentCtx.agentId }))
      .catch((error: unknown) => {
        this.log.error('superagent mode could not dispatch its exit event', {
          error: detailOf(error),
        });
      });
  }

  private activateProfileTools(): void {
    this.addedTools.length = 0;
    const active = this.profile.data().activeToolNames ?? [];
    for (const name of SUPERAGENT_MODE_TOOL_NAMES) {
      if (active.includes(name)) continue;
      this.profile.addActiveTool(name);
      this.addedTools.push(name);
    }
  }

  private deactivateProfileTools(): void {
    for (const name of this.addedTools) this.profile.removeActiveTool(name);
    this.addedTools.length = 0;
  }

  private registerTools(): void {
    this.instantiation.invokeFunction((accessor: ServicesAccessor) => {
      for (const tool of SUPERAGENT_MODE_TOOL_CONTRIBUTIONS) {
        if (this.registrations.has(tool.name)) continue;
        let resolved: AnyAgentTool;
        try {
          resolved = accessor.get(tool.id);
        } catch (error) {
          this.log.warn('superagent mode could not resolve a coordination tool', {
            tool: tool.name,
            error: detailOf(error),
          });
          continue;
        }
        this.registrations.set(
          tool.name,
          this.toolRegistry.register(resolved, { disclosure: 'inline' }),
        );
      }
    });
  }

  private unregisterTools(): void {
    for (const registration of this.registrations.values()) registration.dispose();
    this.registrations.clear();
  }

  private installGuard(): void {
    this.clearGuard();
    this.guard = this.toolExecutor.registerToolCallGuard(({ name }) =>
      SUPERAGENT_MODE_ALLOWED_TOOLS.includes(name) ? undefined : superAgentModeDenialReason(name),
    );
    this.roundBudgetGuard = this.toolExecutor.onBeforeExecuteTool?.((event) => {
      if (!this.isActive) return;
      const decision = this.roundBudget.beforeCall({
        turnId: event.turnId,
        step: this.stepForBatch(event.toolCalls),
        toolName: event.toolCall.name,
        args: event.args,
      });
      if (decision.reminder !== undefined) {
        this.reminder.notify?.(decision.reminder, { variant: 'superagent_round_budget' });
      }
      if (decision.decision === 'block' && decision.blockReason !== undefined) {
        event.veto({ output: decision.blockReason, isError: true });
      }
    });
  }

  private clearGuard(): void {
    this.guard?.dispose();
    this.guard = undefined;
    this.roundBudgetGuard?.dispose();
    this.roundBudgetGuard = undefined;
    this.roundBudget.reset();
  }

  private stepForBatch(batch: readonly ToolCall[]): number {
    const existing = this.stepIds.get(batch);
    if (existing !== undefined) return existing;
    const assigned = this.nextStepId;
    this.nextStepId += 1;
    this.stepIds.set(batch, assigned);
    return assigned;
  }
}

registerScopedService(
  LifecycleScope.Agent,
  IAgentSuperAgentModeService,
  AgentSuperAgentModeService,
  ScopeActivation.OnScopeCreated,
  'superagentMode',
);
