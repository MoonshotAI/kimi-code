import { effectScope, nextTick, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesktopAnnouncement } from '@moonshot-ai/app-core/api';
import { useDesktopAnnouncement, type DesktopAnnouncementDeps } from '../../src/renderer/composables/useDesktopAnnouncement';
import { announcementText, visibleAnnouncementButtons } from '../../src/renderer/lib/desktopAnnouncement';
import { rendererTrackEventSchema } from '../../src/shared/track-events';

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
  const startupSettled = ref(false);
  const startupDialogSeen = ref(false);
  const overlayOpen = ref(false);
  const openExternal = vi.fn();
  const announcementState = scope.run(() => useDesktopAnnouncement({
    enabled: true,
    clientVersion: '1.7.1',
    startupSettled,
    startupDialogSeen,
    otherOverlayOpen: () => overlayOpen.value,
    openExternal,
    ...overrides,
  }))!;
  return { ...announcementState, startupSettled, startupDialogSeen, overlayOpen, openExternal };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await nextTick();
    await Promise.resolve();
  }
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
  it('asks for the announcement with the desktop version once startup settles, then shows and records it', async () => {
    const state = setup();
    await flush();
    expect(api.getResourceConfigItem).not.toHaveBeenCalled();

    state.startupSettled.value = true;
    await flush();

    expect(api.getResourceConfigItem).toHaveBeenCalledWith('desktop_announcement', '1.7.1');
    expect(preload).toHaveBeenCalledWith(announcement.media);
    expect(state.current.value).toEqual(announcement);
    expect(api.markResourceConfigItemShown).toHaveBeenCalledWith('desktop_announcement', 'popup-1');
    expect(track).toHaveBeenCalledWith('desktop_announcement', { action: 'shown', announcement_id: 'popup-1' });
  });

  it('decides only once per launch', async () => {
    const state = setup();
    state.startupSettled.value = true;
    await flush();
    state.startupSettled.value = false;
    await flush();
    state.startupSettled.value = true;
    await flush();

    expect(api.getResourceConfigItem).toHaveBeenCalledTimes(1);
  });

  it('stays hidden for the launch when a startup dialog appeared first', async () => {
    const state = setup();
    state.startupDialogSeen.value = true;
    state.startupSettled.value = true;
    await flush();

    expect(state.current.value).toBeNull();
    expect(api.markResourceConfigItemShown).not.toHaveBeenCalled();
  });

  it('stays hidden when a startup dialog appears while the announcement loads', async () => {
    let finishPreload: (loaded: boolean) => void = () => {};
    preload.mockReturnValue(new Promise<boolean>((resolve) => { finishPreload = resolve; }));
    const state = setup();
    state.startupSettled.value = true;
    await flush();

    state.startupDialogSeen.value = true;
    finishPreload(true);
    await flush();

    expect(state.current.value).toBeNull();
    expect(api.markResourceConfigItemShown).not.toHaveBeenCalled();
  });

  it('stays hidden when another dialog is open at the moment it would appear', async () => {
    const state = setup();
    state.overlayOpen.value = true;
    state.startupSettled.value = true;
    await flush();

    expect(state.current.value).toBeNull();
  });

  it('stays hidden and unrecorded when the media fails to load', async () => {
    preload.mockResolvedValue(false);
    const state = setup();
    state.startupSettled.value = true;
    await flush();

    expect(state.current.value).toBeNull();
    expect(api.markResourceConfigItemShown).not.toHaveBeenCalled();
  });

  it('stays hidden when nothing is configured or the request fails', async () => {
    api.getResourceConfigItem.mockResolvedValueOnce(null);
    const empty = setup();
    empty.startupSettled.value = true;
    await flush();
    expect(empty.current.value).toBeNull();

    api.getResourceConfigItem.mockRejectedValueOnce(new Error('offline'));
    const failed = setup();
    failed.startupSettled.value = true;
    await flush();
    expect(failed.current.value).toBeNull();
  });

  it('stays off outside the desktop app', async () => {
    const state = setup({ enabled: false });
    state.startupSettled.value = true;
    await flush();

    expect(api.getResourceConfigItem).not.toHaveBeenCalled();
  });

  it('opens a link button in the browser and closes', async () => {
    const state = setup();
    state.startupSettled.value = true;
    await flush();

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

  it('closes on a close button and on Esc or overlay dismiss', async () => {
    const byButton = setup();
    byButton.startupSettled.value = true;
    await flush();
    byButton.clickButton(announcement.buttons[1]!);
    expect(byButton.current.value).toBeNull();

    const dismissed = setup();
    dismissed.startupSettled.value = true;
    await flush();
    dismissed.dismiss();
    expect(dismissed.current.value).toBeNull();
    expect(track).toHaveBeenCalledWith('desktop_announcement', {
      action: 'close', announcement_id: 'popup-1', close_method: 'dismiss',
    });
  });

  it('sends telemetry that matches the renderer event schema', async () => {
    const state = setup();
    state.startupSettled.value = true;
    await flush();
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

  it('shows link and close buttons with the plain one on the left', () => {
    expect(visibleAnnouncementButtons(announcement).map((button) => button.action)).toEqual(['close', 'link']);
    expect(visibleAnnouncementButtons({
      ...announcement,
      buttons: [
        { role: 'primary', action: 'open_settings', text: { en: 'Settings' } },
        { role: 'plain', action: 'link', text: { en: 'Broken' } },
        { role: 'plain', action: 'close', text: { en: 'Later' } },
      ],
    }).map((button) => button.action)).toEqual(['close']);
  });
});
