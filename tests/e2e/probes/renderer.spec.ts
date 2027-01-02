import { expect, test, type Page } from '@playwright/test';

import { findMenuOverlayWindow } from '../surfaces/desktop';
import { readSidebar, RendererSurface } from '../surfaces/renderer';
import { SecondTab } from '../surfaces/second-tab';
import { clockTime } from '../support/sent-time';

function renderer(page: Page): RendererSurface {
  return new RendererSurface(page, '/project', async () => page, undefined, undefined);
}

test('a closed page cannot satisfy a negative session check', async ({ page }) => {
  const driver = renderer(page);
  await page.close();
  await expect(driver.expectSessions(['missing'])).rejects.toThrow(/^The page closed/);
});

test('a missing sidebar cannot prove that the session list is empty', async ({ page }) => {
  await page.setContent('<main>Loading</main>');
  const sidebar = page.getByRole('complementary');
  expect(await readSidebar(sidebar)).toBeUndefined();
  await page.setContent('<aside><button>New Session</button></aside>');
  expect(await readSidebar(sidebar)).toEqual([]);
});

test('the sidebar counts distinct sessions with the same title only once per id', async ({ page }) => {
  await page.setContent(`<aside><button>New Session</button>
    <div data-session-id="1"><span class="t">First</span></div>
    <div data-session-id="2"><span class="t">Second</span></div>
    <div data-session-id="1"><span class="t">First</span></div>
    <div data-session-id="3"><span class="t">First</span></div></aside>`);
  await renderer(page).expectSessions(['Second', 'First', 'First']);
});

const editor = '<input role="combobox" aria-label="Message input">';
const row = (html: string) => `<div role="listitem">${html}</div>`;
const reply = (text: string) => row(`<p>${text}</p>`);

function conversation(...turns: [string, string][]): string {
  const rows = turns.flatMap(([prompt, blocks]) => [
    `<span>${prompt}</span><button aria-label="Copy"></button>`,
    `<div role="list">${blocks}</div>`,
  ]);
  const messages = rows.map((html, index) =>
    `<div role="listitem" aria-posinset="${index + 1}" aria-setsize="${rows.length}">${html}</div>`,
  );
  return `${editor}<div role="list">${messages.join('')}</div>`;
}

const summaryText = 'The user picked cedar.';

function openSummary(style: string): string {
  return `${conversation(['Pick a tree.', '<button aria-expanded="true">Context compacted</button>'])}
    <style>${style}</style>
    <section aria-label="Compaction summary" onscroll="this.dataset.scrolled = 'yes'"><p>${summaryText}</p></section>
    <output hidden></output>
    <script>document.onmousedown = e => document.querySelector('output').append(e.target.tagName)</script>`;
}

test('waits for the compaction summary to enter the window before dragging', async ({ page }) => {
  await page.setContent(openSummary(`
    section { position: fixed; left: 100vw; width: 400px; height: 80px; overflow: auto }
    p { margin-top: 200px }
  `));
  // Scrolling reaches the paragraph first. Reveal the panel at the next actionability check.
  await page.addLocatorHandler(page.locator('section[data-scrolled]'), async () => {
    await page.addStyleTag({ content: 'section[data-scrolled] { left: 100px }' });
  }, { times: 1, noWaitAfter: true });

  await renderer(page).selectSummaryText(summaryText);
  await expect(page.locator('output')).toHaveText('P');
});

test('never presses the mouse when the start of the compaction summary is clipped', async ({ page }) => {
  await page.setContent(openSummary('section { clip-path: inset(0 0 0 2em) }'));
  await expect(renderer(page).selectSummaryText(summaryText)).rejects.toThrow('cannot reach both ends');
  await expect(page.locator('output')).toBeEmpty();
});

test('settling the open session cannot settle a missing background unread mark', async ({ page }) => {
  const driver = renderer(page);
  await page.goto('about:blank#/sessions/A');
  const sidebar = (mark: string) => `<aside><button>New Session</button>
    <div data-session-id="A"><span class="t">Open</span></div>
    <div data-session-id="B"><span class="t">Background</span>${mark}</div>
  </aside>${conversation(['task', reply('Earlier answer')])}`;
  await page.setContent(sidebar(''));

  const observed = driver.expectSessionBadge('Background', 'unread').then(() => 'seen', String);
  await driver.waitIdle();
  await expect(driver.expectSessionBadge('Open', 'unread')).rejects.toThrow('but it shows no mark');
  await page.setContent(sidebar('<span data-testid="session-unread">Unread</span>'));
  expect(await observed).toBe('seen');

  await page.goto('about:blank#/sessions/B');
  await page.setContent(sidebar(''));
  await driver.expectSessionBadge('Background', 'none');
});

test('hidden marks and another session cannot supply an unread badge', async ({ page }) => {
  const driver = renderer(page);
  await page.goto('about:blank#/sessions/A');
  await page.setContent(`<aside><button>New Session</button>
    <div data-session-id="A"><span class="t">Open</span><span data-testid="session-unread" hidden>Unread</span></div>
    <div data-session-id="B"><span class="t">Other</span><span data-testid="session-unread">Unread</span></div>
  </aside>${editor}`);
  await expect(driver.expectSessionBadge('Open', 'unread')).rejects.toThrow('but it shows no mark');
  await driver.expectSessionBadge('Open', 'none');
  await driver.expectSessionBadge('Other', 'unread');
});

test('a real empty sidebar can prove the list is empty', async ({ page }) => {
  await page.setContent('<aside><button>New Session</button></aside>');
  await renderer(page).expectSessions([]);
});

test('an empty draft proves absence even when the sidebar still shows the old question', async ({ page }) => {
  const driver = renderer(page);
  await page.setContent(`<aside>Earlier question</aside><div class="chat-scroll"><div class="empty-composer">${editor}</div></div>`);
  await driver.expectTranscript('Earlier question', 0);
  await expect(driver.expectTranscript('Earlier question')).rejects.toThrow(/^expectTranscript\(\) did not find/);
});

test('a visible editor alone cannot prove absence while the conversation is unavailable', async ({ page }) => {
  await page.setContent(`<aside>Earlier question</aside><div class="chat-scroll">Loading</div>${editor}`);
  await expect(renderer(page).expectTranscript('Earlier question', 0)).rejects.toThrow(/^expectTranscript\(\) could not read/);
  await page.close();
  await expect(renderer(page).expectTranscript('Earlier question', 0)).rejects.toThrow(/closed/i);
});

test('absence checks read earlier prompts and repeated replies, not the sidebar', async ({ page }) => {
  const driver = renderer(page);
  await page.setContent(`<aside>Elsewhere</aside>${conversation(['Earlier', reply('Same')], ['Later', reply('Same')])}`);
  await driver.expectTranscript('Elsewhere', 0);
  await expect(driver.expectTranscript('Earlier', 0)).rejects.toMatchObject({ text: 'Earlier', count: 1 });
  await expect(driver.expectTranscript('Same', 0)).rejects.toMatchObject({ text: 'Same', count: 2 });
});

test('a second tab checks absence against its own transcript', async ({ page }) => {
  const html = conversation(['In this tab', reply('Reply')]);
  const tab = await SecondTab.open(page, `data:text/html,${encodeURIComponent(html)}`, '/project', 2);
  await tab.expectTranscript('Elsewhere', 0);
  await expect(tab.expectTranscript('In this tab', 0)).rejects.toMatchObject({ text: 'In this tab', count: 1 });
});

test('reply scope ends at the next prompt but transcript scope includes earlier turns', async ({ page }) => {
  const driver = renderer(page);
  await page.setContent(conversation(['first', reply('earlier')], ['echo', reply('current')]));
  await expect(driver.expectReply('earlier')).rejects.toThrow('did not find "earlier" in an assistant reply');
  await expect(driver.expectReply('echo')).rejects.toThrow('did not find "echo" in an assistant reply');
  await driver.expectReply('current');
  await driver.expectTranscript('earlier');
  await driver.expectTranscript('echo');
  await page.setContent(conversation(['first', reply('current')], ['next', reply('current')]));
  await driver.expectReply('current');
  await expect(driver.expectTranscript('current')).rejects.toThrow('2 times in the conversation');
});

test('tool titles and output cannot supply a missing reply or join two replies', async ({ page }) => {
  const driver = renderer(page);
  const tool = row('<button aria-expanded="false">Read</button><p>tool output</p>');
  await page.setContent(conversation(['check', reply('before') + tool + reply('after')]));
  await expect(driver.expectReply('tool output')).rejects.toThrow('did not find "tool output"');
  await expect(driver.expectTranscript('tool output')).rejects.toThrow('did not find "tool output"');
  await expect(driver.expectReply('beforeafter')).rejects.toThrow('did not find "beforeafter"');
  await page.setContent(conversation(['check', reply('Ready') + tool + reply('Ready')]));
  await expect(driver.expectReply('Ready')).rejects.toThrow('2 times in the replies of this turn');
  await page.setContent(conversation(['check', reply('Read 2 files before you deploy.')]));
  await driver.expectReply('Read 2 files');
});

test('a failed tool or a different path with the same basename cannot prove a successful read', async ({ page }) => {
  const driver = renderer(page);
  const file = (path: string) => `<span>Read</span><button data-file-path="${path}">note.txt</button>`;
  const failed = row(file('a/note.txt') + '<span role="status" aria-label="error">Failed</span>');
  await page.setContent(conversation(['check', failed + row(file('b/note.txt'))]));
  const target = { name: 'Read', target: 'a/note.txt' } as const;
  await expect(driver.expectTool({ ...target, status: 'done' })).rejects.toThrow('did not find Read on "a/note.txt" with status done');
  await driver.expectTool({ ...target, status: 'failed' });
  await driver.expectTool({ ...target, target: 'b/note.txt', status: 'done' });
});

test('waitIdle follows the foreground turn through streaming, queue and pending decisions', async ({ page }) => {
  const driver = renderer(page);
  for (const busy of ['<button>Interrupt</button>', '<div>1 waiting to send</div>']) {
    await page.setContent(editor + busy);
    expect(await driver.idle()).toBe(false);
  }
  await page.setContent(editor + '<button>Approve</button><button>Reject</button>');
  await expect(driver.waitIdle()).rejects.toThrow('found a pending approval');
  await page.setContent(editor + '<section><button>Submit</button><button>Minimize</button></section>');
  await expect(driver.waitIdle()).rejects.toThrow('a question is pending');
  await page.setContent(editor + '<span>Ready to build with this plan?</span><button>Reject and Exit</button>');
  await expect(driver.waitIdle()).rejects.toThrow('a plan review is pending');
  await page.setContent(conversation(['check', row('<span role="status">Failed</span>')]));
  await driver.waitIdle();
  await page.setContent(conversation(['again', reply('done')]) + '<div class="dock-workbar"><button aria-label="Tasks 1 running">1</button></div>');
  await driver.waitIdle();
});

test('waitIdle observes both a streaming response and a queued message before returning', async ({ page }) => {
  const readings: boolean[] = [];
  const frames = [editor + '<div>1 waiting to send</div>', conversation(['again', reply('done')])];
  class AdvancingRenderer extends RendererSurface {
    override async idle(): Promise<boolean> {
      const idle = await super.idle();
      readings.push(idle);
      const next = frames.shift();
      if (next !== undefined) await page.setContent(next);
      return idle;
    }
  }
  await page.setContent(editor + '<button>Interrupt</button>');
  const driver = new AdvancingRenderer(page, '/project', async () => page, undefined, undefined);
  await driver.waitIdle();
  expect(readings.slice(0, 3)).toEqual([false, false, true]);
});

const failedTurn = '<div role="alert">First failure<button onclick="this.parentElement.remove()">Continue</button></div>';
const continuedTurn = (blocks: string, id = 'task') => conversation([`<span data-turn-id="${id}">task</span>`, blocks]);

function continueThrough(page: Page, frames: (string | null)[]): RendererSurface {
  class ContinuingRenderer extends RendererSurface {
    override async idle(): Promise<boolean> {
      const idle = await super.idle();
      const next = frames.shift();
      if (next === null) await page.close();
      else if (next !== undefined) await page.setContent(next);
      return idle;
    }
  }
  return new ContinuingRenderer(page, '/project', async () => page, undefined, undefined);
}

test('waitIdle does not mistake a pause after Continue for the new result', async ({ page }) => {
  const original = continuedTurn(reply('Partial answer'));
  const finished = continuedTurn(reply('Partial answer') + reply('Continued answer'));
  const driver = continueThrough(page, [original, original, original + '<button>Interrupt</button>', finished]);
  await page.setContent(original + failedTurn);
  await driver.continue();
  await driver.waitIdle();
  expect(await page.getByText('Continued answer', { exact: true }).count()).toBe(1);
  await driver.expectReply('Continued answer');
});

test('a lost continuation cannot pass on stale, disappearing or empty results', async ({ page }) => {
  const old = reply('Earlier') + reply('Old answer');
  const stop = row('<span role="status">Manually stopped</span>');
  const remaining = continuedTurn(reply('Old answer') + reply(' ') + stop);
  const driver = continueThrough(page, [remaining, remaining, remaining, null]);
  await page.setContent(continuedTurn(old + stop) + failedTurn);
  await driver.continue();
  await expect(driver.waitIdle()).rejects.toThrow(/closed/i);
});

test('Continue rejects an answer to a different turn with the same question', async ({ page }) => {
  const driver = renderer(page);
  await page.setContent(continuedTurn('') + failedTurn);
  await driver.continue();
  await page.setContent(continuedTurn(reply('Unrelated answer'), 'other'));
  await expect(driver.waitIdle()).rejects.toThrow('lost the original conversation');
});

test('Continue rejects another session even if the prompt ID is the same', async ({ page }) => {
  const driver = renderer(page);
  await page.goto('about:blank#/sessions/A');
  await page.setContent(continuedTurn('') + failedTurn);
  await driver.continue();
  await page.goto('about:blank#/sessions/B');
  await page.setContent(continuedTurn(reply('Wrong session')));
  await expect(driver.waitIdle()).rejects.toThrow('lost the original conversation');
});

test('Continue can finish before a busy frame is observed and can fail a second time', async ({ page }) => {
  const driver = renderer(page);
  await page.setContent(continuedTurn('') + failedTurn);
  await driver.continue();
  await page.setContent(continuedTurn('') + failedTurn.replace('First failure', 'Second failure'));
  await driver.waitIdle();
  await driver.expectError('Second failure');
  await driver.continue();
  await page.setContent(continuedTurn(reply('Done')));
  await driver.waitIdle();
  await driver.expectReply('Done');
});

test('Continue keeps a pending decision visible and accepts a new stop', async ({ page }) => {
  const driver = renderer(page);
  await page.setContent(continuedTurn('') + failedTurn);
  await driver.continue();
  await page.setContent(continuedTurn('') + '<button>Approve</button><button>Reject</button>');
  await expect(driver.waitIdle()).rejects.toThrow('found a pending approval');
  await page.setContent(continuedTurn(row('<span role="status">Manually stopped</span>')));
  await driver.waitIdle();
  await driver.expectStopped();
  await page.setContent(continuedTurn(''));
  await driver.waitIdle();
});

async function terminalCloseDialog(page: Page, detail: string): Promise<void> {
  await page.setContent(`<section aria-label="Terminal">
    <div role="tablist"><button role="tab" aria-selected="true">Shell</button></div>
    <button onclick="document.querySelector('dialog').showModal()">Close terminal</button>
    <dialog>Close running terminals?<p>${detail}</p>
      <button onclick="this.closest('dialog').close()">Cancel</button>
      <button onclick="document.querySelector('section').remove()">Terminate and close</button>
    </dialog>
  </section>`);
}

test('unknown terminal activity cannot satisfy a busy check or authorize termination', async ({ page }) => {
  for (const answer of [undefined, 'cancel', 'terminate'] as const) {
    await terminalCloseDialog(page, 'Could not determine process status');
    await expect(renderer(page).closeTerminal(answer)).rejects.toThrow('could not confirm a running program');
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(page.getByRole('tab')).toBeVisible();
  }
});

test('a close dialog with a process distinguishes cancel, unexpected activity and termination', async ({ page }) => {
  await terminalCloseDialog(page, 'node (PID 42)');
  const driver = renderer(page);
  await driver.closeTerminal('cancel');
  await expect(driver.closeTerminal()).rejects.toThrow(/found a program running in the terminal.*node/);
  await driver.closeTerminal('terminate');
  await expect(page.getByRole('tab')).toBeHidden();
});

const checkoutCreated = '<ol><li data-step="create" data-state="done">Worktree created from main</li></ol>';

function worktreeRow(status: string, steps = ''): string {
  return `<div role="list"><div role="listitem" aria-posinset="1" aria-setsize="1">
    <span>First message</span><span class="msg-time">${clockTime(Date.now())}</span><button>Copy</button>
    <div data-worktree-create-block><span role="status">${status}</span>${steps}</div>
  </div></div>`;
}

async function worktreeDraft(page: Page, rowHtml: string): Promise<void> {
  await page.setContent(`<form onsubmit="event.preventDefault(); this.after(document.querySelector('template').content.cloneNode(true))">
    ${editor}<button>Send ↵</button></form><button>Environment: Worktree</button>
    <span role="status">Worktree created</span><template>${rowHtml}</template>`);
}

test('a completed Git step cannot make a worktree turn idle while the session is moving', async ({ page }) => {
  await page.setContent(editor + worktreeRow('Creating Worktree', checkoutCreated));
  expect(await renderer(page).idle()).toBe(false);
});

test('a failed worktree setup cannot release the first send, even with a completed Git step', async ({ page }) => {
  for (const status of ['Worktree creation failed', 'Worktree creation stopped', 'Switched to Local Mode']) {
    await worktreeDraft(page, worktreeRow(status, checkoutCreated));
    await expect(renderer(page).send('First message')).rejects.toThrow(status);
  }
});

test('worktree creation releases the send but does not complete the held prompt', async ({ page }) => {
  await worktreeDraft(page, worktreeRow('Worktree created'));
  const driver = renderer(page);
  await driver.send('First message');
  expect(await driver.idle()).toBe(false);
  await page.setContent(conversation(['First message', reply('Now done')]));
  await driver.waitIdle();
});

test('controlGoal closes a panel once and waits for it to leave the page', async ({ page }) => {
  await page.setContent(`
    <button id="pill" aria-pressed="true">Goal Active</button>
    <div class="dock-work-panel panel-goal">
      <button onclick="document.getElementById('pill').textContent = 'Goal Paused'">Pause</button>
      <button id="close">Close panel</button>
    </div>
    <output>0</output>
    <script>
      const panel = document.querySelector('.panel-goal');
      const count = document.querySelector('output');
      document.getElementById('close').onclick = () => {
        document.getElementById('pill').setAttribute('aria-pressed', 'false');
        count.value = String(Number(count.value) + 1);
        if (count.value === '1') panel.animate({ opacity: [1, 0] }, 450).finished.then(() => panel.remove());
      };
    </script>
  `);
  await renderer(page).controlGoal('pause');
  expect(await page.locator('.panel-goal').count()).toBe(0);
  expect(await page.locator('output').textContent()).toBe('1');
});

test('controlGoal accepts a goal panel that closes itself when resumed', async ({ page }) => {
  await page.setContent(`
    <button id="pill" aria-pressed="true">Goal Paused</button>
    <div class="dock-work-panel panel-goal">
      <button id="resume">Resume</button>
      <button onclick="document.querySelector('output').value = 'clicked'">Close panel</button>
    </div>
    <output>untouched</output>
    <script>
      document.getElementById('resume').onclick = () => {
        const pill = document.getElementById('pill');
        pill.textContent = 'Goal Active';
        pill.setAttribute('aria-pressed', 'false');
        const panel = document.querySelector('.panel-goal');
        panel.animate({ opacity: [1, 0] }, 450).finished.then(() => panel.remove());
      };
    </script>
  `);
  await renderer(page).controlGoal('resume');
  expect(await page.locator('.panel-goal').count()).toBe(0);
  expect(await page.locator('output').textContent()).toBe('untouched');
});

test('controlGoal refuses an ambiguous close action', async ({ page }) => {
  await page.setContent(`
    <button id="pill" aria-pressed="true">Goal Active</button>
    <div class="dock-work-panel panel-goal">
      <button onclick="document.getElementById('pill').textContent = 'Goal Paused'">Pause</button>
      <button>Close panel</button><button>Close panel</button>
    </div>
  `);
  await expect(renderer(page).controlGoal('pause')).rejects.toThrow('multiple Close panel buttons');
});

test('menu and browser overlay helpers ignore toast overlay windows that share the browser-overlay.html prefix', async ({ page, context }) => {
  const withUrl = (target: Page, url: string): Page =>
    new Proxy(target, {
      get(current, prop, receiver) {
        if (prop === 'url') return () => url;
        const value = Reflect.get(current, prop, receiver) as unknown;
        return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(current) : value;
      },
    });

  const toast = withUrl(await context.newPage(), 'app://renderer/browser-overlay.html?surface=toast');
  const closedOverlay = withUrl(await context.newPage(), 'app://renderer/browser-overlay.html');
  await closedOverlay.close();
  const overlay = withUrl(await context.newPage(), 'app://renderer/browser-overlay.html');
  const windows = [page, toast, closedOverlay, overlay];

  expect(findMenuOverlayWindow([page, toast, closedOverlay])).toBeUndefined();
  expect(findMenuOverlayWindow(windows)).toBe(overlay);

  await page.setContent(conversation(['upload', reply('Waiting')]));
  await toast.setContent(`
    <div role="dialog" aria-label="Decoy toast dialog">Toast decoy</div>
    <div role="menu"><button role="menuitem">Toast menu decoy</button></div>
  `);
  await overlay.setContent(`
    <div id="upload" role="dialog" aria-label="Allow upload?">
      <ul><li>/project/receipt.txt</li></ul>
      <button onclick="document.getElementById('upload').style.display = 'none'">Allow once</button>
    </div>
    <div id="page-alert" role="dialog">
      <p>Leave this page?</p>
      <button onclick="document.getElementById('page-alert').remove()">Stay</button>
    </div>
  `);

  const driver = new RendererSurface(page, '/project', async () => findMenuOverlayWindow(windows)!, undefined, undefined);
  await driver.answerUpload(() => windows, 'allow', '/project/receipt.txt');
  await driver.expectPageDialog(() => windows, 'Leave this page?', 'user');
  await driver.answerPageDialog(() => windows, 'Leave this page?', 'Stay');
});
