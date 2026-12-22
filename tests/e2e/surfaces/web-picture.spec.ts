import { expect, test, type Page } from '@playwright/test';

import { PageObserver } from './page-observer';
import { pictureProblems, type PictureEvent } from './page-rules';
import type { PageSample, SampledRow } from './page-sampler';

function row(position: number, kind: string, top: number, height: number, more: Partial<SampledRow> = {}): SampledRow {
  return { key: `row-${position}`, position, kind, turn: `turn-${position}`, text: `text ${position}`, top, bottom: top + height, content: true, ...more };
}

let clock = 0;
function frame(more: Partial<PageSample> = {}): PageSample {
  clock += 16;
  return {
    document: 1, at: clock, settled: true, restless: false, path: '/sessions/a', composer: '', composerTop: 700, covered: false, conversation: true,
    width: 900, height: 800, inputs: 0, scrollTop: 0, scrollRange: 0, size: more.rows?.at(-1)?.position ?? 0,
    working: '', waiting: '', queued: [], rows: [], ...more,
  };
}

const asked = [row(1, 'user', 0, 80), row(2, 'assistant', 80, 200)];
const followed = [...asked, row(3, 'user', 280, 80)];

const steady: Record<string, readonly PictureEvent[]> = {
  'a sent message that enters with the working label': [frame({ rows: asked, composer: 'next' }), frame({ rows: followed, working: 'Requesting…' })],
  'a message sent into a running turn that waits in the queue': [frame({ rows: asked, composer: 'next' }), frame({ rows: asked, working: 'Working…', queued: ['next'] })],
  'the first message of a new conversation': [frame({ path: '/', composer: 'first' }), frame({ waiting: 'Starting conversation…', path: '/' }), frame({ working: 'Requesting…' }), frame({ rows: [row(1, 'user', 0, 80)], working: 'Requesting…' })],
  'another conversation that is still loading': [frame({ rows: asked }), frame({ path: '/sessions/b', waiting: 'Loading…' }), frame({ path: '/sessions/b', rows: asked })],
  'a page the user reloaded': [frame({ rows: followed }), frame({ document: 2 }), frame({ document: 2, rows: followed })],
  'a message the user took back': [frame({ rows: followed }), { withdrawn: true }, frame({ rows: asked, composer: 'next' })],
  'an unanswered message the user stopped, and the next one': [frame({ rows: [row(1, 'user', 0, 80)], working: 'Requesting…' }), { withdrawn: true }, frame(), frame({ composer: 'next' }), frame({ rows: [row(1, 'user', 0, 80, { text: 'next' })], working: 'Requesting…' })],
  'a message that could not be sent and is back in the input': [frame({ rows: followed, working: 'Requesting…' }), frame({ rows: asked, composer: 'text 3' })],
  'the only message, back in the input': [frame({ rows: [row(1, 'user', 0, 80)], working: 'Requesting…' }), frame({ composer: 'text 1' })],
  'a steer that takes the place of an empty reply': [frame({ rows: [row(1, 'user', 0, 80), row(2, 'assistant', 80, 30), row(3, 'user', 110, 80, { text: 'steer' })], working: 'Working…' }), frame({ rows: [row(1, 'user', 0, 80), row(2, 'user', 80, 80, { text: 'steer' })], working: 'Requesting…' })],
  'a notice that comes and goes under a user message': [frame({ rows: [row(1, 'user', 0, 200)] }), frame({ rows: [row(1, 'user', 0, 290)] }), frame({ rows: [row(1, 'user', 0, 200)] })],
  'steps that fold when compaction ends inside a turn': [frame({ rows: asked, waiting: 'Compacting context…' }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 226)], working: 'Requesting…' }), frame({ rows: asked, working: 'Requesting…' })],
  'a conversation behind a dialog': [frame({ rows: asked }), frame({ rows: asked.map((item) => ({ ...item, content: false })), covered: true })],
  'a frame that changed again before it was read': [frame({ rows: asked }), frame({ size: 2, settled: false }), frame({ rows: asked })],
  'history that moves up for a new message': [frame({ rows: asked }), frame({ rows: [row(1, 'user', -60, 80), row(2, 'assistant', 20, 200), row(3, 'user', 220, 80)], scrollTop: 60, scrollRange: 60 })],
  'steps that fold when the turn ends': [frame({ rows: asked, working: 'Working…', scrollTop: 90, scrollRange: 90 }), frame({ rows: [row(1, 'user', 50, 80), row(2, 'assistant', 130, 150)], scrollTop: 40, scrollRange: 40 })],
  'history that follows an input that got shorter': [frame({ rows: asked, composerTop: 600 }), frame({ rows: asked.map((item) => ({ ...item, top: item.top + 100, bottom: item.bottom + 100 })) })],
  'history the user scrolled': [frame({ rows: asked }), frame({ rows: asked.map((item) => ({ ...item, top: item.top + 100, bottom: item.bottom + 100 })), inputs: 1, scrollTop: 0, scrollRange: 100 })],
  'a step the user opened and closed': [frame({ rows: asked }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 400)], inputs: 1 }), frame({ rows: asked, inputs: 2 })],
};

for (const [name, events] of Object.entries(steady)) {
  test(`the picture rules accept ${name}`, () => {
    expect(pictureProblems(events)).toEqual([]);
  });
}

const broken: Record<string, readonly [rule: string, events: readonly PictureEvent[]]> = {
  'a conversation that is empty for one frame': ['blank', [frame({ rows: asked }), frame({ size: 2 }), frame({ rows: asked })]],
  'messages that are there but show nothing': ['blank', [frame({ rows: asked }), frame({ rows: asked.map((item) => ({ ...item, content: false })) })]],
  'a message that leaves after one frame': ['message-gone', [frame({ rows: asked }), frame({ rows: followed }), frame({ rows: asked }), frame({ rows: followed })]],
  'a second message lost after the user took one back': ['message-gone', [frame({ rows: followed }), { withdrawn: true }, frame({ rows: asked }), frame({ rows: followed }), frame({ rows: asked })]],
  'work that starts before the message is shown': ['message-nowhere', [frame({ rows: asked, composer: 'next' }), frame({ rows: asked, working: 'Requesting…' }), frame({ rows: followed, working: 'Requesting…' })]],
  'history pushed down while the user reads the end': ['jump', [frame({ rows: asked }), frame({ rows: asked.map((item) => ({ ...item, top: item.top + 19, bottom: item.bottom + 19 })) })]],
  'older messages in place of the latest ones': ['jump', [frame({ rows: [row(8, 'assistant', 0, 700)] }), frame({ rows: [row(3, 'user', 0, 80)], size: 8 })]],
  'a finished reply that opens and closes by itself': ['flicker', [frame({ rows: asked }), frame({ rows: [asked[0]!, row(2, 'assistant', 80, 400)], working: 'Working…' }), frame({ rows: asked, working: 'Working…' })]],
  'a message lost after the user stopped an earlier one that stayed': ['message-gone', [frame({ rows: asked }), { withdrawn: true }, frame({ rows: followed }), frame({ rows: asked })]],
};

for (const [name, [rule, events]] of Object.entries(broken)) {
  test(`the picture rules report ${name}`, () => {
    expect(pictureProblems(events).map((problem) => problem.rule)).toEqual([rule]);
  });
}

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

async function watch(page: Page, steps: string): Promise<readonly string[]> {
  const observer = await PageObserver.attach(page.context());
  await page.goto(`data:text/html,${encodeURIComponent(CONVERSATION.replace('STEPS', steps))}`);
  await expect.poll(() => observer.describe()).toContain('Plan the trip.');
  await page.getByRole('button', { name: 'Go' }).click();
  await expect(page.locator('output')).toHaveText('done');
  return observer.problems();
}

test('the page observer sees a conversation that is hidden for a single frame', async ({ page }) => {
  const problems = await watch(page, "inFrames(() => { list.style.visibility = 'hidden'; }, () => { list.style.visibility = ''; });");
  expect(problems).toHaveLength(1);
  expect(problems[0]).toContain('(blank)');
  expect(problems[0]).toContain('without content');
});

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
