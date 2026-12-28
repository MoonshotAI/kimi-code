import { TIMEOUTS, until } from '@moonshot-ai/testkit/fixtures';
import type { BrowserContext, Frame, Page } from '@playwright/test';

import { connectionNotices, type SocketCounts } from './connection-notices';
import { describeFrame, pictureProblems, type PictureEvent, type Withdrawal } from './page-rules';
import { completeSample, samplePage, type PageReport, type PageSample, type SampledText } from './page-sampler';
import { DRIVER_SCROLL } from './reach';

const REPORT = '__e2ePageSample';
const FRAMES_KEPT = 400;

export class PageObserver {
  private readonly sockets = new WeakMap<PictureEvent, SocketCounts>();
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

  async archiveFrom(source: Page, peer: Page, id: string, archive: () => Promise<void>): Promise<void> {
    if (source === peer || source.context() !== peer.context() || new URL(source.url()).origin !== new URL(peer.url()).origin) {
      throw new Error('Archiving from another tab requires two tabs of the same Web app.');
    }
    const acting = this.eventsOf(source);
    const following = this.eventsOf(peer);
    const start = acting.length;
    const peerStart = following.length;
    const receipts = (event: PictureEvent) => 'withdrawn' in event ? [] : event.areas
      .filter(area => area.name === 'toast' && area.texts.some(text => text.text === 'or view archived chats in'))
      .flatMap(area => area.texts.filter(text => text.text === 'Undo').map(text => text.element));
    const prior = new Set(acting.flatMap(receipts));
    let navigated = false;
    const moved = (frame: Frame) => {
      if (frame === peer.mainFrame() || frame === source.mainFrame()) navigated = true;
    };
    for (const tab of [source, peer]) tab.on('framenavigated', moved);
    try {
      await archive();
      const frame = await until('a new Undo notice in the archiving tab and the row to leave the other sidebar', () => {
        if (!acting.slice(start).some(event => receipts(event).some(element => !prior.has(element)))) return undefined;
        return following.slice(peerStart).find((event): event is PageSample => {
          if ('withdrawn' in event || !event.settled || event.covered) return false;
          const sidebar = event.areas.find(area => area.name === 'sidebar');
          return !!sidebar && sidebar.texts.length > 0 && !sidebar.texts.some(text => text.slot === id);
        });
      }, { timeoutMs: TIMEOUTS.wait });
      if (navigated) throw new Error('A tab navigated during archiveSession().');
      this.peerArchives.set(frame, id);
    } finally {
      for (const tab of [source, peer]) tab.off('framenavigated', moved);
    }
  }

  workingLabels(page: Page): readonly string[] {
    const labels: string[] = [];
    for (const event of this.eventsOf(page)) if (!('withdrawn' in event) && event.working !== '' && labels.at(-1) !== event.working) labels.push(event.working);
    return labels;
  }

  socketEvent(page: Page, kind: keyof SocketCounts): void {
    const sample = this.pages.get(page)?.findLast(event => !('withdrawn' in event));
    if (!sample) return;
    const counts = this.sockets.get(sample) ?? { errors: 0, received: 0 };
    counts[kind]++;
    this.sockets.set(sample, counts);
  }

  connectionEvidence(): string[] {
    return [...this.pages.values()].flatMap((events, index) => {
      const observations = connectionNotices(events, this.sockets);
      return observations.length === 0 ? [] : [
        `Top-right connection notices on page ${index + 1} (stable samples, time since navigation):`,
        ...observations,
        'Counts are page-wide observations in delivery order. They do not identify the cause of a notice or its removal.',
      ];
    });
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
