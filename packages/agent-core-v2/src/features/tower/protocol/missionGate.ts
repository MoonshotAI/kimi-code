import picomatch from 'picomatch';

import type { TowerMission, TowerRebaseWaiver, TowerReviewInfo, TowerState } from './types';
import { allowsHandoverMinorNotesMerge, isTowerReviewVerdictAllowed } from './handoverPolicy';

export type TowerWorkerRuntimeStatus = 'idle' | 'busy' | 'unknown';

export interface TowerMissionWorkerRuntime {
  readonly agentId: string;
  readonly name: string;
  readonly status: TowerWorkerRuntimeStatus;
}

export interface TowerMissionBranchObservation {
  readonly tip: string;
  readonly baseIsAncestor: boolean;
  readonly diffBase: string;
  readonly changedFiles: readonly string[];
  readonly mergeTouchedFiles: readonly string[];
}

export interface TowerMissionGitObservations {
  readonly baseTip: string;
  readonly headTip: string;
  readonly checkedOutBranch?: string;
  readonly baseDirtyFiles: readonly string[];
  readonly branch?: TowerMissionBranchObservation;
}

export type TowerReviewBinding = 'exact-tip' | 'clean-rebase-waived' | 'stale-tip';

export type TowerMissionGateReason =
  | 'not-completed'
  | 'open-tasks'
  | 'blockers'
  | 'worker-busy'
  | 'worker-unknown'
  | 'deps-unmerged'
  | 'branch-missing'
  | 'read-only-survey'
  | 'stale-base'
  | 'no-review'
  | 'review-hold'
  | 'not-clean'
  | 'review-not-approved'
  | 'tip-moved'
  | 'completion-tip-mismatch'
  | 'review-mission-mismatch'
  | 'out-of-scope'
  | 'base-mismatch'
  | 'base-dirty';

export interface TowerMissionGateBlock {
  readonly reason: TowerMissionGateReason;
  readonly message: string;
}

export interface TowerMissionGateInput {
  readonly state: TowerState;
  readonly mission: TowerMission;
  readonly reviews: readonly TowerReviewInfo[];
  readonly workers: readonly TowerMissionWorkerRuntime[];
  readonly observations: TowerMissionGitObservations;
}

export interface TowerMissionGateResult {
  readonly ready: boolean;
  readonly noop: boolean;
  readonly blocks: readonly TowerMissionGateBlock[];
  readonly selectedReview?: TowerReviewInfo;
  readonly reviewBinding?: TowerReviewBinding;
  readonly observations: TowerMissionGitObservations;
}

export function selectMissionReview(
  state: TowerState,
  mission: TowerMission,
  reviews: readonly TowerReviewInfo[],
): TowerReviewInfo | undefined {
  const siblingMissions = state.missions.filter(
    (candidate) => candidate.branch === mission.branch && candidate.id !== mission.id,
  );
  const stamped = reviews.filter((review) => review.mission === mission.id);
  const candidates =
    stamped.length > 0
      ? reviews.filter(
          (review) =>
            review.mission === mission.id ||
            (review.mission === undefined && siblingMissions.length === 0),
        )
      : reviews.filter((review) => review.mission === undefined);
  return candidates.at(-1);
}

export function evaluateMissionGate(input: TowerMissionGateInput): TowerMissionGateResult {
  const { state, mission, reviews, workers, observations } = input;
  const selectedReview =
    mission.kind === 'survey' ? undefined : selectMissionReview(state, mission, reviews);
  const reviewBinding = reviewBindingFor(mission, selectedReview, observations.branch?.tip);
  const result = (blocks: readonly TowerMissionGateBlock[]): TowerMissionGateResult => ({
    ready: blocks.length === 0,
    noop: blocks.length === 0 && mission.kind === 'survey',
    blocks,
    selectedReview,
    reviewBinding,
    observations,
  });
  const block = (reason: TowerMissionGateReason, message: string): TowerMissionGateResult =>
    result([{ reason, message: `merge blocked: ${message}` }]);

  const commonBlocks: TowerMissionGateBlock[] = [];
  if (mission.status !== 'completed') {
    commonBlocks.push({
      reason: 'not-completed',
      message: `merge blocked: mission ${mission.id} is ${mission.status} — only a completed mission can merge`,
    });
  }
  const openTasks = mission.tasks.filter((task) => !task.done && task.dropped !== true);
  if (openTasks.length > 0) {
    commonBlocks.push({
      reason: 'open-tasks',
      message: `merge blocked: mission ${mission.id} has ${String(openTasks.length)} open task(s): ${openTasks.map((task) => `"${task.text}"`).join(', ')}`,
    });
  }
  if (mission.blockers.length > 0) {
    commonBlocks.push({
      reason: 'blockers',
      message: `merge blocked: mission ${mission.id} has ${String(mission.blockers.length)} blocker(s): ${mission.blockers.join(' | ')}`,
    });
  }
  const busyWorkers = workers.filter((worker) => worker.status === 'busy');
  if (busyWorkers.length > 0) {
    commonBlocks.push({
      reason: 'worker-busy',
      message: `merge blocked: worker(s) ${busyWorkers.map((worker) => worker.name).join(', ')} are mid-turn — a completed mission's worker may simply be finishing its final summary; retry shortly once every mission worker is idle`,
    });
  }
  const unknownWorkers = workers.filter((worker) => worker.status === 'unknown');
  if (unknownWorkers.length > 0) {
    commonBlocks.push({
      reason: 'worker-unknown',
      message: `merge blocked: worker runtime for ${unknownWorkers.map((worker) => worker.name).join(', ')} cannot be observed authoritatively — unknown is not idle; retry from the main tower agent`,
    });
  }
  if (commonBlocks.length > 0) return result(commonBlocks);

  const branch = observations.branch;
  if (branch === undefined) {
    return block(
      'branch-missing',
      `mission ${mission.id} branch "${mission.branch}" does not exist — spawn a worker and complete the mission before merging`,
    );
  }

  const unmergedDeps = mission.deps.filter((dep) => {
    const dependency = state.missions.find((candidate) => candidate.id === dep);
    return dependency !== undefined && dependency.status !== 'merged' && dependency.status !== 'abandoned';
  });
  if (unmergedDeps.length > 0) {
    return block(
      'deps-unmerged',
      `dependencies not merged yet (${unmergedDeps.join(', ')}) — merge in Dependency Flow order`,
    );
  }

  if (mission.kind === 'survey') {
    if (branch.changedFiles.length > 0) {
      return block(
        'read-only-survey',
        `survey mission ${mission.id} is read-only but ${mission.branch} has ${String(branch.changedFiles.length)} changed file(s): ${branch.changedFiles.slice(0, 5).join(', ')} — investigate the worker; if the changes are worth keeping, move them onto a build mission's branch`,
      );
    }
    return result([]);
  }

  if (!branch.baseIsAncestor) {
    return block(
      'stale-base',
      mission.kind === 'artifact'
        ? `${mission.branch} is behind base "${state.base}" — the base moved after this branch spawned, so merging now could land artifacts that were never produced or accepted against the current base; run tower.rebase({ mission: "${mission.id}" }) first (it rebases in the mission worktree and refuses while the worker is mid-turn or the worktree is dirty), then have the worker run tower.complete with the current report and key_artifacts at the rebased tip, present that new request and record fresh artifact acceptance of the entire tip immediately when the user has asked for the merge, otherwise only after explicit user approval — and retry the merge`
        : `${mission.branch} is behind base "${state.base}" — the base moved after this branch spawned, so merging now could land code that was never built or reviewed against the current base; run tower.rebase({ mission: "${mission.id}" }) first (it rebases in the mission worktree, refuses while the worker is mid-turn or the worktree is dirty, and conflict-free rebases waive the re-review, including chained rebases), then retry the merge`,
    );
  }
  if (selectedReview === undefined) {
    return block(
      'no-review',
      mission.kind === 'artifact'
        ? `${mission.branch} is waiting for artifact acceptance — present the key artifacts and explain that approval covers the entire committed tip, then record acceptance with tower.review({ status: "clean", merge: "merge", ... }) immediately when the user has asked for the merge, otherwise only after explicit user approval; an independent reviewer is not required`
        : `${mission.branch} has no review — assign a reviewer first`,
    );
  }
  if (!isTowerReviewVerdictAllowed(mission.kind, state.handover, selectedReview.reviewer)) {
    return block(
      'review-not-approved',
      `${mission.branch} has a review submitted by tower itself — during handover a build mission requires an independent reviewer, not tower self-approval; spawn a reviewer for "${mission.branch}"`,
    );
  }
  if (
    mission.kind === 'artifact' &&
    (selectedReview.reviewer !== 'tower' || selectedReview.mission !== mission.id)
  ) {
    return block(
      'no-review',
      `${mission.branch} is still waiting for mission-matching artifact acceptance recorded by reviewer=tower — the latest applicable review by ${selectedReview.reviewer} cannot substitute for it; present the key artifacts and the whole-tip approval scope, and record tower.review immediately when the user has asked for the merge, otherwise only after explicit user approval`,
    );
  }
  if (selectedReview.merge === 'hold') {
    return block(
      'review-hold',
      mission.kind === 'artifact'
        ? `latest artifact acceptance record (round ${String(selectedReview.round)} by ${selectedReview.reviewer}) says hold — do not merge until later clean artifact acceptance with merge approval supersedes it`
        : `latest applicable review (round ${String(selectedReview.round)} by ${selectedReview.reviewer}) says hold — do not merge until a later clean review with merge approval supersedes it`,
    );
  }
  if (
    selectedReview.status !== 'clean' &&
    !allowsHandoverMinorNotesMerge(mission.kind, state.handover, selectedReview)
  ) {
    return block(
      'not-clean',
      mission.kind === 'artifact'
        ? `latest artifact feedback (round ${String(selectedReview.round)} by ${selectedReview.reviewer}) is "${selectedReview.status}" — rework and fresh clean artifact acceptance are required`
        : `latest review (round ${String(selectedReview.round)} by ${selectedReview.reviewer}) is "${selectedReview.status}" — a clean round is required`,
    );
  }
  const mergeVerdict = selectedReview.merge || '';
  if (mergeVerdict !== 'merge' && (mission.kind === 'artifact' || mergeVerdict !== '')) {
    return block(
      'review-not-approved',
      mission.kind === 'artifact'
        ? `latest clean artifact acceptance (round ${String(selectedReview.round)} by ${selectedReview.reviewer}) has merge verdict "${mergeVerdict || '(missing)'}" — only artifact acceptance with merge verdict "merge" can pass`
        : `latest clean review (round ${String(selectedReview.round)} by ${selectedReview.reviewer}) has merge verdict "${mergeVerdict}" — fix-then-merge is not approval; only a clean review with merge verdict "merge" can pass`,
    );
  }
  if (reviewBinding === 'stale-tip') {
    return block(
      'tip-moved',
      mission.kind === 'artifact'
        ? `${mission.branch} moved since the artifact acceptance (accepted ${selectedReview.reviewedCommit.slice(0, 7)}, tip ${branch.tip.slice(0, 7)}) — have the worker run tower.complete with the current report and key_artifacts at the moved tip, present that new request and record fresh artifact acceptance of the entire tip immediately when the user has asked for the merge, otherwise only after explicit user approval — and retry the merge; rebase never waives artifact acceptance`
        : `${mission.branch} moved since the clean review (reviewed ${selectedReview.reviewedCommit.slice(0, 7)}, tip ${branch.tip.slice(0, 7)}) — re-review required`,
    );
  }
  if (mission.kind === 'artifact') {
    if (mission.completionTip === undefined) {
      return block(
        'completion-tip-mismatch',
        `${mission.branch} has artifact acceptance but no recorded completion tip — the acceptance cannot be tied to a recorded delivery; ask the worker to run tower.complete (inside TowerExec) at the current tip with key_artifacts, present those key artifacts and the whole-tip approval scope, then record fresh acceptance immediately when the user has asked for the merge, otherwise only after explicit user approval`,
      );
    }
    if (selectedReview.reviewedCommit !== mission.completionTip) {
      return block(
        'completion-tip-mismatch',
        `${mission.branch} was accepted at ${selectedReview.reviewedCommit.slice(0, 7)} but its acceptance-request covered ${mission.completionTip.slice(0, 7)} — the recorded acceptance covered a different tip; ask the worker to run tower.complete (inside TowerExec) at the current tip with key_artifacts, present those key artifacts and the whole-tip approval scope, then record fresh acceptance immediately when the user has asked for the merge, otherwise only after explicit user approval`,
      );
    }
  }
  const siblingMissions = state.missions.filter(
    (candidate) => candidate.branch === mission.branch && candidate.id !== mission.id,
  );
  if (selectedReview.mission === undefined && siblingMissions.length > 0) {
    return block(
      'review-mission-mismatch',
      `"${mission.branch}" is shared with other mission record(s) ${siblingMissions.map((sibling) => `${sibling.id} (${sibling.status})`).join(', ')}, and the latest clean review (round ${String(selectedReview.round)} by ${selectedReview.reviewer}) predates mission-stamped reviews — re-review ${mission.id} so the gate can tell which mission was audited`,
    );
  }
  const forbiddenScopes = state.handover?.forbiddenScopes ?? [];
  if (forbiddenScopes.length > 0) {
    const forbiddenHits = branch.changedFiles.filter((file) =>
      forbiddenScopes.some((glob) => picomatch.isMatch(file, glob)),
    );
    if (forbiddenHits.length > 0) {
      return block(
        'out-of-scope',
        `${mission.branch} changes files matching handover charter forbiddenScopes (${forbiddenScopes.join(', ')}): ${forbiddenHits.slice(0, 5).join(', ')} — charter forbiddenScopes are hard red lines and cannot be widened during handover; revert those changes on the branch or abandon the mission`,
      );
    }
  }
  const outOfScope = branch.changedFiles.filter(
    (file) => !mission.scope.some((glob) => picomatch.isMatch(file, glob)),
  );
  if (outOfScope.length > 0) {
    return block(
      'out-of-scope',
      `${mission.branch} changed files outside mission ${mission.id} scope (${mission.scope.join(', ')}): ${outOfScope.join(', ')} — the tower must widen the mission scope (tower.mission scope patch) or revert those changes`,
    );
  }
  if (observations.checkedOutBranch !== state.base) {
    return block(
      'base-mismatch',
      observations.checkedOutBranch === undefined
        ? `the main checkout is in a detached HEAD state — check out the recorded base branch "${state.base}" before merging; nothing was merged`
        : `the main checkout is on "${observations.checkedOutBranch}", not the recorded base "${state.base}" — switch it back (\`git checkout ${state.base}\`) and retry, or when development has moved to "${observations.checkedOutBranch}", re-anchor the workspace to it first (/tower ${observations.checkedOutBranch}, or tower.init({ base: "${observations.checkedOutBranch}" })); nothing was merged`,
    );
  }
  const dirty = new Set(observations.baseDirtyFiles);
  const blockedDirty = branch.mergeTouchedFiles.filter((file) => dirty.has(file));
  if (blockedDirty.length > 0) {
    return block(
      'base-dirty',
      `the main checkout has uncommitted changes in file(s) this merge would overwrite: ${blockedDirty.slice(0, 5).join(', ')} — commit or stash them first, then retry; nothing was merged`,
    );
  }
  return result([]);
}

export function rebaseWaiversOf(mission: TowerMission): readonly TowerRebaseWaiver[] {
  const chain = mission.rebaseWaivers ?? [];
  const legacy = mission.lastRebase;
  if (legacy === undefined) return chain;
  const last = chain.at(-1);
  return last !== undefined && last.fromCommit === legacy.fromCommit && last.toCommit === legacy.toCommit
    ? chain
    : [...chain, legacy];
}

function reviewBindingFor(
  mission: TowerMission,
  review: TowerReviewInfo | undefined,
  tip: string | undefined,
): TowerReviewBinding | undefined {
  if (review === undefined || tip === undefined) return undefined;
  if (review.reviewedCommit === tip) return 'exact-tip';
  if (mission.kind === 'artifact') return 'stale-tip';
  const waivers = rebaseWaiversOf(mission);
  let cursor = review.reviewedCommit;
  const visited = new Set([cursor]);
  for (;;) {
    const hop = waivers.find((waiver) => waiver.fromCommit === cursor);
    if (hop === undefined) return 'stale-tip';
    if (hop.toCommit === tip) return 'clean-rebase-waived';
    if (visited.has(hop.toCommit)) return 'stale-tip';
    visited.add(hop.toCommit);
    cursor = hop.toCommit;
  }
}
