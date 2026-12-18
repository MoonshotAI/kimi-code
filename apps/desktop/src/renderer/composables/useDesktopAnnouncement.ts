import { shallowRef, watch, type Ref } from 'vue';
import type { DesktopAnnouncement, DesktopAnnouncementButton } from '@moonshot-ai/app-core/api';
import { getKimiWebApi } from '../api';
import { preloadAnnouncementMedia } from '../lib/desktopAnnouncement';
import { track } from '../lib/track';

const RESOURCE_CONFIG_NAME = 'desktop_announcement';

export interface DesktopAnnouncementDeps {
  enabled: boolean;
  clientVersion: string;
  startupSettled: Ref<boolean>;
  startupDialogSeen: Ref<boolean>;
  otherOverlayOpen: () => boolean;
  openExternal: (url: string) => void;
}

export function useDesktopAnnouncement(deps: DesktopAnnouncementDeps) {
  const current = shallowRef<DesktopAnnouncement | null>(null);
  let decided = false;

  function blocked(): boolean {
    return deps.startupDialogSeen.value || deps.otherOverlayOpen();
  }

  async function decide(): Promise<void> {
    if (blocked()) return;
    const item = await getKimiWebApi()
      .getResourceConfigItem(RESOURCE_CONFIG_NAME, deps.clientVersion)
      .catch(() => null);
    if (item === null || blocked()) return;
    const announcement = item.content as unknown as DesktopAnnouncement;
    if (!(await preloadAnnouncementMedia(announcement.media)) || blocked()) return;
    current.value = announcement;
    void getKimiWebApi().markResourceConfigItemShown(RESOURCE_CONFIG_NAME, item.id).catch(() => {});
    track('desktop_announcement', { action: 'shown', announcement_id: item.id });
  }

  watch(
    deps.startupSettled,
    (settled) => {
      if (!deps.enabled || decided || !settled) return;
      decided = true;
      void decide();
    },
    { immediate: true },
  );

  function close(closeMethod: 'button' | 'dismiss'): void {
    const announcement = current.value;
    if (announcement === null) return;
    current.value = null;
    track('desktop_announcement', { action: 'close', announcement_id: announcement.popup_id, close_method: closeMethod });
  }

  function clickButton(button: DesktopAnnouncementButton): void {
    const announcement = current.value;
    if (announcement === null) return;
    track('desktop_announcement', {
      action: 'click',
      announcement_id: announcement.popup_id,
      button_action: button.action,
    });
    if (button.action === 'link' && button.link !== undefined) deps.openExternal(button.link);
    close('button');
  }

  function dismiss(): void {
    close('dismiss');
  }

  return { current, clickButton, dismiss };
}
