import { userCancellationReason } from '#/_base/utils/abort';

import type { TowerMission, TowerRosterEntry, TowerState } from './protocol/types';

export const TOWER_RECONCILE_TICK_MS = 60_000;
export const TOWER_RECONCILE_SENDER = 'tower-reconcile';
export const TOWER_RECONCILE_ALERT_LIMIT = 200;

export type TowerReconcileReason = 'ended-without-complete' | 'ended-without-review' | 'unassigned-review' | 'died';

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

export function isTowerAgentStoppedByUser(agent: Pick<TowerRosterEntry, 'deathReason'>): boolean {
  return agent.deathReason?.trim() === userCancellationReason().message;
}

export function towerDeathWakeGap(
  agent: TowerRosterEntry,
  missionId: string | undefined,
): TowerReconcileGap | undefined {
  if (agent.diedAt === undefined) return undefined;
  const status = agent.deathStatus ?? 'unknown';
  const label = missionId === undefined ? agent.name.slice(0, 16) : `${agent.name.slice(0, 16)} ${missionId}`;
  return {
    key: `${agent.agentId}:${missionId ?? ''}:died:${agent.diedAt}`,
    agentId: agent.agentId,
    missionId: missionId ?? '',
    subject: `${label} died (${status}) — inspect tower.worker.transcript({agent_id:"${agent.agentId}"}) before resuming or replacing`,
  };
}

export function collectTowerReconcileGaps(input: {
  readonly state: TowerState;
  readonly runningAgentIds: ReadonlySet<string>;
  readonly loopView: (agentId: string) => TowerReconcileLoopView | undefined;
  readonly hasReviewBy: (agent: TowerRosterEntry, branch: string) => boolean;
  readonly hasReviewFor: (mission: TowerMission) => boolean;
  readonly alerted: ReadonlySet<string>;
}): readonly TowerReconcileGap[] {
  const { state, runningAgentIds, loopView, hasReviewBy, hasReviewFor, alerted } = input;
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
    if (runningAgentIds.has(agent.agentId)) continue;
    const died = agent.diedAt !== undefined;
    if (died && isTowerAgentStoppedByUser(agent)) continue;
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
    if (died) {
      const gap = towerDeathWakeGap(agent, mission.id);
      if (gap === undefined || alerted.has(gap.key)) continue;
      gaps.push(gap);
      continue;
    }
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
  for (const mission of completedBuild) {
    if (mission.blockers.length > 0 || hasReviewFor(mission)) continue;
    if (mission.tasks.some((task) => !task.done && task.dropped !== true)) continue;
    const depsClosed = mission.deps.every((dep) => {
      const dependency = state.missions.find((candidate) => candidate.id === dep);
      return dependency === undefined || dependency.status === 'merged' || dependency.status === 'abandoned';
    });
    if (!depsClosed) continue;
    const assigned = state.roster.agents.some(
      (agent) => agent.kind === 'reviewer' && matchesReviewerTarget(agent, mission),
    );
    if (assigned) continue;
    const key = `${mission.id}:unassigned-review:${String(mission.notes.length)}`;
    if (alerted.has(key)) continue;
    gaps.push({
      key,
      agentId: `mission:${mission.id}:unassigned-review`,
      missionId: mission.id,
      subject: `${mission.id} is completed with no review and no reviewer assigned — rebase if needed and spawn a reviewer via tower.spawn (or check tower.gate for ${mission.branch})`,
    });
  }
  return gaps;
}
