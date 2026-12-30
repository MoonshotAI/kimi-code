// @vitest-environment jsdom
import { computed, createApp, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clientPinia } from '../../src/renderer/client/stores';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';
import { getIcon, type IconName } from '../../src/renderer/ui/icons/icons';
import ProjectChatHeader from '../../src/renderer/components/projects/ProjectChatHeader.vue';
import { ProjectShellKey, type ProjectShell } from '../../src/renderer/components/projects/useProjectShell';

let app: App | null = null;
let host: HTMLElement | null = null;

function mountHeader(locale: 'zh' | 'en', name = 'Tower Projects') {
  const openSettings = vi.fn();
  const shell = {
    projectId: ref('p1'),
    name: ref(name),
    look: computed(() => ({ icon: undefined, color: undefined })),
    threads: ref([]),
    panelOpen: ref(false),
    settings: ref<{ projectId: string } | null>(null),
    openSettings,
    showThreads: vi.fn(),
    showDetails: vi.fn(),
    renameProject: vi.fn(),
    archiveProject: vi.fn(),
    deletingId: ref<string | null>(null),
  } as unknown as ProjectShell;

  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    components: { ProjectChatHeader },
    template: '<ProjectChatHeader />',
  });
  app.use(clientPinia);
  app.use(createKimiI18n({ locale }));
  app.provide(IconResolverKey, (icon: string) => getIcon(icon as IconName)?.component);
  app.provide(ProjectShellKey, shell);
  app.mount(host);
  return { openSettings, host };
}

beforeEach(() => {
  document.body.innerHTML = '';
});

afterEach(() => {
  app?.unmount();
  app = null;
  host = null;
  document.body.innerHTML = '';
});

describe('ProjectChatHeader settings button', () => {
  it('sits at the right end of the title bar with Chinese label and opens settings directly', async () => {
    const { openSettings, host } = mountHeader('zh');
    const header = host.querySelector('.project-head')!;
    const button = header.querySelector<HTMLButtonElement>('.project-head-settings')!;
    const more = header.querySelector<HTMLButtonElement>('.project-head-more')!;

    expect(button).not.toBeNull();
    expect(button.tagName).toBe('BUTTON');
    expect(button.type).toBe('button');
    expect(button.getAttribute('aria-label')).toBe('Tower 项目设置');
    expect(more.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const links = header.querySelector('.project-head-links')!;
    expect(links).not.toBeNull();
    expect(links.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(header.querySelectorAll(':scope > button')).toHaveLength(2);
    expect([...header.querySelectorAll(':scope > button')].at(-1)).toBe(button);

    button.click();
    await nextTick();
    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(openSettings).toHaveBeenCalledWith('p1');
    expect(document.querySelector('.project-menu')).toBeNull();
  });

  it('uses the English settings copy in English locale', () => {
    const { host } = mountHeader('en');
    expect(host.querySelector('.project-head-settings')?.getAttribute('aria-label')).toBe('Tower Project settings');
  });

  it('keeps the three-dot menu and its settings action working', async () => {
    const { openSettings } = mountHeader('zh');
    const more = document.querySelector<HTMLButtonElement>('.project-head-more')!;
    more.click();
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();

    const menuItem = document.querySelector<HTMLElement>('[data-project-action="settings"]');
    expect(menuItem).not.toBeNull();
    expect(menuItem!.textContent?.trim()).toBe('Tower 项目设置');

    menuItem!.click();
    await nextTick();
    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(openSettings).toHaveBeenCalledWith('p1');
  });
});
