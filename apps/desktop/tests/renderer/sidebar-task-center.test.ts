// @vitest-environment jsdom
import { createApp, h, nextTick, ref } from 'vue';
import { expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';

const mainView = ref('chat');
vi.mock('@moonshot-ai/app-client/client', () => ({
  useKimiWebClient: () => ({ mainView, flatSessions: ref([]), doneSessions: ref([]), backend: ref('local') }),
}));
vi.mock('@moonshot-ai/app-client/stores', () => ({
  sessionViewsStore: () => ({ sessionsForView: [], pinnedSessions: [], pendingBySession: {}, unreadBySession: {}, workspaceGroups: [] }),
  workspacesStore: () => ({ activeWorkspaceId: null }),
  sessionsStore: () => ({ activeSessionId: undefined }),
}));
vi.mock('@moonshot-ai/app-components', async importOriginal => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-components')>();
  return {
    ...actual,
    SessionListPanel: { render: () => null },
    SearchSessionsDialog: { render: () => null },
    RcDeviceSwitcher: { render: () => null },
  };
});
vi.mock('../../src/renderer/components/UserMenu.vue', () => ({ default: { render: () => null } }));
vi.mock('../../src/renderer/components/DebugMenu.vue', () => ({ default: { render: () => null } }));
vi.mock('../../src/renderer/components/UpdateIndicator.vue', () => ({ default: { render: () => null } }));
vi.mock('../../src/renderer/composables/useShortcuts', () => ({
  resolvedBindingKeys: () => [],
  shortcutTooltip: (text: string) => ({ text, keys: [] }),
}));

import Sidebar from '../../src/renderer/components/Sidebar.vue';

it('offers the task center without a project or conversation and marks the global page active', async () => {
  const host = document.createElement('div');
  const open = vi.fn();
  const app = createApp({ render: () => h(Sidebar, { onOpenTaskCenter: open }) }).use(createKimiI18n({ locale: 'en' }));
  document.body.append(host);
  app.mount(host);
  try {
    const button = [...host.querySelectorAll('button')].find(item => item.textContent?.trim() === 'Task Center');
    expect(button).toBeDefined();
    button!.click();
    expect(open).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledWith();
    mainView.value = 'taskCenter';
    await nextTick();
    expect(button!.getAttribute('aria-current')).toBe('page');
  } finally {
    app.unmount();
    host.remove();
    mainView.value = 'chat';
  }
});
