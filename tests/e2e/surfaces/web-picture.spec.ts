import { TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import { expect, test, type Page } from '@playwright/test';

import { connectionNotices } from './connection-notices';
import { PageObserver } from './page-observer';
import { pictureProblems, type PictureEvent } from './page-rules';
import type { PageSample, SampledArea, SampledRow, SampledText } from './page-sampler';
import { DRIVER_SCROLL, press, reach } from './reach';

const written = (...texts: readonly string[]): readonly SampledText[] => texts.map((text, element) => ({ element, slot: '', text, opacity: 1 }));
function row(position: number, kind: string, top: number, height: number, more: Partial<SampledRow> = {}): SampledRow {
  return { key: `row-${position}`, position, kind, turn: `turn-${position}`, text: `text ${position}`, top, bottom: top + height, own: height, content: true, texts: written(`text ${position}`), ...more };
}

let clock = 0;
function frame(more: Partial<PageSample> = {}): PageSample {
  clock += 16;
  return {
    document: 1, at: clock, settled: true, placed: true, restless: false, path: '/sessions/a', composer: '', composerTop: 700, room: 200, covered: false, cover: '', conversation: true,
    width: 900, outer: 900, height: 800, window: '1280 900', frames: Math.round(clock / 16), acted: 0, commands: 0, inputs: 0, following: (more.scrollRange ?? 0) - (more.scrollTop ?? 0) <= 2, scrollTop: 0, scrollRange: 0, size: more.rows?.at(-1)?.position ?? 0,
    working: '', waiting: '', queued: [], wheeled: 0, searches: 0, sends: 0, answering: false, failed: false, rows: [], areas: [], ...more,
  };
}

const faded = (texts: readonly SampledText[], opacity: number): readonly SampledText[] => texts.map((item) => ({ ...item, opacity }));
const area = (name: string, texts: readonly SampledText[], acts = 0): SampledArea => ({ name, acts, left: 0, top: 0, width: 270, texts });
const sessions = (...titles: readonly string[]): readonly SampledText[] => [...written('Kimi Code'), ...titles.map((text, index) => ({ element: 100 + index, slot: `session-${index}`, text, opacity: 1 }))];

const changes = (text: string): readonly SampledText[] => [...written('Session info'), { element: 50, slot: 'changes', text, opacity: 1 }];
const lower = (rows: readonly SampledRow[], by: number): readonly SampledRow[] => rows.map((item) => ({ ...item, top: item.top + by, bottom: item.bottom + by }));
const later = (events: readonly PageSample[], frames: number): readonly PageSample[] => events.map((event) => ({ ...event, at: event.at + frames * 16, frames: event.frames + frames }));
const asked = [row(1, 'user', 0, 80), row(2, 'assistant', 80, 200)];
const followed = [...asked, row(3, 'user', 280, 80)];

const dockAt = (top: number): readonly SampledArea[] => [{ ...area('dock', []), top }];

const page = [area('sidebar', sessions('One')), area('header', written('One')), area('input', written('Send')), area('dock', written('main'))];
const card = written('Run command?', 'rm a', 'Reject');
const nextCard = card.map((item) => ({ ...item, element: item.element + 10 }));
const asks = (acts: number, wait: number, more: Partial<PageSample> = {}): PageSample => { clock += wait; return frame({ rows: asked, working: 'Working…', areas: [area('dock', card, acts)], ...more }); };
const asksAgain = (acts: number, wait: number): PageSample => asks(acts, wait, { areas: [area('dock', nextCard, acts)] });
const answers = (acts: number, wait: number): PageSample => asks(acts, wait, { answering: true });
const leaves = (acts: number, wait: number): PageSample => asks(acts, wait, { areas: [area('dock', [], acts)] });
const without = (name: string): readonly SampledArea[] => page.filter((item) => item.name !== name);
const toolCard = [asked[0]!, row(2, 'assistant', 80, 80, { texts: written('Running a command', 'Thinking', 'Run') })];
const doing = (text: string, height: number, activity = 7): readonly SampledRow[] => [asked[0]!, row(2, 'assistant', 80, height, { texts: [{ element: activity + 1, slot: `activity:${activity}`, text, opacity: 1 }] })];
const commandCard = (activity: number): readonly SampledRow[] => doing('Running a command', 80, activity).map((item, at) => (at === 0 ? item : { ...item, texts: [...item.texts, { element: activity + 2, slot: '', text: 'Run pnpm test', opacity: 1 }] }));
const startingCard = [asked[0]!, row(2, 'assistant', 80, 30, { texts: [] })];
const half = [asked[0]!, row(2, 'assistant', 80, 200, { texts: written('First half.', 'Second half.') })];
const scrolledUp = (by: number, more: Partial<PageSample> = {}): PageSample => frame({ rows: lower(asked, by), scrollTop: 1500 - by, scrollRange: 1500, ...more });
const clickedInput = (by: number, more: Partial<PageSample> = {}): PageSample => scrolledUp(by, { acted: 1, sends: 1, areas: [area('input', [], 1)], ...more });
const arriving = (short: number): readonly PageSample[] => [frame({ rows: lower(followed, short), scrollTop: 1600 - short, scrollRange: 1600, sends: 1, acted: 1, areas: [area('input', [], 1)] })];
const wheeledUp = (): readonly PageSample[] => [scrolledUp(0), scrolledUp(40, { wheeled: -40, inputs: 1, acted: 1, areas: [area('conversation', [], 1)] })];
const steers = [row(2, 'assistant', 100, 100), row(3, 'user', 200, 80, { key: 'first', text: 'first' }), row(4, 'user', 280, 80, { key: 'second', text: 'second' })];
const steersPushed = [row(3, 'assistant', 0, 400, { key: 'answer' }), row(4, 'user', 400, 80, { key: 'first', text: 'first' }), row(5, 'user', 480, 80, { key: 'second', text: 'second' })];
const olderPage = [row(1, 'user', -300, 80, { key: 'older', text: 'older' }), row(2, 'compaction', -220, 220, { key: 'compaction' })];
const paged = (rows: readonly SampledRow[], above: readonly SampledRow[] = olderPage): readonly SampledRow[] => [...above, ...rows.map((item) => ({ ...item, position: item.position + above.length }))];
const lastLine = [asked[0]!, row(2, 'assistant', 80, 200, { texts: written('Read it.', 'Last line.') })];
const lastLineLate = [asked[0]!, row(2, 'assistant', 80, 200, { texts: written('Read it.') })];
const LONG_TRANSCRIPT: readonly SampledRow[] = [
  row(1, 'user', 6, 83),
  row(2, 'assistant', 89, 1570),
  row(3, 'user', 1659, 83),
  row(4, 'assistant', 1742, 70),
  row(5, 'user', 1812, 83),
  row(6, 'assistant', 1895, 2470),
];
const LONG_RANGE = 3782;
const longAt = (scrollTop: number, more: Partial<PageSample> = {}): PageSample =>
  frame({
    size: 6,
    scrollTop,
    scrollRange: LONG_RANGE,
    rows: LONG_TRANSCRIPT.filter((item) => item.bottom > scrollTop && item.top < scrollTop + 800).map((item) => ({ ...item, top: item.top - scrollTop, bottom: item.bottom - scrollTop })),
    ...more,
  });

const wheelSettledAfterEvent: readonly PageSample[] = [
  longAt(3782, { following: true }),
  longAt(3782, { following: false, wheeled: -2556, inputs: 1, areas: [area('conversation', [], 1)] }),
  longAt(1226, { following: false, wheeled: -2556, inputs: 1, areas: [area('conversation', [], 1)] }),
  longAt(1226, { following: false, wheeled: -2556, inputs: 1, areas: [area('conversation', [], 1)] }),
];

function smoothReturnToLatest(): readonly PictureEvent[] {
  const start = clock + 1000;
  const frames = [
    longAt(3782, { at: start, following: true }),
    longAt(1226, { at: start + 100, following: false, wheeled: -2556, inputs: 1, areas: [area('conversation', [], 1)] }),
    longAt(0, { at: start + 200, following: false, wheeled: -5112, inputs: 2, areas: [area('conversation', [], 2)] }),
    longAt(0, { at: start + 1400, following: false, wheeled: -5112, inputs: 2, areas: [area('conversation', [], 2)] }),
    longAt(254, { at: start + 1460, following: true, wheeled: -5112, inputs: 2, areas: [area('conversation', [], 2), area('dock', [], 1)] }),
    longAt(531, { at: start + 1464, following: true, wheeled: -5112, inputs: 2, areas: [area('conversation', [], 2), area('dock', [], 1)] }),
    longAt(1208, { at: start + 1499, following: true, wheeled: -5112, inputs: 2, areas: [area('conversation', [], 2), area('dock', [], 1)] }),
    longAt(2709, { at: start + 1546, following: true, wheeled: -5112, inputs: 2, areas: [area('conversation', [], 2), area('dock', [], 1)] }),
    longAt(3767, { at: start + 1730, following: true, wheeled: -5112, inputs: 2, areas: [area('conversation', [], 2), area('dock', [], 1)] }),
    longAt(3782, { at: start + 1800, following: true, wheeled: -5112, inputs: 2, areas: [area('conversation', [], 2), area('dock', [], 1)] }),
  ];
  clock = start + 1800;
  return frames;
}

function turnBackWhileStreaming(): readonly PictureEvent[] {
  const start = clock;
  const streaming = (step: number, up: number, more: Partial<PageSample>): PageSample =>
    frame({ at: start + step * 60, rows: [row(2, 'assistant', -800 + up - step * 20, 1500 + step * 20)], scrollTop: 3000 + step * 20 - up, scrollRange: 3000 + step * 20, working: 'Working…', ...more });
  const frames = [
    streaming(1, 400, {}),
    ...[2, 3, 4, 5, 6, 7, 8, 9].map((step) => streaming(step, 0, { wheeled: 400, inputs: 1 })),
    streaming(10, 0, { wheeled: 200, inputs: 2 }),
    ...[11, 12, 13].map((step) => streaming(step, 200 + (step - 11) * 20, { wheeled: 200, inputs: 2 })),
  ];
  clock = start + 13 * 60;
  return frames;
}

function stepsDrawnAgain(idleFor: number): readonly PictureEvent[] {
  const start = clock + 5000;
  const steps = (height: number, ...texts: readonly string[]): readonly SampledRow[] => [asked[0]!, row(2, 'assistant', 80, height, { texts: written(...texts) })];
  const frames = [
    frame({ rows: steps(30, 'Run', 'sleep 5'), working: 'Working…', at: start }),
    frame({ rows: steps(140, 'Run', 'sleep 5', 'Still running.'), at: start + 775 }),
    frame({ rows: steps(140, 'Still running.'), at: start + 775 + idleFor }),
    frame({ rows: steps(140, 'Run', 'sleep 5', 'Still running.'), at: start + 812 + idleFor }),
  ];
  clock = start + 812 + idleFor;
  return frames;
}

function shownWhileChanging(rows: readonly SampledRow[]): readonly PictureEvent[] {
  const start = clock + 5000;
  const sent = { sends: 1, working: 'Requesting…' };
  const frames = [
    frame({ path: '/sessions/a', composer: 'text 1', at: start }),
    frame({ ...sent, at: start + 100 }),
    frame({ ...sent, rows: [asked[0]!], settled: false, at: start + 200 }),
    frame({ ...sent, rows: [asked[0]!], settled: false, at: start + 1100 }),
    frame({ ...sent, rows, at: start + 1250 }),
  ];
  clock = start + 1250;
  return frames;
}

function flashedThenLeft(): readonly PictureEvent[] {
  const sent = { sends: 1, working: 'Working…' };
  return [
    frame({ rows: asked, working: 'Working…', composer: 'text 3' }),
    frame({ ...sent, rows: followed, settled: false }),
    frame({ ...sent, rows: asked }),
    frame({ path: '/sessions/b', rows: asked, sends: 1 }),
    frame({ path: '/sessions/b', rows: asked, sends: 1, at: clock + 6000 }),
  ];
}

function flashedOnTheFirstPage(): readonly PictureEvent[] {
  return [
    frame({ path: '/', composer: 'text 1' }),
    frame({ path: '/', rows: [asked[0]!], sends: 1, settled: false }),
    frame({ sends: 1 }),
    frame({ sends: 1, at: clock + 1100 }),
  ];
}

function sentUnderACard(rows: readonly SampledRow[]): readonly PictureEvent[] {
  return [frame({ rows: asked, composer: 'text 3' }), frame({ rows, sends: 1, covered: true, working: 'Working…' })];
}

const opened = (...texts: readonly string[]): readonly SampledRow[] => [asked[0]!, row(2, 'assistant', 80, 200, { texts: written(...texts) })];
function commandDrawnAgain(actedAgo: number): readonly PictureEvent[] {
  const start = clock + 5000;
  const frames = [
    frame({ rows: opened('Run', 'ls'), at: start }),
    frame({ rows: opened('Run', 'ls'), inputs: 1, areas: [area('conversation', [], 1)], at: start + 16 }),
    frame({ rows: opened('Run'), inputs: 1, areas: [area('conversation', [], 1)], at: start + 16 + actedAgo }),
    frame({ rows: opened('Run', 'Bash', 'ls'), inputs: 1, areas: [area('conversation', [], 1)], at: start + 32 + actedAgo }),
  ];
  clock = start + 32 + actedAgo;
  return frames;
}

const steady: Record<string, readonly PictureEvent[]> = {
  'an activity row that says what the turn is doing now': [
    frame({ rows: doing('Running a command', 80), working: 'Working…' }),
    frame({ rows: doing('Thinking', 40), working: 'Working…' }),
    frame({ rows: doing('Running a command', 80), working: 'Working…' }),
  ],
  'a failed turn that the user continues after a while': [frame({ rows: [asked[0]!], working: 'Working…' }), frame({ rows: [asked[0]!], failed: true }), frame({ rows: [asked[0]!], failed: true, at: clock + 1000 }), frame({ rows: [asked[0]!], acted: 1, at: clock + 1016 }), frame({ rows: asked, acted: 1, at: clock + 1200 })],
  'an answer that comes soon after the user pressed something on a page that had just gone idle': [frame({ rows: [asked[0]!], working: 'Working…' }), frame({ rows: [asked[0]!] }), frame({ rows: [asked[0]!], acted: 1, at: clock + 300 }), frame({ rows: asked, acted: 1, at: clock + 600 })],
  'a changed file that is committed': ['No changes', '1 file changed', 'No changes'].map((text) => frame({ areas: [area('info', changes(text))] })),
  'a sidebar the user closed and opened': [frame({ areas: page }), frame({ areas: without('sidebar'), acted: 1 }), frame({ areas: page, acted: 2 })],
  'a sidebar that leaves a narrow window': [frame({ areas: page }), frame({ areas: without('sidebar'), window: '375 800' }), frame({ areas: page })],
  'an input that gives way to a question': [frame({ areas: page }), frame({ composer: undefined, areas: [...without('input').slice(0, 2), area('dock', written('Which one?', 'main'))] }), frame({ areas: page })],
  'a dialog the page opened and closed': [frame({ rows: asked }), frame({ rows: asked, covered: true, cover: 'div.backdrop', areas: [area('popup', written('Update'))] }), frame({ rows: asked })],
  'a picture the user opened over the conversation': [frame({ rows: asked }), frame({ rows: asked, covered: true, cover: 'div.viewer', acted: 1 }), frame({ rows: asked, acted: 2 })],
  'an input that makes room for a queued message': [frame({ rows: asked, areas: page }), frame({ rows: asked, areas: page, height: 740, queued: ['next'] }), frame({ rows: asked, areas: page })],
  'a conversation that is a scrollbar narrower for a while': [frame({ rows: asked }), frame({ rows: asked, width: 885 }), frame({ rows: asked })],
  'a running reply that starts again after a failed request': [frame({ rows: half, working: 'Working…' }), frame({ rows: [asked[0]!], working: 'Retrying…' }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 40, { texts: written('Another start.') })], working: 'Working…' }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 200, { texts: written('Another start.', 'And end.') })], working: 'Working…' })],
  'steps of a running reply that fade in again when they are put together': [frame({ rows: half, working: 'Working…' }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 200, { texts: [] })], working: 'Working…' }), frame({ rows: half, working: 'Working…' })],
  'a running reply the user scrolled away from': [frame({ rows: half, working: 'Working…', scrollTop: 500, scrollRange: 500 }), frame({ rows: [asked[0]!], size: 2, working: 'Working…', scrollTop: 100, scrollRange: 500, wheeled: -400, inputs: 1 }), frame({ rows: half, working: 'Working…', scrollTop: 500, scrollRange: 500, wheeled: 0, inputs: 2 })],
  'a conversation that is whole when the panel over it is put back': [frame({ rows: lastLine }), frame({ covered: true, conversation: false, acted: 1 }), frame({ rows: lastLine, acted: 2 })],
  'two steered messages pushed down together': [frame({ rows: steers, working: 'Working…' }), frame({ rows: steersPushed, working: 'Working…', scrollTop: 300, scrollRange: 300 })],
  'a pointer that moves after a wheel turn': [...wheeledUp(), scrolledUp(40, { wheeled: -40, inputs: 1, acted: 2, areas: [area('conversation', [], 2)] })],
  'a wheel turn to the end that follows the reply again': [scrolledUp(40), scrolledUp(0, { wheeled: 40, inputs: 1 }), frame({ rows: lower(asked, -200), scrollTop: 1700, scrollRange: 1700, wheeled: 40, inputs: 1 })],
  'a message that takes over a second to reach the queue on a slow computer': [frame({ rows: asked, working: 'Working…', composer: 'next' }), frame({ rows: asked, working: 'Working…', sends: 1 }), frame({ rows: asked, working: 'Working…', sends: 1, queued: ['next'], at: clock + 1100 })],
  'a search that moves the conversation as soon as the page draws again': [scrolledUp(0), scrolledUp(0, { searches: 1 }), { ...scrolledUp(300, { searches: 1 }), at: clock + 900 }],
  'a sent message that enters with the working label': [frame({ rows: asked, composer: 'next' }), frame({ rows: followed, working: 'Requesting…' })],
  'a message sent into a running turn that waits in the queue': [frame({ rows: asked, composer: 'next' }), frame({ rows: asked, working: 'Working…', queued: ['next'] })],
  'the first message of a new conversation': [frame({ path: '/', composer: 'first' }), frame({ waiting: 'Starting conversation…', path: '/' }), frame({ working: 'Requesting…' }), frame({ rows: [row(1, 'user', 0, 80)], working: 'Requesting…' })],
  'the first message that stays while its conversation opens and the server takes it over': [frame({ path: '/', rows: [asked[0]!], working: 'Requesting…' }), frame({ rows: [asked[0]!], working: 'Requesting…' }), frame({ rows: [{ ...asked[0]!, key: 'from the server' }], working: 'Requesting…' })],
  'the first message that a long answer pushes off the screen': [frame({ path: '/', rows: [asked[0]!], working: 'Requesting…' }), frame({ rows: [asked[0]!], working: 'Requesting…' }), frame({ rows: [row(2, 'assistant', 0, 700)], scrollTop: 900, scrollRange: 900 })],
  'the first message that the user stops before the server takes it over, and the next one': [frame({ path: '/', rows: [asked[0]!], working: 'Requesting…' }), frame({ rows: [asked[0]!], working: 'Requesting…' }), { withdrawn: 'stop' }, frame(), frame({ rows: [row(1, 'user', 0, 80, { key: 'next', text: 'next' })], working: 'Requesting…' })],
  'another conversation that is still loading': [frame({ rows: asked }), frame({ path: '/sessions/b', waiting: 'Loading…' }), frame({ path: '/sessions/b', rows: asked })],
  'a page the user reloaded': [frame({ rows: followed }), frame({ document: 2 }), frame({ document: 2, rows: followed })],
  'a message the user took back': [frame({ rows: followed }), { withdrawn: 'undo' }, frame({ rows: asked, composer: 'next' })],
  'an unanswered message the user stopped, and the next one': [frame({ rows: [row(1, 'user', 0, 80)], working: 'Requesting…' }), { withdrawn: 'undo' }, frame(), frame({ composer: 'next' }), frame({ rows: [row(1, 'user', 0, 80, { text: 'next' })], working: 'Requesting…' })],
  'a message that could not be sent and is back in the input': [frame({ rows: followed, working: 'Requesting…' }), frame({ rows: asked, composer: 'text 3' })],
  'the only message, back in the input': [frame({ rows: [row(1, 'user', 0, 80)], working: 'Requesting…' }), frame({ composer: 'text 1' })],
  'a steer that takes the place of an empty reply': [frame({ rows: [row(1, 'user', 0, 80), row(2, 'assistant', 80, 30, { texts: [] }), row(3, 'user', 110, 80, { text: 'steer' })], working: 'Working…' }), frame({ rows: [row(1, 'user', 0, 80), row(2, 'user', 80, 80, { text: 'steer' })], working: 'Requesting…' })],
  'a notice that comes and goes under a user message': [frame({ rows: [row(1, 'user', 0, 200)] }), frame({ rows: [row(1, 'user', 0, 290, { own: 200 })] }), frame({ rows: [row(1, 'user', 0, 200)] })],
  'steps that fold when compaction ends inside a turn': [frame({ rows: asked, waiting: 'Compacting context…' }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 226)], working: 'Requesting…' }), frame({ rows: asked, working: 'Requesting…' })],
  'a conversation behind a dialog': [frame({ rows: asked }), frame({ rows: asked.map((item) => ({ ...item, content: false })), covered: true })],
  'a frame that changed again before it was read': [frame({ rows: asked }), frame({ size: 2, settled: false, placed: false }), frame({ rows: asked })],
  'a wheel turn that moves the page after its wheel event was sampled': wheelSettledAfterEvent,
  'a wheel turn back up that arrives late after one to the end, while the reply is written': turnBackWhileStreaming(),
  'a wheel turn up and a smaller one back that move the page at once': [scrolledUp(0), scrolledUp(0, { wheeled: -200, inputs: 1 }), scrolledUp(0, { wheeled: -140, inputs: 2 }), scrolledUp(140, { wheeled: -140, inputs: 2 })],
  'wheel turns back and forth that each move the page a frame late': [scrolledUp(0), ...[-200, -140, -300, -180, -260].flatMap((wheeled, at, all) => [scrolledUp(-(all[at - 1] ?? 0), { wheeled, inputs: at + 1 }), scrolledUp(-wheeled, { wheeled, inputs: at + 1 })])],
  'returning to the latest message smoothly after reading earlier ones': smoothReturnToLatest(),
  'a page of earlier messages that loads above the ones on screen': [frame({ rows: followed, scrollRange: 360 }), frame({ rows: paged(asked), size: 5, scrollTop: 300, scrollRange: 660 })],
  'history that moves up for a new message': [frame({ rows: asked }), frame({ rows: [row(1, 'user', -60, 80), row(2, 'assistant', 20, 200), row(3, 'user', 220, 80)], scrollTop: 60, scrollRange: 60 })],
  'steps that fold when the turn ends': [frame({ rows: asked, working: 'Working…', scrollTop: 90, scrollRange: 90 }), frame({ rows: [row(1, 'user', 50, 80), row(2, 'assistant', 130, 150)], scrollTop: 40, scrollRange: 40 })],
  'history that follows the bar above the input when the goal is done': [frame({ rows: asked, room: 208, areas: dockAt(592), working: 'Working…' }), frame({ rows: lower(asked, 29), room: 179, areas: dockAt(621), working: 'Working…' })],
  'history that follows an input that got shorter': [frame({ rows: asked, composerTop: 600 }), frame({ rows: asked.map((item) => ({ ...item, top: item.top + 100, bottom: item.bottom + 100 })) })],
  'history the user scrolled': [frame({ rows: asked }), frame({ rows: asked.map((item) => ({ ...item, top: item.top + 100, bottom: item.bottom + 100 })), inputs: 1, scrollTop: 0, scrollRange: 100 })],
  'an input the user cleared': [frame({ rows: asked, composer: 'next' }), frame({ rows: asked })],
  'an unanswered message the user stopped in a long conversation': [frame({ rows: followed, working: 'Requesting…' }), { withdrawn: 'stop' }, frame({ rows: asked })],
  'a live step whose label changes and changes back': [frame({ rows: [asked[0]!, row(2, 'assistant', 80, 100, { texts: written('Reading…', 'a.txt') })], working: 'Working…' }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 100, { texts: written('Read', 'a.txt') })], working: 'Working…' }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 130, { texts: written('Reading…', 'a.txt', 'Read') })], working: 'Working…' })],
  'steps that close a moment after the user closed them': [frame({ rows: [asked[0]!, row(2, 'assistant', 80, 100, { texts: written('Read', 'a.txt', 'Run') })], working: 'Working…', areas: [area('conversation', [], 1)], at: clock + 5000 }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 100, { texts: written('Read', 'a.txt', 'Run') })], working: 'Working…', areas: [area('conversation', [], 2)], at: clock + 5016 }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 20, { texts: written('Ran') })], working: 'Working…', areas: [area('conversation', [], 2)], at: clock + 5100 }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 20, { texts: written('Ran') })], working: 'Working…', areas: [area('conversation', [], 2)], at: clock + 7000 })],
  'a message that takes a moment to reach the queue of a running turn': [frame({ rows: asked, working: 'Working…', composer: 'next' }), frame({ rows: asked, working: 'Working…', sends: 1 }), frame({ rows: asked, working: 'Working…', sends: 1, queued: ['next'] })],
  'two approval cards in a row that share their buttons': [frame({ areas: [area('dock', written('Run command?', 'rm a', 'Reject'))] }), frame({ areas: [area('dock', [])] }), frame({ areas: [area('dock', written('Run command?', 'rm b', 'Reject'))] })],
  'the same command asked again after a slow computer took the first answer': [asks(0, 0), answers(1, 0), answers(1, 2000), leaves(1, 0), asksAgain(1, 6900)],
  'a search that waits for the typing to stop before it moves the conversation': [scrolledUp(300), scrolledUp(300, { searches: 1 }), ...later([scrolledUp(305, { searches: 1 }), scrolledUp(310, { searches: 1 })], 30)],
  'a message sent from just above the end, which the page scrolls down to slowly': [scrolledUp(30), ...arriving(20), ...later([{ ...arriving(12)[0]!, settled: false }], 8), ...later([{ ...arriving(8)[0]!, settled: false }], 16), ...later(arriving(5), 24), ...later(arriving(0), 32)],
  'a new conversation that has no session info until its first message': [frame({ rows: [], areas: [...page, area('info', written('Tokens'))] }), frame({ rows: [], areas: without('header') }), frame({ rows: asked, areas: [...page, area('info', written('Tokens'))] })],
  'a message a slow computer puts in the queue after two seconds': [frame({ rows: asked, working: 'Working…', composer: 'next' }), frame({ rows: asked, working: 'Working…', sends: 1 }), frame({ rows: asked, working: 'Working…', sends: 1, at: clock + 2000 }), frame({ rows: asked, working: 'Working…', sends: 1, queued: ['next'], at: clock + 2100 })],
  'a running reply that comes back the same after the page said it was retrying': [frame({ rows: half, working: 'Working…' }), frame({ rows: [asked[0]!], working: 'Retrying (1/10) · 2s' }), frame({ rows: [asked[0]!], working: 'Requesting…' }), frame({ rows: half, working: 'Working…' })],
  'a retry that drops a command and draws the same labels in stages on the next attempt': [
    frame({ rows: toolCard, working: 'Working…' }),
    frame({ rows: [asked[0]!], working: 'Retrying (4/10) · 3s' }),
    frame({ rows: [asked[0]!], working: 'Requesting…' }),
    frame({ rows: startingCard, working: 'Working…' }),
    frame({ rows: toolCard, working: 'Working…' }),
  ],
  'a goal that a typed command pauses and another one resumes': [frame({ rows: asked, areas: [area('dock', written('Active'))] }), frame({ rows: asked, sends: 1, areas: [area('dock', written('Paused'))] }), frame({ rows: asked, sends: 2, areas: [area('dock', written('Active'))] })],
  'an input that loads its permission mode again with the first message': [frame({ rows: [], areas: [area('input', written('Always Ask'))] }), frame({ rows: [], areas: [area('input', written('Send'))] }), frame({ rows: asked, areas: [area('input', written('Always Ask'))] })],
  'a new conversation that has no header until its first message': [frame({ rows: [], areas: page }), frame({ rows: [], areas: without('header') }), frame({ rows: asked, areas: page })],
  'the known return of a new title to New session': [frame({ path: '/sessions/session-0', areas: [area('sidebar', sessions('Fix the bug')), area('header', written('workspace', 'Fix the bug'))] }), frame({ path: '/sessions/session-0', areas: [area('sidebar', sessions('New session')), area('header', written('workspace'))] }), frame({ path: '/sessions/session-0', areas: [area('sidebar', sessions('Fix the bug')), area('header', written('workspace', 'Fix the bug'))] })],
  'steps that are drawn again while they fold at the end of a turn': [frame({ rows: [asked[0]!, row(2, 'assistant', 80, 140, { texts: written('Todo', 'Two steps left.') })], working: 'Working…' }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 140, { texts: written('Two steps left.') })] }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 96, { texts: written('Todo', 'Two steps left.') })] }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 90, { texts: written('Two steps left.') })] })],
  'steps that fold a moment before the turn ends': [frame({ rows: [asked[0]!, row(2, 'assistant', 80, 100, { texts: written('Read', 'a.txt', 'Run') })], working: 'Working…', at: clock + 5000 }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 20, { texts: written('Ran') })], working: 'Working…', at: clock + 5016 }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 20, { texts: written('Ran') })], at: clock + 5600 })],
  'a reply seen halfway through folding, then as high again in the next turn': [frame({ rows: [asked[0]!, row(2, 'assistant', 80, 140)], working: 'Working…' }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 96)] }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 90)] }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 96)], working: 'Working…' })],
  'steps that fold while a running turn asks nothing': [frame({ rows: [asked[0]!, row(2, 'assistant', 80, 100, { texts: written('Read', 'a.txt', 'Run') })], working: 'Working…' }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 20, { texts: written('Ran') })], working: 'Working…', at: clock + 1000 }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 20, { texts: written('Ran') })], working: 'Working…', at: clock + 2000 })],
  'a message that changes places with the reply before it': [frame({ rows: [asked[0]!, row(2, 'user', 80, 80, { text: 'next', texts: written('next') })], working: 'Working…' }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 30, { texts: [] }), row(3, 'user', 110, 80, { text: 'next', texts: written('next') })], working: 'Working…' }), frame({ rows: [asked[0]!, row(2, 'user', 80, 80, { text: 'next', texts: written('next') })], working: 'Working…' })],
  'the same words sent again while the first are off the screen': [frame({ rows: [asked[0]!, row(2, 'user', 80, 80, { text: 'next', texts: written('next', 'Unread') })], size: 4, working: 'Working…', sends: 1 }), frame({ rows: [asked[0]!, row(2, 'user', 80, 80, { text: 'next', texts: written('next') })], size: 4, working: 'Working…', sends: 1 }), frame({ rows: [row(5, 'user', 80, 80, { text: 'next', texts: written('next', 'Unread') })], size: 5, working: 'Working…', sends: 2 })],
  'the same words twice on the screen, only the later unread': [frame({ rows: [row(2, 'user', 80, 80, { text: 'next', texts: written('next') }), row(3, 'user', 170, 80, { text: 'next', texts: written('next', 'Unread') })], working: 'Working…' }), frame({ rows: [row(2, 'user', 80, 80, { text: 'next', texts: written('next') }), row(3, 'user', 170, 80, { text: 'next', texts: written('next', 'Unread') })], working: 'Working…' }), frame({ rows: [row(3, 'user', 0, 80, { text: 'next', texts: written('next', 'Unread') })], size: 3, working: 'Working…' })],
  'a wheel turned twice whose second event arrives a frame late': [frame({ rows: asked.map((item) => ({ ...item, top: item.top + 0, bottom: item.bottom + 0 })), scrollTop: 500, scrollRange: 500, wheeled: 0, inputs: 0, areas: [area('conversation', [], 0)] }), frame({ rows: asked.map((item) => ({ ...item, top: item.top + 40, bottom: item.bottom + 40 })), scrollTop: 460, scrollRange: 500, wheeled: -40, inputs: 1, areas: [area('conversation', [], 1)] }), frame({ rows: asked.map((item) => ({ ...item, top: item.top + 100, bottom: item.bottom + 100 })), scrollTop: 400, scrollRange: 500, wheeled: -40, inputs: 1, areas: [area('conversation', [], 1)] }), frame({ rows: asked.map((item) => ({ ...item, top: item.top + 120, bottom: item.bottom + 120 })), scrollTop: 380, scrollRange: 500, wheeled: -120, inputs: 2, areas: [area('conversation', [], 2)] })],
  'steps that are drawn again just after a turn ends below them': [frame({ rows: [asked[0]!, row(2, 'assistant', 80, 100, { texts: written('Read', 'a.txt') })], working: 'Working…', at: clock + 0 }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 100, { texts: written('Ran') }), row(3, 'assistant', 180, 60)], working: '', at: clock + 100 }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 100, { texts: written('Read', 'a.txt') }), row(3, 'assistant', 180, 60)], working: '', at: clock + 200 })],
  'older messages in a frame whose messages moved again before it was read': [frame({ rows: [row(16, 'assistant', 0, 600)], size: 16, scrollTop: 7000, scrollRange: 7000 }), frame({ rows: [row(14, 'assistant', 0, 600)], size: 17, scrollTop: 7000, scrollRange: 9000, settled: false, placed: false }), frame({ rows: [row(16, 'assistant', 0, 600)], size: 16, scrollTop: 7000, scrollRange: 7000 })],
  'a wheel turned far whose event arrives after a frame that changed elsewhere': [frame({ rows: [row(16, 'assistant', 0, 600)], size: 16, scrollTop: 7000, scrollRange: 7000 }), frame({ rows: [row(3, 'assistant', 0, 600)], size: 16, scrollTop: 1000, scrollRange: 7000, settled: false }), frame({ rows: [row(3, 'assistant', 0, 600)], size: 16, scrollTop: 1000, scrollRange: 7000, wheeled: -6000, inputs: 1, areas: [area('conversation', [], 1)] })],
  'a steered message pushed down by a long answer that enters above it': [frame({ rows: [row(2, 'assistant', 0, 40), row(3, 'user', 40, 80), row(4, 'user', 120, 80, { key: 'steered', text: 'steer', texts: written('steer') })], working: 'Working…' }), frame({ rows: [row(4, 'assistant', -1000, 1400, { key: 'answer' }), row(5, 'user', 400, 80, { key: 'steered', text: 'steer', texts: written('steer') })], working: 'Working…', scrollTop: 1000, scrollRange: 1000 })],
  'a jump to the latest message right after a wheel turn': [frame({ rows: asked.map((item) => ({ ...item, top: item.top + 400, bottom: item.bottom + 400 })), scrollTop: 100, scrollRange: 500, wheeled: 0, inputs: 0, areas: [area('conversation', [], 0), area('dock', [], 0)] }), frame({ rows: asked.map((item) => ({ ...item, top: item.top + 360, bottom: item.bottom + 360 })), scrollTop: 140, scrollRange: 500, wheeled: 40, inputs: 1, areas: [area('conversation', [], 1), area('dock', [], 0)] }), frame({ rows: asked.map((item) => ({ ...item, top: item.top + 200, bottom: item.bottom + 200 })), scrollTop: 300, scrollRange: 500, wheeled: 40, inputs: 1, areas: [area('conversation', [], 1), area('dock', [], 1)], commands: 1 }), frame({ rows: asked.map((item) => ({ ...item, top: item.top + 0, bottom: item.bottom + 0 })), scrollTop: 500, scrollRange: 500, wheeled: 40, inputs: 1, areas: [area('conversation', [], 1), area('dock', [], 1)], commands: 1 })],
  'a search that brings an earlier place into view': [frame({ rows: asked, scrollTop: 500, scrollRange: 500 }), frame({ rows: asked, scrollTop: 500, scrollRange: 500, searches: 4 }), frame({ rows: asked.map((item) => ({ ...item, top: item.top + 300, bottom: item.bottom + 300 })), scrollTop: 200, scrollRange: 500, searches: 4, at: clock + 900 })],
  'an approval card that fades in again when the panel over it is put back': [frame({ areas: [area('dock', faded(written('Run command?', 'rm a'), 1))], at: clock + 5000 }), frame({ covered: true, conversation: false, areas: [area('panel', written('notes.md'))], at: clock + 5100 }), frame({ areas: [area('dock', [])], at: clock + 5200 }), frame({ areas: [area('dock', faded(written('Run command?', 'rm a'), 0.5))], at: clock + 5216 }), frame({ areas: [area('dock', faded(written('Run command?', 'rm a'), 1))], at: clock + 5232 })],
  'a title that changes once': [frame({ areas: [area('sidebar', sessions('Fix the bug'))] }), frame({ areas: [area('sidebar', sessions('Bug fix'))] })],
  'a menu the user opens twice': [frame({ areas: [area('popup', written('Rename'), 1)] }), frame({ areas: [] }), frame({ areas: [area('popup', written('Rename'), 2)] })],
  'a session the user archived': [frame({ areas: [area('sidebar', sessions('One', 'Two'), 1)] }), frame({ areas: [area('sidebar', sessions('One'), 2)] })],
  'a fork that shows the messages of its source': [frame({ rows: asked }), frame({ path: '/sessions/b', rows: asked }), frame({ path: '/sessions/b', rows: followed })],
  'a user who scrolls up and reads': [frame({ rows: asked, scrollTop: 500, scrollRange: 500 }), frame({ rows: asked.map((item) => ({ ...item, top: item.top + 40, bottom: item.bottom + 40 })), scrollTop: 460, scrollRange: 500, wheeled: -40, inputs: 1, areas: [area('conversation', [], 1)] })],
  'a scroll that is painted before its wheel event arrives': [frame({ rows: asked, scrollTop: 500, scrollRange: 500 }), frame({ rows: asked.map((item) => ({ ...item, top: item.top + 40, bottom: item.bottom + 40 })), scrollTop: 460, scrollRange: 500 }), frame({ rows: asked.map((item) => ({ ...item, top: item.top + 40, bottom: item.bottom + 40 })), scrollTop: 460, scrollRange: 500, wheeled: -40, inputs: 1, areas: [area('conversation', [], 1)] })],
  'steps that are drawn again right after a slow frame ends the turn': stepsDrawnAgain(83),
  'a command that is drawn again as its details open a moment after the click': commandDrawnAgain(35),
  'steps that fade in when the user comes back to a conversation': [frame({ rows: opened('Run', 'ls', 'Done.') }), frame({ path: '/' }), frame({ rows: opened('Done.') }), frame({ rows: opened('Run', 'ls', 'Done.') })],
  'a step the user opened and closed': [frame({ rows: asked }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 400)], inputs: 1 }), frame({ rows: asked, inputs: 2 })],
  'a wheel turn at the end that moves the conversation a slow frame later': [scrolledUp(0), scrolledUp(0, { wheeled: -400, inputs: 1 }), { ...scrolledUp(400, { wheeled: -400, inputs: 1 }), at: clock + 2200 }],
  'a wheel turn at the end that moves the conversation in a frame that changed again': [scrolledUp(0), scrolledUp(0, { wheeled: -400, inputs: 1 }), scrolledUp(400, { wheeled: -400, inputs: 1, settled: false }), scrolledUp(400, { wheeled: -400, inputs: 1 })],
  'a smooth scroll to the end with a slow frame in it': [...later([scrolledUp(1400)], 0), scrolledUp(1000, { inputs: 1, commands: 1 }), { ...scrolledUp(80, { inputs: 1, commands: 1 }), at: clock + 200 }, { ...scrolledUp(0, { inputs: 1, commands: 1 }), at: clock + 220 }],
  'a first message that is only shown in frames that keep changing for more than a second': shownWhileChanging([asked[0]!]),
  'another conversation opened while an approval card covers the message just sent': [...sentUnderACard(followed), frame({ path: '/sessions/b', rows: asked, sends: 1 })],
};

function problemsOf(events: readonly PictureEvent[]): readonly { readonly rule: string }[] {
  try {
    return pictureProblems(events);
  } catch (error) {
    return [{ rule: `threw ${String(error)}` }];
  }
}

test('an archive in another tab explains only the row that was archived', async ({ page }) => {
  const observer = await PageObserver.attach(page.context());
  const other = await page.context().newPage();
  const body = `<aside class="side"><b data-session-id="current">Current</b><b data-session-id="b">Beta</b><b data-session-id="c">Gamma</b></aside>
    <div class="app-toasts"></div>
    <button onclick="document.querySelector('[data-session-id=b]').remove(); document.querySelector('.app-toasts').innerHTML='<button>Undo</button> or view archived chats in <button>Settings</button>'">Archive</button>
    <div class="chat-header">
      <button onclick="document.querySelector('[data-session-id=b]').remove()">Deliver archive</button>
      <button onclick="document.querySelector('[data-session-id=c]').remove()">Lose another row</button>
    </div>`;
  const address = `data:text/html,${encodeURIComponent(body)}`;
  await page.clock.install();
  await page.goto(address);
  await expect.poll(() => observer.readings()).toMatch(/frame \d+: .*sidebar .*Beta/);
  await page.clock.fastForward(6000);
  await other.goto(address);
  await observer.archiveFrom(other, page, 'b', async () => {
    await other.getByRole('button', { name: 'Archive', exact: true }).click();
    await page.getByRole('button', { name: 'Deliver archive' }).press('Enter');
  });
  expect(observer.problems()).toEqual([]);
  await page.getByRole('button', { name: 'Lose another row' }).press('Enter');
  await expect.poll(() => observer.problems().join('\n')).toContain('the sidebar no longer lists "Gamma"');
});

test('a confirmed archive in another tab accounts for one session in one frame', () => {
  const list = sessions('Current', 'Same title', 'Same title');
  const sidebar = (at: number, ...removed: string[]) =>
    frame({ at, areas: [area('sidebar', list.filter(text => !removed.includes(text.slot)))] });
  const before = [sidebar(0), sidebar(9000)];
  const drop = sidebar(9016, 'session-1');
  const archived = new WeakMap([[drop, 'session-1']]);
  const rules = (frames: PageSample[]) => pictureProblems([...before, ...frames], archived).map(problem => problem.rule);
  expect(pictureProblems([...before, drop]).map(problem => problem.rule)).toEqual(['lost']);
  expect(rules([drop])).toEqual([]);
  expect(pictureProblems([...before, drop], new WeakMap([[drop, 'session-2']])).map(problem => problem.rule)).toEqual(['lost']);
  const both = sidebar(9016, 'session-1', 'session-2');
  expect(pictureProblems([...before, both], new WeakMap([[both, 'session-1']])).map(problem => problem.rule)).toEqual(['lost']);
  expect(rules([drop, sidebar(9020), sidebar(9040, 'session-1')])).toContain('lost');
});

test('the picture rules accept every steady picture', () => {
  const flagged = Object.entries(steady).map(([name, events]) => ({ name, problems: problemsOf(events) })).filter(({ problems }) => problems.length > 0);
  expect(flagged).toEqual([]);
});

const broken: Record<string, readonly [rule: string, events: readonly PictureEvent[]]> = {
  'an activity row that goes blank and comes back': ['flash', [
    frame({ rows: doing('Running a command', 80), working: 'Working…' }),
    frame({ rows: startingCard, working: 'Working…' }),
    frame({ rows: doing('Running a command', 80), working: 'Working…' }),
  ]],
  'an activity row that gives way to another one and comes back': ['flash', [
    frame({ rows: doing('Running a command', 80), working: 'Working…' }),
    frame({ rows: doing('Thinking', 40, 17), working: 'Working…' }),
    frame({ rows: doing('Running a command', 80), working: 'Working…' }),
  ]],
  'a command card that leaves for one frame and is drawn anew': ['flash', [
    frame({ rows: commandCard(7), working: 'Working…' }),
    frame({ rows: startingCard, working: 'Working…' }),
    frame({ rows: commandCard(17), working: 'Working…' }),
  ]],
  'a conversation that is empty for one frame': ['blank', [frame({ rows: asked }), frame({ size: 2 }), frame({ rows: asked })]],
  'messages that are there but show nothing': ['blank', [frame({ rows: asked }), frame({ rows: asked.map((item) => ({ ...item, content: false })) })]],
  'a message that leaves after one frame': ['message-gone', [frame({ rows: asked }), frame({ rows: followed }), frame({ rows: asked }), frame({ rows: followed })]],
  'a message that leaves after a page of earlier ones was loaded': ['message-gone', [frame({ rows: followed, scrollRange: 360 }), frame({ rows: paged(followed), scrollTop: 300, scrollRange: 660 }), frame({ rows: paged(asked), scrollTop: 300, scrollRange: 660 })]],
  'a message that leaves while a page of earlier ones loads': ['reply-gone', [frame({ rows: followed, scrollRange: 360 }), frame({ rows: paged(asked), scrollTop: 300, scrollRange: 660 })]],
  'a page of earlier messages with one the conversation showed already': ['reply-gone', [frame({ rows: followed, scrollRange: 360 }), frame({ rows: paged(followed, [{ ...olderPage[0]!, text: 'text 1' }, olderPage[1]!]), scrollTop: 300, scrollRange: 660 })]],
  'messages that come in above the ones on screen while the user is at the end': ['reply-gone', [frame({ rows: followed }), frame({ rows: paged(followed), scrollTop: 300, scrollRange: 300 })]],
  'a second message lost after the user took one back': ['message-gone', [frame({ rows: followed }), { withdrawn: 'undo' }, frame({ rows: asked }), frame({ rows: followed }), frame({ rows: asked })]],
  'work that starts before the message is shown': ['message-nowhere', [frame({ rows: asked, composer: 'next' }), frame({ rows: asked, working: 'Requesting…', sends: 1 }), frame({ rows: followed, sends: 1, working: 'Requesting…' })]],
  'history that scrolls to the end smoothly while the product does not follow the latest message': ['jump', [longAt(3782), longAt(1226, { wheeled: -2556, inputs: 1 }), ...later([longAt(1226, { wheeled: -2556, inputs: 1 }), longAt(1500, { wheeled: -2556, inputs: 1 }), longAt(2700, { wheeled: -2556, inputs: 1 }), longAt(3782, { wheeled: -2556, inputs: 1 })], 100)]],
  'history that jumps once a wheel turn has ended': ['jump', [...wheelSettledAfterEvent, longAt(1226, { following: false, wheeled: -2556, inputs: 1, areas: [area('conversation', [], 1)], at: clock + 2000 }), longAt(1316, { following: false, wheeled: -2556, inputs: 1, areas: [area('conversation', [], 1)], at: clock + 2400 })]],
  'a command that flashes while retrying without dropping the row': ['flash', [
    frame({ rows: toolCard, working: 'Working…' }),
    frame({ rows: startingCard, working: 'Retrying (4/10) · 3s' }),
    frame({ rows: toolCard, working: 'Working…' }),
  ]],
  'an earlier reply that flashes when a later reply is dropped for a retry': ['flash', [
    frame({ rows: [...toolCard, row(3, 'user', 160, 80), row(4, 'assistant', 240, 40)], working: 'Working…' }),
    frame({ rows: [...startingCard, row(3, 'user', 110, 80)], working: 'Retrying (4/10) · 3s' }),
    frame({ rows: [...toolCard, row(3, 'user', 160, 80)], working: 'Requesting…' }),
  ]],
  'a command that is drawn again long after the last click': ['flash', commandDrawnAgain(1500)],
  'steps that leave and come back in a conversation the user came back to': ['flash', [frame({ rows: opened('Run', 'ls', 'Done.') }), frame({ path: '/' }), frame({ rows: opened('Run', 'ls', 'Done.') }), frame({ rows: opened('Done.') }), frame({ rows: opened('Run', 'ls', 'Done.') })]],
  'steps of a reply that finished a while ago and are drawn again': ['flash', stepsDrawnAgain(600)],
  'history that moves further than the bar above the input made room for': ['jump', [frame({ rows: asked, room: 208, areas: dockAt(592), working: 'Working…' }), frame({ rows: lower(asked, 80), room: 179, areas: dockAt(621), working: 'Working…' })]],
  'history that moves down when only the room below it is lost': ['jump', [frame({ rows: asked, room: 208, areas: dockAt(592), working: 'Working…' }), frame({ rows: lower(asked, 176), room: 32, areas: dockAt(592), working: 'Working…' })]],
  'history that moves down while the bar above the input opens': ['jump', [frame({ rows: asked, room: 179, working: 'Working…' }), frame({ rows: lower(asked, 29), room: 208, working: 'Working…' })]],
  'history pushed down while the user reads the end': ['jump', [frame({ rows: asked }), frame({ rows: asked.map((item) => ({ ...item, top: item.top + 19, bottom: item.bottom + 19 })) })]],
  'older messages in place of the latest ones': ['jump', [frame({ rows: [row(8, 'assistant', 0, 700)] }), frame({ rows: [row(3, 'user', 0, 80)], size: 8 })]],
  'a finished reply that opens and closes by itself': ['flicker', [frame({ rows: asked }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 400)], working: 'Working…' }), frame({ rows: asked, working: 'Working…' })]],
  'the first message of a new conversation that never arrives': ['message-nowhere', [frame({ path: '/', composer: 'first' }), frame({ path: '/', waiting: 'Starting conversation…', sends: 1 }), frame({ sends: 1 }), frame({ sends: 1, at: clock + 1100 })]],
  'another conversation that stays empty without a word': ['blank', [frame({ path: '/sessions/b' }), frame({ path: '/sessions/b', rows: asked, at: clock + 3000 })]],
  'a finished reply that is gone for one frame': ['reply-gone', [frame({ rows: asked }), frame({ rows: [asked[0]!] }), frame({ rows: asked })]],
  'a reply that leaves in the frame its turn ends': ['reply-gone', [frame({ rows: asked, working: 'Working…' }), frame({ rows: [asked[0]!] })]],
  'an answer that comes long after the user pressed Continue on a failed turn': ['reply-gone', [frame({ rows: [asked[0]!], failed: true }), frame({ rows: [asked[0]!], acted: 1 }), frame({ rows: asked, acted: 1, at: clock + 1000 })]],
  'an answer that comes only once the user presses something on a page idle for a second': ['reply-gone', [frame({ rows: [asked[0]!], working: 'Working…' }), frame({ rows: [asked[0]!] }), frame({ rows: [asked[0]!], at: clock + 1000 }), frame({ rows: asked, acted: 1, at: clock + 1016 })]],
  'an answer that comes after the page went idle': ['reply-gone', [frame({ rows: [asked[0]!], working: 'Working…' }), frame({ rows: [asked[0]!] }), frame({ rows: asked, at: clock + 1000 })]],
  'a finished reply that loses its text but keeps its height': ['reply-gone', [frame({ rows: [asked[0]!, row(2, 'assistant', 80, 200, { texts: written('Done.') })] }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 200, { texts: [] })] })]],
  'an answered turn that leaves after the user stopped it': ['message-gone', [frame({ rows: [...followed, row(4, 'assistant', 360, 100)], working: 'Working…' }), { withdrawn: 'stop' }, frame({ rows: asked })]],
  'a user message whose place is taken by the reply': ['message-gone', [frame({ rows: followed, working: 'Requesting…' }), frame({ rows: [...asked, row(3, 'assistant', 280, 80)], working: 'Working…' })]],
  'a message that leaves while the input holds a similar text': ['message-gone', [frame({ rows: followed }), frame({ rows: asked, composer: 'text' })]],
  'a user message that grows and shrinks by itself': ['flicker', [frame({ rows: asked }), frame({ rows: [row(1, 'user', 0, 240), row(2, 'assistant', 240, 200)] }), frame({ rows: asked })]],
  'history that jumps down in the frame the reply grows': ['jump', [frame({ rows: asked, working: 'Working…' }), frame({ rows: [row(1, 'user', 300, 80), row(2, 'assistant', 380, 220)], working: 'Working…' })]],
  'history that moves while the user reads it': ['jump', [frame({ rows: asked, scrollTop: 100, scrollRange: 500 }), frame({ rows: asked, scrollTop: 100, scrollRange: 510, at: clock + 5000 }), frame({ rows: asked.map((item) => ({ ...item, top: item.top - 90, bottom: item.bottom - 90 })), scrollTop: 190, scrollRange: 510, at: clock + 5016 })]],
  'older messages in a frame where only something else changed before it was read': ['jump', [frame({ rows: [row(16, 'assistant', 0, 600)], size: 16, scrollTop: 7000, scrollRange: 7000 }), frame({ rows: [row(14, 'assistant', 0, 600)], size: 17, scrollTop: 7000, scrollRange: 9000, settled: false }), frame({ rows: [row(16, 'assistant', 0, 600)], size: 16, scrollTop: 7000, scrollRange: 7000 })]],
  'the end pushed down by earlier messages that load above it': ['jump', [frame({ rows: [row(1, 'user', 0, 80, { key: 'a' }), row(2, 'assistant', 80, 200, { key: 'b' })] }), frame({ rows: [row(5, 'user', 200, 80, { key: 'a' }), row(6, 'assistant', 280, 200, { key: 'b' })] })]],
  'a sidebar that leaves the page and comes back': ['flash', [frame({ areas: page }), frame({ areas: without('sidebar'), width: 1170, outer: 1170 }), frame({ areas: page })]],
  'a header that leaves the page and comes back': ['flash', [frame({ rows: asked, areas: page }), frame({ rows: asked, areas: without('header') }), frame({ rows: asked, areas: page })]],
  'session info that is empty for a frame': ['flash', [frame({ areas: [area('info', changes('No changes'))] }), frame({ areas: [area('info', [])] }), frame({ areas: [area('info', changes('No changes'))] })]],
  'a sheet over the conversation that nobody opened': ['covered', [frame({ rows: asked }), frame({ rows: asked.map((item) => ({ ...item, content: false })), covered: true, cover: 'div' }), frame({ rows: asked })]],
  'an input that pushes the conversation up and lets it back': ['resized', [frame({ rows: asked, areas: page }), frame({ rows: lower(asked, -106), areas: page, height: 694, composerTop: 594 }), frame({ rows: asked, areas: page })]],
  'an input that grows over the conversation and shrinks again': ['resized', [frame({ rows: asked, areas: page }), frame({ rows: lower(asked, -106), areas: page, composerTop: 594 }), frame({ rows: lower(asked, -106), areas: page, composerTop: 594 }), frame({ rows: asked, areas: page })]],
  'a running reply that has grown when it comes back': ['reply-gone', [frame({ rows: half, working: 'Working…' }), frame({ rows: [asked[0]!], working: 'Working…' }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 260, { texts: written('First half.', 'Second half. And more.') })], working: 'Working…' })]],
  'session info that blinks beside its messages': ['flash', [frame({ rows: asked, areas: [...page, area('info', written('Tokens'))] }), frame({ rows: asked, areas: page }), frame({ rows: asked, areas: [...page, area('info', written('Tokens'))] })]],
  'session info that blinks before the first message': ['flash', [frame({ rows: [], areas: [...page, area('info', written('Tokens'))] }), frame({ rows: [], areas: page }), frame({ rows: [], areas: [...page, area('info', written('Tokens'))] })]],
  'a goal status that changes and comes back after one typed command': ['flash', [frame({ rows: asked, sends: 1, areas: [area('dock', written('Active'))] }), frame({ rows: asked, sends: 1, areas: [area('dock', written('Paused'))] }), frame({ rows: asked, sends: 1, areas: [area('dock', written('Active'))] })]],
  'an approval card that blinks before anyone answers it': ['flash', [asks(0, 0), leaves(0, 0), asks(0, 0)]],
  'an approval card that blinks long after the pointer passed over it': ['flash', [asks(0, 0), asks(1, 0), asks(1, 2000), leaves(1, 0), asks(1, 0)]],
  'an approval card that blinks while its answer is still on the way': ['flash', [asks(0, 0), answers(1, 0), answers(1, 2000), leaves(1, 0), answers(1, 0)]],
  'the second of two identical approval cards that blinks': ['flash', [asks(0, 0), answers(1, 0), answers(1, 2000), leaves(1, 0), asksAgain(1, 6900), leaves(1, 2000), asksAgain(1, 0)]],
  'an answered approval card that shows up again': ['flash', [asks(0, 0), answers(1, 0), answers(1, 2000), leaves(1, 0), asks(1, 200), leaves(1, 0)]],
  'a permission mode that blinks before the first message': ['flash', [frame({ rows: [], areas: [area('input', written('Always Ask'))] }), frame({ rows: [], areas: [area('input', written('Send'))] }), frame({ rows: [], areas: [area('input', written('Always Ask'))] })]],
  'a permission mode that blinks beside its messages': ['flash', [frame({ rows: asked, areas: [area('input', written('Always Ask'))] }), frame({ rows: asked, areas: [area('input', written('Send'))] }), frame({ rows: asked, areas: [area('input', written('Always Ask'))] })]],
  'a header that blinks before the first message': ['flash', [frame({ rows: [], areas: page }), frame({ rows: [], areas: without('header') }), frame({ rows: [], areas: page })]],
  'history that jumps after a click on the input': ['jump', [scrolledUp(300), clickedInput(300), ...later([clickedInput(300), clickedInput(600)], 30)]],
  'history that jumps after a few letters in the input': ['jump', [scrolledUp(300), clickedInput(300, { composer: 'Than' }), ...later([clickedInput(300, { composer: 'Thanks' }), clickedInput(600, { composer: 'Thanks' })], 30)]],
  'a sent message that stops short of the end and jumps later': ['jump', [scrolledUp(300), ...arriving(200), ...later([...arriving(200), ...arriving(100)], 30)]],
  'a conversation that gets narrow and wide again': ['resized', [frame({ rows: asked, areas: page }), frame({ rows: asked, areas: page, width: 600, outer: 600 }), frame({ rows: asked, areas: page })]],
  'a running reply that scrolled on while it was gone': ['reply-gone', [frame({ rows: half, working: 'Working…', scrollTop: 100, scrollRange: 100 }), frame({ rows: [asked[0]!], working: 'Working…' }), frame({ rows: [row(2, 'assistant', -120, 460, { texts: written('Second half.', 'Third half.') })], working: 'Working…', scrollTop: 300, scrollRange: 300 })]],
  'a running reply that leaves and comes back whole': ['reply-gone', [frame({ rows: half, working: 'Working…' }), frame({ rows: [asked[0]!], working: 'Working…' }), frame({ rows: half, working: 'Working…' })]],
  'a running reply that is hidden at the end of the conversation': ['reply-gone', [frame({ rows: half, working: 'Working…' }), frame({ rows: [asked[0]!], size: 2, working: 'Working…' }), frame({ rows: half, working: 'Working…' })]],
  'a running reply that shows nothing for a moment': ['reply-gone', [frame({ rows: half, working: 'Working…' }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 200, { texts: [], content: false })], working: 'Working…' }), frame({ rows: half, working: 'Working…' })]],
  'a last line that comes back after the panel over it is gone': ['flash', [frame({ rows: lastLine }), frame({ covered: true, conversation: false, acted: 1 }), frame({ rows: lastLineLate, acted: 2 }), frame({ rows: lastLine, acted: 2 })]],
  'a steered message pushed further than the reply above it needs': ['jump', [frame({ rows: steers, working: 'Working…' }), frame({ rows: lower(steersPushed, 400), working: 'Working…' })]],
  'a conversation that leaves its end when a reply is put above a steered message': ['jump', [frame({ rows: steers, working: 'Working…' }), frame({ rows: steersPushed, working: 'Working…', scrollTop: 100, scrollRange: 500 })]],
  'a jump further than the wheel turn before it': ['jump', [scrolledUp(0), scrolledUp(0, { wheeled: -40, inputs: 1 }), scrolledUp(440, { wheeled: -40, inputs: 1 })]],
  'a jump to the end after the conversation had stopped': ['jump', [scrolledUp(1400), scrolledUp(1000, { inputs: 1, commands: 1 }), ...later([scrolledUp(80, { inputs: 1, commands: 1 })], 12)]],
  'a message that is nowhere for six seconds while a turn runs': ['message-nowhere', [frame({ rows: asked, working: 'Working…', composer: 'next' }), frame({ rows: asked, working: 'Working…', sends: 1 }), frame({ rows: asked, working: 'Working…', sends: 1, at: clock + 6000 })]],
  'history that jumps long after the last search': ['jump', [frame({ rows: asked, scrollTop: 500, scrollRange: 500 }), frame({ rows: asked, scrollTop: 500, scrollRange: 500, searches: 4 }), frame({ rows: asked, scrollTop: 500, scrollRange: 500, searches: 4, at: clock + 5000 }), frame({ rows: asked.map((item) => ({ ...item, top: item.top + 300, bottom: item.bottom + 300 })), scrollTop: 200, scrollRange: 500, searches: 4, at: clock + 5016 })]],
  'a wheel turned twice that goes twice as far each time': ['jump', [frame({ rows: asked.map((item) => ({ ...item, top: item.top + 0, bottom: item.bottom + 0 })), scrollTop: 500, scrollRange: 500, wheeled: 0, inputs: 0, areas: [area('conversation', [], 0)] }), frame({ rows: asked.map((item) => ({ ...item, top: item.top + 80, bottom: item.bottom + 80 })), scrollTop: 420, scrollRange: 500, wheeled: -40, inputs: 1, areas: [area('conversation', [], 1)] }), frame({ rows: asked.map((item) => ({ ...item, top: item.top + 160, bottom: item.bottom + 160 })), scrollTop: 340, scrollRange: 500, wheeled: -80, inputs: 2, areas: [area('conversation', [], 2)] })]],
  'a scroll that goes twice as far as the wheel': ['jump', [frame({ rows: asked, scrollTop: 500, scrollRange: 500 }), frame({ rows: asked.map((item) => ({ ...item, top: item.top + 80, bottom: item.bottom + 80 })), scrollTop: 420, scrollRange: 500, wheeled: -40, inputs: 1, areas: [area('conversation', [], 1)] })]],
  'live steps that close and open again while the user acts elsewhere': ['flash', [frame({ rows: [asked[0]!, row(2, 'assistant', 80, 100, { texts: written('Read', 'a.txt') })], working: 'Working…' }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 20, { texts: written('Read 1 file') })], working: 'Working…' }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 130, { texts: written('Read', 'a.txt') })], working: 'Working…', areas: [area('dock', [], 1)] })]],
  'steps of a running turn that stay hidden while it waits': ['lost', [frame({ rows: [asked[0]!, row(2, 'assistant', 80, 100, { texts: written('Read', 'a.txt', 'Run') })], working: 'Working…', composer: undefined, areas: [area('dock', written('Run command?'))] }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 20, { texts: written('Work details') })], working: 'Working…', composer: undefined, areas: [area('dock', written('Run command?'))], at: clock + 1000 }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 60, { texts: written('Work details') })], working: 'Working…', composer: undefined, areas: [area('dock', written('Run command?'))], at: clock + 1700 })]],
  'a first message that is gone again once the page stops changing': ['message-nowhere', [...shownWhileChanging([]), frame({ sends: 1, at: clock + 2300 })]],
  'a message that is gone once the approval card over it closes': ['message-nowhere', [...sentUnderACard(followed), frame({ rows: asked, sends: 1 })]],
  'another conversation opened when the message just sent was never shown': ['message-nowhere', [...sentUnderACard(asked), frame({ path: '/sessions/b', rows: asked, sends: 1 })]],
  'a message that flashes and is gone before the user opens another conversation': ['message-nowhere', flashedThenLeft()],
  'the first message of a new conversation that flashes before the conversation opens without it': ['message-nowhere', flashedOnTheFirstPage()],
  'a message that never reaches the queue of a running turn': ['message-nowhere', [frame({ rows: asked, working: 'Working…', composer: 'next' }), frame({ rows: asked, working: 'Working…', sends: 1 }), frame({ rows: asked, working: 'Working…', sends: 1, at: clock + 5100 })]],
  'an approval card that leaves and comes back unchanged': ['flash', [frame({ areas: [area('dock', written('Run command?', 'rm a'))], at: clock + 5000 }), frame({ areas: [area('dock', [])], at: clock + 5016 }), frame({ areas: [area('dock', written('Run command?', 'rm a'))], at: clock + 5032 })]],
  'a title that changes back to one that only showed while the page was still changing': ['flash', [frame({ areas: [area('sidebar', sessions('New session'))] }), frame({ settled: false, areas: [area('sidebar', sessions('Fix the bug'))] }), frame({ areas: [area('sidebar', sessions('Bug fix'))] }), frame({ areas: [area('sidebar', sessions('Fix the bug'))] })]],
  'a title that changes back': ['flash', [frame({ areas: [area('sidebar', sessions('Fix the bug'))] }), frame({ areas: [area('sidebar', sessions('Bug fix'))] }), frame({ areas: [area('sidebar', sessions('Fix the bug'))] })]],
  'a panel that dims and comes back': ['dim', [frame({ areas: [area('info', written('Tokens'))] }), frame({ areas: [area('info', faded(written('Tokens'), 0.5))] }), frame({ areas: [area('info', written('Tokens'))] })]],
  'a session that leaves the list by itself': ['lost', [frame({ areas: [area('sidebar', sessions('One', 'Two'))] }), frame({ areas: [area('sidebar', sessions('One', 'Two'))], working: 'Working…', at: clock + 9000 }), frame({ areas: [area('sidebar', sessions('One'))], working: 'Working…', at: clock + 9016 })]],
  'the first message that is gone for one frame when its conversation opens': ['message-gone', [frame({ path: '/', rows: [asked[0]!], working: 'Requesting…' }), frame({ working: 'Requesting…' }), frame({ rows: [asked[0]!], working: 'Requesting…' })]],
  'another conversation that first shows the message still being sent from the new conversation page': ['wrong-conversation', [frame({ path: '/', rows: [asked[0]!], working: 'Requesting…' }), frame({ path: '/sessions/b', rows: [asked[0]!] }), frame({ path: '/sessions/b', rows: [row(1, 'user', 0, 80, { key: 'other', text: 'other' })] })]],
  'another conversation that first shows a message the user stopped on the new conversation page': ['wrong-conversation', [frame({ path: '/', rows: [asked[0]!], working: 'Requesting…' }), { withdrawn: 'stop' }, frame({ path: '/sessions/b', rows: [asked[0]!] }), frame({ path: '/sessions/b', rows: [row(1, 'user', 0, 80, { key: 'other', text: 'other' })] })]],
  'another conversation that first shows the messages of the last one': ['wrong-conversation', [frame({ rows: asked }), frame({ path: '/sessions/b', rows: asked }), frame({ path: '/sessions/b', rows: [row(1, 'user', 0, 80, { key: 'other', text: 'other' })] })]],
  'a message lost after the user stopped an earlier one that stayed': ['message-gone', [frame({ rows: asked }), { withdrawn: 'undo' }, frame({ rows: followed }), frame({ rows: asked })]],
};

test('the picture rules report every broken picture with its own rule', () => {
  const missed = Object.entries(broken)
    .map(([name, [rule, events]]) => ({ name, expected: rule, reported: problemsOf(events).map((problem) => problem.rule).join(', ') }))
    .filter(({ expected, reported }) => reported !== expected);
  expect(missed).toEqual([]);
});

const CONVERSATION = `
  <body style="margin:0">
    <div class="chat-scroll" style="height:400px;overflow:auto"><div class="transcript-list">
      <div role="listitem" aria-posinset="1" aria-setsize="2" data-row-key="a"><div data-row-kind="user"><p class="u-bub" data-turn-id="a">Plan the trip.</p></div></div>
      <div role="listitem" aria-posinset="2" aria-setsize="2" data-row-key="b"><div data-row-kind="assistant"><p data-turn-id="b">The plan is ready.</p></div></div>
    </div></div>
    <div role="combobox" aria-label="Message input" contenteditable="true"></div>
    <button>Go</button>
    <output></output>
    <script>
      const list = document.querySelector('.transcript-list');
      const inFrames = (...steps) => {
        const next = () => { steps.shift()(); if (steps.length > 0) requestAnimationFrame(next); else requestAnimationFrame(() => requestAnimationFrame(() => { document.querySelector('output').textContent = 'done'; })); };
        document.querySelector('button').onclick = () => requestAnimationFrame(next);
      };
      STEPS
    </script>
  </body>`;

async function watch(page: Page, steps: string, watching?: PageObserver): Promise<readonly string[]> {
  const observer = watching ?? (await PageObserver.attach(page.context()));
  await page.goto(`data:text/html;charset=utf-8,${encodeURIComponent(CONVERSATION.replace('STEPS', steps))}`);
  await expect.poll(() => observer.describe()).toContain('Plan the trip.');
  await page.getByRole('button', { name: 'Go' }).click();
  await expect(page.locator('output')).toHaveText('done', { timeout: 20_000 });
  return observer.problems();
}

test('the page observer sees a conversation that is hidden for a single frame', async ({ page }) => {
  const problems = await watch(page, "inFrames(() => { list.style.visibility = 'hidden'; }, () => { list.style.visibility = ''; });");
  expect(problems).toHaveLength(1);
  expect(problems[0]).toContain('(blank)');
  expect(problems[0]).toContain('without content');
});

test('the page observer sees a short message in a right-aligned bubble as content', async ({ page }) => {
  const observer = await PageObserver.attach(page.context());
  const html = `<body style="margin:0"><div class="chat-scroll" style="height:400px;overflow:auto"><div class="transcript-list">
    <div role="listitem" aria-posinset="1" aria-setsize="1" data-row-key="a"><div data-row-kind="user"><div class="u-turn" style="display:flex;flex-direction:column;align-items:flex-end;width:100%"><div class="u-bub" data-turn-id="a" style="max-width:min(640px,78%);padding:10px 12px"><div class="u-text-wrap"><div class="u-text"><span class="composer-text">Hi.</span></div></div></div></div></div></div>
  </div></div></body>`;
  await page.goto(`data:text/html,${encodeURIComponent(html)}`);
  await expect.poll(() => observer.describe()).toContain('1:user[');
  expect(observer.describe()).not.toContain('without content');
  expect(observer.problems()).toEqual([]);
});

const EXPAND = "const app = document.querySelector('.app'); inFrames(() => { app.className = 'app panel-expanded'; }, () => {}, () => { app.className = 'app'; });";

test('the page observer accepts a panel that is expanded over the conversation', async ({ page }) => {
  expect(await watch(page, `document.body.insertAdjacentHTML('beforeend', '<div class="app"><aside class="global-preview">notes.md</aside></div>'); new MutationObserver(() => { document.querySelector('.chat-scroll').style.display = app.matches('.panel-expanded') ? 'none' : ''; }).observe(document.querySelector('.app'), { attributes: true }); ${EXPAND}`)).toEqual([]);
});

test('the page observer sees a conversation that leaves while no panel is there to cover it', async ({ page }) => {
  const problems = await watch(page, `document.body.insertAdjacentHTML('beforeend', '<div class="app"></div>'); new MutationObserver(() => { document.querySelector('.chat-scroll').style.display = app.matches('.panel-expanded') ? 'none' : ''; }).observe(document.querySelector('.app'), { attributes: true }); ${EXPAND}`);
  expect(problems.join('\n')).toContain('(blank)');
});

test('the page observer sees a conversation that fades out without any change to the page', async ({ page }) => {
  const problems = await watch(page, "inFrames(() => { list.animate([{ opacity: 1 }, { opacity: 0, offset: 0.2 }, { opacity: 0, offset: 0.8 }, { opacity: 1 }], { duration: 300 }); }, ...Array.from({ length: 30 }, () => () => {}));");
  expect(problems.join('\n')).toContain('(blank)');
});

test('the page observer sees text outside the conversation that leaves and comes back', async ({ page }) => {
  const observer = await PageObserver.attach(page.context());
  const problems = await watch(page, "const title = document.createElement('header'); title.className = 'chat-header'; title.textContent = 'Trip plan'; document.body.prepend(title); const steps = []; const step = (text) => { title.textContent = text; steps.push(`${Math.round(performance.now())} ms: ${text}`); document.body.dataset.steps = steps.join(', '); }; inFrames(() => {}, () => step('New session'), () => step('Trip plan'));", observer);
  if (problems.length !== 1) await test.info().attach('what the page showed and what was read', { body: `shown: ${await page.locator('body').getAttribute('data-steps')}\nread:\n${observer.readings()}`, contentType: 'text/plain' });
  expect(problems).toHaveLength(1);
  expect(problems[0]).toContain('(flash)');
  expect(problems[0]).toContain('Trip plan');
});

const changesPanel = (steps: string): string => `
  document.body.insertAdjacentHTML('beforeend', '<aside class="global-preview" role="complementary" aria-label="Detail panel" style="position:fixed;left:800px;top:40px;width:360px;height:480px;background:white"><div class="cp"><div class="chdr"><button class="chdr-scope" type="button"><b>Uncommitted</b><span class="chdr-fc">0 files</span></button></div><div class="cp-body" data-panel-content><div class="cp-empty"><p>Working tree clean</p><p>There is nothing to commit.</p></div></div></div></aside>');
  const fileCount = document.querySelector('.chdr-fc');
  const panelBody = document.querySelector('.cp-body');
  const clean = () => { fileCount.textContent = '0 files'; panelBody.innerHTML = '<div class="cp-empty"><p>Working tree clean</p><p>There is nothing to commit.</p></div>'; };
  const frames = async (total) => { for (let shown = 0; shown < total; shown += 1) await new Promise((done) => requestAnimationFrame(done)); };
  document.querySelector('button').onclick = async () => {
    await frames(20);
    ${steps}
    document.querySelector('output').textContent = 'done';
  };`;

test('the page observer still flags a Changes panel that disappears and comes back without user action', async ({ page }) => {
  const problems = await watch(page, changesPanel(`
    document.querySelector('.cp').style.display = 'none';
    await frames(20);
    document.querySelector('.cp').style.display = '';
    await frames(20);
  `));
  expect(problems.join('\n')).toContain('(flash)');
});

const DIRTY = "fileCount.textContent = '2 files'; panelBody.innerHTML = '<div class=\"cp-list\"><section class=\"cfc\" data-path=\"draft.md\"><span>draft.md</span></section><section class=\"cfc\" data-path=\"notes.md\"><span>notes.md</span></section></div>';";

test('the page observer accepts a Changes panel that updates for external edits and a commit', async ({ page }) => {
  expect(await watch(page, changesPanel(`${DIRTY} await frames(20); clean(); await frames(20);`))).toEqual([]);
});

const COMPARED = "document.querySelector('.chdr').insertAdjacentHTML('beforeend', '<button class=\"chdr-base\" type=\"button\">vs <span>main</span></button><span class=\"chdr-bn\">main</span>'); const base = document.querySelector('.chdr-base span'); const card = document.querySelector('[data-path=\"draft.md\"]'); card.insertAdjacentHTML('beforeend', '<p>Old intro line.</p>'); const line = card.querySelector('p'); await frames(20);";

for (const [name, steps] of [
  ['a file that is away from the Changes panel for a whole second', `const card = document.querySelector('[data-path="draft.md"]'); card.remove(); await frames(60); document.querySelector('.cp-list').prepend(card);`],
  ['a file that leaves the Changes panel and comes back', `const card = document.querySelector('[data-path="draft.md"]'); card.remove(); await frames(3); document.querySelector('.cp-list').prepend(card);`],
  ['a file count and files that turn into a clean panel and come back', `clean(); await frames(3); ${DIRTY}`],
  ['a file that loads again for a base with another name than the branch', `${COMPARED} base.textContent = 'older'; line.remove(); await frames(5); card.append(line);`],
  ['a file that loads again for the same base', `${COMPARED} line.remove(); await frames(5); card.append(line);`],
  ['a file and its base that leave together and come back', `${COMPARED} base.remove(); line.remove(); await frames(5); document.querySelector('.chdr-base').append(base); card.append(line);`],
  ['a file that loads again long after another base was chosen', `${COMPARED} base.textContent = 'older'; await frames(20); line.remove(); await frames(5); card.append(line);`],
  ['a clean panel that goes empty and comes back', `clean(); await frames(20); panelBody.innerHTML = ''; await frames(3); clean();`],
] as const) {
  test(`the page observer sees ${name}`, async ({ page }) => {
    expect((await watch(page, changesPanel(`${DIRTY} await frames(20); ${steps} await frames(20);`))).join('\n')).toContain('(flash)');
  });
}

const cardThatFadesIn = (steps: string): string => `
  const card = document.createElement('p');
  card.textContent = 'Ran 1 command';
  const show = () => list.querySelector('[role="listitem"]:last-child').append(card);
  const frame = () => new Promise((done) => requestAnimationFrame(done));
  const fadeIn = (fill = 'none') => card.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 600, fill });
  const frames = async (count) => { for (let shown = 0; shown < count; shown += 1) await frame(); };
  const startLater = async (fill) => { const fade = fadeIn(fill); fade.startTime = document.timeline.currentTime + 60_000; await frames(10); fade.startTime = document.timeline.currentTime; };
  document.querySelector('button').onclick = async () => {
    await frames(20);
    ${steps}
    await Promise.all(card.getAnimations().map(({ finished }) => finished));
    await frame();
    await frame();
    document.querySelector('output').textContent = 'done';
  };`;

test('the page observer accepts a card that stays hidden until its fade-in starts', async ({ page }) => {
  expect(await watch(page, cardThatFadesIn("show(); await startLater('backwards');"))).toEqual([]);
});

const readAsNotStarted = `
  await frame();
  show();
  const fade = fadeIn();
  await fade.ready;
  await frame();
  const styleOf = window.getComputedStyle;
  Object.defineProperty(fade, 'currentTime', { configurable: true, value: -0.05 });
  window.getComputedStyle = (element) => (element === card ? new Proxy(styleOf(card), { get: (style, name) => (name === 'opacity' ? '1' : style[name]) }) : styleOf(element));
  await frame();
  delete fade.currentTime;
  window.getComputedStyle = styleOf;`;

test('the page observer accepts a card whose fade-in is read as not started, because the clock of the page is rounded down', async ({ page }) => {
  expect(await watch(page, cardThatFadesIn(readAsNotStarted))).toEqual([]);
});

for (const [name, steps] of [
  ['is drawn once before its fade-in starts', 'await frame(); show(); fadeIn().startTime = document.timeline.currentTime + 0.05;'],
  ['is drawn once because its fade-in has a tiny delay', 'await frame(); show(); card.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 600, delay: 0.05 });'],
  ['is drawn once because its fade-in is put off a little after it started', 'await frame(); show(); const fade = fadeIn(); await fade.ready; await frame(); fade.startTime = document.timeline.currentTime + 0.05;'],
  ['is drawn once because its fade-in is put off by more than the rounding', 'await frame(); show(); const fade = fadeIn(); await fade.ready; await frame(); fade.startTime = document.timeline.currentTime + 5;'],
  ['is shown before it fades in', 'show(); await frames(10); fadeIn();'],
  ['is fully shown until its fade-in starts', 'show(); await startLater();'],
  ['fades in twice', 'show(); await fadeIn().finished; await frames(10); fadeIn();'],
] as const) {
  test(`the page observer sees a card that ${name}`, async ({ page }) => {
    expect((await watch(page, cardThatFadesIn(steps))).join('\n')).toContain('(dim)');
  });
}

for (const [name, endless, seen] of [
  ['a card that fades while a dot beside its text keeps pulsing', "{ duration: 200, iterations: Infinity, pseudoElement: '::after' }", true],
  ['a card that keeps pulsing itself', '{ duration: 200, iterations: Infinity }', false],
] as const) {
  test(`the page observer ${seen ? 'sees' : 'accepts'} ${name}`, async ({ page }) => {
    const problems = await watch(page, cardThatFadesIn(`
      const style = document.createElement('style');
      style.textContent = 'p::after { content: ""; }';
      document.head.append(style);
      show();
      const pulse = card.animate([{ opacity: 1 }, { opacity: 0.2 }], ${endless});
      while (pulse.currentTime === null || pulse.currentTime < 600) { card.dataset.beat = pulse.currentTime; await frame(); }
      ${seen ? 'await fadeIn().finished;' : ''}
      pulse.cancel();`));
    expect(problems.join('\n')).toEqual(seen ? expect.stringContaining('(dim)') : '');
  });
}

const messageWithPicture = (text: string, input: string): string => `
  const sizes = (count) => { for (const row of list.children) row.setAttribute('aria-setsize', String(count)); };
  const input = document.querySelector('[role=combobox]');
  inFrames(
    () => { list.insertAdjacentHTML('beforeend', '<div role="listitem" aria-posinset="3" data-row-key="c"><div data-row-kind="user"><div class="u-bub" data-turn-id="c"><div class="u-media-rail"><button style="width:100%">1</button></div>${text === '' ? '' : `<div class="u-text">${text}</div>`}</div></div></div>'); sizes(3); },
    () => {},
    () => { list.lastElementChild.remove(); sizes(2); input.textContent = '${input}'; },
    () => {},
  );`;

test('the page observer accepts a message with a picture that goes back to the input', async ({ page }) => {
  expect(await watch(page, messageWithPicture('Put it on the cover.', 'Put it on the cover.'))).toEqual([]);
});

for (const [name, text, input] of [
  ['a message with a picture that leaves while the input holds another text', 'Put it on the cover.', 'Put it away.'],
  ['a picture sent without text that leaves', '', ''],
] as const) {
  test(`the page observer sees ${name}`, async ({ page }) => {
    const problems = await watch(page, messageWithPicture(text, input));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('(message-gone)');
  });
}

test('the page observer ignores a change that is undone before it is painted', async ({ page }) => {
  expect(await watch(page, "inFrames(() => { list.style.visibility = 'hidden'; list.getBoundingClientRect(); list.style.visibility = ''; });")).toEqual([]);
});

test('the page observer ignores a reply that only grows', async ({ page }) => {
  expect(await watch(page, "const reply = list.querySelector('[data-turn-id=b]'); inFrames(...Array.from({ length: 20 }, () => () => { reply.append(' More text for the reply that keeps coming in.'); }));")).toEqual([]);
});

test('the page observer sees two layouts that keep replacing each other', async ({ page }) => {
  const observer = await PageObserver.attach(page.context());
  const wrap = "const bubble = list.querySelector('.u-bub'); new ResizeObserver(() => { bubble.style.width = bubble.style.width === '80px' ? '200px' : '80px'; }).observe(bubble);";
  await page.goto(`data:text/html,${encodeURIComponent(CONVERSATION.replace('STEPS', wrap))}`);
  await expect.poll(() => observer.problems().join('\n')).toContain('(restless)');
});

const PAUSE = 'Array.from({ length: 20 }, () => () => {})';
const contextUsage = (change: string) => `
  document.body.insertAdjacentHTML('beforeend', '<aside class="session-info">Context<span class="sic-usage"><span>91% used</span></span><div class="ctx-role-row" data-context-role="system">System prompt<span class="ctx-role-tokens">~14.1k</span></div><div class="ctx-role-row" data-context-role="assistant">Model reply<span class="ctx-role-tokens">~296</span></div></aside>');
  const used = document.querySelector('.sic-usage span');
  const count = document.querySelector('.ctx-role-tokens');
  const reply = document.querySelector('[data-context-role="assistant"]');
  inFrames(...${PAUSE}, () => { ${change} }, ...${PAUSE}, () => {
    used.textContent = '91% used';
    count.textContent = '~14.1k';
    reply.hidden = false;
  }, ...${PAUSE});`;

test('the page observer accepts new context readings after compaction and the next reply', async ({ page }) => {
  expect(await watch(page, contextUsage("used.textContent = '17% used'; count.textContent = '~2.9k'; reply.hidden = true;"))).toEqual([]);
});

for (const [name, change] of [
  ['a role missing from an unchanged breakdown', 'reply.hidden = true;'],
  ['a missing token count while the percentage updates', "used.textContent = '17% used'; count.textContent = '';"],
  ['all readings going blank', "used.textContent = ''; count.textContent = ''; reply.hidden = true;"],
] as const) {
  test(`the page observer sees context readings disappear with ${name}`, async ({ page }) => {
    expect((await watch(page, contextUsage(change))).join('\n')).toContain('(flash)');
  });
}

const compactButton = (labels: readonly string[]) => `
  document.body.insertAdjacentHTML('beforeend', '<aside class="session-info">Session info<button class="ctx-summary-btn"><span></span></button></aside>');
  const label = document.querySelector('.ctx-summary-btn span');
  const steps = ${JSON.stringify(labels)}.flatMap(text => [() => { label.textContent = text; }, ...${PAUSE}]);
  inFrames(...steps);`;

test('the page observer accepts repeated compactions and a queued compaction on the same button', async ({ page }) => {
  const labels = ['Compact context', 'Compacting…', 'Compact context', 'Queued', 'Compacting…', 'Compact context'];
  expect(await watch(page, compactButton(labels))).toEqual([]);
});

for (const [name, labels] of [
  ['a compact button that goes blank', ['Compact context', '', 'Compact context']],
  ['a compaction that goes back to queued after it started', ['Compacting…', 'Queued', 'Compacting…']],
  ['a compact button with an unrelated label change', ['Compact context', 'Other', 'Compact context']],
] as const) {
  test(`the page observer sees ${name}`, async ({ page }) => {
    expect((await watch(page, compactButton(labels))).join('\n')).toContain('(flash)');
  });
}

const SIDEBAR = "document.body.insertAdjacentHTML('afterbegin', '<aside class=\"side\">Trip plan</aside>'); const sidebar = document.querySelector('.side');";
const SHEET = "const sheet = document.createElement('div'); sheet.style.cssText = 'position:fixed;inset:0;background:white';";
const scroller = "document.querySelector('.chat-scroll')";

const seen: readonly (readonly [name: string, rule: string, steps: string])[] = [
  ['a sidebar that leaves the page for a moment', '(flash)', `${SIDEBAR} inFrames(...${PAUSE}, () => { sidebar.style.display = 'none'; }, () => {}, () => { sidebar.style.display = ''; });`],
  ['a sidebar that is taken out of the page and put back', '(flash)', `${SIDEBAR} inFrames(...${PAUSE}, () => { sidebar.remove(); }, () => {}, () => { document.body.prepend(sidebar); });`],
  ['a sheet that covers the conversation for a moment', '(covered)', `${SHEET} inFrames(...${PAUSE}, () => { document.body.append(sheet); }, () => {}, () => { sheet.remove(); });`],
  ['a conversation that gets narrow for a moment', '(resized)', `inFrames(...${PAUSE}, () => { ${scroller}.style.marginRight = '300px'; }, () => {}, () => { ${scroller}.style.marginRight = ''; });`],
  ['a conversation that gets lower for a moment', '(resized)', `inFrames(...${PAUSE}, () => { ${scroller}.style.height = '300px'; }, () => {}, () => { ${scroller}.style.height = '400px'; });`],
];

for (const [name, rule, steps] of seen) {
  test(`the page observer sees ${name}`, async ({ page: tab }) => {
    const problems = await watch(tab, steps);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(rule);
  });
}

test('the page observer accepts a dialog that covers the conversation for a moment', async ({ page: tab }) => {
  expect(await watch(tab, `${SHEET} sheet.innerHTML = '<div role="dialog" style="height:100%">Update</div>'; inFrames(...${PAUSE}, () => { document.body.append(sheet); }, () => {}, () => { sheet.remove(); });`)).toEqual([]);
});

test('the page observer accepts a pointer that moves after a wheel turn', async ({ page: tab }) => {
  const observer = await PageObserver.attach(tab.context());
  const steps = `
    list.querySelector('.u-bub').style.height = '3000px';
    const scroll = document.querySelector('.chat-scroll');
    const say = (text) => { document.querySelector('output').textContent = text; };
    const after = (frames, next) => requestAnimationFrame(() => { if (frames === 0) next(); else after(frames - 1, next); });
    scroll.scrollTop = 1000;
    after(20, () => { say('still'); });
    scroll.addEventListener('wheel', () => {
      after(2, () => {
        say('turned');
        addEventListener('pointermove', () => { after(3, () => { say('moved'); }); }, { once: true });
      });
    }, { once: true, passive: true });`;
  await tab.goto(`data:text/html,${encodeURIComponent(CONVERSATION.replace('STEPS', steps))}`);
  await expect(tab.locator('output')).toHaveText('still');
  await tab.mouse.move(200, 200);
  await tab.mouse.wheel(0, -40);
  await expect(tab.locator('output')).toHaveText('turned');
  await tab.mouse.move(207, 200);
  await expect(tab.locator('output')).toHaveText('moved');
  expect(observer.problems()).toEqual([]);
});

const MOVING_BUTTON = `<body style="margin:0"><output></output><div class="chat-scroll" style="height:400px;overflow:auto"><div style="height:900px"></div><button id="target">Details</button><div style="height:900px"></div></div><script>
  const scroll = document.querySelector('.chat-scroll');
  const button = document.querySelector('#target');
  scroll.scrollTop = 800;
  button.animate([{ transform: 'translateY(0)' }, { transform: 'translateY(60px)' }], { duration: 600, fill: 'forwards' });
  button.addEventListener('click', () => { document.querySelector('output').textContent = String(scroll.scrollTop); });
</script></body>`;

test('reaching for something that is still moving leaves the page where it is', async ({ page }) => {
  await page.goto(`data:text/html,${encodeURIComponent(MOVING_BUTTON)}`);
  await (await reach(page.locator('#target'))).click();
  await expect(page.locator('output')).toHaveText('800');
});

const BUTTON_THAT_MOVES_ONCE_REACHED = `<body style="margin:0"><output></output><div class="chat-scroll" style="height:400px;overflow:auto"><div style="height:900px"></div><button id="target">Details</button><div style="height:900px"></div></div><script>
  const scroll = document.querySelector('.chat-scroll');
  const button = document.querySelector('#target');
  scroll.scrollTop = 800;
  button.scrollIntoViewIfNeeded = () => { button.animate([{ transform: 'translateY(0)' }, { transform: 'translateY(60px)' }], { duration: 600, fill: 'forwards' }); };
  button.addEventListener('click', () => { document.querySelector('output').textContent = String(scroll.scrollTop); });
</script></body>`;

test('pressing something that starts to move once it is reached leaves the page where it is', async ({ page }) => {
  await page.goto(`data:text/html,${encodeURIComponent(BUTTON_THAT_MOVES_ONCE_REACHED)}`);
  await press((await page.locator('#target').elementHandle())!);
  await expect(page.locator('output')).toHaveText('800');
});

const COVERED_BUTTON = `<body style="margin:0"><output></output><div class="chat-scroll" style="height:400px;overflow:auto"><div style="height:900px"></div><button id="target">Details</button><div style="height:900px"></div></div><div style="position:fixed;top:300px;left:0;right:0;height:200px;background:white"></div><script>
  const scroll = document.querySelector('.chat-scroll');
  let announced = 0;
  scroll.scrollTop = 550;
  addEventListener('${DRIVER_SCROLL}', () => { announced += 1; });
  document.querySelector('#target').addEventListener('click', () => { document.querySelector('output').textContent = 'pressed after ' + announced + ' announced scroll'; });
</script></body>`;

test('pressing something under the input area brings it out and announces the scroll', async ({ page }) => {
  await page.goto(`data:text/html,${encodeURIComponent(COVERED_BUTTON)}`);
  await press((await page.locator('#target').elementHandle())!);
  await expect(page.locator('output')).toHaveText('pressed after 1 announced scroll');
});

const BUTTON_THAT_CAN_GO = `<body style="margin:0"><button id="target">Details</button><button onclick="document.querySelector('#target').remove()">Remove</button></body>`;

test('pressing something that is gone from the page fails at once', async ({ page }) => {
  await page.goto(`data:text/html,${encodeURIComponent(BUTTON_THAT_CAN_GO)}`);
  const button = (await page.locator('#target').elementHandle())!;
  await page.getByRole('button', { name: 'Remove' }).click();
  const started = Date.now();
  await expect(press(button)).rejects.toThrow('not attached');
  expect(Date.now() - started).toBeLessThan(TIMEOUTS.wait / 2);
});

test('the same connection notice gap is visible with or without another notice and does not change the flash verdict', () => {
  const error = (card: number): SampledText[] => [
    { element: card * 10, slot: '', text: 'Realtime connection error', opacity: 1, notice: { card, part: 'title' } },
    { element: card * 10 + 1, slot: '', text: 'private message', opacity: 1, notice: { card, part: 'message' } },
  ];
  for (const other of [[], written('Cannot connect')]) {
    const toast = (at: number, texts: readonly SampledText[]) => frame({ at, areas: texts.length ? [area('toast', texts)] : [] });
    const first = toast(17000, [...error(1), ...other]);
    const gap = toast(29395, other);
    const next = toast(32797, [...error(2), ...other]);
    const events = [first, gap, next];
    const counts = new WeakMap([[first, { errors: 4, received: 0 }]]);
    const before = pictureProblems(events);
    const lines = connectionNotices(events, counts);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('17000 ms: card #1 (message sample 1)');
    expect(lines[1]).toContain(other.length ? 'title absent, toast text remains' : 'no toast area');
    expect(lines[1]).toContain('sockets with errors: 4');
    expect(lines[2]).toContain('32797 ms: card #2 (message sample 1)');
    expect(lines.join(' ')).not.toContain('private');
    expect(pictureProblems(events)).toEqual(before);
    expect(before.map(problem => problem.rule)).toEqual(other.length ? ['flash'] : []);
    if (other.length) expect(before[0]!.detail).toContain('3402 ms');
  }
});

test('connection observations keep cards and documents separate and ignore covered and unsettled samples', () => {
  const title = { element: 1, text: 'Realtime connection error', opacity: 1, slot: '', notice: { card: 1, part: 'title' as const } };
  const second = { ...title, element: 2, notice: { ...title.notice, card: 2 } };
  const body = { ...second, text: 'private', notice: { card: 2, part: 'message' as const } };
  const first = frame({ areas: [area('toast', [title, body])] });
  const covered = frame({ covered: true });
  const unsettled = frame({ settled: false });
  const both = frame({ areas: [area('toast', [title, second, body])] });
  const again = frame({ document: 2, areas: [area('toast', [second, body])] });
  const counts = new WeakMap([[first, { errors: 2, received: 1 }]]);
  const lines = connectionNotices([first, covered, unsettled, both, again], counts);
  expect(lines).toHaveLength(3);
  expect(lines[0]).toContain('card #1 (message unclear)');
  expect(lines[1]).toContain('2 matching titles at once');
  expect(lines[1]).toContain('sockets with errors: 2');
  expect(lines[2]).toContain('document 2');
  expect(lines[2]).toContain('sockets with errors: 0');
  const reloaded = connectionNotices([first, { ...first, frames: 1 }], counts);
  expect(reloaded[1]).toContain('document 2');
  expect(reloaded[1]).toContain('sockets with errors: 0');
});

test('the observer reports only top-right connection cards and never copies their text into the diagnostic', async ({ page }) => {
  const observer = await PageObserver.attach(page.context());
  const notice = `<div role="status" class="ui-toast">
    <div class="ui-toast__title">Realtime connection error</div>
    <div class="ui-toast__msg">private message</div>
  </div>`;
  const html = `<div class="app-toasts" data-position="bottom-right">${notice}</div>
    <div class="app-toasts" data-position="top-right"></div>
    <button onclick="document.querySelector('[data-position=top-right]').append(document.querySelector('.ui-toast').cloneNode(true))">Show</button>`;
  await page.goto(`data:text/html,${encodeURIComponent(html)}`);
  await expect.poll(() => observer.readings()).toContain('private message');
  expect(observer.connectionEvidence()).toEqual([]);
  const other = await page.context().newPage();
  await other.goto('data:text/html,<header class="chat-header">Other page</header>');
  await expect.poll(() => observer.readings()).toContain('Other page');
  observer.socketEvent(other, 'errors');
  observer.socketEvent(page, 'errors');
  await page.getByRole('button', { name: 'Show' }).click();
  await expect.poll(() => observer.connectionEvidence().join('\n')).toContain('card #1 (message sample 1)');
  const note = observer.connectionEvidence().join('\n');
  expect(note).toContain('sockets with errors: 1');
  expect(note).not.toContain('private');
  expect(observer.problems()).toEqual([]);
});

test('connection evidence stays bounded when cards keep being replaced', () => {
  const events = Array.from({ length: 40 }, (_, index) => frame({
    areas: [area('toast', [{ element: index, slot: '', text: 'Realtime connection error', opacity: 1, notice: { card: index, part: 'title' } }])],
  }));
  const lines = connectionNotices(events, new WeakMap());
  expect(lines).toHaveLength(13);
  expect(lines.at(-1)).toContain('omitted');
});

for (const reload of [false, true]) {
  const outcome = reload ? 'starts a new history on reload' : 'sees a title flash in the same document';
  test(`the page observer ${outcome} after a clock adjustment`, async ({ page }) => {
    const observer = await PageObserver.attach(page.context());
    const html = `<header class="chat-header">Trip plan</header>
      <div class="app-toasts" data-position="top-right">
        <div class="ui-toast" role="status"><span class="ui-toast__title">Realtime connection error</span></div>
      </div>
      <aside class="side">
        <button onclick="change()">Change</button>
        <button onclick="document.querySelector('header').textContent = 'Trip plan'">Restore</button>
      </aside>
      <script>
        function change() {
          Object.defineProperty(performance, 'timeOrigin', { value: performance.timeOrigin + 1 });
          document.querySelector('header').textContent = 'New session';
        }
      </script>`;
    await page.goto(`data:text/html,${encodeURIComponent(html)}`);
    const latest = () => observer.readings().split('\n').at(-1);
    await expect.poll(latest).toMatch(/frame \d+: .*Trip plan/);
    observer.socketEvent(page, 'errors');
    await page.getByRole('button', { name: 'Change' }).click();
    await expect.poll(latest).toMatch(/frame \d+: .*New session/);
    expect(latest()).toContain('Realtime connection error');
    if (reload) await page.reload();
    else await page.getByRole('button', { name: 'Restore' }).click();
    await expect.poll(latest).toMatch(/frame \d+: .*Trip plan/);
    if (reload) expect(observer.problems()).toEqual([]);
    else expect(observer.problems().join('\n')).toMatch(/\(flash\).*Trip plan/);
    const last = observer.connectionEvidence().findLast(line => line.includes('sockets with errors:'));
    expect(last).toContain(`sockets with errors: ${reload ? 0 : 1}`);
  });
}
