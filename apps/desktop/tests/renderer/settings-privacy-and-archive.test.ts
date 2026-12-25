// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue';

vi.mock('../../src/renderer/markdown', () => ({
  Markdown: defineComponent({ render: () => h('div') }),
  HistoryImageCacheKey: Symbol('HistoryImageCache'),
  createHistoryImageCache: () => ({}),
}));

import type { AppConfig, AppSession } from '../../src/renderer/core/api';
import { initClientApi, resetClientApi, resetKimiClientDeps, setKimiClientDeps, startKimiClient } from '../../src/renderer/client/client';
import { clientPinia } from '../../src/renderer/client/stores';
import { appSession, createFakeKimiWebApi } from '../../src/renderer/client/testing';
import { ConfirmDialogHost } from '../../src/renderer/features';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';
import SettingsDialog from '../../src/renderer/components/settings/SettingsDialog.vue';

const i18n = createKimiI18n({ locale: 'en' });
const { t } = i18n.global;
let app: App | undefined;
let stopClient = (): void => {};

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) await nextTick();
};
const button = (name: string, root: ParentNode): HTMLButtonElement => {
  const found = [...root.querySelectorAll<HTMLButtonElement>('button')].filter((el) => el.textContent?.trim() === name);
  if (found.length !== 1) throw new Error(`Found ${found.length} buttons named ${name}`);
  return found[0]!;
};

async function mount(props: () => Record<string, unknown>, api: Parameters<typeof createFakeKimiWebApi>[0] = {}): Promise<void> {
  initClientApi(createFakeKimiWebApi(api));
  setKimiClientDeps({ t: (key, params) => (params === undefined ? t(key) : t(key, params)) });
  stopClient = startKimiClient();
  const host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () => [
      h(SettingsDialog, {
        colorScheme: 'light',
        fontScale: 'medium',
        notify: false,
        notifySound: false,
        onFetchUsage: async () => ({ kind: 'error' as const, message: '' }),
        ...props(),
      }),
      h(ConfirmDialogHost),
    ],
  });
  app.use(i18n);
  app.use(clientPinia);
  app.provide(IconResolverKey, () => ({ render: () => h('svg') }));
  app.mount(host);
  await flush();
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
});

afterEach(() => {
  stopClient();
  app?.unmount();
  app = undefined;
  document.body.innerHTML = '';
  resetClientApi();
  resetKimiClientDeps();
  vi.unstubAllGlobals();
});

describe('the usage data switch', () => {
  const usageSwitch = (): HTMLElement => {
    const found = document.querySelector<HTMLElement>(`[role="switch"][aria-label="${t('settings.telemetry')}"]`);
    if (found === null) throw new Error('The usage data switch is missing');
    return found;
  };

  it('turns usage data off and on again as the user chooses', async () => {
    const config = ref({ providers: {} } as AppConfig);
    const onUpdateConfig = vi.fn((patch: Partial<AppConfig>) => {
      config.value = { ...config.value, ...patch };
    });
    await mount(() => ({ config: config.value, onUpdateConfig }));
    expect(usageSwitch().getAttribute('aria-checked')).toBe('true');

    usageSwitch().click();
    await flush();
    expect(onUpdateConfig).toHaveBeenLastCalledWith({ telemetry: false });
    expect(usageSwitch().getAttribute('aria-checked')).toBe('false');

    usageSwitch().click();
    await flush();
    expect(onUpdateConfig).toHaveBeenLastCalledWith({ telemetry: true });
  });
});

describe('archived sessions in settings', () => {
  const archived = (id: string, title: string): AppSession =>
    appSession({ id, title, archived: true, archivedAt: '2026-01-02T00:00:00.000Z' });
  const row = (title: string): HTMLElement => {
    const found = [...document.querySelectorAll<HTMLElement>('.archive-row')].find((el) => el.textContent?.includes(title));
    if (found === undefined) throw new Error(`No archived session ${title}`);
    return found;
  };
  const titles = (): (string | undefined)[] =>
    [...document.querySelectorAll('.archive-name')].map((el) => el.textContent?.trim());
  let run = 0;
  const deleteSession = vi.fn(async (_id: string) => ({ deleted: true as const }));
  const restoreSession = vi.fn(async (id: string) => ({ ...archived(id, 'Release notes'), archived: false }));

  beforeEach(async () => {
    run += 1;
    deleteSession.mockClear();
    restoreSession.mockClear();
    await mount(() => ({ initialTab: 'archived' }), {
      listSessions: async () => ({ items: [archived(`notes-${run}`, 'Release notes'), archived(`bug-${run}`, 'Fix the login bug')], hasMore: false, nextPageToken: null, total: 2 }),
      deleteSession,
      restoreSession,
    });
    await vi.waitFor(() => row('Release notes'));
  });

  it('deletes only the chosen session, after the user confirms', async () => {
    button(t('admin.delete'), row('Fix the login bug')).click();
    await flush();
    const dialog = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].at(-1)!;
    expect(dialog.textContent).toContain('Fix the login bug');
    expect(deleteSession).not.toHaveBeenCalled();

    button(t('sidebar.deleteConfirmButton'), dialog).click();
    await vi.waitFor(() => expect(titles()).toEqual(['Release notes']));
    expect(deleteSession).toHaveBeenCalledExactlyOnceWith(`bug-${run}`);
    expect(restoreSession).not.toHaveBeenCalled();
  });

  it('keeps the session when the user cancels', async () => {
    button(t('admin.delete'), row('Fix the login bug')).click();
    await flush();
    const dialog = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].at(-1)!;
    button(t('common.cancel'), dialog).click();
    await flush();

    expect(deleteSession).not.toHaveBeenCalled();
    expect(titles()).toHaveLength(2);
  });

  it('restores only the chosen session', async () => {
    button(t('settings.archivedRestore'), row('Release notes')).click();
    await vi.waitFor(() => expect(titles()).toEqual(['Fix the login bug']));
    expect(restoreSession).toHaveBeenCalledExactlyOnceWith(`notes-${run}`);
    expect(deleteSession).not.toHaveBeenCalled();
  });

  it('gives archived rows no full-row hover background while keeping restore and delete always shown', () => {
    const target = row('Release notes');
    expect(target.getAttribute('role')).toBeNull();
    expect(target.getAttribute('tabindex')).toBeNull();
    expect(button(t('settings.archivedRestore'), target)).toBeDefined();
    expect(button(t('admin.delete'), target)).toBeDefined();

    const source = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        '../../src/renderer/features/settings/panels/ArchivedPanel.vue',
      ),
      'utf8',
    );
    const hoverBackgrounds = [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(
      ([, selector, body]) =>
        selector!.includes(':hover') && /\.archive-row\b/.test(selector!) && /background/.test(body!),
    );
    expect(hoverBackgrounds).toEqual([]);
  });

  it('highlights the matched part of an archived title while searching', async () => {
    const input = document.querySelector<HTMLInputElement>('.archive-search input')!;
    input.value = 'login';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    expect(titles()).toEqual(['Fix the login bug']);
    const name = row('Fix the login bug').querySelector('.archive-name')!;
    expect([...name.querySelectorAll('mark')].map((el) => el.textContent)).toEqual(['login']);
  });
});
