import { Disposable } from '#/_base/di/lifecycle';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { ILogService } from '#/_base/log/log';
import { IAgentStateService } from '#/agent/state/agentState';
import { AgentStatusUpdated } from '#/agent/usage/usageEvents';
import { IEventBus } from '#/app/event/eventBus';
import { LifecycleScope } from '#/app/scopes';
import { GoalUpdated } from '#/features/goal/goalOps';
import { IAgentGoalService } from '#/features/goal/goalService';
import { IAgentHelloWorldService } from '#/features/helloWorld/agent/helloWorld';
import { HelloWorldModeEnter } from '#/features/helloWorld/helloWorldOps';
import { IAgentPlanService } from '#/features/plan/plan';
import { PlanModeEnter, planKey } from '#/features/plan/planOps';
import { IAgentSpecService } from '#/features/spec/spec';
import { SpecModeEnter, specKey } from '#/features/spec/specOps';
import { specRunKey } from '#/features/spec/run/specRunOps';
import { IAgentSuperAgentModeService } from '#/features/superAgent/mode/superAgentMode';
import { SuperAgentModeEnter } from '#/features/superAgent/mode/superAgentModeOps';
import { IAgentSwarmService } from '#/features/swarm/agent/swarm';
import { SwarmModeEnter } from '#/features/swarm/swarmOps';
import { IAgentTowerService } from '#/features/tower/tower';
import { TowerModeEnter } from '#/features/tower/towerOps';
import { IEventDispatcher } from '#/state/eventDispatcher';

import { IAgentModeMutexService, type ExclusiveReviewMode } from './modeMutex';

const CONFLICTS: Record<ExclusiveReviewMode, readonly ExclusiveReviewMode[]> = {
  'hello-world': ['spec', 'swarm', 'tower', 'superagent'],
  plan: ['spec', 'tower', 'superagent'],
  spec: ['hello-world', 'plan', 'swarm', 'tower', 'superagent'],
  swarm: ['hello-world', 'spec', 'tower', 'superagent'],
  tower: ['hello-world', 'plan', 'spec', 'swarm', 'superagent'],
  superagent: ['hello-world', 'plan', 'spec', 'swarm', 'tower'],
};

export class AgentModeMutexService extends Disposable implements IAgentModeMutexService {
  declare readonly _serviceBrand: undefined;

  private transitionChain: Promise<void> = Promise.resolve();

  constructor(
    @IAgentPlanService private readonly plan: IAgentPlanService,
    @IAgentSpecService private readonly spec: IAgentSpecService,
    @IAgentSwarmService private readonly swarm: IAgentSwarmService,
    @IAgentHelloWorldService private readonly helloWorld: IAgentHelloWorldService,
    @IAgentTowerService private readonly tower: IAgentTowerService,
    @IAgentSuperAgentModeService private readonly superAgent: IAgentSuperAgentModeService,
    @IAgentGoalService private readonly goal: IAgentGoalService | undefined,
    @IAgentStateService private readonly agentState: IAgentStateService,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IEventBus eventBus: IEventBus,
    @ILogService private readonly log: ILogService,
  ) {
    super();
    this._register(
      eventBus.subscribe(PlanModeEnter, () => {
        this.evictConflictsOf('plan');
      }),
    );
    this._register(
      eventBus.subscribe(SwarmModeEnter, () => {
        this.evictConflictsOf('swarm');
      }),
    );
    this._register(
      eventBus.subscribe(HelloWorldModeEnter, () => {
        this.evictConflictsOf('hello-world');
      }),
    );
    this._register(
      eventBus.subscribe(SpecModeEnter, () => {
        this.evictConflictsOf('spec');
        this.pauseActiveGoal('Paused after spec mode entered');
      }),
    );
    this._register(
      eventBus.subscribe(TowerModeEnter, () => {
        this.evictConflictsOf('tower');
        this.pauseActiveGoal('Paused after tower mode entered');
      }),
    );
    this._register(
      eventBus.subscribe(SuperAgentModeEnter, () => {
        this.evictConflictsOf('superagent');
        this.pauseActiveGoal('Paused after superagent mode entered');
      }),
    );
    this._register(
      eventBus.subscribe(GoalUpdated, (event) => {
        if (event.snapshot?.status !== 'active') return;
        if (this.specRunActive()) {
          this.pauseActiveGoal('Paused during spec-goal run');
        }
        if (this.tower.isActive) {
          void this.dispatcher
            .dispatch(
              new AgentStatusUpdated({
                agentId: event.agentId,
                towerMode: false,
                towerExitReason: 'mode-mutex',
              }),
            )
            .catch((error: unknown) => {
              this.reportFailure('publish the tower exit status', error);
            });
          void this.tower
            .exit('mode-mutex')
            .catch((error: unknown) => {
              this.reportFailure('exit tower mode', error);
            });
        }
        if (this.superAgent.isActive) {
          void this.superAgent
            .exit()
            .catch((error: unknown) => {
              this.reportFailure('exit superagent mode', error);
            });
        }
      }),
    );
  }

  activeMode(): ExclusiveReviewMode | null {
    return this.activeModes()[0] ?? null;
  }

  activeModes(): readonly ExclusiveReviewMode[] {
    const active: ExclusiveReviewMode[] = [];
    if (this.superAgent.isActive) active.push('superagent');
    if (this.agentState.get(planKey).active) active.push('plan');
    if (this.agentState.get(specKey).active) active.push('spec');
    if (this.swarm.isActive) active.push('swarm');
    if (this.helloWorld.isActive) active.push('hello-world');
    if (this.tower.isActive) active.push('tower');
    return active;
  }

  switchTo(target: ExclusiveReviewMode): Promise<void> {
    const run = this.transitionChain.then(() => this.runSwitchTo(target));
    this.transitionChain = run.catch(() => {});
    return run;
  }

  private async runSwitchTo(target: ExclusiveReviewMode): Promise<void> {
    if (target !== 'spec' && this.specRunActive()) {
      throw new Error(
        `A spec-goal is running. Finish it, or cancel it with /spec off, before entering ${target} mode.`,
      );
    }
    const previous = this.activeModes();
    const toLeave = previous.filter((mode) => mode !== target && !isAllowedPair(mode, target));
    if (previous.includes(target) && toLeave.length === 0) return;

    for (const mode of toLeave) {
      await this.leave(mode);
    }

    if (previous.includes(target)) return;

    try {
      await this.enter(target);
    } catch (error) {
      for (const mode of toLeave) {
        try {
          await this.enter(mode);
        } catch (restoreError) {
          this.reportFailure(`restore the previous mode ${mode}`, restoreError);
        }
      }
      throw error;
    }
  }

  async leave(target: ExclusiveReviewMode): Promise<void> {
    switch (target) {
      case 'hello-world':
        if (this.helloWorld.isActive) this.helloWorld.exit();
        return;
      case 'plan':
        if (this.agentState.get(planKey).active) this.plan.exit();
        return;
      case 'spec':
        if (this.agentState.get(specKey).active) this.spec.exit();
        return;
      case 'swarm':
        if (this.swarm.isActive) this.swarm.exit();
        return;
      case 'tower':
        if (this.tower.isActive) await this.tower.exit();
        return;
      case 'superagent':
        if (this.superAgent.isActive) await this.superAgent.exit();
        return;
    }
  }

  private async enter(target: ExclusiveReviewMode): Promise<void> {
    switch (target) {
      case 'hello-world':
        if (!this.helloWorld.isActive) this.helloWorld.enter('manual');
        return;
      case 'plan':
        if (!this.agentState.get(planKey).active) await this.plan.enter();
        return;
      case 'spec':
        if (!this.agentState.get(specKey).active) await this.spec.enter();
        return;
      case 'swarm':
        if (!this.swarm.isActive) this.swarm.enter('manual');
        return;
      case 'tower':
        if (!this.tower.isActive) await this.tower.enter();
        return;
      case 'superagent': {
        const result = await this.superAgent.enter();
        if (!result.entered) {
          throw new Error(`superagent mode refused entry: ${result.reason ?? 'unknown'}`);
        }
        return;
      }
    }
  }

  private evictConflictsOf(entered: ExclusiveReviewMode): void {
    for (const conflicting of CONFLICTS[entered]) {
      switch (conflicting) {
        case 'hello-world':
          if (this.helloWorld.isActive) this.helloWorld.exit();
          break;
        case 'plan':
          if (this.agentState.get(planKey).active) this.plan.exit();
          break;
        case 'spec':
          if (this.agentState.get(specKey).active) this.spec.exit();
          break;
        case 'swarm':
          if (this.swarm.isActive) this.swarm.exit();
          break;
        case 'tower':
          if (this.tower.isActive) {
            void this.tower
              .exit('mode-mutex')
              .catch((error: unknown) => this.reportFailure('exit tower mode', error));
          }
          break;
        case 'superagent':
          if (this.superAgent.isActive) {
            void this.superAgent
              .exit()
              .catch((error: unknown) => this.reportFailure('exit superagent mode', error));
          }
          break;
      }
    }
  }

  private specRunActive(): boolean {
    const states = this.agentState;
    if (!states.has(specRunKey)) return false;
    const run = states.get(specRunKey);
    return run.phase === 'implementing' || run.phase === 'verifying';
  }

  private pauseActiveGoal(reason: string): void {
    if (this.goal?.getGoal().goal?.status !== 'active') return;
    void this.goal
      .pauseGoal({ reason }, 'system')
      .catch((error: unknown) => {
        this.reportFailure('pause the active goal', error);
      });
  }

  private reportFailure(what: string, error: unknown): void {
    this.log.error(`mode mutex could not ${what}`, {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function isAllowedPair(a: ExclusiveReviewMode, b: ExclusiveReviewMode): boolean {
  return (
    (a === 'plan' && (b === 'swarm' || b === 'hello-world')) ||
    ((a === 'swarm' || a === 'hello-world') && b === 'plan')
  );
}

registerScopedService(
  LifecycleScope.Agent,
  IAgentModeMutexService,
  AgentModeMutexService,
  ScopeActivation.OnScopeCreated,
  'modeMutex',
);
