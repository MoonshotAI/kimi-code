import type {
  ToolExecuteContext,
  ToolPrepareContext,
  ToolPreparation,
  ToolReturn,
} from '@moonshot-ai/core/tool/types';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import {
  type AgentCoreTool,
  type AgentToolContext,
  type AgentToolFields,
  IAgentToolExecutorService,
} from '#/agent/toolExecutor/toolExecutor';
import {
  failedToolReturn,
  syntheticToolFailure,
  textToolReturn,
  type AgentToolPrepared,
} from '#/agent/toolExecutor/toolPrepared';
import { mainAgentOnlyPreparation } from '#/agent/tools/mainAgentOnly';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import type { TowerReanchorMissionDigest } from '#/features/tower/protocol/index';
import { IAgentTowerService } from '#/features/tower/tower';
import { isHandoverClosing } from '#/features/tower/handover';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { toInputJsonSchema } from '#/tool/input-schema';

import {
  TowerInitInputSchema,
  TowerPlanInputSchema,
  TowerTeardownInputSchema,
  type TowerInitInput,
  type TowerPlanInput,
  type TowerTeardownInput,
} from '../schemas';
import {
  assertNoConflictingLiveTowerOwner,
  newTowerStore,
  runningTowerAgentIds,
  runTowerTool,
  towerOpPreparation,
  TOWER_MAIN_AGENT_ONLY,
  TOWER_MODE_USER_ENABLED_ONLY,
} from './support';

export class TowerInitOp implements AgentCoreTool<TowerInitInput> {
  readonly name = 'TowerInit' as const;
  readonly description = 'Initialize or re-anchor the tower workspace';
  readonly parameters: Record<string, unknown> = toInputJsonSchema(TowerInitInputSchema);

  constructor(
    @ISessionContext private readonly sessionContext: ISessionContext,
    @IAgentTowerService private readonly tower: IAgentTowerService,
    @ISessionManager private readonly sessions: ISessionManager,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
  ) {}

  prepare(_context: ToolPrepareContext<TowerInitInput>): ToolPreparation<AgentToolPrepared> {
    const mainOnly = mainAgentOnlyPreparation(this.scopeContext, TOWER_MAIN_AGENT_ONLY, { approvalRule: this.name });
    if (mainOnly !== undefined) return mainOnly;
    if (!this.tower.isActive) return syntheticToolFailure(TOWER_MODE_USER_ENABLED_ONLY, { approvalRule: this.name });
    return towerOpPreparation(this.name, 'Initializing tower workspace');
  }

  execute(
    ctx: ToolExecuteContext<TowerInitInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): Promise<ToolReturn> {
    const { args } = ctx;
    return runTowerTool(async () => {
      const store = newTowerStore(this.sessionContext);
      await assertNoConflictingLiveTowerOwner(
        store,
        this.sessionContext,
        this.sessions,
        (owner) =>
          `tower workspace is owned by a live session (${owner}) — adopting it would retire that session's roster. Use the tower from that session, or close it first.`,
      );
      const result = await store.init(this.sessionContext.sessionId, args.base);
      return textToolReturn([
        result.created
          ? 'tower workspace initialized'
          : 'tower workspace already initialized — existing state preserved',
        `base branch: ${result.base}`,
        ...(result.rebasedFrom !== undefined
          ? [
              `base re-anchored from "${result.rebasedFrom}" to "${result.base}" — open missions now evaluate against "${result.base}"`,
            ]
          : []),
        ...(result.rebaseDigest?.missions.map(reanchorMissionLine) ?? []),
        ...(result.checkout !== result.base
          ? [
              result.checkout === 'HEAD'
                ? `note: the main checkout is in a detached HEAD state — merges stay blocked until the base is checked out (git checkout ${result.base})`
                : `note: the main checkout is on "${result.checkout}", not base "${result.base}" — merges stay blocked until it is switched over (git checkout ${result.base})`,
            ]
          : []),
        'workspace: .tower/ (comms under .tower/comms/, worktrees under .tower/worktrees/)',
        ...(result.openMissions.length > 0
          ? [
              `carried-over open missions: ${result.openMissions.join(', ')} — their scopes are still reserved. Continue them (tower.spawn fresh workers), or — when they belong to an unrelated earlier task — abandon them first (tower.mission({ id, status: "abandoned" })) so a new plan can use those files.`,
            ]
          : []),
        ...(result.retiredAgents.length > 0
          ? [
              `adopted from a previous session — retired its stale roster entries: ${result.retiredAgents.join(', ')}. ` +
                'Their agents belong to the dead session and cannot be resumed; missions and worktrees are preserved — tower.spawn fresh workers to continue them.',
            ]
          : []),
        '',
        'Tower mode is active and the tower tool set is enabled.',
        'Next: split the work with tower.plan (one mission per disjoint file scope), then tower.spawn a worker per mission. Assign independent reviewers for their branches, and merge with tower.merge only after a clean review with merge verdict "merge".',
      ].join('\n'));
    });
  }
}

function reanchorMissionLine(mission: TowerReanchorMissionDigest): string {
  const prefix = `mission ${mission.id} (${mission.branch}): ${mission.relation}`;
  switch (mission.relation) {
    case 'up-to-date':
      return `${prefix} — the branch already contains the new base tip; no rebase is required by this re-anchor`;
    case 'stale':
      return `${prefix} — the new base is not an ancestor of this branch tip; run tower.rebase({ mission: "${mission.id}" }) before merging`;
    case 'no-branch':
      return `${prefix} — no branch exists yet; spawn first, then evaluate its relation before merging`;
  }
}

export class TowerPlanOp implements AgentCoreTool<TowerPlanInput> {
  readonly name = 'TowerPlan' as const;
  readonly description = 'Plan tower missions';
  readonly parameters: Record<string, unknown> = toInputJsonSchema(TowerPlanInputSchema);

  constructor(
    @ISessionContext private readonly sessionContext: ISessionContext,
    @IAgentTowerService private readonly tower: IAgentTowerService,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
  ) {}

  prepare({ args }: ToolPrepareContext<TowerPlanInput>): ToolPreparation<AgentToolPrepared> {
    const mainOnly = mainAgentOnlyPreparation(this.scopeContext, TOWER_MAIN_AGENT_ONLY, { approvalRule: this.name });
    if (mainOnly !== undefined) return mainOnly;
    return towerOpPreparation(this.name, `Planning ${String(args.missions.length)} tower mission(s)`);
  }

  execute(
    ctx: ToolExecuteContext<TowerPlanInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): Promise<ToolReturn> {
    const { args } = ctx;
    return runTowerTool(async () => {
      if (!this.tower.isActive) {
        return failedToolReturn(TOWER_MODE_USER_ENABLED_ONLY);
      }
      const store = newTowerStore(this.sessionContext);
      const currentState = await store.load().catch(() => undefined);
      if (
        currentState?.handover !== undefined &&
        isHandoverClosing(currentState.handover, Date.now())
      ) {
        return failedToolReturn(
          'handover mode is in closing phase after its deadline — new missions cannot be planned; converge verified in-flight work and call tower.handover.stop',
        );
      }
      const missions = await store.plan(args.missions);
      const rows = missions.map(
        (m) =>
          `| ${m.id} | ${m.title} | ${m.kind} | ${m.branch} | ${m.worktree} | ${m.scope.join(', ')} |`,
      );
      return textToolReturn([
        `planned ${String(missions.length)} mission(s):`,
        '',
        '| ID | Mission | Kind | Branch | Worktree | Scope |',
        '| -- | ------- | ---- | ------ | -------- | ----- |',
        ...rows,
        '',
        'Next: tower.spawn one worker per mission (workers get their worktree path and mission briefing automatically). Build missions also need independent reviewers. Artifact missions instead present their key artifacts for tower-recorded acceptance of the entire committed tip before tower.merge. Survey missions need no reviewer — they close with a zero-diff tower.merge.',
      ].join('\n'));
    });
  }
}

export class TowerTeardownOp implements AgentCoreTool<TowerTeardownInput> {
  readonly name = 'TowerTeardown' as const;
  readonly description = 'Tear down the tower workspace';
  readonly parameters: Record<string, unknown> = toInputJsonSchema(TowerTeardownInputSchema);

  constructor(
    @ISessionContext private readonly sessionContext: ISessionContext,
    @ISessionManager private readonly sessions: ISessionManager,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentToolExecutorService private readonly tasks: IAgentToolExecutorService,
  ) {}

  prepare({ args }: ToolPrepareContext<TowerTeardownInput>): ToolPreparation<AgentToolPrepared> {
    const mainOnly = mainAgentOnlyPreparation(this.scopeContext, TOWER_MAIN_AGENT_ONLY, { approvalRule: this.name });
    if (mainOnly !== undefined) return mainOnly;
    const suffix = args.dry_run === true ? ' (dry run)' : args.force === true ? ' (force)' : '';
    return towerOpPreparation(this.name, `Tearing down tower workspace${suffix}`);
  }

  execute(
    ctx: ToolExecuteContext<TowerTeardownInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): Promise<ToolReturn> {
    const { args } = ctx;
    return runTowerTool(async () => {
      const store = newTowerStore(this.sessionContext);
      await assertNoConflictingLiveTowerOwner(
        store,
        this.sessionContext,
        this.sessions,
        (owner) =>
          `tower workspace is owned by a live session (${owner}) — tearing it down would dismantle that session's fleet. Use tower.teardown from that session, or close it first.`,
      );
      const liveAgentIds = runningTowerAgentIds(this.tasks);
      const report = await store.teardown({
        force: args.force,
        exclude: args.exclude,
        dryRun: args.dry_run,
        liveAgentIds,
      });
      return textToolReturn([
        args.dry_run === true
          ? 'tower teardown (dry run — nothing was changed):'
          : 'tower teardown:',
        ...report.map((line) => `- ${line}`),
        '',
        'Tower mode stays active — the next objective starts with tower.init(), and the human can turn the mode off with /tower off. .tower/comms/ (state, inbox, findings, reviews, activity log) is kept as the audit trail — remove it by hand only if you are sure.',
      ].join('\n'));
    });
  }
}
