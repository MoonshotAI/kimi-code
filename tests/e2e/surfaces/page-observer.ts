import type { BrowserContext, Page } from '@playwright/test';

import { describeFrame, pictureProblems, type PictureEvent, type Withdrawal } from './page-rules';
import { completeSample, samplePage, type PageReport, type SampledText } from './page-sampler';
import { DRIVER_SCROLL } from './reach';

const REPORT = '__e2ePageSample';
const FRAMES_KEPT = 400;

export class PageObserver {
  private readonly pages = new Map<Page, PictureEvent[]>();
  private readonly texts = new Map<Page, Map<string, readonly SampledText[]>>();

  static async attach(context: BrowserContext): Promise<PageObserver> {
    const observer = new PageObserver();
    await context.exposeBinding(REPORT, ({ page }, report: PageReport) => {
      const texts = observer.texts.get(page) ?? new Map<string, readonly SampledText[]>();
      observer.texts.set(page, texts);
      observer.eventsOf(page).push(completeSample(report, texts));
    });
    await context.addInitScript(samplePage, { report: REPORT, driverScroll: DRIVER_SCROLL });
    return observer;
  }

  withdrawing(page: Page, withdrawn: Withdrawal['withdrawn']): void {
    this.eventsOf(page).push({ withdrawn });
  }

  workingLabels(page: Page): readonly string[] {
    const labels: string[] = [];
    for (const event of this.eventsOf(page)) if (!('withdrawn' in event) && event.working !== '' && labels.at(-1) !== event.working) labels.push(event.working);
    return labels;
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

  readings(): string {
    const lines = [...this.pages.values()].flat().map((event) =>
      'withdrawn' in event ? 'the user takes a message back' : `${event.at} ms, frame ${event.frames}${event.settled ? '' : ', changed again before it was read'}: ${event.areas.map(({ name, texts }) => `${name} ${JSON.stringify(texts.map(({ text, opacity }) => (opacity === 1 ? text : `${text} at ${opacity}`)))}`).join(', ')}`);
    return lines.join('\n');
  }

  private eventsOf(page: Page): PictureEvent[] {
    const events = this.pages.get(page) ?? [];
    this.pages.set(page, events);
    return events;
  }
}
