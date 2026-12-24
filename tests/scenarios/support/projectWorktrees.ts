import type { ThreadDto } from './projects';

export interface WorktreeWorkspaceDto {
  readonly kind: 'worktree';
  readonly worktree_id: string;
  readonly path: string;
  readonly branch?: string;
  readonly link: 'attached' | 'released' | 'missing';
}

export interface WorktreeThreadDto extends ThreadDto {
  readonly workspace?: { readonly kind: 'main'; readonly path: string } | WorktreeWorkspaceDto;
}

export interface WorktreeThreadListDto {
  readonly threads: readonly WorktreeThreadDto[];
  readonly main_folder_users: readonly { readonly thread_id: string; readonly title: string }[];
}

export interface ProjectWorktreeDto {
  readonly id: string;
  readonly path: string;
  readonly branch?: string;
  readonly state: 'preparing' | 'in_use' | 'kept' | 'spare' | 'attention' | 'removing';
  readonly attention?: 'missing' | 'moved' | 'broken' | 'offline';
  readonly kept_reason?: string;
  readonly thread_id?: string;
  readonly last_thread_id?: string;
  readonly setup?: { readonly status: string; readonly exit_code?: number };
}

export interface ProjectWorktreesDto {
  readonly repo: { readonly is_repo: boolean; readonly unavailable_reason?: string };
  readonly items: readonly ProjectWorktreeDto[];
}

export interface GlobalWorktreesDto {
  readonly items: readonly {
    readonly path: string;
    readonly name: string;
    readonly project?: { readonly id: string; readonly deleted: boolean };
  }[];
}

export interface WorktreeRemovalDto {
  readonly worktree_id: string;
  readonly removed: boolean;
  readonly saved_to?: string;
  readonly error?: string;
}

export interface WorktreeForgottenDto {
  readonly worktree_id: string;
  readonly forgotten: boolean;
  readonly path?: string;
  readonly error?: string;
}

export interface MergeResultDto {
  readonly thread_id: string;
  readonly status: 'merged' | 'conflict' | 'blocked' | 'failed';
}

export interface FreeSpacePlanDto {
  readonly groups: readonly { readonly kind: string; readonly worktree_ids: readonly string[] }[];
}

export interface ScriptDto {
  readonly kind: 'setup' | 'cleanup';
  readonly status: 'none' | 'approved' | 'needs_review';
  readonly sha256?: string;
}
