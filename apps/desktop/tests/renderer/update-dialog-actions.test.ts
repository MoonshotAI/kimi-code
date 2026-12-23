// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';

const bridge = vi.hoisted(() => {
  const installUpdate = vi.fn<() => Promise<void>>(async () => {});
  const downloadUpdate = vi.fn<() => Promise<void>>(async () => {});
  const listeners: ((status: unknown) => void)[] = [];
  vi.stubGlobal('kimiDesktop', {
    getUpdateStatus: async () => ({ state: 'idle' }),
    onUpdateStatus: (listener: (status: unknown) => void) => listeners.push(listener),
    downloadUpdate,
    installUpdate,
  });
  return { installUpdate, downloadUpdate, listeners };
});

vi.mock('../../src/renderer/markdown', () => ({ Markdown: defineComponent({ render: () => h('div') }) }));

import { useUpdateStatus, type UpdateStatus } from '../../src/renderer/client/composables';
import { clientPinia } from '../../src/renderer/client/stores';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';
import UpdateDialog from '../../src/renderer/components/UpdateDialog.vue';

const { t } = createKimiI18n({ locale: 'en' }).global;
const update = useUpdateStatus();
let app: App | undefined;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) await nextTick();
};
const report = (status: UpdateStatus): void => {
  for (const listener of bridge.listeners) listener(status);
};
const dialog = (): Element | null => document.querySelector('[role="dialog"]');
const open = async (): Promise<void> => {
  update.openDialog();
  await flush();
};
const choose = async (name: string): Promise<void> => {
  const found = [...document.querySelectorAll<HTMLElement>('[role="dialog"] button, [role="dialog"] a')].find(
    (el) => el.textContent?.trim() === name,
  );
  if (found === undefined) throw new Error(`Nothing named ${name} in the update dialog`);
  found.click();
  await flush();
};

beforeEach(() => {
  bridge.installUpdate.mockClear();
  bridge.downloadUpdate.mockClear();
  const host = document.createElement('div');
  document.body.append(host);
  app = createApp(UpdateDialog);
  app.use(createKimiI18n({ locale: 'en' }));
  app.use(clientPinia);
  app.provide(IconResolverKey, () => ({ render: () => h('svg') }));
  app.mount(host);
});

afterEach(() => {
  update.dialogOpen.value = false;
  app?.unmount();
  app = undefined;
  document.body.innerHTML = '';
});

it('installs a downloaded update when the user restarts now, and not when they put it off', async () => {
  report({ state: 'downloaded', version: '2.0.0' });
  await open();
  await choose(t('sidebar.updateRestartLater'));
  expect(bridge.installUpdate).not.toHaveBeenCalled();
  expect(dialog()).toBeNull();

  await open();
  await choose(t('sidebar.updateRestartNow'));
  expect(bridge.installUpdate).toHaveBeenCalledTimes(1);
});

it('stops offering a skipped version and offers the next one', async () => {
  report({ state: 'available', version: '2.1.0' });
  await open();
  expect(update.visible.value).toBe(true);

  await choose(t('sidebar.updateSkip'));
  expect(dialog()).toBeNull();
  expect(update.visible.value).toBe(false);
  expect(bridge.downloadUpdate).not.toHaveBeenCalled();

  report({ state: 'available', version: '2.2.0' });
  expect(update.visible.value).toBe(true);
});
