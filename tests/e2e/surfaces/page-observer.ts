import type { BrowserContext, Page } from '@playwright/test';

import { describeFrame, pictureProblems, type PictureEvent } from './page-rules';
import { samplePage, type PageSample } from './page-sampler';

const REPORT = '__e2ePageSample';
const FRAMES_KEPT = 400;

export class PageObserver {
  private readonly pages = new Map<Page, PictureEvent[]>();

  static async attach(context: BrowserContext): Promise<PageObserver> {
    const observer = new PageObserver();
    await context.exposeBinding(REPORT, ({ page }, sample: PageSample) => {
      observer.eventsOf(page).push(sample);
    });
    await context.addInitScript(samplePage, REPORT);
    return observer;
  }

  withdrawing(page: Page): void {
    this.eventsOf(page).push({ withdrawn: true });
  }

  problems(): readonly string[] {
    return [...this.pages.values()]
      .flatMap((events) => pictureProblems(events))
      .map(({ rule, at, path, detail, frames }) => [`The picture went wrong (${rule}) at ${path}, ${at} ms after the page opened: ${detail}. The frames up to it:`, ...frames.map((frame) => `  ${frame}`)].join('\n'));
  }

  describe(): string {
    const frames = [...this.pages.values()]
      .map((events, index) => [`page ${index + 1}`, ...events.slice(-FRAMES_KEPT).map((event) => ('withdrawn' in event ? 'the user takes a message back' : describeFrame(event)))].join('\n'))
      .join('\n\n');
    return [...this.problems(), frames].join('\n\n');
  }

  private eventsOf(page: Page): PictureEvent[] {
    const events = this.pages.get(page) ?? [];
    this.pages.set(page, events);
    return events;
  }
}
