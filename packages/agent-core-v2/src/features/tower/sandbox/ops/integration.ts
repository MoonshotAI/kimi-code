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
  textToolReturn,
  type AgentToolPrepared,
} from '#/agent/toolExecutor/toolPrepared';
import { mainAgentOnlyPreparation } from '#/agent/tools/mainAgentOnly';
import { TOWER_NAME } from '#/features/tower/protocol/index';
import { IAgentTowerService } from '#/features/tower/tower';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { toInputJsonSchema } from '#/tool/input-schema';

import {
  TowerMergeInputSchema,
  TowerRebaseInputSchema,
  type TowerMergeInput,
  type TowerRebaseInput,
} from '../schemas';
import {
  closedWaveTeardownLines,
  newTowerStore,
  runningTowerAgentIds,
  runTowerTool,
  towerOpPreparation,
  TOWER_MAIN_AGENT_ONLY,
} from './support';

export class TowerMergeOp implements AgentCoreTool<TowerMergeInput> {
  readonly name = 'TowerMerge' as const;
  readonly description = 'Merge a tower mission branch into the base branch';
  readonly parameters: Record<string, unknown> = toInputJsonSchema(TowerMergeInputSchema);

  constructor(
    @ISessionContext private readonly sessionContext: ISessionContext,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentToolExecutorService private readonly tasks: IAgentToolExecutorService,
    @IAgentTowerService private readonly tower: IAgentTowerService,
  ) {}

  prepare({ args }: ToolPrepareContext<TowerMergeInput>): ToolPreparation<AgentToolPrepared> {
    const mainOnly = mainAgentOnlyPreparation(this.scopeContext, TOWER_MAIN_AGENT_ONLY, { approvalRule: this.name });
    if (mainOnly !== undefined) return mainOnly;
    return towerOpPreparation(this.name, `Merging tower branch: ${args.branch}`);
  }

  execute(
    ctx: ToolExecuteContext<TowerMergeInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): Promise<ToolReturn> {
    const { args } = ctx;
    return runTowerTool(async () => {
      const store = newTowerStore(this.sessionContext);
      const state = await store.load();
      const merge = () =>
        store.merge(args.branch, { activeAgentIds: () => runningTowerAgentIds(this.tasks) });
      const result = await this.tower.withBranchLease(args.branch, () =>
        args.branch === state.base ? merge() : this.tower.withBranchLease(state.base, merge),
      );
      const {
        status,
        mergeCommit,
        conflictsWith,
        evaluatedBranchTip,
        currentBranchTip,
      } = result;
      if (status === 'advanced') {
        if (result.noop === true) {
          return failedToolReturn(`SURVEY NOT CLOSED: ${args.branch} advanced from the evaluated zero-diff tip ${evaluatedBranchTip} to ${currentBranchTip} before the mission could be closed — no git merge was performed and the mission was not marked merged; re-evaluate the new tip`);
        }
        return failedToolReturn([
          `PARTIAL MERGE: only the evaluated commit ${evaluatedBranchTip} of ${args.branch} was merged (merge commit ${mergeCommit}).`,
          `${args.branch} advanced during the merge to ${currentBranchTip}; that newer tip and any commits after ${evaluatedBranchTip} were NOT merged.`,
          'The mission was not marked merged. Review the new exact tip, then retry tower.merge; an artifact mission instead needs fresh artifact acceptance on that tip. Do not treat the partial merge as a completed mission merge.',
        ].join('\n'));
      }
      const after = await store.load();
      const allClosed =
        after.missions.length > 0 &&
        after.missions.every(
          (mission) => mission.status === 'merged' || mission.status === 'abandoned',
        );
      const cleanupLines = await closedWaveTeardownLines(store, this.tasks);
      const teardownHint =
        'Every mission is now merged or abandoned — clean closed worktrees are cleaned automatically; remaining worktrees are ready for tower.teardown() (branches and .tower/comms/ are kept; dirty worktrees are protected).';
      if (status === 'noop') {
        return textToolReturn([
          `${args.branch} is a read-only survey with a zero-diff branch — mission marked merged, no git merge needed.`,
          allClosed
            ? [teardownHint, ...cleanupLines].join('\n')
            : ['Continue with the remaining missions in Dependency Flow order.', ...cleanupLines].join('\n'),
        ].join('\n'));
      }
      const lines = [
        `merged ${args.branch} (merge commit ${mergeCommit.slice(0, 7)})`,
        `full commit: ${mergeCommit}`,
      ];
      if (conflictsWith.length > 0) {
        lines.push(
          '',
          'These unmerged branches changed the same files and now likely conflict with the base:',
          ...conflictsWith.map(
            (conflict) => `- ${conflict.branch}: ${conflict.files.join(', ')}`,
          ),
          'For each affected mission, follow the next structured refusal: tower.rebase while its worker is idle (or ask the worker to rebase mid-turn). Conflict-free rebase preserves build review binding; artifact missions instead require fresh artifact acceptance after the tip moves. Real conflicts must be resolved before another merge.',
        );
      } else if (allClosed) {
        lines.push(`The mission is now marked merged. ${teardownHint}`, ...cleanupLines);
      } else {
        lines.push(
          'The mission is now marked merged. Continue with the remaining missions in Dependency Flow order.',
          ...cleanupLines,
        );
      }
      return textToolReturn(lines.join('\n'));
    });
  }
}

export class TowerRebaseOp implements AgentCoreTool<TowerRebaseInput> {
  readonly name = 'TowerRebase' as const;
  readonly description = 'Rebase a tower mission branch onto the base branch';
  readonly parameters: Record<string, unknown> = toInputJsonSchema(TowerRebaseInputSchema);

  constructor(
    @ISessionContext private readonly sessionContext: ISessionContext,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentToolExecutorService private readonly tasks: IAgentToolExecutorService,
    @IAgentTowerService private readonly tower: IAgentTowerService,
  ) {}

  prepare({ args }: ToolPrepareContext<TowerRebaseInput>): ToolPreparation<AgentToolPrepared> {
    const mainOnly = mainAgentOnlyPreparation(this.scopeContext, TOWER_MAIN_AGENT_ONLY, { approvalRule: this.name });
    if (mainOnly !== undefined) return mainOnly;
    return towerOpPreparation(this.name, `Rebasing tower mission onto base: ${args.mission}`);
  }

  execute(
    ctx: ToolExecuteContext<TowerRebaseInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): Promise<ToolReturn> {
    const { args } = ctx;
    return runTowerTool(async () => {
      const store = newTowerStore(this.sessionContext);
      const state = await store.load();
      const mission = state.missions.find((candidate) => candidate.id === args.mission.trim());
      if (mission === undefined) {
        return failedToolReturn(`unknown mission "${args.mission}" — known: ${state.missions.map((candidate) => candidate.id).join(', ') || '(none)'}`);
      }
      const result = await this.tower.withBranchLease(mission.branch, () =>
        store.rebaseMission(TOWER_NAME, mission.id, {
          activeAgentIds: () => runningTowerAgentIds(this.tasks),
        }),
      );
      if (result.status === 'up-to-date') {
        return textToolReturn(`mission ${mission.id} (${mission.branch}) is already up to date with base "${state.base}" — retry tower.merge; if it was refused for another reason, that refusal tells you what is missing`);
      }
      if (result.status === 'conflict') {
        return textToolReturn([
          `rebase of mission ${mission.id} (${mission.branch}) onto "${state.base}" conflicted and was aborted — the mission is marked blocked.`,
          `conflicted files: ${result.files?.join(', ') || '(none reported)'}`,
          mission.kind === 'artifact'
            ? `resume the worker in the background (foreground only when background task tools are unavailable) so it resolves the conflicts in its worktree; the moved tip then needs fresh artifact acceptance.`
            : `resume the worker in the background (foreground only when background task tools are unavailable) so it resolves the conflicts in its worktree and requests a fresh review.`,
        ].join('\n'));
      }
      return textToolReturn([
        `rebased mission ${mission.id} (${mission.branch}) onto "${state.base}": ${result.fromCommit!.slice(0, 7)} → ${result.toCommit!.slice(0, 7)}.`,
        mission.kind === 'artifact'
          ? 'The pre-rebase acceptance does not carry over — have the worker run tower.complete with the current report and key_artifacts at the rebased tip, present that new request for fresh artifact acceptance of the entire tip, record it with tower.review, then retry tower.merge.'
          : 'A pre-rebase clean review with merge verdict "merge" keeps its approval through the clean-rebase waiver, including chained conflict-free rebases — retry tower.merge.',
      ].join('\n'));
    });
  }
}
