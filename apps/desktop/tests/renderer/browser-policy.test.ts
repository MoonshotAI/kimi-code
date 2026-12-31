// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import { createI18n } from 'vue-i18n';

import browser from '../../src/renderer/i18n/locales/en/browser';
import {
  DEFAULT_BROWSER_POLICY_SNAPSHOT,
  type BrowserPolicySnapshot,
} from '../../src/shared/browser-policy';
import type { BrowserDataSnapshot } from '../../src/shared/browser-data';

const mocks = vi.hoisted(() => ({
  update: vi.fn(),
  getPolicy: vi.fn(),
  onPolicy: vi.fn(),
  getData: vi.fn(),
}));

vi.mock('../../src/renderer/lib/nativeBrowser', () => ({
  getNativeBrowserBridge: () => ({
    browserGetData: mocks.getData,
    browserUpdatePreferences: mocks.update,
    browserGetPolicy: mocks.getPolicy,
    onBrowserPolicyChanged: mocks.onPolicy,
    browserGetDownloads: async () => [],
    browserWatchDownloads: vi.fn(),
    onBrowserDownloads: () => () => {},
  }),
}));
vi.mock('../../src/renderer/lib/track', () => ({ track: vi.fn() }));

import BrowserSettingsTab from '../../src/renderer/components/browser/BrowserSettingsTab.vue';
import BrowserAddressBar from '../../src/renderer/components/browser/BrowserAddressBar.vue';
import { visibleSettingsTabs } from '../../src/renderer/lib/settingsTabs';
import {
  browserFeatureDisabled,
  browserManualAllowed,
  initBrowserPolicy,
} from '../../src/renderer/lib/browserPolicy';

let app: App | undefined;
let host: HTMLDivElement;

function snapshot(policy?: BrowserPolicySnapshot): BrowserDataSnapshot {
  return {
    history: [],
    preferences: {
      agentControl: policy?.agentControl ?? true,
      subagentControl: policy?.subagentControl ?? false,
      agentLocalFiles: false,
      autoplay: 'block',
      sound: 'muted',
      askWhereToSave: false,
      defaultZoomFactor: 1,
      searchEngine: 'google',
      customUserAgent: null,
      userAgentPresets: [],
    },
    defaultUserAgent: 'Mozilla/5.0',
    ...(policy === undefined ? {} : { policy }),
  };
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host.remove();
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

describe('browser policy renderer', () => {
  it('hides the browser settings tab when the browser is disabled', () => {
    expect(visibleSettingsTabs(true, false).some((tab) => tab.id === 'browser')).toBe(true);
    expect(visibleSettingsTabs(true, true).some((tab) => tab.id === 'browser')).toBe(false);
  });

  it('disables pinned switches, shows the managed reason, and unlocks when policy relaxes', async () => {
    let current = snapshot({
      mode: 'enabled',
      agentControl: false,
      subagentControl: false,
      managed: true,
      pinnedMode: false,
      pinnedAgentControl: true,
      pinnedSubagentControl: true,
      reason: 'Blocked by security team',
    });
    let notify: ((next: BrowserPolicySnapshot) => void) | undefined;
    mocks.getData.mockImplementation(async () => current);
    mocks.onPolicy.mockImplementation((cb: (next: BrowserPolicySnapshot) => void) => {
      notify = cb;
      return () => {};
    });

    app = createApp(BrowserSettingsTab, { initialSection: 'settings' });
    app.use(createI18n({ legacy: false, locale: 'en', messages: { en: { browser } } }));
    app.mount(host);
    await vi.waitFor(() => expect(host.querySelector('[role="switch"]')).not.toBeNull());

    const agentSwitch = host.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${browser.settings.agentControl}"]`)!;
    const subagentSwitch = host.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${browser.settings.subagentControl}"]`)!;
    expect(agentSwitch.disabled).toBe(true);
    expect(subagentSwitch.disabled).toBe(true);
    expect(host.textContent).toContain('Blocked by security team');
    agentSwitch.click();
    expect(mocks.update).not.toHaveBeenCalled();

    current = snapshot(DEFAULT_BROWSER_POLICY_SNAPSHOT);
    notify?.(DEFAULT_BROWSER_POLICY_SNAPSHOT);
    await vi.waitFor(() => {
      expect(host.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${browser.settings.agentControl}"]`)!.disabled).toBe(false);
    });
  });

  it('blocks typing and Enter navigation when the address bar is readonly', async () => {
    const navigate = vi.fn();
    mocks.getData.mockResolvedValue(snapshot());
    app = createApp(BrowserAddressBar, {
      modelValue: 'https://example.com/',
      url: 'https://example.com/',
      readonly: true,
      onNavigate: navigate,
    });
    app.use(createI18n({ legacy: false, locale: 'en', messages: { en: { browser } } }));
    app.mount(host);
    await nextTick();

    const input = host.querySelector<HTMLInputElement>('input')!;
    expect(input.readOnly).toBe(true);
    input.value = 'https://other.example.com/';
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await nextTick();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('hydrates policy state from the native bridge and follows change events', async () => {
    let notify: ((next: BrowserPolicySnapshot) => void) | undefined;
    mocks.getPolicy.mockResolvedValue({
      ...DEFAULT_BROWSER_POLICY_SNAPSHOT,
      mode: 'agent_only',
      managed: true,
      pinnedMode: true,
    });
    mocks.onPolicy.mockImplementation((cb: (next: BrowserPolicySnapshot) => void) => {
      notify = cb;
      return () => {};
    });
    const stop = initBrowserPolicy();
    try {
      await vi.waitFor(() => expect(browserManualAllowed.value).toBe(false));
      expect(browserFeatureDisabled.value).toBe(false);
      notify?.({ ...DEFAULT_BROWSER_POLICY_SNAPSHOT, mode: 'disabled', managed: true, pinnedMode: true, pinnedAgentControl: true, pinnedSubagentControl: true });
      await nextTick();
      expect(browserFeatureDisabled.value).toBe(true);
    } finally {
      stop();
      notify?.(DEFAULT_BROWSER_POLICY_SNAPSHOT);
      await nextTick();
    }
  });
});
