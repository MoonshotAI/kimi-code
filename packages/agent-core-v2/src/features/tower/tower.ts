import { createDecorator } from "#/_base/di/instantiation";

export const TOWER_TOOL_NAMES = ['TowerExec'] as const;

export const REMOVED_TOWER_TOOL_API: Readonly<Record<string, string>> = {
  TowerInit: 'tower.init(...)',
  TowerPlan: 'tower.plan(...)',
  TowerSpawn: 'tower.spawn(...)',
  TowerMerge: 'tower.merge(...)',
  TowerRebase: 'tower.rebase(...)',
  TowerTeardown: 'tower.teardown(...)',
  TowerComplete: 'tower.complete(...)',
  TowerSend: 'tower.send(...)',
  TowerInbox: 'tower.inbox.list()',
  TowerFinding: 'tower.finding(...)',
  TowerReview: 'tower.review(...)',
  TowerMission: 'tower.mission(...)',
  TowerStatus: 'tower.status()',
};

export const TOWER_MAIN_EXECUTION_TOOL_NAMES: readonly string[] = [
  'TowerExec',
  ...Object.keys(REMOVED_TOWER_TOOL_API).filter(
    (name) => name !== 'TowerComplete' && name !== 'TowerInbox' && name !== 'TowerStatus',
  ),
];

export const TOWER_WORKER_EXECUTION_TOOL_NAMES: readonly string[] = [
  'TowerExec',
  'TowerComplete',
  'TowerSend',
  'TowerFinding',
  'TowerReview',
  'TowerMission',
];

export const TOWER_SANDBOX_OP_METADATA = 'tower-sandbox-op';

export const TOWER_WORKER_PROFILE = 'tower-worker';

export function hasPinnedPermissionMode(profileName: string | undefined): boolean {
  return profileName === TOWER_WORKER_PROFILE;
}

export const TOWER_FLAG_ID = 'tower';
export const TOWER_FLAG_ENV = 'KIMI_CODE_EXPERIMENTAL_TOWER';

export type TowerEnterFailure =
  | {
      readonly entered: false;
      readonly reason: 'not-main-agent' | 'experiment-off' | 'feature-not-assembled';
    }
  | {
      readonly entered: false;
      readonly reason: 'owned-by-live-session';
      readonly owner: string;
      readonly ownerTitle?: string;
    };

export type TowerEnterResult = { readonly entered: true } | TowerEnterFailure;

export type TowerExitReason = 'user' | 'takeover' | 'foreign-reconcile' | 'mode-mutex';

export function towerEnterFailureMessage(failure: TowerEnterFailure): string {
  switch (failure.reason) {
    case 'not-main-agent':
      return 'tower mode is only supported by the main agent';
    case 'experiment-off':
      return 'the tower experiment is disabled; enable it with KIMI_CODE_EXPERIMENTAL_TOWER=1 or `[experimental] tower = true` in config.toml';
    case 'feature-not-assembled':
      return 'the tower feature is not assembled in this process; a restart is required';
    case 'owned-by-live-session': {
      const owner =
        failure.ownerTitle === undefined
          ? failure.owner
          : `${failure.ownerTitle} (${failure.owner})`;
      return `another live session owns the workspace tower (session ${owner})`;
    }
  }
}

export type TowerAutoWakePauseReason = 'no_progress' | 'overloaded' | 'quota_exhausted';

export interface TowerAutoWakeState {
  readonly consecutive: number;
  readonly limit: number;
  readonly paused: boolean;
  readonly pauseReason?: TowerAutoWakePauseReason;
  readonly resumeAt?: string;
}

export interface IAgentTowerService {
  readonly _serviceBrand: undefined;

  readonly isActive: boolean;
  enter(base?: string): Promise<TowerEnterResult>;
  exit(reason?: TowerExitReason): Promise<void>;
  isBranchLeased(branch: string): boolean;
  withBranchLease<T>(branch: string, execute: () => Promise<T>): Promise<T>;
  autoWakeState(): TowerAutoWakeState;
  noteProgress(): void;
}

export const IAgentTowerService = createDecorator<IAgentTowerService>('agentTowerService');
