import { shallowRef } from 'vue';
import type { DesktopAnnouncement, DesktopAnnouncementButton } from '@moonshot-ai/app-core/api';
import { getKimiWebApi } from '../api';
import { preloadAnnouncementMedia } from '../lib/desktopAnnouncement';
import { track } from '../lib/track';

const RESOURCE_CONFIG_NAME = 'desktop_announcement';

export interface DesktopAnnouncementDeps {
  enabled: boolean;
  clientVersion: string;
  openExternal: (url: string) => void;
  openInternalPage: (link: string) => boolean;
  inBusinessWorkspace: () => Promise<boolean | null>;
}

export function useDesktopAnnouncement(deps: DesktopAnnouncementDeps) {
  const current = shallowRef<DesktopAnnouncement | null>(null);
  let ready: { id: string; announcement: DesktopAnnouncement } | null = null;

  async function evaluate(): Promise<boolean> {
    if (!deps.enabled) return false;
    if ((await deps.inBusinessWorkspace()) !== false) return false;
    const item = await getKimiWebApi()
      .getResourceConfigItem(RESOURCE_CONFIG_NAME, deps.clientVersion)
      .catch(() => null);
    if (item === null) return false;
    const announcement = item.content as unknown as DesktopAnnouncement;
    if (!(await preloadAnnouncementMedia(announcement.media))) return false;
    ready = { id: item.id, announcement };
    return true;
  }

  function show(): void {
    if (ready === null || current.value !== null) return;
    const { id, announcement } = ready;
    current.value = announcement;
    void getKimiWebApi().markResourceConfigItemShown(RESOURCE_CONFIG_NAME, id).catch(() => {});
    track('desktop_announcement', { action: 'shown', announcement_id: id });
  }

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
    const internalLink = button.action === 'internal_page' ? button.link : undefined;
    if (button.action === 'link' && button.link !== undefined) deps.openExternal(button.link);
    close('button');
    if (internalLink !== undefined) deps.openInternalPage(internalLink);
  }

  function dismiss(): void {
    close('dismiss');
  }

  return { current, evaluate, show, clickButton, dismiss };
}
