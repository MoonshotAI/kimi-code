import { registerErrorDomain, type ErrorDomain } from '#/_base/errors/codes';

export const KimiProjectErrors = {
  codes: {
    PROJECT_NOT_FOUND: 'project.not_found',
    PROJECT_STATE_INVALID: 'project.state_invalid',
    PROJECT_ROLE_NOT_FOUND: 'project.role_not_found',
    PROJECT_WORKTREE_NOT_FOUND: 'project.worktree_not_found',
    PROJECT_WORKTREE_OWNED: 'project.worktree_owned',
    PROJECT_MERGE_BLOCKED: 'project.merge_blocked',
    PROJECT_SCRIPT_CHANGED: 'project.script_changed',
    THREAD_NOT_FOUND: 'project.thread_not_found',
  },
} as const satisfies ErrorDomain;

registerErrorDomain(KimiProjectErrors);
