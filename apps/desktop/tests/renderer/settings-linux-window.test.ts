// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';

const desktop = vi.hoisted(() => {
  sessionStorage.setItem('kimi-desktop', '1');
  sessionStorage.setItem('kimi-desktop-platform', 'linux');
  sessionStorage.setItem('kimi-native-titlebar', '0');
  const bridge = {
    setLinuxNativeTitleBar: vi.fn(),
    onUpdateStatus: () => () => {},
    getUpdateStatus: async () => ({ state: 'idle' }),
    getUpdateAutoDownload: async () => true,
  };
  Object.assign(window, { kimiDesktop: bridge });
  return bridge;
});

vi.mock('../../src/renderer/markdown', () => ({
  Markdown: { render: () => null },
  HistoryImageCacheKey: Symbol('HistoryImageCache'),
  createHistoryImageCache: () => ({}),
}));

import {
  initClientApi,
  resetClientApi,
  resetKimiClientDeps,
  setKimiClientDeps,
  startKimiClient,
} from '../../src/renderer/client/client';
import { useConfirmDialog } from '../../src/renderer/client/composables';
import { clientPinia, configStore } from '../../src/renderer/client/stores';
import type { KimiWebApi } from '../../src/renderer/core/api';
import { createFakeKimiWebApi } from '../../src/renderer/client/testing';
import SettingsDialog from '../../src/renderer/components/settings/SettingsDialog.vue';
import ConfirmDialogHost from '../../src/renderer/features/dialogs/ConfirmDialogHost.vue';
import { cleanup, getByRole, msg, press, render, screen, settle, textOf, typeInto } from './features/helpers/dom';

let stopClient = (): void => {};
const onClose = vi.fn();

async function open(props: Record<string, unknown> = {}, api: Partial<KimiWebApi> = {}): Promise<void> {
  initClientApi(createFakeKimiWebApi(api));
  setKimiClientDeps({ t: (key, params) => msg(key, params) });
  stopClient = startKimiClient();
  const Page = defineComponent({
    setup: () => () => [
      h(SettingsDialog, {
        colorScheme: 'light',
        fontScale: 'medium',
        notify: false,
        notifySound: false,
        onFetchUsage: async () => ({ kind: 'error' as const, message: '' }),
        onClose,
        ...props,
      }),
      h(ConfirmDialogHost),
    ],
  });
  render(Page, {}, { plugins: [clientPinia] });
  await settle(8);
}

const titleBar = () => screen.getByRole('switch', { name: msg('settings.nativeTitleBar') });
const confirmation = () => screen.queryAllByRole('dialog').find((dialog) => textOf(dialog).includes(msg('settings.nativeTitleBarRestartMessage')));
const answer = async (name: string): Promise<void> => {
  getByRole(confirmation()!, 'button', { name }).click();
  await settle(8);
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
});

afterEach(() => {
  useConfirmDialog().settle(false);
  cleanup();
  stopClient();
  resetClientApi();
  resetKimiClientDeps();
  configStore().resetConfig();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('changes the title bar only after the user agrees to a restart', async () => {
  await open();
  expect(titleBar().getAttribute('aria-checked')).toBe('false');
  titleBar().click();
  await settle(8);
  expect(textOf(confirmation()!)).toContain(msg('settings.nativeTitleBarRestartTitle'));
  await answer(msg('common.cancel'));
  expect(confirmation()).toBeUndefined();
  expect(desktop.setLinuxNativeTitleBar).not.toHaveBeenCalled();
  expect(titleBar().getAttribute('aria-checked')).toBe('false');

  desktop.setLinuxNativeTitleBar.mockResolvedValueOnce({ status: 'cancelled' });
  titleBar().click();
  await settle(8);
  await answer(msg('settings.nativeTitleBarRestartConfirm'));
  expect(titleBar().getAttribute('aria-checked')).toBe('false');

  desktop.setLinuxNativeTitleBar.mockResolvedValueOnce({ status: 'relaunching' });
  titleBar().click();
  await settle(8);
  await answer(msg('settings.nativeTitleBarRestartConfirm'));
  expect(desktop.setLinuxNativeTitleBar.mock.calls).toEqual([[true], [true]]);
  expect(titleBar().getAttribute('aria-checked')).toBe('true');
});

it('closes the question first and settings second with Escape', async () => {
  await open();
  titleBar().click();
  await settle(8);
  expect(confirmation()).not.toBeUndefined();
  press(document.activeElement ?? document.body, 'Escape');
  await settle(8);
  expect(confirmation()).toBeUndefined();
  expect(onClose).not.toHaveBeenCalled();
  const behind = vi.fn();
  window.addEventListener('keydown', behind);
  press(document.body, 'x');
  expect(behind).toHaveBeenCalledOnce();
  press(document.body, 'Escape');
  window.removeEventListener('keydown', behind);
  await settle(8);
  expect(onClose).toHaveBeenCalledOnce();
  expect(behind).toHaveBeenCalledOnce();
  expect(desktop.setLinuxNativeTitleBar).not.toHaveBeenCalled();
});

it('asks before closing with unsaved instructions', async () => {
  await open({ initialTab: 'agent' }, {
    readHostTextFile: async (path) => ({ path, content: 'Be brief.', revision: 'r1' }),
  });
  screen.getAllByRole('button').find((button) => textOf(button).startsWith(msg('settings.globalAgentsMdTitle')))!.click();
  await settle(8);
  const editor = () => screen.getByRole('textbox', { name: msg('settings.globalAgentsMdTitle') }) as HTMLInputElement;
  expect(editor().value).toBe('Be brief.');
  typeInto(editor(), 'Be thorough.');
  await settle();
  const leave = async (name: string) => {
    press(editor(), 'Escape');
    await settle(8);
    const question = screen.getAllByRole('dialog').at(-1)!;
    expect(textOf(question)).toContain(msg('settings.globalAgentsMdDiscardMessage'));
    getByRole(question, 'button', { name }).click();
    await settle(8);
  };
  await leave(msg('common.cancel'));
  expect(onClose).not.toHaveBeenCalled();
  expect(editor().value).toBe('Be thorough.');
  await leave(msg('settings.globalAgentsMdDiscardConfirm'));
  expect(screen.queryByRole('textbox', { name: msg('settings.globalAgentsMdTitle') })).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
  press(document.body, 'Escape');
  await settle(8);
  expect(onClose).toHaveBeenCalledOnce();
});
