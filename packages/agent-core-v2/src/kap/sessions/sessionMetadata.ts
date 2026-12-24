import { CHILD_SESSION_KIND_KEY, PARENT_SESSION_ID_KEY } from '#/app/sessionIndex/sessionIndex';

export const SESSION_WORKTREE_METADATA_KEY = 'worktree';

export const RESERVED_SESSION_METADATA_KEYS: ReadonlySet<string> = new Set([
  'cwd',
  'goal',
  PARENT_SESSION_ID_KEY,
  CHILD_SESSION_KIND_KEY,
  SESSION_WORKTREE_METADATA_KEY,
]);

export function customSessionMetadata(
  metadata: Record<string, unknown> | undefined,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(metadata ?? {}).filter(([key]) => !RESERVED_SESSION_METADATA_KEYS.has(key)),
  );
}
