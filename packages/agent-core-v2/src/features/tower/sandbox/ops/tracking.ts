import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { MISSIONS_DIR, missionFileName } from '#/features/tower/protocol/index';
import type { TowerMission, TowerStore } from '#/features/tower/protocol/index';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { toInputJsonSchema } from '#/tool/input-schema';
import type { ExecutableTool, ToolExecution } from '#/tool/toolContract';

import {
  TowerFindingInputSchema,
  TowerMissionInputSchema,
  type TowerFindingInput,
  type TowerMissionInput,
} from '../schemas';
import { callerName, newTowerStore, runTowerTool } from './support';

export class TowerMissionOp implements ExecutableTool<TowerMissionInput> {
  readonly name = 'TowerMission' as const;
  readonly description = 'Read or update a tower mission';
  readonly parameters: Record<string, unknown> = toInputJsonSchema(TowerMissionInputSchema);

  constructor(
    @ISessionContext private readonly sessionContext: ISessionContext,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
  ) {}

  resolveExecution(args: TowerMissionInput): ToolExecution {
    const hasPatch =
      args.status !== undefined ||
      args.note !== undefined ||
      args.blocker !== undefined ||
      args.clear_blockers !== undefined ||
      args.task_done !== undefined ||
      args.task_drop !== undefined ||
      args.scope !== undefined;
    return {
      description: hasPatch
        ? `Updating tower mission ${args.id}`
        : `Reading tower mission ${args.id}`,
      approvalRule: this.name,
      execute: () =>
        runTowerTool(async () => {
          const store = newTowerStore(this.sessionContext);
          const state = await store.load();
          const caller = callerName(this.scopeContext.agentId, store, state);
          if (!hasPatch) {
            const mission = state.missions.find((m) => m.id === args.id);
            if (mission === undefined) {
              const known = state.missions.map((m) => m.id).join(', ');
              return {
                output: `unknown mission "${args.id}" — known missions: ${known.length > 0 ? known : '(none planned yet)'}`,
                isError: true,
              };
            }
            return { output: await renderMission(store, mission) };
          }
          const mission = await store.updateMission(caller, args.id, {
            status: args.status,
            note: args.note,
            blocker: args.blocker,
            clearBlockers: args.clear_blockers,
            taskDone: args.task_done,
            taskDrop:
              args.task_drop === undefined
                ? undefined
                : { text: args.task_drop, reason: args.task_drop_reason },
            scope: args.scope,
          });
          return {
            output: [
              `mission ${mission.id} updated — status: ${mission.status}, open tasks: ${String(mission.tasks.filter((t) => !t.done && t.dropped !== true).length)}, blockers: ${String(mission.blockers.length)}`,
              '',
              await renderMission(store, mission),
            ].join('\n'),
          };
        }),
    };
  }
}

async function renderMission(store: TowerStore, mission: TowerMission): Promise<string> {
  return readFile(
    store.abs(join(MISSIONS_DIR, missionFileName(mission.id, mission.slug))),
    'utf8',
  );
}

export class TowerFindingOp implements ExecutableTool<TowerFindingInput> {
  readonly name = 'TowerFinding' as const;
  readonly description = 'File a tower finding';
  readonly parameters: Record<string, unknown> = toInputJsonSchema(TowerFindingInputSchema);

  constructor(
    @ISessionContext private readonly sessionContext: ISessionContext,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
  ) {}

  resolveExecution(args: TowerFindingInput): ToolExecution {
    return {
      description: `Filing tower ${args.type} finding: ${args.title}`,
      approvalRule: this.name,
      execute: () =>
        runTowerTool(async () => {
          const store = newTowerStore(this.sessionContext);
          const state = await store.load();
          const caller = callerName(this.scopeContext.agentId, store, state);
          const rel = await store.fileFinding(caller, {
            type: args.type,
            title: args.title,
            severity: args.severity,
            summary: args.summary,
            location: args.location,
            details: args.details,
            suggestedFix: args.suggested_fix,
          });
          return {
            output: `finding filed: ${rel}\nThe tower will route it — do not fix out-of-scope issues yourself.`,
          };
        }),
    };
  }
}
