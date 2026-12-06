/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import { Event2 } from '#/app/event/event2';

export type WorkspaceFilesChangeKind =
  | 'undo'
  | 'redo'
  | 'restore'
  | 'restore_before_turn'
  | 'merge'
  | 'worktree_disposed';

export interface WorkspaceFilesChangedPayload {
  readonly kind: WorkspaceFilesChangeKind;
  readonly workspaceRoot: string;
  readonly paths?: readonly string[];
  readonly worktreeRoots?: readonly string[];
}

export class WorkspaceFilesChanged extends Event2<WorkspaceFilesChangedPayload> {
  static override readonly type = 'workspace.files_changed';
}

export interface WorkspaceFilesChanged extends WorkspaceFilesChangedPayload {}
