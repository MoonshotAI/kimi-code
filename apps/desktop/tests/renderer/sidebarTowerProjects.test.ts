// @vitest-environment jsdom
import { computed, createApp, defineComponent, h, nextTick, ref } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clientPinia, sessionShellStore } from '../../src/renderer/client/stores';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';
import { getIcon, ICONS, type IconName } from '../../src/renderer/ui/icons/icons';

vi.mock('../../src/renderer/client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/client/composables')>();
  const { sessionShellStore: shell } = await import('../../src/renderer/client/stores');
  const go = (view: 'chat' | 'projects' | 'extensions') => () => { shell().mainView = view; };
  return {
    ...actual,
    useProjectsNavigation: () => ({ openProjects: go('projects'), closeProjects: go('chat') }),
    useExtensionsNavigation: () => ({ openExtensions: go('extensions'), closeExtensions: go('chat') }),
    useSessionViews: () => ({
      sessionsForView: computed(() => []), pinnedSessions: computed(() => []), projectSessions: computed(() => []),
      pendingBySession: computed(() => ({})), workspaceGroups: computed(() => []),
    }),
    useWorkspaceViews: () => ({ activeWorkspaceId: ref('ws-1') }),
  };
});
vi.mock('../../src/renderer/client/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/client/client')>();
  const { sessionShellStore: shell } = await import('../../src/renderer/client/stores');
  return {
    ...actual,
    useKimiWebClient: () => ({
      flatSessions: computed(() => []), doneSessions: computed(() => []), backend: ref('default'),
      mainView: computed(() => shell().mainView), loadAllSessions: vi.fn(), ensureDoneSessions: vi.fn(), notify: vi.fn(),
    }),
  };
});
vi.mock('../../src/renderer/components/UserMenu.vue', () => ({ default: defineComponent({ render: () => h('div') }) }));
vi.mock('../../src/renderer/components/UpdateIndicator.vue', () => ({ default: defineComponent({ render: () => h('div') }) }));
vi.mock('../../src/renderer/components/DebugMenu.vue', () => ({ default: defineComponent({ render: () => h('div') }) }));
vi.mock('../../src/renderer/features', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/features')>();
  const stub = defineComponent({ render: () => h('div') });
  return { ...actual, RcDeviceSwitcher: stub, SessionListPanel: stub, SearchSessionsDialog: stub };
});

import Sidebar from '../../src/renderer/components/Sidebar.vue';

let unmount: () => void = () => undefined;
beforeEach(() => { sessionShellStore().mainView = 'chat'; });
afterEach(() => { unmount(); document.body.replaceChildren(); sessionShellStore().mainView = 'chat'; });

it('has Tower Projects directly below Extensions; only the open page is marked, and a second click closes it', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp({ render: () => h(Sidebar) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.use(clientPinia);
  app.provide(IconResolverKey, (name: string) => getIcon(name as IconName)?.component);
  app.mount(host);
  unmount = () => app.unmount();

  const extensions = host.querySelector<HTMLButtonElement>('.extensions-entry')!;
  const projects = host.querySelector<HTMLButtonElement>('[data-testid="tower-projects"]')!;
  expect(extensions.nextElementSibling).toBe(projects);
  expect(projects.textContent?.trim()).toBe('Tower Projects');
  const marked = () => [...host.querySelectorAll('[aria-current="page"]')];
  const drawing = (name: IconName) => ICONS[name].svg.match(/\bd="([^"]+)"/)![1];
  const drawn = () => projects.querySelector('path')?.getAttribute('d');
  expect(marked()).toEqual([]);
  expect(drawn()).toBe(drawing('tower-project'));

  projects.click();
  await nextTick();
  expect(marked()).toEqual([projects]);
  expect(drawn()).toBe(drawing('tower-project-selected'));

  extensions.click();
  await nextTick();
  expect(marked()).toEqual([extensions]);

  projects.click();
  await nextTick();
  projects.click();
  await nextTick();
  expect(marked()).toEqual([]);
  expect(sessionShellStore().mainView).toBe('chat');
});
