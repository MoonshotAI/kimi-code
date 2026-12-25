import type { AppSessionWorktree } from '../../core/api';

const MAX_REMEMBERED = 64;
const originals = new Map<string, AppSessionWorktree>();
const shown = new Set<string>();

export function rememberCreateRun(sessionId: string, worktree: AppSessionWorktree): void {
  if (worktree.setup.purpose !== 'create' || worktree.setup.status !== 'ready') return;
  originals.delete(sessionId);
  originals.set(sessionId, worktree);
  while (originals.size > MAX_REMEMBERED) originals.delete(originals.keys().next().value!);
}

export function recallCreateRun(sessionId: string): AppSessionWorktree | null {
  return originals.get(sessionId) ?? null;
}

export function noteCreateBlockShown(sessionId: string): boolean {
  const first = !shown.delete(sessionId);
  shown.add(sessionId);
  while (shown.size > MAX_REMEMBERED) shown.delete(shown.values().next().value!);
  return first;
}

export function forgetCreateRuns(): void {
  originals.clear();
  shown.clear();
}
