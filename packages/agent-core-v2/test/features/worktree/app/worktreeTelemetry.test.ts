import { describe, expect, it } from 'vitest';

import { Error2 } from '#/_base/errors/errors';
import type { WorktreeCheckout } from '#/features/worktree/app/worktree';
import {
  coreWorktreeErrorCode,
  isDiskFullErrorText,
  unpushedCommitsBucket,
  worktreeOriginOf,
  worktreeSessionProperties,
} from '#/features/worktree/app/worktreeTelemetry';
import { ErrorCodes } from '#/errors';

function checkout(kind: WorktreeCheckout['kind']): WorktreeCheckout {
  return {
    repoRoot: '/secret/repo',
    checkoutRoot: '/secret/repo',
    relativePath: '',
    kind,
    bare: false,
  };
}

describe('worktree telemetry helpers', () => {
  it('classifies product-managed and external linked worktrees', () => {
    expect(worktreeOriginOf(undefined)).toBeUndefined();
    expect(worktreeOriginOf(checkout('main'))).toBeUndefined();
    expect(worktreeOriginOf(checkout('managed'))).toBe('product');
    expect(worktreeOriginOf(checkout('linked'))).toBe('external');
  });

  it('projects session properties without leaking checkout paths', () => {
    expect(worktreeSessionProperties(undefined)).toEqual({ is_worktree: false });
    expect(worktreeSessionProperties(checkout('main'))).toEqual({ is_worktree: false });
    expect(worktreeSessionProperties(checkout('managed'))).toEqual({
      is_worktree: true,
      worktree_origin: 'product',
    });
    expect(worktreeSessionProperties(checkout('linked'))).toEqual({
      is_worktree: true,
      worktree_origin: 'external',
    });
  });

  it.each([
    [0, '0'],
    [1, '1-5'],
    [5, '1-5'],
    [6, '6-20'],
    [20, '6-20'],
    [21, '20+'],
    [500, '20+'],
  ] as const)('buckets %i unique commits as %s', (count, bucket) => {
    expect(unpushedCommitsBucket(count)).toBe(bucket);
  });

  it('recognizes disk-full diagnostics locally without exposing raw output', () => {
    expect(isDiskFullErrorText('fatal: No space left on device')).toBe(true);
    expect(isDiskFullErrorText('write error: ENOSPC')).toBe(true);
    expect(isDiskFullErrorText('fatal: branch already exists')).toBe(false);
  });

  it('only exposes bounded engine worktree error codes', () => {
    expect(
      coreWorktreeErrorCode(
        new Error2(ErrorCodes.WORKTREE_GIT_FAILED, 'fatal: /secret/repo', { details: { stderr: 'leak' } }),
      ),
    ).toBe('worktree.git_failed');
    expect(coreWorktreeErrorCode(new Error2(ErrorCodes.SESSION_NOT_FOUND, 'missing'))).toBeUndefined();
    expect(coreWorktreeErrorCode(new Error('/secret/repo'))).toBeUndefined();
  });
});
