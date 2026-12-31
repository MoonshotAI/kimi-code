import { KapError } from '../errors/kapError';
import { ErrorCode } from '../protocol/error-codes';

export class WorktreeError extends KapError {
  override readonly name = 'WorktreeError';
}

export function stateInvalid(message: string): WorktreeError {
  return new WorktreeError(ErrorCode.WORKTREE_STATE_INVALID, message);
}
