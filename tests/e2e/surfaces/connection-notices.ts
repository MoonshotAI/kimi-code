import type { PictureEvent } from './page-rules';
import type { PageSample, SampledText } from './page-sampler';

export interface SocketCounts {
  errors: number;
  received: number;
}

const LIMIT = 12;

function noticeState(texts: readonly SampledText[] | undefined, messages: Map<string, number>): string | undefined {
  if (!texts) return undefined;
  const titles = texts.filter(item => item.notice?.part === 'title');
  if (titles.length > 1) return `${titles.length} matching titles at once`;
  const card = titles[0]?.notice?.card;
  if (card === undefined) return undefined;
  const body = texts.filter(item => item.notice?.card === card && item.notice.part === 'message');
  if (body.length !== 1) return `card #${card} (message unclear)`;
  const text = body[0]!.text;
  if (!messages.has(text)) messages.set(text, messages.size + 1);
  return `card #${card} (message sample ${messages.get(text)})`;
}

export function connectionNotices(events: readonly PictureEvent[], sockets: WeakMap<PictureEvent, SocketCounts>): string[] {
  const lines: string[] = [];
  const messages = new Map<string, number>();
  let last: PageSample | undefined;
  let navigation = 0;
  let previous = '';
  let errors = 0;
  let received = 0;

  for (const event of events) {
    if ('withdrawn' in event) continue;
    if (!last || event.document !== last.document || event.frames <= last.frames) {
      navigation++;
      previous = '';
      errors = 0;
      received = 0;
      messages.clear();
    } else {
      const counts = sockets.get(last);
      errors += counts?.errors ?? 0;
      received += counts?.received ?? 0;
    }
    last = event;
    if (!event.settled || event.covered) continue;
    const texts = event.areas.find(item => item.name === 'toast')?.texts;
    const card = noticeState(texts, messages);
    if (!card && !previous) continue;
    const absent = !texts ? 'no toast area' : texts.length ? 'title absent, toast text remains' : 'empty toast area';
    const state = `${card ?? absent} | sockets with errors: ${errors}, with data: ${received}`;
    if (state === previous) continue;
    if (lines.length === LIMIT) return [...lines, 'More changes omitted.'];
    lines.push(`  document ${navigation}, ${event.at} ms: ${state}`);
    previous = state;
  }
  return lines;
}
