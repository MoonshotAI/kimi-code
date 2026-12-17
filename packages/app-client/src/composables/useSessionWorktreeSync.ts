import { watch } from 'vue';
import { sessionWorktreeBlocksSend, sessionWorktreeHoldsPrompts } from '@moonshot-ai/app-core/lib';
import { sessionReadScope } from '../client/observationScope';
import { filesStore } from '../stores/files';
import { sessionsStore } from '../stores/sessions';
import { usePromptPipeline } from './usePromptPipeline';
import { useSessionInfo } from './useSessionInfo';
import { useWorkspaceFiles } from './useWorkspaceFiles';

export function useSessionWorktreeSync() {
  const { refresh: refreshSessionInfo } = useSessionInfo();
  const { loadGitStatus } = useWorkspaceFiles();

  function reloadSessionDirectoryViews(id: string): void {
    if (!sessionsStore().sessions.some((session) => session.id === id)) return;
    const readOptions = id === sessionsStore().activeSessionId
      ? sessionReadScope.options(id)
      : sessionReadScope.offscreenOptions(id);
    filesStore().clearSessionFileTree(id);
    void loadGitStatus(id, readOptions);
    void refreshSessionInfo(id, readOptions);
  }

  function observeSessionWorktrees(): () => void {
    const { syncWorktreeHold } = usePromptPipeline();
    const stops = [
      watch(
        () =>
          sessionsStore().sessions
            .filter((session) => sessionWorktreeHoldsPrompts(session) || sessionWorktreeBlocksSend(session))
            .map((session) => session.id)
            .join('\n'),
        (next, previous) => {
          const stillGated = new Set(next === '' ? [] : next.split('\n'));
          for (const id of previous === '' ? [] : previous.split('\n')) {
            if (stillGated.has(id)) continue;
            syncWorktreeHold(id);
            reloadSessionDirectoryViews(id);
          }
        },
      ),
      watch(
        () =>
          sessionsStore().sessions.flatMap((session) => {
            const held = session.worktree?.heldPrompt;
            return held === undefined ? [] : [`${session.id} ${held.promptId} ${held.failure === undefined ? 'held' : 'failed'}`];
          }),
        (next, previous = []) => {
          const changed = new Set([...next, ...previous].filter((entry) => !next.includes(entry) || !previous.includes(entry)));
          for (const id of new Set([...changed].map((entry) => entry.split(' ')[0]!))) syncWorktreeHold(id);
        },
        { immediate: true },
      ),
      watch(
        () => new Map(sessionsStore().sessions.map((session) => [session.id, session.cwd])),
        (next, previous) => {
          for (const [id, cwd] of next) {
            const before = previous.get(id);
            if (before !== undefined && before !== cwd) reloadSessionDirectoryViews(id);
          }
        },
      ),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  }

  return { observeSessionWorktrees };
}
