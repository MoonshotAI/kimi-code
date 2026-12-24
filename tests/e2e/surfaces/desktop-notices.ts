import type { ElectronApplication, Page } from '@playwright/test';

import type { NoticeWindow } from './notices';

const NOTICE_OVERLAY = 'app://renderer/browser-overlay.html?surface=toast';

export class DesktopNotices {
  private readonly targets = new WeakMap<Page, string>();

  constructor(private readonly app: ElectronApplication) {}

  windows(): Promise<readonly NoticeWindow[]> {
    return Promise.all(this.app.windows().filter((candidate) => candidate.url() === NOTICE_OVERLAY).map(async (page) => {
      const view = await this.app.evaluate(({ BaseWindow, webContents }, target) => {
        const contents = webContents.fromDevToolsTargetId(target);
        const found = BaseWindow.getAllWindows()
          .flatMap((window) => window.contentView.children)
          .find((child) => contents !== undefined && 'webContents' in child && child.webContents === contents);
        return found === undefined ? undefined : { ...found.getBounds(), shown: found.getVisible() };
      }, await this.targetOf(page));
      return { page, shown: view?.shown ?? false, x: view?.x ?? 0, y: view?.y ?? 0 };
    }));
  }

  private async targetOf(page: Page): Promise<string> {
    const known = this.targets.get(page);
    if (known !== undefined) return known;
    const session = await page.context().newCDPSession(page);
    try {
      const { targetInfo } = await session.send('Target.getTargetInfo');
      this.targets.set(page, targetInfo.targetId);
      return targetInfo.targetId;
    } finally {
      await session.detach();
    }
  }
}
