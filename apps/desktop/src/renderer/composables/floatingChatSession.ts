import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useSidebarTabs } from '@moonshot-ai/app-core';
import type { SessionMenuAction } from '@moonshot-ai/app-components';
import { useConfirmDialog, useSessionViews } from '@moonshot-ai/app-client/composables';
import { track } from '@moonshot-ai/app-client/contracts';
import { sessionListStore, sessionViewsStore } from '@moonshot-ai/app-client/stores';
import type { useKimiWebClient } from '@moonshot-ai/app-client/client';

export type FloatingChatSessionAction = Exclude<SessionMenuAction, 'rename' | 'emoji' | 'copyId' | 'copyLink'>;

export interface FloatingChatSessionView {
  id: string;
  title: string;
  pinned: boolean;
  unread: boolean;
  stateTag: 'open' | 'done';
}

type Client = ReturnType<typeof useKimiWebClient>;

export function useFloatingChatSession(client: Client) {
  const { t } = useI18n();
  const { confirm } = useConfirmDialog();
  const { sidebarTabs } = useSidebarTabs();
  const session = computed<FloatingChatSessionView | null>(() => {
    const id = client.activeSessionId.value;
    if (!id) return null;
    const open = client.sessions.value.find((s) => s.id === id);
    const unread = sessionViewsStore().unreadBySession[id] ?? false;
    if (open !== undefined) return { id, title: open.title, pinned: useSessionViews().activeSessionPinned.value, unread, stateTag: 'open' };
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
      case 'archive': void archive(current); return;
      case 'export': void client.exportSessionWithToast(id); return;
      case 'delete': void client.deleteSessionWithToast(id); return;
    }
  }

  async function archive(current: FloatingChatSessionView): Promise<void> {
    const done = sidebarTabs.value;
    const confirmed = await confirm({
      title: t(done ? 'sidebar.markDoneConfirmTitle' : 'sidebar.archiveConfirmTitle'),
      message: t(done ? 'sidebar.markDoneConfirmMessage' : 'sidebar.archiveConfirmMessage', { title: current.title }),
      confirmLabel: t(done ? 'sidebar.markDone' : 'sidebar.archive'),
      cancelLabel: t('common.cancel'),
    });
    if (confirmed) await client.archiveSessionWithToast(current.id);
  }

  function rename(title: string): void {
    const current = session.value;
    if (current !== null) void client.renameSession(current.id, title);
  }

  return { session, run, rename };
}
