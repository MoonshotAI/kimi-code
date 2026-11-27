import { computed } from 'vue';
import type { SessionMenuAction } from '@moonshot-ai/app-components';
import { track } from '@moonshot-ai/app-client/contracts';
import { sessionListStore, sessionViewsStore } from '@moonshot-ai/app-client/stores';
import type { useKimiWebClient } from '@moonshot-ai/app-client/client';

export type FloatingChatSessionAction = Exclude<SessionMenuAction, 'rename' | 'emoji' | 'copyId'>;

export interface FloatingChatSessionView {
  id: string;
  title: string;
  pinned: boolean;
  unread: boolean;
  stateTag: 'open' | 'done';
}

type Client = ReturnType<typeof useKimiWebClient>;

export function useFloatingChatSession(client: Client) {
  const session = computed<FloatingChatSessionView | null>(() => {
    const id = client.activeSessionId.value;
    if (!id) return null;
    const open = client.sessions.value.find((s) => s.id === id);
    const unread = sessionViewsStore().unreadBySession[id] ?? false;
    if (open !== undefined) return { id, title: open.title, pinned: sessionViewsStore().activeSessionPinned, unread, stateTag: 'open' };
    const done = sessionListStore().doneSessions.find((s) => s.id === id);
    return done === undefined ? null : { id, title: done.title, pinned: false, unread, stateTag: 'done' };
  });

  function run(action: FloatingChatSessionAction): void {
    const current = session.value;
    if (current === null) return;
    const { id } = current;
    switch (action) {
      case 'unread':
        if (current.unread) sessionViewsStore().clearUnread(id);
        else sessionViewsStore().markManualUnread(id);
        return;
      case 'fork': void client.forkSession(id); return;
      case 'reload':
        track('session_menu_action', { action: 'reload' });
        void client.reloadSession(id);
        return;
      case 'pin': client.togglePinSession(id); return;
      case 'restore': void client.restoreSessionWithToast(id); return;
      case 'archive': void client.archiveSessionWithToast(id); return;
      case 'export': void client.exportSessionWithToast(id); return;
      case 'delete': void client.deleteSessionWithToast(id); return;
    }
  }

  function rename(title: string): void {
    const current = session.value;
    if (current !== null) void client.renameSession(current.id, title);
  }

  return { session, run, rename };
}
