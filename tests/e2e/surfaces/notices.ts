import { TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import type { Locator, Page } from '@playwright/test';

import { visibleTexts } from './visible-text';

export interface NoticeWindow {
  readonly page: Page;
  readonly shown: boolean;
  readonly x: number;
  readonly y: number;
}

export type NoticeWindows = () => Promise<readonly NoticeWindow[]>;

const NOTICE_LIST = '[aria-live="polite"]';

export class Notices {
  constructor(
    private readonly page: Page,
    private readonly windows: NoticeWindows,
    private readonly within: (page: Page) => Locator,
  ) {}

  filter(options: { readonly hasText: string | RegExp }): Notices {
    return new Notices(this.page, this.windows, (page) => this.within(page).filter(options));
  }

  async count(): Promise<number> {
    const counts = await Promise.all((await this.areas()).map(({ notices }) => notices.count()));
    return counts.reduce((total, count) => total + count, 0);
  }

  async allTextContents(): Promise<string[]> {
    return (await Promise.all((await this.areas()).map(({ notices }) => notices.allTextContents()))).flat();
  }

  async visibleTexts(): Promise<string[]> {
    return (await Promise.all((await this.areas()).map(({ notices }) => visibleTexts(notices)))).flat();
  }

  async first(): Promise<Locator | undefined> {
    for (const { notices } of await this.areas()) if ((await notices.count()) > 0) return notices.first();
    return undefined;
  }

  async lastBox(): Promise<{ readonly x: number; readonly y: number; readonly width: number; readonly height: number } | undefined> {
    for (const { notices, x, y } of (await this.areas()).toReversed()) {
      if ((await notices.count()) === 0) continue;
      const box = await notices.last().boundingBox({ timeout: TIMEOUTS.wait });
      return box === null ? undefined : { ...box, x: box.x + x, y: box.y + y };
    }
    return undefined;
  }

  async settled(): Promise<boolean> {
    const opening = (await this.windows()).filter(({ shown }) => !shown);
    const waiting = await Promise.all(opening.map(async ({ page }) => (await page.locator(NOTICE_LIST).count()) === 0 || (await this.within(page).count()) > 0));
    return !waiting.includes(true);
  }

  private async areas(): Promise<readonly { readonly notices: Locator; readonly x: number; readonly y: number }[]> {
    const shown = (await this.windows()).filter((window) => window.shown);
    return [{ page: this.page, x: 0, y: 0 }, ...shown].map(({ page, x, y }) => ({ notices: this.within(page), x, y }));
  }
}
