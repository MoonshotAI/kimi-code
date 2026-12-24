import { effectScope } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesktopAnnouncement } from '../../src/renderer/core/api';
import { useDesktopAnnouncement, type DesktopAnnouncementDeps } from '../../src/renderer/composables/useDesktopAnnouncement';
import { announcementText, visibleAnnouncementButtons } from '../../src/renderer/lib/desktopAnnouncement';
import { rendererTrackEventSchema } from '../../src/shared/track-events';
import { createInternalPageNavigator } from '../../src/renderer/internal-page/useInternalPage';

const { api, preload, track } = vi.hoisted(() => ({
  api: { getResourceConfigItem: vi.fn(), markResourceConfigItemShown: vi.fn() },
  preload: vi.fn(),
  track: vi.fn(),
}));
vi.mock('../../src/renderer/api', () => ({ getKimiWebApi: () => api }));
vi.mock('../../src/renderer/lib/track', () => ({ track }));
vi.mock('../../src/renderer/lib/desktopAnnouncement', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/renderer/lib/desktopAnnouncement')>()),
  preloadAnnouncementMedia: preload,
}));

const announcement: DesktopAnnouncement = {
  popup_id: 'popup-1',
  size: 'large',
  media: { type: 'video', url: 'https://cdn.example.com/popup.mp4' },
  title: { zh: '新版本上线', en: 'Desktop Release' },
  maintext: { zh: '桌面端新能力', en: 'New desktop features' },
  buttons: [
    { role: 'primary', action: 'link', text: { zh: '立即了解', en: 'Learn More' }, link: 'https://example.com/code' },
    { role: 'plain', action: 'close', text: { zh: '稍后再说', en: 'Later' } },
  ],
};

let scope = effectScope();

function setup(overrides: Partial<DesktopAnnouncementDeps> = {}) {
  const openExternal = vi.fn();
  const openInternalPage = vi.fn(() => true);
  const state = scope.run(() => useDesktopAnnouncement({
    enabled: true,
    clientVersion: '1.7.1',
    openExternal,
    openInternalPage,
    inBusinessWorkspace: async () => false,
    ...overrides,
  }))!;
  return { ...state, openExternal, openInternalPage };
}

async function shown() {
  const state = setup();
  await expect(state.evaluate()).resolves.toBe(true);
  state.show();
  return state;
}

beforeEach(() => {
  scope = effectScope();
  vi.resetAllMocks();
  api.getResourceConfigItem.mockResolvedValue({ id: 'popup-1', content: announcement });
  api.markResourceConfigItemShown.mockResolvedValue(undefined);
  preload.mockResolvedValue(true);
});

afterEach(() => {
  scope.stop();
});

describe('useDesktopAnnouncement', () => {
  it('is a candidate when the desktop version gets an announcement whose media loads', async () => {
    const state = setup();

    await expect(state.evaluate()).resolves.toBe(true);

    expect(api.getResourceConfigItem).toHaveBeenCalledWith('desktop_announcement', '1.7.1');
    expect(preload).toHaveBeenCalledWith(announcement.media);
    expect(state.current.value).toBeNull();
  });

  it('shows the evaluated announcement, records it and reports the impression', async () => {
    const state = await shown();

    expect(state.current.value).toEqual(announcement);
    expect(api.markResourceConfigItemShown).toHaveBeenCalledWith('desktop_announcement', 'popup-1');
    expect(track).toHaveBeenCalledWith('desktop_announcement', { action: 'shown', announcement_id: 'popup-1' });
  });

  it('is not a candidate when nothing is configured, the request fails or the media fails', async () => {
    api.getResourceConfigItem.mockResolvedValueOnce(null);
    await expect(setup().evaluate()).resolves.toBe(false);

    api.getResourceConfigItem.mockRejectedValueOnce(new Error('offline'));
    await expect(setup().evaluate()).resolves.toBe(false);

    preload.mockResolvedValueOnce(false);
    const mediaFailed = setup();
    await expect(mediaFailed.evaluate()).resolves.toBe(false);
    mediaFailed.show();
    expect(mediaFailed.current.value).toBeNull();
  });

  it('is never a candidate while working in a business workspace', async () => {
    await expect(setup({ inBusinessWorkspace: async () => true }).evaluate()).resolves.toBe(false);
  });

  it('is not a candidate while the current workspace cannot be told', async () => {
    await expect(setup({ inBusinessWorkspace: async () => null }).evaluate()).resolves.toBe(false);
  });

  it('is never a candidate outside the desktop app', async () => {
    await expect(setup({ enabled: false }).evaluate()).resolves.toBe(false);
    expect(api.getResourceConfigItem).not.toHaveBeenCalled();
  });

  it('opens a link button in the browser and closes', async () => {
    const state = await shown();

    state.clickButton(announcement.buttons[0]!);

    expect(state.openExternal).toHaveBeenCalledWith('https://example.com/code');
    expect(state.current.value).toBeNull();
    expect(track).toHaveBeenCalledWith('desktop_announcement', {
      action: 'click', announcement_id: 'popup-1', button_action: 'link',
    });
    expect(track).toHaveBeenCalledWith('desktop_announcement', {
      action: 'close', announcement_id: 'popup-1', close_method: 'button',
    });
  });

  it('closes before opening an in-app page button', async () => {
    const state = await shown();
    const closedWhenOpening: boolean[] = [];
    state.openInternalPage.mockImplementation(() => {
      closedWhenOpening.push(state.current.value === null);
      return true;
    });

    state.clickButton({ role: 'primary', action: 'internal_page', text: { zh: '去设置' }, link: 'settings/account' });

    expect(state.openInternalPage).toHaveBeenCalledWith('settings/account');
    expect(closedWhenOpening).toEqual([true]);
    expect(track).toHaveBeenCalledWith('desktop_announcement', {
      action: 'click', announcement_id: 'popup-1', button_action: 'internal_page',
    });
  });

  it('closes on a close button and on Esc or overlay dismiss', async () => {
    const byButton = await shown();
    byButton.clickButton(announcement.buttons[1]!);
    expect(byButton.current.value).toBeNull();

    const dismissed = await shown();
    dismissed.dismiss();
    expect(dismissed.current.value).toBeNull();
    expect(track).toHaveBeenCalledWith('desktop_announcement', {
      action: 'close', announcement_id: 'popup-1', close_method: 'dismiss',
    });
  });

  it('sends telemetry that matches the renderer event schema', async () => {
    const state = await shown();
    state.clickButton(announcement.buttons[0]!);

    for (const [event, properties] of track.mock.calls) {
      expect(rendererTrackEventSchema.safeParse({ event, properties }).success).toBe(true);
    }
  });
});

describe('desktop announcement presentation', () => {
  it('uses the interface language and falls back to the other one', () => {
    expect(announcementText({ zh: '中文', en: 'English' }, 'zh-CN')).toBe('中文');
    expect(announcementText({ zh: '中文', en: 'English' }, 'en')).toBe('English');
    expect(announcementText({ zh: '中文' }, 'en')).toBe('中文');
    expect(announcementText({ en: 'English' }, 'zh')).toBe('English');
  });

  it('shows link, openable in-app page and close buttons with the plain ones on the left', () => {
    const navigator = createInternalPageNavigator({
      signedIn: () => true,
      openLogin: () => {},
      openSettings: () => {},
      openPlugins: () => {},
      openNewSession: () => {},
    });
    expect(visibleAnnouncementButtons(announcement, navigator.canOpen).map((button) => button.action)).toEqual(['close', 'link']);
    expect(visibleAnnouncementButtons({
      ...announcement,
      buttons: [
        { role: 'plain', action: 'internal_page', text: { en: 'Log in' }, link: 'auth/login' },
        { role: 'plain', action: 'internal_page', text: { en: 'Unknown page' }, link: 'settings/unknown' },
        { role: 'plain', action: 'open_settings', text: { en: 'Old action' } },
        { role: 'plain', action: 'link', text: { en: 'Broken' } },
        { role: 'plain', action: 'close', text: { en: 'Later' } },
        { role: 'primary', action: 'internal_page', text: { en: 'Settings' }, link: 'settings/account' },
      ],
    }, navigator.canOpen).map((button) => [button.action, button.link])).toEqual([
      ['close', undefined],
      ['internal_page', 'settings/account'],
    ]);
  });
});
