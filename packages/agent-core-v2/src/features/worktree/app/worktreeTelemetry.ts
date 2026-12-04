import type { ISessionScopeHandle } from '#/_base/di/scope';
import { LOCAL_ENVIRONMENT_ID } from '#/environment/environment';
import { isError2 } from '#/errors';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionWorkdir } from '#/session/workdir/workdir';

import { WorktreeErrors } from './errors';
import type { WorktreeCheckout } from './worktree';

export type WorktreeOrigin = 'product' | 'external';
export type CoreWorktreeErrorCode = (typeof WorktreeErrors.codes)[keyof typeof WorktreeErrors.codes];
export type UnpushedCommitsBucket = '0' | '1-5' | '6-20' | '20+';

export interface WorktreeSessionProperties {
  readonly is_worktree: boolean;
  readonly worktree_origin?: WorktreeOrigin;
}

const CORE_WORKTREE_ERROR_CODES = new Set<string>(Object.values(WorktreeErrors.codes));

export function worktreeOriginOf(checkout: WorktreeCheckout | undefined): WorktreeOrigin | undefined {
  if (checkout?.kind === 'managed') return 'product';
  if (checkout?.kind === 'linked') return 'external';
  return undefined;
}

export function worktreeSessionProperties(checkout: WorktreeCheckout | undefined): WorktreeSessionProperties {
  const origin = worktreeOriginOf(checkout);
  return origin === undefined ? { is_worktree: false } : { is_worktree: true, worktree_origin: origin };
}

export async function sessionWorktreeProperties(
  session: ISessionScopeHandle,
  resolveCheckout: (cwd: string) => Promise<WorktreeCheckout | undefined>,
): Promise<WorktreeSessionProperties> {
  if (session.accessor.get(ISessionWorkdir).environmentId !== LOCAL_ENVIRONMENT_ID) {
    return worktreeSessionProperties(undefined);
  }
  const checkout = await resolveCheckout(session.accessor.get(ISessionContext).cwd).catch(() => undefined);
  return worktreeSessionProperties(checkout);
}

export function unpushedCommitsBucket(count: number): UnpushedCommitsBucket {
  if (count <= 0) return '0';
  if (count <= 5) return '1-5';
  if (count <= 20) return '6-20';
  return '20+';
}

export function isDiskFullErrorText(text: string): boolean {
  return /No space left on device|ENOSPC/i.test(text);
}

export function coreWorktreeErrorCode(error: unknown): CoreWorktreeErrorCode | undefined {
  if (!isError2(error)) return undefined;
  return CORE_WORKTREE_ERROR_CODES.has(error.code) ? (error.code as CoreWorktreeErrorCode) : undefined;
}
