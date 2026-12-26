import type { PermissionMode } from '#/agent/permissionPolicy/types';

export type TowerAgentKind = 'worker' | 'reviewer';

export interface TowerRosterEntry {
  readonly name: string;
  readonly agentId: string;
  readonly sessionId?: string;
  readonly kind: TowerAgentKind;
  readonly missionId?: string;
  readonly reviewTarget?: string;
  readonly reviewTargetTip?: string;
  readonly reviewMissionId?: string;
  readonly worktree?: string;
  readonly branch?: string;
  readonly spawnedAt: string;
  readonly lastInboxReadAt?: string;
  readonly inboxAckIds?: string[];
  readonly diedAt?: string;
  readonly deathStatus?: string;
  readonly deathReason?: string;
}

export interface TowerRoster {
  readonly agents: TowerRosterEntry[];
}

export type TowerMissionStatus =
  | 'planned'
  | 'active'
  | 'completed'
  | 'blocked'
  | 'paused'
  | 'merged'
  | 'abandoned';

export type TowerMissionKind = 'build' | 'survey' | 'artifact';

export interface TowerMissionTask {
  text: string;
  done: boolean;
  dropped?: boolean;
  acceptance?: boolean;
}

export interface TowerRebaseWaiver {
  readonly fromCommit: string;
  readonly toCommit: string;
}

export interface TowerMission {
  readonly id: string;
  readonly title: string;
  readonly slug: string;
  kind: TowerMissionKind;
  scope: string[];
  readonly branch: string;
  readonly worktree: string;
  spawnBase?: string;
  deps: string[];
  lastRebase?: TowerRebaseWaiver;
  rebaseWaivers?: TowerRebaseWaiver[];
  completionTip?: string;
  keyArtifacts?: string[];
  status: TowerMissionStatus;
  owner?: string;
  context?: string;
  tasks: TowerMissionTask[];
  notes: string[];
  blockers: string[];
}

export interface TowerState {
  readonly version: 1;
  readonly base: string;
  readonly mode: 'branch' | 'pr';
  readonly createdAt: string;
  recoveredAt?: string;
  sessionId?: string;
  inboxAckIds?: string[];
  roster: TowerRoster;
  missions: TowerMission[];
  handover?: TowerHandoverState;
  lastHandover?: TowerHandoverState;
  scheduledHandover?: ScheduledTowerHandover;
  handoverNeedsUserRestart?: boolean;
  handoverFrictions?: Record<string, TowerHandoverFriction>;
}

export interface TowerHandoverFriction {
  readonly count: number;
  readonly detail: string;
  readonly tip: string;
  readonly firstAt: string;
  readonly lastAt: string;
}

export interface ScheduledTowerHandover {
  readonly vision: string;
  readonly deliveryLevel?: TowerDeliveryLevel;
  readonly boundaries: string;
  readonly directions: readonly string[];
  readonly forbiddenScopes?: readonly string[];
  readonly verifyCommands?: readonly string[];
  readonly allowExternalSideEffects?: boolean;
  readonly startAt: string;
  readonly hours: number;
  readonly permissionModeBefore: PermissionMode;
  readonly scheduledAt: string;
}

export type TowerDeliveryLevel = 'poc' | 'demo' | 'commercial';

export interface TowerHandoverState {
  readonly vision: string;
  readonly deliveryLevel?: TowerDeliveryLevel;
  readonly boundaries: string;
  readonly directions: readonly string[];
  readonly forbiddenScopes?: readonly string[];
  readonly verifyCommands?: readonly string[];
  readonly allowExternalSideEffects?: boolean;
  readonly baseTipAtStart?: string;
  readonly inheritedMissionIds?: readonly string[];
  readonly preexistingMissionIds?: readonly string[];
  readonly startedAt: string;
  readonly deadlineAt: string;
  readonly permissionModeBefore: PermissionMode;
}

export type TowerFindingType = 'bug' | 'improve' | 'vuln' | 'idea';
export type TowerFindingSeverity = 'low' | 'medium' | 'high' | 'critical';

export type TowerReviewStatus = 'clean' | `p1-${number}items` | `p2-${number}items`;
export type TowerReviewMerge = 'merge' | 'fix-then-merge' | 'hold';

export interface TowerReviewInfo {
  readonly reviewer: string;
  readonly target: string;
  readonly round: number;
  readonly status: string;
  readonly merge: string;
  readonly reviewedCommit: string;
  readonly date: string;
  readonly file: string;
  readonly mtimeMs: number;
  readonly seq?: number;
  readonly mission?: string;
}

export interface TowerInboxItem {
  readonly messageId: string;
  readonly file: string;
  readonly from: string;
  readonly to: string;
  readonly subject: string;
  readonly sentAt: string;
  readonly scope?: string;
  readonly action?: string;
  readonly consentRef?: string;
  readonly body: string;
}
