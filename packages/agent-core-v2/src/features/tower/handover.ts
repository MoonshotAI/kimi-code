import type { PromptOrigin } from '#/agent/contextMemory/types';

import type { TowerState, TowerHandoverState } from './protocol/types';

export const TOWER_HANDOVER_ORIGIN_NAME = 'tower_handover';
export const HANDOVER_JOURNAL_FILE = 'HANDOVER.md';

export const HANDOVER_DEFAULT_HOURS = 8;
export const HANDOVER_MIN_HOURS = 0.05;
export const HANDOVER_MAX_HOURS = 72;
export const HANDOVER_CLOSING_GRACE_MS = 10 * 60_000;
export const HANDOVER_IDLE_AFTER_MS = 60_000;
export const HANDOVER_IDLE_NO_PROGRESS_LIMIT = 3;
export const HANDOVER_IDLE_BACKOFF_MS = 15 * 60_000;

export function isHumanPromptOrigin(origin: PromptOrigin | undefined): boolean {
  if (origin === undefined) return false;
  return (
    origin.kind === 'user' ||
    origin.kind === 'plugin_command' ||
    (origin.kind === 'skill_activation' && origin.trigger === 'user-slash')
  );
}

export function handoverDeadlineMs(handover: TowerHandoverState): number {
  return Date.parse(handover.deadlineAt);
}

export function handoverPhase(handover: TowerHandoverState, nowMs: number): 'running' | 'closing' {
  return nowMs >= handoverDeadlineMs(handover) ? 'closing' : 'running';
}

export function handoverAutoStopAtMs(handover: TowerHandoverState): number {
  return handoverDeadlineMs(handover) + HANDOVER_CLOSING_GRACE_MS;
}

export function isHandoverClosing(handover: TowerHandoverState, nowMs: number): boolean {
  return nowMs >= handoverDeadlineMs(handover);
}

export function isHandoverWorkerSpawnAllowed(
  handover: TowerHandoverState | undefined,
  nowMs: number,
): boolean {
  return handover === undefined || !isHandoverClosing(handover, nowMs);
}

export function restoreHandoverPermissionMode(
  permissionMode: {
    readonly mode: TowerHandoverState['permissionModeBefore'];
    setMode(mode: TowerHandoverState['permissionModeBefore']): void;
  },
  handover: TowerHandoverState,
): string {
  if (handover.permissionModeBefore === 'auto') {
    return '';
  }
  if (permissionMode.mode !== 'auto') {
    return ` Main permission mode is currently "${permissionMode.mode}" (left unchanged because it is no longer auto).`;
  }
  try {
    permissionMode.setMode(handover.permissionModeBefore);
    return ` Main permission mode restored to "${handover.permissionModeBefore}".`;
  } catch (error) {
    return ` Warning: failed to restore permission mode "${handover.permissionModeBefore}" (${error instanceof Error ? error.message : String(error)}).`;
  }
}

export function handoverProgressFingerprint(
  state: TowerState,
  branchTips: ReadonlyMap<string, string | undefined>,
): string {
  return state.missions
    .map(
      (mission) =>
        `${mission.id}:${mission.status}:${mission.completionTip ?? ''}:${mission.tasks.filter((task) => task.done).length}:${branchTips.get(mission.branch) ?? ''}`,
    )
    .join('|');
}
