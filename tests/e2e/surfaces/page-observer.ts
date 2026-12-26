import { TIMEOUTS, until } from '@moonshot-ai/testkit/fixtures';
import type { BrowserContext, Frame, Page, Request } from '@playwright/test';

import { describeFrame, pictureProblems, type PictureEvent, type Withdrawal } from './page-rules';
import { completeSample, samplePage, type PageReport, type PageSample, type SampledText } from './page-sampler';
import { DRIVER_SCROLL } from './reach';

const REPORT = '__e2ePageSample';
const FRAMES_KEPT = 400;

export class PageObserver {
  private readonly peerArchives = new WeakMap<PageSample, string>();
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

  async archiveFrom(source: Page, original: Page, id: string, archive: () => Promise<void>): Promise<void> {
    if (source === original || source.context() !== original.context() || new URL(source.url()).origin !== new URL(original.url()).origin) {
      throw new Error('Archiving from another tab requires two tabs of the same Web app.');
    }
    const events = this.eventsOf(original);
    const address = new URL(`/api/v1/sessions/${encodeURIComponent(id)}:archive`, source.url());
    let navigated = false;
    const moved = (frame: Frame) => {
      if (frame === original.mainFrame() || frame === source.mainFrame()) navigated = true;
    };
    const requests: { request: Request; start: number }[] = [];
    const capture = (request: Request) => {
      if (request.method() === 'POST' && request.url() === address.href && request.frame() === source.mainFrame()) {
        requests.push({ request, start: events.length });
      }
    };
    source.on('request', capture);
    for (const tab of [source, original]) tab.on('framenavigated', moved);
    try {
      await archive();
      const sent = requests[0];
      if (!sent || !(await sent.request.response())?.ok()) {
        throw new Error('Expected a successful archive request for the session selected in the second tab.');
      }

      const frame = await until('the archived session to leave the original sidebar', () =>
        events.slice(sent.start).find((event): event is PageSample => {
          if ('withdrawn' in event || !event.settled || event.covered) return false;
          const sidebar = event.areas.find(area => area.name === 'sidebar');
          return !!sidebar && sidebar.texts.length > 0 && !sidebar.texts.some(text => text.slot === id);
        }), { timeoutMs: TIMEOUTS.wait });
      if (navigated) throw new Error('A tab navigated during archiveSession().');
      if (requests.length !== 1) throw new Error('The archive request was repeated during archiveSession().');
      this.peerArchives.set(frame, id);
    } finally {
      source.off('request', capture);
      for (const tab of [source, original]) tab.off('framenavigated', moved);
    }
  }

  workingLabels(page: Page): readonly string[] {
    const labels: string[] = [];
    for (const event of this.eventsOf(page)) if (!('withdrawn' in event) && event.working !== '' && labels.at(-1) !== event.working) labels.push(event.working);
    return labels;
  }

  problems(): readonly string[] {
    return [...this.pages.values()]
      .flatMap((events) => pictureProblems(events, this.peerArchives))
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
