import type {
  DesktopAnnouncement,
  DesktopAnnouncementButton,
  DesktopAnnouncementText,
} from '@moonshot-ai/app-core/api';

const MEDIA_PRELOAD_TIMEOUT_MS = 10_000;
function isSupportedButton(button: DesktopAnnouncementButton, canOpenInternalPage: (link: string) => boolean): boolean {
  if (button.action === 'close') return true;
  if (button.link === undefined) return false;
  if (button.action === 'link') return true;
  return button.action === 'internal_page' && canOpenInternalPage(button.link);
}

export function announcementText(text: DesktopAnnouncementText, locale: string): string {
  const preferZh = locale.toLowerCase().startsWith('zh');
  return (preferZh ? text.zh || text.en : text.en || text.zh) ?? '';
}

export function visibleAnnouncementButtons(
  announcement: DesktopAnnouncement,
  canOpenInternalPage: (link: string) => boolean,
): DesktopAnnouncementButton[] {
  return announcement.buttons
    .filter((button) => isSupportedButton(button, canOpenInternalPage))
    .toSorted((a, b) => (a.role === b.role ? 0 : a.role === 'plain' ? -1 : 1));
}

export function preloadAnnouncementMedia(
  media: DesktopAnnouncement['media'],
  timeoutMs = MEDIA_PRELOAD_TIMEOUT_MS,
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    let cleanup = (): void => {};
    const finish = (loaded: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      resolve(loaded);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    if (media.type === 'image') {
      const image = new Image();
      image.onload = () => finish(true);
      image.onerror = () => finish(false);
      cleanup = () => {
        image.onload = null;
        image.onerror = null;
      };
      image.src = media.url;
      return;
    }
    const video = document.createElement('video');
    video.muted = true;
    video.preload = 'auto';
    video.onloadeddata = () => finish(true);
    video.onerror = () => finish(false);
    cleanup = () => {
      video.onloadeddata = null;
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
    };
    video.src = media.url;
  });
}
