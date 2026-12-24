import { userCancellationReason } from '#/_base/utils/abort';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import type { TowerAutoWakeState } from '#/features/tower/tower';
import {
  mapWithConcurrency,
  resolveTowerRepoRoot,
  TOWER_GIT_CONCURRENCY,
  TowerProtocolError,
  TowerStore,
  type TowerMission,
  type TowerMissionGateBlock,
  type TowerMissionGateResult,
  type TowerReviewBinding,
  type TowerRosterEntry,
  type TowerState,
  type TowerHandoverState,
} from '#/features/tower/protocol/index';

import { handoverDeadlineMs, handoverPhase } from '#/features/tower/handover';

import { callerName, runningTowerAgentIds } from './support';

const RECENT_LOG_LINES = 10;
const SUMMARY_DEATH_WARNING_LIMIT = 10;

export interface TowerStatusConcurrency {
  readonly budget: number;
  readonly inflight: number;
  readonly blockedUntil: number | null;
}

const isOpen = (mission: TowerMission): boolean =>
  mission.status !== 'merged' && mission.status !== 'abandoned';

export interface TowerStateView {
  readonly base: TowerState['base'];
  readonly mode: TowerState['mode'];
  readonly recoveredAt?: string;
  readonly missions: TowerState['missions'];
  readonly roster: TowerState['roster'];
  readonly missionCounts: {
    readonly total: number;
    readonly open: number;
    readonly closed: number;
  };
  readonly rosterCounts: {
    readonly total: number;
    readonly shown: number;
  };
}

function towerStateView(state: TowerState, includeClosed = false): TowerStateView {
  const openMissions = state.missions.filter(isOpen);
  const openIds = new Set(openMissions.map((mission) => mission.id));
  const openBranches = new Set(openMissions.map((mission) => mission.branch));
  const owners = new Set(openMissions.map((mission) => mission.owner));
  const agents = includeClosed
    ? state.roster.agents
    : state.roster.agents.filter(
        (agent) =>
          agent.diedAt === undefined ||
          (agent.missionId !== undefined && openIds.has(agent.missionId)) ||
          (agent.reviewMissionId !== undefined && openIds.has(agent.reviewMissionId)) ||
          owners.has(agent.name) ||
          (agent.branch !== undefined && openBranches.has(agent.branch)) ||
          (agent.reviewTarget !== undefined && openBranches.has(agent.reviewTarget)),
      );
  return {
    base: state.base,
    mode: state.mode,
    ...(state.recoveredAt === undefined ? {} : { recoveredAt: state.recoveredAt }),
    missions: includeClosed ? state.missions : openMissions,
    roster: { agents },
    missionCounts: {
      total: state.missions.length,
      open: openMissions.length,
      closed: state.missions.length - openMissions.length,
    },
    rosterCounts: { total: state.roster.agents.length, shown: agents.length },
  };
}

export interface TowerStatusReview {
  readonly reviewer: string;
  readonly round: number;
  readonly status: string;
  readonly merge: string;
}

export interface TowerStatusGate {
  readonly missionId: string;
  readonly branch: string;
  readonly ready: boolean;
  readonly noop: boolean;
  readonly blocks: readonly TowerMissionGateBlock[];
  readonly selectedReview?: TowerStatusReview;
  readonly reviewBinding?: TowerReviewBinding;
}

export interface TowerDeathWarning {
  readonly missionId: string;
  readonly agentId: string;
  readonly agentName: string;
  readonly kind: 'worker' | 'reviewer';
  readonly diedAt: string;
  readonly deathStatus?: string;
  readonly stoppedByUser: boolean;
  readonly message: string;
}

export interface InitializedTowerStatus extends TowerStateView {
  readonly active: boolean;
  readonly initialized: true;
  readonly caller: string;
  readonly gate: readonly TowerStatusGate[];
  readonly deathWarnings: readonly TowerDeathWarning[];
  readonly inbox: { readonly unread: number; readonly total: number };
  readonly concurrency: TowerStatusConcurrency;
  readonly recentActivity: readonly string[];
  readonly autoWakes?: TowerAutoWakeState;
  readonly handover?: {
    readonly startedAt: string;
    readonly deadlineAt: string;
    readonly phase: 'running' | 'closing';
    readonly remainingMinutes: number;
  };
  readonly lastHandover?: {
    readonly startedAt: string;
    readonly vision: string;
    readonly deliveryLevel?: TowerHandoverState['deliveryLevel'];
    readonly boundaries: string;
    readonly directions: readonly string[];
    readonly forbiddenScopes: readonly string[];
    readonly verifyCommands: readonly string[];
    readonly hours?: number;
  };
}

export type TowerStatus =
  | { readonly active: boolean; readonly initialized: false; readonly stateLost: boolean }
  | InitializedTowerStatus;

export interface ReadTowerStatusInput {
  readonly active: boolean;
  readonly cwd: string;
  readonly agentId: string;
  readonly toolExecutor: IAgentToolExecutorService;
  readonly concurrency: () => TowerStatusConcurrency;
  readonly includeClosed?: boolean;
  readonly autoWakes?: TowerAutoWakeState;
}

export async function readTowerStatus(input: ReadTowerStatusInput): Promise<TowerStatus> {
  const store = new TowerStore(resolveTowerRepoRoot(input.cwd));
  const initialized = await store.isInitialized();
  if (!initialized) {
    return { active: input.active, initialized: false, stateLost: await store.isStateLost() };
  }

  const state = await store.load();
  const caller = callerName(input.agentId, store, state);
  const pending = state.missions.filter(isOpen);
  const activeAgentIds =
    pending.length > 0 && input.agentId === 'main'
      ? runningTowerAgentIds(input.toolExecutor)
      : undefined;
  const gate = await mapWithConcurrency(
    pending,
    TOWER_GIT_CONCURRENCY,
    async (mission): Promise<TowerStatusGate> => {
      const result = await store.missionGate(state, mission, { activeAgentIds });
      return {
        missionId: mission.id,
        branch: mission.branch,
        ready: result.ready,
        noop: result.noop,
        blocks: result.blocks,
        selectedReview:
          result.selectedReview === undefined
            ? undefined
            : {
                reviewer: result.selectedReview.reviewer,
                round: result.selectedReview.round,
                status: result.selectedReview.status,
                merge: result.selectedReview.merge,
              },
        reviewBinding: result.reviewBinding,
      };
    },
  );
  const inbox = await store.inboxCounts(caller);
  const concurrency = input.concurrency();
  const recentActivity = await store.recentLog(RECENT_LOG_LINES);
  const lastHandover = state.lastHandover;
  const lastHours =
    lastHandover === undefined
      ? undefined
      : (handoverDeadlineMs(lastHandover) - Date.parse(lastHandover.startedAt)) / 3_600_000;
  return {
    ...towerStateView(state, input.includeClosed),
    active: input.active,
    initialized: true,
    caller,
    gate,
    deathWarnings: towerDeathWarnings(state),
    inbox,
    concurrency,
    recentActivity,
    ...(input.autoWakes === undefined ? {} : { autoWakes: input.autoWakes }),
    ...(state.handover === undefined
      ? {}
      : {
          handover: {
            startedAt: state.handover.startedAt,
            deadlineAt: state.handover.deadlineAt,
            phase: handoverPhase(state.handover, Date.now()),
            remainingMinutes: Math.max(
              0,
              Math.ceil((handoverDeadlineMs(state.handover) - Date.now()) / 60_000),
            ),
          },
        }),
    ...(input.agentId === 'main' && lastHandover !== undefined
      ? {
          lastHandover: {
            startedAt: lastHandover.startedAt,
            vision: lastHandover.vision,
            ...(lastHandover.deliveryLevel === undefined ? {} : { deliveryLevel: lastHandover.deliveryLevel }),
            boundaries: lastHandover.boundaries,
            directions: lastHandover.directions,
            forbiddenScopes: lastHandover.forbiddenScopes ?? [],
            verifyCommands: lastHandover.verifyCommands ?? [],
            ...(lastHours !== undefined && Number.isFinite(lastHours) && lastHours > 0
              ? { hours: Math.round(lastHours * 10) / 10 }
              : {}),
          },
        }
      : {}),
  };
}

export async function readTowerMissions(input: {
  readonly cwd: string;
  readonly agentId: string;
  readonly includeClosed?: boolean;
}): Promise<TowerStateView & { readonly caller: string }> {
  const store = new TowerStore(resolveTowerRepoRoot(input.cwd));
  const state = await store.load();
  return {
    ...towerStateView(state, input.includeClosed),
    caller: callerName(input.agentId, store, state),
  };
}

export interface ReadTowerGateInput {
  readonly cwd: string;
  readonly toolExecutor: IAgentToolExecutorService;
  readonly missionId?: string;
}

type GateEntry = { readonly missionId: string; readonly branch: string } & TowerMissionGateResult;

export async function readTowerGate(input: ReadTowerGateInput): Promise<GateEntry | readonly GateEntry[]> {
  const store = new TowerStore(resolveTowerRepoRoot(input.cwd));
  const state = await store.load();
  const activeAgentIds = runningTowerAgentIds(input.toolExecutor);
  const pending = state.missions.filter(isOpen);
  if (input.missionId !== undefined) {
    const mission = pending.find((entry) => entry.id === input.missionId);
    if (mission === undefined) {
      throw new TowerProtocolError(`mission "${input.missionId}" not found or already closed`);
    }
    return {
      missionId: mission.id,
      branch: mission.branch,
      ...(await store.missionGate(state, mission, { activeAgentIds })),
    };
  }
  return mapWithConcurrency(pending, TOWER_GIT_CONCURRENCY, async (mission) => ({
    missionId: mission.id,
    branch: mission.branch,
    ...(await store.missionGate(state, mission, { activeAgentIds })),
  }));
}

export function towerDeathWarnings(
  state: Pick<TowerStateView, 'missions' | 'roster'>,
): readonly TowerDeathWarning[] {
  const deadWorkers = new Map<string, TowerRosterEntry>();
  const deadReviewers = new Map<string, TowerRosterEntry[]>();
  const legacyDeadReviewers = new Map<string, TowerRosterEntry[]>();
  for (const agent of state.roster.agents) {
    if (agent.diedAt === undefined) continue;
    if (agent.kind !== 'reviewer') {
      deadWorkers.set(agent.name, agent);
      continue;
    }
    const targetMap = agent.reviewMissionId !== undefined ? deadReviewers : legacyDeadReviewers;
    const key = agent.reviewMissionId ?? agent.reviewTarget;
    if (key === undefined) continue;
    const bucket = targetMap.get(key) ?? [];
    bucket.push(agent);
    targetMap.set(key, bucket);
  }
  const warnings: TowerDeathWarning[] = [];
  for (const mission of state.missions) {
    if (!isOpen(mission)) continue;
    const owner = mission.owner === undefined ? undefined : deadWorkers.get(mission.owner);
    const dead = [
      ...(owner === undefined ? [] : [owner]),
      ...(deadReviewers.get(mission.id) ?? []),
      ...(legacyDeadReviewers.get(mission.branch) ?? []),
    ];
    for (const entry of dead) {
      if (entry.diedAt === undefined) continue;
      const deathStatus = entry.deathStatus ?? 'unknown';
      const stoppedByUser = entry.deathReason?.trim() === userCancellationReason().message;
      if (stoppedByUser) {
        warnings.push({
          missionId: mission.id,
          agentId: entry.agentId,
          agentName: entry.name,
          kind: entry.kind,
          diedAt: entry.diedAt,
          deathStatus: entry.deathStatus,
          stoppedByUser: true,
          message:
            entry.kind === 'reviewer'
              ? `${mission.id} reviewer ${entry.name} was stopped by the user (${deathStatus}) — dead by intent: never replace it unless the human asks`
              : `${mission.id} owner ${entry.name} was stopped by the user (${deathStatus}) — dead by intent: never resume it and do not reassign the mission unless the human asks`,
        });
        continue;
      }
      warnings.push({
        missionId: mission.id,
        agentId: entry.agentId,
        agentName: entry.name,
        kind: entry.kind,
        diedAt: entry.diedAt,
        deathStatus: entry.deathStatus,
        stoppedByUser: false,
        message:
          entry.kind === 'reviewer'
            ? `${mission.id} reviewer ${entry.name} died (${deathStatus}) — diagnose first: check the death status/reason and task state. A reviewer is one-shot: do not resume it or another roster agent; after diagnosis, spawn a fresh reviewer only if the mission still needs one`
            : `${mission.id} owner ${entry.name} died (${deathStatus}) — diagnose first: check why it died (the died entry's status/reason, its task state) before reviving anything. Resume with Agent(resume="${entry.agentId}", run_in_background=true, prompt="...") (foreground only when background task tools are unavailable) or reassign the mission only when the cause is transient (lost contact, timeout, OOM); a systematic cause (code or environment defect) is fixed or escalated to the human before any revive`,
      });
    }
  }
  return warnings.toSorted((a, b) => b.diedAt.localeCompare(a.diedAt));
}

export async function readTowerStatusSummary(input: ReadTowerStatusInput): Promise<string> {
  const status = await readTowerStatus(input);
  if (!status.initialized) {
    if (status.stateLost) {
      return status.active
        ? 'Tower mode: ON\nTower state was lost: .tower/comms/state.json is missing but the .tower/ directory still exists — all recorded mission, roster, and review history is gone. Report this history loss to the user; tower.send/tower.complete recover a minimal state (stamped recoveredAt) automatically.'
        : 'Tower mode: OFF';
    }
    return status.active ? 'Tower mode: ON\nTower is not initialized.' : 'Tower mode: OFF';
  }
  return [
    status.active ? 'Tower status — ON' : 'Tower mode: OFF',
    `Base: ${status.base} (mode: ${status.mode}) · You are: ${status.caller}`,
    ...summaryRecoveredAt(status),
    'Missions:',
    ...summaryMissions(status),
    ...(status.missions.length < status.missionCounts.total
      ? [
          `  (${String(status.missionCounts.closed)} closed mission(s) omitted — pass include_closed: true for full history)`,
        ]
      : []),
    ...summaryAwaitingSpawn(status),
    ...summaryDeathWarnings(status.deathWarnings),
    'Roster:',
    ...summaryRoster(status),
    ...(status.rosterCounts.shown < status.rosterCounts.total
      ? [
          `  (${String(status.rosterCounts.total - status.rosterCounts.shown)} historical dead roster entr(ies) omitted — pass include_closed: true for full history)`,
        ]
      : []),
    'Review gate:',
    ...summaryGate(status.gate),
    `Inbox: ${String(status.inbox.unread)} unread / ${String(status.inbox.total)} total message(s)`,
    `Concurrency: ${summaryConcurrency(status.concurrency)}`,
    ...(status.autoWakes?.paused === true
      ? [
          `Auto-wake: cooling down after ${String(status.autoWakes.limit)} wake turns without progress — retries automatically${status.autoWakes.resumeAt === undefined ? ' after cooldown' : ` around ${status.autoWakes.resumeAt}`}; acknowledging or advancing missions resumes immediately, and any user message resets immediately`,
        ]
      : []),
    'Recent activity:',
    ...(status.recentActivity.length > 0
      ? status.recentActivity.map((line) => `  ${line}`)
      : ['  (empty)']),
  ].join('\n');
}

function summaryMissions(state: TowerStateView): string[] {
  if (state.missions.length === 0) return ['  (none)'];
  return state.missions.map(
    (mission) =>
      `  ${mission.id} ${mission.title} — ${mission.status} · owner ${mission.owner ?? '—'} · ${mission.branch} · kind ${mission.kind}`,
  );
}

function summaryRecoveredAt(state: TowerStateView): string[] {
  if (state.recoveredAt === undefined) return [];
  return [
    `⚠️ State recovered at ${state.recoveredAt} after a state loss — all mission, roster, and review history from before that point is gone; report this history loss to the user instead of continuing as if nothing happened.`,
  ];
}

function summaryRoster(state: TowerStateView): string[] {
  if (state.roster.agents.length === 0) return ['  (none)'];
  return state.roster.agents.map((agent) => {
    const assignment =
      agent.kind === 'worker'
        ? `mission ${agent.missionId ?? '?'}`
        : `reviewing ${agent.reviewTarget ?? '?'}`;
    const death = agent.diedAt === undefined ? '' : ` · died ${agent.deathStatus ?? 'unknown'}`;
    return `  ${agent.name} (${agent.kind}) — ${assignment} · ${agent.agentId}${death}`;
  });
}

function summaryAwaitingSpawn(state: TowerStateView): string[] {
  const awaiting = state.missions.filter(
    (mission) => mission.status === 'planned' && mission.owner === undefined,
  );
  if (awaiting.length === 0) return [];
  return [
    'Awaiting spawn:',
    ...awaiting.map(
      (mission) => `  ${mission.id} [${mission.kind}] (${mission.branch}) — planned, no worker yet`,
    ),
  ];
}

function summaryDeathWarnings(warnings: readonly TowerDeathWarning[]): string[] {
  if (warnings.length === 0) return [];
  const visible = warnings.slice(0, SUMMARY_DEATH_WARNING_LIMIT);
  return [
    `Dead workers (${String(warnings.length)}):`,
    ...visible.map((warning) => `  ${warning.stoppedByUser ? '🛑' : '⚠️'} ${warning.message}`),
    ...(warnings.length > visible.length
      ? [`  (${String(warnings.length - visible.length)} more death warning(s))`]
      : []),
  ];
}

function summaryGate(gate: readonly TowerStatusGate[]): string[] {
  if (gate.length === 0) return ['  (no open missions)'];
  return gate.map((missionGate) => {
    const review = missionGate.selectedReview;
    const reviewText =
      review === undefined
        ? ''
        : ` · review round ${String(review.round)} by ${review.reviewer} ${review.status}/${review.merge || 'legacy'} · binding ${missionGate.reviewBinding ?? 'unavailable'}`;
    if (missionGate.ready) {
      return `  ${missionGate.missionId} ${missionGate.branch} — READY${missionGate.noop ? ' (zero-diff no-op)' : ''}${reviewText}`;
    }
    const reasons = missionGate.blocks.map((block) => block.reason).join(', ');
    return `  ${missionGate.missionId} ${missionGate.branch} — BLOCKED: ${reasons}${reviewText}`;
  });
}

function summaryConcurrency(snapshot: TowerStatusConcurrency): string {
  const budget = Number.isFinite(snapshot.budget) ? String(snapshot.budget) : 'unlimited';
  const base = `budget: ${budget} agent(s) · inflight: ${String(snapshot.inflight)}`;
  if (snapshot.blockedUntil === null) return `${base} · spawns open`;
  const remainingMs = snapshot.blockedUntil - Date.now();
  return remainingMs > 0
    ? `${base} · spawns paused for ~${String(Math.ceil(remainingMs / 1000))}s`
    : `${base} · spawn pause expired`;
}
