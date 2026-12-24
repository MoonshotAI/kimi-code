// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpdateStatus } from '../../src/renderer/client/composables/useUpdateStatus';
import type { PreventSleepState } from '../../src/shared/prevent-sleep';
import type { RuntimeEnvironmentSaveResult, RuntimeEnvironmentState } from '../../src/shared/runtime-environment';

const production: RuntimeEnvironmentState = {
  available: true,
  enabled: false,
  overrides: {},
  appliedEnabled: false,
  appliedOverrides: {},
};

const desktop = vi.hoisted(() => {
  sessionStorage.setItem('kimi-desktop', '1');
  sessionStorage.setItem('kimi-desktop-platform', 'darwin');
  const updateListeners: Array<(status: unknown) => void> = [];
  const bridge = {
    updateListeners,
    getPreventSleepState: vi.fn(),
    setPreventSystemSleep: vi.fn(),
    setPreventLidSleep: vi.fn(),
    getVibrancy: vi.fn(async () => true),
    setVibrancy: vi.fn(),
    listOpenInApps: vi.fn(),
    openInApp: vi.fn(),
    setDockIconChoice: vi.fn(),
    getUpdateStatus: vi.fn(async () => ({ state: 'idle' })),
    onUpdateStatus: vi.fn((listener: (status: unknown) => void) => {
      updateListeners.push(listener);
      return () => {};
    }),
    checkForUpdates: vi.fn(),
    downloadUpdate: vi.fn(async () => {}),
    installUpdate: vi.fn(async () => {}),
    getUpdateAutoDownload: vi.fn(async () => true),
    setUpdateAutoDownload: vi.fn(async () => {}),
    getRuntimeEnvironmentState: vi.fn(),
    saveRuntimeEnvironment: vi.fn(),
    track: vi.fn(),
  };
  Object.assign(window, { kimiDesktop: bridge });
  return bridge;
});

vi.mock('../../src/renderer/markdown', () => ({
  Markdown: { render: () => null },
  HistoryImageCacheKey: Symbol('HistoryImageCache'),
  createHistoryImageCache: () => ({}),
}));

import type { AppConfig } from '../../src/renderer/core/api';
import {
  initClientApi,
  resetClientApi,
  resetKimiClientDeps,
  setKimiClientDeps,
  startKimiClient,
} from '../../src/renderer/client/client';
import { useUpdateStatus } from '../../src/renderer/client/composables';
import { clientPinia, configStore } from '../../src/renderer/client/stores';
import { createFakeKimiWebApi } from '../../src/renderer/client/testing';
import SettingsDialog from '../../src/renderer/components/settings/SettingsDialog.vue';
import { useDefaultOpenInTarget } from '../../src/renderer/features';
import { loadDockIconChoice, useDockIconChoice } from '../../src/renderer/lib/dockIconChoice';
import { cleanup, msg, press, render, screen, settle, textOf } from './features/helpers/dom';

let stopClient = (): void => {};
const on = {
  updateConfig: vi.fn(),
  setNotify: vi.fn(),
  setNotifySound: vi.fn(),
  close: vi.fn(),
};
const sleep = (over: Partial<PreventSleepState> = {}): PreventSleepState => ({
  system: 'allow-sleep',
  lid: false,
  lidSupported: true,
  ...over,
});

async function open(props: Record<string, unknown> = {}, api: Parameters<typeof createFakeKimiWebApi>[0] = {}): Promise<void> {
  initClientApi(createFakeKimiWebApi(api));
  setKimiClientDeps({ t: (key, params) => msg(key, params) });
  stopClient = startKimiClient();
  render(
    SettingsDialog,
    {
      colorScheme: 'light',
      fontScale: 'medium',
      notify: false,
      notifySound: false,
      onFetchUsage: async () => ({ kind: 'error' as const, message: '' }),
      onUpdateConfig: on.updateConfig,
      onSetNotify: on.setNotify,
      onSetNotifySound: on.setNotifySound,
      onClose: on.close,
      ...props,
    },
    { plugins: [clientPinia] },
  );
  await settle(8);
}

const toggle = (key: string) => screen.getByRole('switch', { name: msg(key) });
const isOn = (key: string) => toggle(key).getAttribute('aria-checked') === 'true';
async function flip(key: string): Promise<void> {
  toggle(key).click();
  await settle(8);
}
const picker = (key: string) => screen.getByRole('combobox', { name: msg(key) });
async function choose(key: string, option: string): Promise<void> {
  picker(key).click();
  await settle();
  screen.getByRole('option', { name: (text) => text.startsWith(option) }).click();
  await settle(8);
}
async function click(name: string): Promise<void> {
  screen.getByRole('button', { name }).click();
  await settle(8);
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  desktop.getPreventSleepState.mockResolvedValue(sleep());
  desktop.listOpenInApps.mockResolvedValue([]);
  desktop.getRuntimeEnvironmentState.mockResolvedValue(production);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  useDockIconChoice().value = 'light';
  useDefaultOpenInTarget().value = null;
  cleanup();
  stopClient();
  resetClientApi();
  resetKimiClientDeps();
  configStore().resetConfig();
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  vi.unstubAllGlobals();
});

describe('keeping the computer awake', () => {
  it('offers the lid setting only once sleep is prevented and says when a change did not work', async () => {
    await open();
    expect(screen.queryByRole('switch', { name: msg('settings.preventLidSleep') })).toBeNull();

    desktop.setPreventSystemSleep.mockRejectedValueOnce(new Error('denied'));
    await choose('settings.preventSystemSleep', msg('settings.sleepModeSystem'));
    expect(textOf(screen.getByRole('alert'))).toBe(msg('settings.preventSystemSleepFailed'));
    expect(textOf(picker('settings.preventSystemSleep'))).toBe(msg('settings.sleepModeAllow'));

    desktop.setPreventSystemSleep.mockResolvedValueOnce(sleep({ system: 'prevent-app-suspension' }));
    await choose('settings.preventSystemSleep', msg('settings.sleepModeSystem'));
    expect(desktop.setPreventSystemSleep).toHaveBeenLastCalledWith('prevent-app-suspension');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(textOf(picker('settings.preventSystemSleep'))).toBe(msg('settings.sleepModeSystem'));
    screen.getByText(msg('settings.preventLidSleepDesc'));
    expect(screen.queryByText(msg('settings.preventLidSleepNeedsRepair'))).toBeNull();

    desktop.setPreventLidSleep.mockRejectedValueOnce(new Error('denied'));
    await flip('settings.preventLidSleep');
    screen.getByText(msg('settings.preventLidSleepFailed'));
    expect(isOn('settings.preventLidSleep')).toBe(false);

    desktop.setPreventLidSleep.mockResolvedValueOnce(sleep({ system: 'prevent-app-suspension', lid: true }));
    await flip('settings.preventLidSleep');
    expect(desktop.setPreventLidSleep.mock.calls).toEqual([[true], [true]]);
    expect(isOn('settings.preventLidSleep')).toBe(true);
    screen.getByText(msg('settings.preventLidSleepDesc'));
    expect(desktop.track.mock.calls.filter(([event]) => event === 'settings_changed')).toEqual([
      ['settings_changed', { key: 'prevent-system-sleep', value: 'prevent-app-suspension', source_panel: 'settings' }],
      ['settings_changed', { key: 'prevent-lid-sleep', value: 'on', source_panel: 'settings' }],
    ]);
  });

  it('puts the lid setting back when something else changed the power settings', async () => {
    const changed = sleep({ system: 'prevent-display-sleep', lid: true, lidNeedsRepair: true });
    desktop.getPreventSleepState.mockResolvedValue(changed);
    await open();
    screen.getByText(msg('settings.preventLidSleepNeedsRepair'));

    desktop.setPreventLidSleep.mockRejectedValueOnce(new Error('denied'));
    await click(msg('settings.preventLidSleepRepair'));
    screen.getByText(msg('settings.preventLidSleepFailed'));
    screen.getByText(msg('settings.preventLidSleepNeedsRepair'));

    let repaired = (_state: PreventSleepState): void => {};
    desktop.setPreventLidSleep.mockReturnValueOnce(new Promise((resolve) => { repaired = resolve; }));
    await click(msg('settings.preventLidSleepRepair'));
    expect(screen.getByRole('button', { name: msg('settings.preventLidSleepRepair') }).matches(':disabled')).toBe(true);
    repaired({ ...changed, lidNeedsRepair: false });
    await settle(8);
    expect(desktop.setPreventLidSleep.mock.calls).toEqual([[true], [true]]);
    expect(screen.queryByText(msg('settings.preventLidSleepNeedsRepair'))).toBeNull();
    expect(screen.queryByText(msg('settings.preventLidSleepFailed'))).toBeNull();
    expect(isOn('settings.preventLidSleep')).toBe(true);
  });

  it.each<[string, 'setPreventLidSleep' | 'setPreventSystemSleep', Partial<PreventSleepState>, (back: boolean) => Promise<void>, () => unknown]>([
    ['the lid setting', 'setPreventLidSleep', { lid: false }, () => flip('settings.preventLidSleep'), () => isOn('settings.preventLidSleep')],
    [
      'when to stay awake',
      'setPreventSystemSleep',
      { system: 'prevent-app-suspension' },
      (back) => choose('settings.preventSystemSleep', msg(back ? 'settings.sleepModeDisplay' : 'settings.sleepModeSystem')),
      () => textOf(picker('settings.preventSystemSleep')),
    ],
  ])('keeps the new choice for %s when an older reading arrives late', async (_what, method, changed, change, shown) => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const before = sleep({ system: 'prevent-display-sleep', lid: true });
    const later = () => {
      let answer!: (value: PreventSleepState) => void;
      return { reply: new Promise<PreventSleepState>((resolve) => { answer = resolve; }), answer };
    };
    desktop.getPreventSleepState.mockResolvedValue(before);
    await open();
    const first = shown();
    const reading = later();
    desktop.getPreventSleepState.mockReturnValueOnce(reading.reply);
    await vi.advanceTimersByTimeAsync(2000);

    let saving = later();
    desktop[method].mockReturnValueOnce(saving.reply);
    await change(false);
    const controls = [picker('settings.preventSystemSleep'), toggle('settings.preventLidSleep')];
    expect(controls.map((control) => control.matches(':disabled'))).toEqual([true, true]);
    saving.answer({ ...before, ...changed });
    await settle(8);
    const second = shown();
    expect(second).not.toBe(first);
    reading.answer(before);
    await settle(8);
    expect(shown()).toBe(second);
    expect(controls.map((control) => control.matches(':disabled'))).toEqual([false, false]);

    desktop.getPreventSleepState.mockClear();
    saving = later();
    desktop[method].mockReturnValueOnce(saving.reply);
    await change(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(desktop.getPreventSleepState).not.toHaveBeenCalled();
    saving.answer(before);
    await settle(8);
    expect(shown()).toBe(first);
    await vi.advanceTimersByTimeAsync(2000);
    expect(desktop.getPreventSleepState).toHaveBeenCalledOnce();
  });

  it('says so when the system stops keeping the computer awake with the lid closed', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    desktop.getPreventSleepState.mockResolvedValue(sleep({ system: 'prevent-display-sleep', lid: true }));
    await open();
    screen.getByText(msg('settings.preventLidSleepDesc'));
    desktop.getPreventSleepState.mockResolvedValue(sleep({ system: 'prevent-display-sleep' }));
    await vi.advanceTimersByTimeAsync(2000);
    await settle();
    screen.getByText(msg('settings.preventLidSleepFailed'));
    expect(isOn('settings.preventLidSleep')).toBe(false);
  });

  it('explains that this computer cannot stay awake with the lid closed', async () => {
    desktop.getPreventSleepState.mockResolvedValue(sleep({ system: 'prevent-display-sleep', lidSupported: false }));
    await open();
    screen.getByText(msg('settings.preventLidSleepUnsupported'));
    await flip('settings.preventLidSleep');
    expect(desktop.setPreventLidSleep).not.toHaveBeenCalled();
  });
});

describe('choices for this Mac', () => {
  it('remembers which app opens files and shows the first one when that app is gone', async () => {
    const vscode = { id: 'vscode', label: 'VS Code' };
    desktop.listOpenInApps.mockResolvedValue([vscode, { id: 'finder', label: 'Finder' }]);
    await open();
    const icon = () => picker('settings.defaultOpenInApp').querySelector('img')?.getAttribute('src');
    expect(textOf(picker('settings.defaultOpenInApp'))).toBe('VS Code');
    expect(icon()).toContain('vscode.png');
    await choose('settings.defaultOpenInApp', 'Finder');
    expect(textOf(picker('settings.defaultOpenInApp'))).toBe('Finder');
    expect(icon()).toContain('finder.png');
    expect(useDefaultOpenInTarget().value).toBe('finder');

    cleanup();
    stopClient();
    desktop.listOpenInApps.mockResolvedValue([vscode, { id: 'cursor', label: 'Cursor' }]);
    await open();
    expect(textOf(picker('settings.defaultOpenInApp'))).toBe('VS Code');
  });

  it('leaves the app choice out when no app can open files', async () => {
    await open();
    expect(screen.queryByRole('combobox', { name: msg('settings.defaultOpenInApp') })).toBeNull();
  });

  it('changes the Dock icon with the mouse and the arrow keys', async () => {
    await open();
    const group = screen.getByRole('tablist', { name: msg('settings.appIcon') });
    const icon = (key: string) => screen.getByRole('tab', { name: msg(key) });
    const chosen = () =>
      screen
        .getAllByRole('tab')
        .filter((item) => group.contains(item) && item.getAttribute('aria-selected') === 'true')
        .map((item) => item.textContent?.trim());
    expect(chosen()).toEqual([msg('settings.appIconDefault')]);
    icon('settings.appIconBlack').click();
    await settle();
    expect(chosen()).toEqual([msg('settings.appIconBlack')]);
    expect(desktop.setDockIconChoice.mock.calls).toEqual([['dark']]);
    expect(loadDockIconChoice()).toBe('dark');

    for (const [key, name] of [
      ['ArrowRight', 'settings.appIconDefault'],
      ['ArrowDown', 'settings.appIconBlack'],
      ['ArrowLeft', 'settings.appIconDefault'],
      ['ArrowUp', 'settings.appIconBlack'],
      ['Home', 'settings.appIconDefault'],
      ['End', 'settings.appIconBlack'],
      ['ArrowLeft', 'settings.appIconDefault'],
    ] as const) {
      expect(press(group, key).defaultPrevented).toBe(true);
      await settle();
      expect(chosen()).toEqual([msg(name)]);
      expect(document.activeElement).toBe(icon(name));
    }
    desktop.setDockIconChoice.mockClear();
    press(group, 'Home');
    expect(press(group, 'x').defaultPrevented).toBe(false);
    await settle();
    expect(chosen()).toEqual([msg('settings.appIconDefault')]);
    expect(desktop.setDockIconChoice).not.toHaveBeenCalled();
  });

  it('turns the frosted sidebar off and on', async () => {
    await open();
    const painted = () => [document.documentElement.classList.contains('vibrancy'), sessionStorage.getItem('kimi-vibrancy')];
    await flip('settings.vibrancy');
    expect(isOn('settings.vibrancy')).toBe(false);
    expect(painted()).toEqual([false, '0']);
    await flip('settings.vibrancy');
    expect(isOn('settings.vibrancy')).toBe(true);
    expect(painted()).toEqual([true, '1']);
    expect(desktop.setVibrancy.mock.calls).toEqual([[false], [true]]);
  });

  it('passes on notification and rating choices', async () => {
    const config: AppConfig = { providers: {}, disableFeedbackSurvey: true };
    await open({ config, notify: true });
    await flip('settings.notifyEnabled');
    await flip('settings.notifySound');
    await flip('settings.sessionRatingPrompts');
    expect(on.setNotify.mock.calls).toEqual([[false]]);
    expect(on.setNotifySound.mock.calls).toEqual([[true]]);
    expect(on.updateConfig.mock.calls).toEqual([[{ disableFeedbackSurvey: false }]]);
  });

  it('moves the blocked notification permission into the row and disables its switch', async () => {
    await open({ notifyPermission: 'denied' });
    const notice = screen.getByText(msg('settings.notifyDenied'));
    expect(notice.closest('[role="status"]')?.querySelector('svg')?.getAttribute('data-icon')).toBe('alert-triangle');
    expect(toggle('settings.notifyEnabled').matches(':disabled')).toBe(true);
    await flip('settings.notifyEnabled');
    expect(on.setNotify).not.toHaveBeenCalled();
  });
});

describe('checking for updates', () => {
  const status = (next: UpdateStatus) => {
    for (const listener of desktop.updateListeners) listener(next);
  };

  beforeEach(async () => {
    status({ state: 'idle' });
    await open({ initialTab: 'advanced' });
  });

  it.each<[string, unknown, UpdateStatus, string]>([
    ['the newest version runs', { outcome: 'latest' }, { state: 'idle' }, msg('settings.updateCheckLatest')],
    ['this build cannot update', { outcome: 'unsupported' }, { state: 'idle' }, msg('settings.updateCheckUnsupported')],
    ['the check failed', { outcome: 'error', message: 'x' }, { state: 'idle' }, msg('settings.updateCheckFailed')],
    [
      'a version was found and downloads on its own',
      { outcome: 'available', version: '9.1.0' },
      { state: 'available', version: '9.1.0' },
      msg('settings.updateCheckAvailableAuto', { version: '9.1.0' }),
    ],
    [
      'a version is downloading',
      { outcome: 'available', version: '9.1.0' },
      { state: 'downloading', version: '9.1.0' },
      msg('settings.updateCheckAvailableAuto', { version: '9.1.0' }),
    ],
    [
      'a version waits for a restart',
      { outcome: 'available', version: '9.1.0' },
      { state: 'downloaded', version: '9.1.0' },
      msg('settings.updateCheckDownloaded', { version: '9.1.0' }),
    ],
  ])('says when %s', async (_case, result, state, message) => {
    desktop.checkForUpdates.mockResolvedValueOnce(result);
    status(state);
    screen.getByText(msg('settings.checkUpdateHint'));
    await click(msg('settings.checkUpdateBtn'));
    screen.getByText(message);
    expect(desktop.checkForUpdates).toHaveBeenCalledOnce();
  });

  it('marks a failed check with an error icon and leaves other results without one', async () => {
    desktop.checkForUpdates.mockResolvedValueOnce({ outcome: 'error', message: 'x' });
    await click(msg('settings.checkUpdateBtn'));
    const failed = screen.getByText(msg('settings.updateCheckFailed'));
    expect(failed.closest('.settings-row')?.querySelector('svg[data-icon="exclamation"]')).not.toBeNull();

    desktop.checkForUpdates.mockResolvedValueOnce({ outcome: 'latest' });
    await click(msg('settings.checkUpdateBtn'));
    const latest = screen.getByText(msg('settings.updateCheckLatest'));
    expect(latest.closest('.settings-row')?.querySelector('svg[data-icon="exclamation"]')).toBeNull();
  });

  it('asks once while a check runs and points to the dialog when downloads are manual', async () => {
    await flip('settings.autoDownloadUpdate');
    expect(desktop.setUpdateAutoDownload.mock.calls).toEqual([[false]]);
    let answer!: (value: unknown) => void;
    desktop.checkForUpdates.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await click(msg('settings.checkUpdateBtn'));
    await click(msg('settings.updateChecking'));
    expect(desktop.checkForUpdates).toHaveBeenCalledOnce();
    answer({ outcome: 'available', version: '9.1.0' });
    await settle(8);
    screen.getByText(msg('settings.updateCheckAvailable', { version: '9.1.0' }));
    screen.getByRole('button', { name: msg('settings.checkUpdateBtn') });
    expect(useUpdateStatus().dialogOpen.value).toBe(true);
    status({ state: 'downloading', version: '9.1.0' });
    await settle();
    screen.getByText(msg('settings.updateCheckAvailableAuto', { version: '9.1.0' }));
    await flip('settings.autoDownloadUpdate');
    expect(desktop.setUpdateAutoDownload).toHaveBeenLastCalledWith(true);

    desktop.checkForUpdates.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await click(msg('settings.checkUpdateBtn'));
    expect(screen.queryByText(msg('settings.updateCheckAvailableAuto', { version: '9.1.0' }))).toBeNull();
    answer({ outcome: 'latest' });
    await settle(8);
    screen.getByText(msg('settings.updateCheckLatest'));
  });
});

describe('switching to a test environment', () => {
  const editor = () => document.querySelector('textarea')!;
  const write = async (value: string) => {
    editor().value = value;
    editor().dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
  };
  const version = () => document.querySelector<HTMLButtonElement>('.app-version-trigger')!;
  const reveal = async (clicks: number) => {
    for (let index = 0; index < clicks; index += 1) version().click();
    await settle(8);
  };
  let clock: number;
  beforeEach(() => {
    clock = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
  });
  const enable = () => screen.getByRole('button', { name: msg('settings.runtimeEnvironmentEnable') }) as HTMLButtonElement;
  const test = { KIMI_CODE_BASE_URL: 'https://test.example.com' };

  it('opens after ten clicks on the version, explains what is wrong and restarts into it', async () => {
    vi.stubGlobal('__KIMI_CLIENT_VERSION__', '9.0.1');
    await open({ initialTab: 'advanced' });
    expect(textOf(version())).toBe('9.0.1');
    await reveal(9);
    expect(document.querySelector('textarea')).toBeNull();
    clock += 2001;
    await reveal(9);
    expect(document.querySelector('textarea')).toBeNull();
    clock += 2000;
    await reveal(1);
    expect(enable().disabled).toBe(true);

    const refuse = async (result: RuntimeEnvironmentSaveResult, message: string) => {
      desktop.saveRuntimeEnvironment.mockResolvedValueOnce(result);
      await click(msg('settings.runtimeEnvironmentEnable'));
      expect(textOf(screen.getByRole('alert'))).toBe(message);
      expect(screen.getByRole('alert').querySelector('svg[data-icon="exclamation"]')).toBeNull();
    };
    await write('{');
    expect(enable().disabled).toBe(false);
    await refuse(
      { status: 'invalid', code: 'invalid-json', message: 'line 1' },
      msg('settings.runtimeEnvironmentErrInvalidJson', { detail: 'line 1' }),
    );
    await write('[]');
    expect(screen.queryByRole('alert')).toBeNull();
    await refuse({ status: 'invalid', code: 'invalid-shape', message: '' }, msg('settings.runtimeEnvironmentErrInvalidShape'));
    await refuse({ status: 'invalid', code: 'empty-overrides', message: '' }, msg('settings.runtimeEnvironmentErrEmpty'));
    await refuse(
      { status: 'invalid', code: 'unknown-key', message: '', field: 'HOME' },
      msg('settings.runtimeEnvironmentErrUnknownKey', { field: 'HOME' }),
    );
    await refuse({ status: 'invalid', code: 'invalid-home', message: '' }, msg('settings.runtimeEnvironmentErrInvalidHome'));
    await refuse(
      { status: 'invalid', code: 'invalid-url', message: '', field: 'KIMI_CODE_BASE_URL' },
      msg('settings.runtimeEnvironmentErrInvalidUrl', { field: 'KIMI_CODE_BASE_URL' }),
    );
    await refuse({ status: 'unavailable' }, msg('settings.runtimeEnvironmentUnavailable'));
    await refuse({ status: 'error', error: 'disk full' }, msg('settings.runtimeEnvironmentSaveFailed', { error: 'disk full' }));

    desktop.saveRuntimeEnvironment.mockResolvedValueOnce({ status: 'cancelled' });
    await click(msg('settings.runtimeEnvironmentEnable'));
    expect(screen.queryByRole('alert')).toBeNull();
    const draft = JSON.stringify(test);
    await write(draft);
    desktop.saveRuntimeEnvironment.mockClear();
    desktop.saveRuntimeEnvironment.mockResolvedValueOnce({
      status: 'relaunching',
      state: { ...production, enabled: true, overrides: test },
    });
    const hit = (init: KeyboardEventInit) =>
      editor().dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
    hit({ key: 'Enter' });
    hit({ key: 'b', metaKey: true });
    await settle();
    expect(desktop.saveRuntimeEnvironment).not.toHaveBeenCalled();
    expect(hit({ key: 'Enter', metaKey: true })).toBe(false);
    await vi.waitFor(() => expect(document.querySelector('textarea')).toBeNull());
    expect(desktop.saveRuntimeEnvironment.mock.calls).toEqual([[{ enabled: true, rawJson: draft }]]);
    expect(on.close).not.toHaveBeenCalled();
    await reveal(9);
    expect(document.querySelector('textarea')).toBeNull();
    await reveal(1);
    expect(document.querySelector('textarea')).not.toBeNull();
  });

  it('asks for a change before saving again and returns to production keeping the values', async () => {
    desktop.getRuntimeEnvironmentState.mockResolvedValue({
      ...production, enabled: true, overrides: test, appliedEnabled: true, appliedOverrides: test,
    });
    await open({ initialTab: 'advanced' });
    await reveal(10);
    screen.getByText(msg('settings.runtimeEnvironmentActiveBadge'));
    const save = () => screen.getByRole('button', { name: msg('settings.runtimeEnvironmentSave') }) as HTMLButtonElement;
    expect(JSON.parse(editor().value)).toEqual(test);
    expect(save().disabled).toBe(true);
    await write('{"KIMI_CODE_BASE_URL":" https://test.example.com "}');
    expect(save().disabled).toBe(true);
    await write('{"KIMI_CODE_BASE_URL":"https://other.example.com"}');
    expect(save().disabled).toBe(false);

    desktop.saveRuntimeEnvironment.mockResolvedValueOnce({ status: 'saved', state: production });
    await click(msg('settings.runtimeEnvironmentSwitchToProd'));
    await vi.waitFor(() => expect(document.querySelector('textarea')).toBeNull());
    const [sent] = desktop.saveRuntimeEnvironment.mock.lastCall!;
    expect(desktop.saveRuntimeEnvironment).toHaveBeenCalledOnce();
    expect(sent.enabled).toBe(false);
    expect(JSON.parse(sent.rawJson)).toEqual({ KIMI_CODE_BASE_URL: 'https://other.example.com' });
  });

  it('opens only where it is available and shows a broken file so it can be fixed', async () => {
    desktop.getRuntimeEnvironmentState.mockResolvedValue({ ...production, available: false });
    await open({ initialTab: 'advanced' });
    await reveal(10);
    expect(document.querySelector('textarea')).toBeNull();

    desktop.getRuntimeEnvironmentState.mockResolvedValue({ ...production, loadError: 'Unexpected end', rawJson: '{"KIMI' });
    await reveal(10);
    expect(editor().value).toBe('{"KIMI');
    expect(enable().disabled).toBe(false);
    press(editor(), 'Escape');
    await vi.waitFor(() => expect(document.querySelector('textarea')).toBeNull());
    await reveal(10);
    expect(editor().value).toBe('{"KIMI');
    expect(textOf(screen.getByRole('alert'))).toBe(msg('settings.runtimeEnvironmentLoadFailed', { error: 'Unexpected end' }));
    expect(screen.getByRole('alert').querySelector('svg[data-icon="exclamation"]')).not.toBeNull();
    desktop.saveRuntimeEnvironment.mockResolvedValueOnce({ status: 'cancelled' });
    editor().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    await settle(8);
    expect(desktop.saveRuntimeEnvironment.mock.calls).toEqual([[{ enabled: true, rawJson: '{"KIMI' }]]);
  });
});
