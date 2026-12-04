import type { TowerMission, TowerRosterEntry, TowerState } from './protocol/types';

export const TOWER_RECONCILE_TICK_MS = 60_000;
export const TOWER_RECONCILE_SENDER = 'tower-reconcile';
export const TOWER_RECONCILE_ALERT_LIMIT = 200;

export type TowerReconcileReason = 'ended-without-complete' | 'ended-without-review';

export interface TowerReconcileLoopView {
  readonly idle: boolean;
  readonly fingerprint: string;
}

export interface TowerReconcileGap {
  readonly key: string;
  readonly agentId: string;
  readonly missionId: string;
  readonly subject: string;
}

function matchesReviewerTarget(agent: TowerRosterEntry, mission: TowerMission): boolean {
  return (
    agent.reviewMissionId === mission.id ||
    (agent.reviewMissionId === undefined && agent.reviewTarget === mission.branch)
  );
}

export function collectTowerReconcileGaps(input: {
  readonly state: TowerState;
  readonly runningAgentIds: ReadonlySet<string>;
  readonly loopView: (agentId: string) => TowerReconcileLoopView | undefined;
  readonly hasReviewBy: (agent: TowerRosterEntry, branch: string) => boolean;
  readonly alerted: ReadonlySet<string>;
}): readonly TowerReconcileGap[] {
  const { state, runningAgentIds, loopView, hasReviewBy, alerted } = input;
  const open = state.missions.filter(
    (mission) => mission.status !== 'merged' && mission.status !== 'abandoned',
  );
  const activeByOwner = new Map(
    open
      .filter((mission) => mission.status === 'active' && mission.owner !== undefined)
      .map((mission) => [mission.owner!, mission] as const),
  );
  const completedBuild = open.filter(
    (mission) => mission.kind === 'build' && mission.status === 'completed',
  );
  const gaps: TowerReconcileGap[] = [];
  for (const agent of state.roster.agents) {
    if (agent.diedAt !== undefined || runningAgentIds.has(agent.agentId)) continue;
    let mission: TowerMission | undefined;
    let reason: TowerReconcileReason;
    if (agent.kind === 'worker') {
      mission = activeByOwner.get(agent.name);
      reason = 'ended-without-complete';
    } else {
      mission = completedBuild.find(
        (candidate) =>
          matchesReviewerTarget(agent, candidate) && !hasReviewBy(agent, candidate.branch),
      );
      reason = 'ended-without-review';
    }
    if (mission === undefined) continue;
    const view = loopView(agent.agentId);
    if (view === undefined || !view.idle) continue;
    const signature = `${agent.agentId}:${mission.id}:${reason}:${view.fingerprint}`;
    if (alerted.has(signature)) continue;
    const shortReason = reason === 'ended-without-complete' ? 'ended w/o complete' : 'ended w/o review';
    gaps.push({
      key: signature,
      agentId: agent.agentId,
      missionId: mission.id,
      subject: `${agent.name.slice(0, 16)} ${mission.id} ${shortReason} — read: tower.worker.transcript({agent_id:"${agent.agentId}"})`,
    });
  }
  return gaps;
}
