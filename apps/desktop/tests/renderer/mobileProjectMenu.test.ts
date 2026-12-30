// @vitest-environment jsdom
import { computed, createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import MobileChatHeader from '../../src/renderer/components/mobile/MobileChatHeader.vue';
import { ProjectShellKey, type ProjectShell } from '../../src/renderer/components/projects/useProjectShell';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';

const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1';

let app: App | undefined;
let host: HTMLElement;
beforeEach(() => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(PHONE);
  host = document.createElement('div');
  document.body.append(host);
});
afterEach(() => {
  app?.unmount();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function open(projectId: string | undefined) {
  const shell = {
    projectId: computed(() => projectId),
    name: computed(() => 'Atlas Reader'),
    threads: ref([]),
    deletingId: ref<string | null>(null),
    openSettings: vi.fn(),
    renameProject: vi.fn(async () => undefined),
    archiveProject: vi.fn(async () => undefined),
  };
  const session = { onRename: vi.fn(), onArchive: vi.fn(), onDeleteSession: vi.fn() };
  app = createApp({ render: () => h(MobileChatHeader, { title: 'First chat', permission: 'manual', canManageSession: true, ...session }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, () => defineComponent({ setup: () => () => h('svg') }));
  app.provide(ProjectShellKey, shell as unknown as ProjectShell);
  app.mount(host);
  return { shell, session };
}

async function pick(label: string): Promise<void> {
  host.querySelector<HTMLButtonElement>('.mch-more-btn')!.click();
  await nextTick();
  await nextTick();
  const item = [...document.querySelectorAll<HTMLButtonElement>('.sheet-panel button')].find((button) => button.textContent?.trim() === label);
  expect(item, label).toBeDefined();
  item!.click();
  await nextTick();
}

it('acts on the Tower Project, never on its chat', async () => {
  const { shell, session } = open('p1');
  await pick('Tower Project settings');
  expect(shell.openSettings).toHaveBeenCalledWith('p1');
  await pick('Archive');
  expect(shell.archiveProject).toHaveBeenCalledWith('p1');
  await pick('Delete');
  expect(shell.deletingId.value).toBe('p1');

  await pick('Rename');
  await nextTick();
  const input = document.querySelector<HTMLInputElement>('.mch-rename-body input')!;
  expect(input.value).toBe('Atlas Reader');
  input.value = 'Atlas Notes';
  input.dispatchEvent(new Event('input'));
  await nextTick();
  document.querySelector<HTMLButtonElement>('.mch-rename-body button')!.click();
  expect(shell.renameProject).toHaveBeenCalledWith('p1', 'Atlas Notes');
  for (const action of Object.values(session)) expect(action).not.toHaveBeenCalled();
});

it('keeps acting on the session in an ordinary chat', async () => {
  const { shell, session } = open(undefined);
  await pick('Delete');
  expect(session.onDeleteSession).toHaveBeenCalledTimes(1);
  expect(shell.deletingId.value).toBeNull();
});
