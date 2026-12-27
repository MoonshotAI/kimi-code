import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { createGitRepository } from '@moonshot-ai/testkit/fixtures';
import { bash, edit, read, say } from '@moonshot-ai/testkit/model';
import type { Page, Request, Response } from '@playwright/test';
import { expect, it } from 'vitest';

import { input, withRenderer } from './browser';
import { codingVisible } from './coding-view';
import { continueInSession } from './continue';
import { seed, withSession } from './fixture';
import { paired } from './paired';
import { syncClock } from './sampling';

const path = 'src/receipt.ts';
const previous = 'export const showTax = false;';
const changed = 'export const showTax = true;';
const prompt = 'Show tax on receipts and run the check.';
const command = 'sh check.sh';
const result = 'Receipt check passed.';
const marker = 'Review ready.';

function observeSessionCreation(page: Page) {
  const posts: { request: Request; started: number; responded?: number }[] = [];
  function onRequest(request: Request) {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/sessions') {
      posts.push({ request, started: performance.now() });
    }
  }
  function onResponse(response: Response) {
    const post = posts.find(p => p.request === response.request());
    if (post && response.ok()) post.responded = performance.now();
  }
  page.on('request', onRequest);
  page.on('response', onResponse);
  return ({ sent, shown }: { sent: number; shown: number }) => {
    page.off('request', onRequest);
    page.off('response', onResponse);
    expect(posts).toHaveLength(1);
    const { started, responded, request } = posts[0]!;
    expect(started).toBeGreaterThanOrEqual(sent);
    if (responded === undefined) throw new Error('Missing the session creation response');
    const { requestStart, responseStart } = request.timing();
    return {
      beforeCreate: started - sent,
      createSession: responded - started,
      createToEcho: shown - responded,
      ...(requestStart >= 0 && responseStart >= requestStart ? { createResponseHeaders: responseStart - requestStart, createRequestStart: requestStart } : {}),
    };
  };
}

async function newTask(page: Page) {
  await page.getByText(marker, { exact: true }).first().waitFor();
  const begin = performance.now();
  await page.getByRole('button', { name: /^New Session/ }).first().click();
  await page.waitForFunction(() => document.querySelector('.chat-scroll .empty-composer, .chat-scroll .chat-empty') !== null);
  const editor = input(page);
  await editor.click();
  const ready = performance.now();
  await page.keyboard.type('@receipt');
  const option = page.getByRole('option').filter({ hasText: 'receipt.ts' });
  await page.waitForFunction(() => Array.from(document.querySelectorAll('[role="option"] .mention-name')).some(el => el.textContent === 'receipt.ts' && el.checkVisibility()));
  await option.click();
  await page.waitForFunction(() => document.querySelector<HTMLElement>('[role="combobox"][aria-label="Message input"]')?.innerText.includes('receipt.ts'));
  const selected = performance.now();
  await page.keyboard.insertText(prompt);
  const sent = performance.now();
  await page.keyboard.press('Enter');
  await page.waitForFunction(codingVisible, { prompt });
  return { begin, ready, selected, sent, shown: performance.now() };
}

async function observeFileClick(page: Page) {
  const before = await syncClock(page);
  const clicks = await page.evaluateHandle(path => {
    const times: number[] = [];
    function record(event: MouseEvent) {
      if (!event.isTrusted || !(event.target instanceof Element)) return;
      const file = event.target.closest('.turn-files button');
      if (file?.getAttribute('aria-label') === path) times.push(performance.now());
    }
    document.addEventListener('click', record, true);
    return () => {
      document.removeEventListener('click', record, true);
      return times;
    };
  }, path);
  return async ({ click, shown }: { click: number; shown: number }) => {
    const times = await clicks.evaluate(stop => stop());
    await clicks.dispose();
    expect(times).toHaveLength(1);
    const after = await syncClock(page);
    const uncertainty = Math.max(before.uncertainty, after.uncertainty, Math.abs(before.offset - after.offset));
    expect(uncertainty).toBeLessThanOrEqual(25);
    const received = times[0]! + before.offset;
    expect(received).toBeGreaterThanOrEqual(click - uncertainty);
    expect(received).toBeLessThanOrEqual(shown + uncertainty);
    return { clickWait: received - click, clickToDiff: shown - received, uncertainty };
  };
}

async function showChange(page: Page) {
  const file = page.locator('.turn-files').getByRole('button', { name: path, exact: true });
  await page.waitForFunction(codingVisible, { reply: result, file: path });
  const click = performance.now();
  await file.click();
  await page.waitForFunction(codingVisible, { previous, changed });
  return { click, shown: performance.now() };
}

it('starts a task, edits the selected file, runs an approved check and follows up after reading the diff', async () => {
  await paired('coding', {
    compose: { extraMs: 250, ratio: 1.5 },
    mention: { extraMs: 200, ratio: 1.5 },
    sent: { extraMs: 200, ratio: 1.5 },
    dispatch: { extraMs: 250, ratio: 1.5 },
    review: { extraMs: 500, ratio: 1.5 },
    approve: { extraMs: 300, ratio: 1.5 },
    changes: { extraMs: 250, ratio: 1.5 },
    diff: { extraMs: 250, ratio: 1.5 },
    resume: { extraMs: 250, ratio: 1.5 },
    total: { extraMs: 500, ratio: 1.5 },
  }, entry => withSession(entry, async session => {
    const { server, home, model } = session;
    await createGitRepository(home.workspace, { files: {
      [path]: previous + '\n',
      'check.sh': "grep -Fx 'export const showTax = true;' src/receipt.ts && echo verified >> checked.txt\n",
      '.gitignore': 'checked.txt\n',
    } });
    const original = await seed(session, 'Review', marker);
    await server.restart();
    return withRenderer(session, async page => {
      const before = model.requests('main').length;
      model.script(read(path), edit({ path, old_string: previous, new_string: changed }), bash(command), say(result), say('The tax flag is on.'));
      const sessionTiming = observeSessionCreation(page);
      const start = await newTask(page);
      const card = page.locator('.appr').filter({ has: page.getByText('$ ' + command, { exact: true }) });
      const approve = card.getByRole('button', { name: 'Approve', exact: true, disabled: false });
      await page.waitForFunction(codingVisible, { command });
      const review = performance.now();
      const id = /\/sessions\/([^/?#]+)/.exec(page.url())?.[1];
      if (!id) throw new Error('Missing task session while approving the check');
      expect(id).not.toBe(original);
      expect(await readdir(home.workspace)).not.toContain('checked.txt');
      expect(await readFile(join(home.workspace, path), 'utf8')).toBe(changed + '\n');
      expect(model.requests('main').length - before).toBe(3);
      const finishClick = await observeFileClick(page);
      const click = performance.now();
      await approve.click();
      const diff = await showChange(page);
      const follow = await continueInSession(page, session, id, diff.shown, 'What changed?', 'The tax flag is on.');
      expect(follow.requests).toHaveLength(1);
      const requests = model.requests('main').slice(before);
      expect(requests).toHaveLength(5);
      expect(requests.every(r => r.state === 'finished')).toBe(true);
      expect(requests[0]!.firstUserText).toContain(prompt);
      expect(requests[0]!.firstUserText).toContain(path);
      expect(requests[0]!.texts('assistant')).not.toContain(marker);
      expect(requests[1]!.texts('tool').at(-1)).toContain(previous);
      expect(requests[2]!.texts('tool').at(-1)).toContain('Replaced 1 occurrence');
      expect(requests[3]!.texts('tool').at(-1)).toContain(changed);
      expect(requests[4]!.firstUserText).toBe(requests[0]!.firstUserText);
      expect(requests[4]!.texts('assistant')).toContain(result);
      expect(await readFile(join(home.workspace, 'checked.txt'), 'utf8')).toBe('verified\n');
      expect(await readFile(join(home.workspace, path), 'utf8')).toBe(changed + '\n');
      return {
        durations: {
          compose: start.ready - start.begin,
          mention: start.selected - start.ready,
          sent: start.shown - start.sent,
          dispatch: requests[0]!.receivedAt - start.sent,
          review: review - start.sent,
          approve: requests[3]!.receivedAt - click,
          changes: diff.click - requests[3]!.settledAt!,
          diff: diff.shown - diff.click,
          resume: follow.durations.dispatch,
          total: (start.selected - start.begin) + (review - start.sent) + (diff.shown - click) + follow.durations.dispatch,
        },
        details: {
          read: requests[1]!.receivedAt - requests[0]!.settledAt!,
          edit: requests[2]!.receivedAt - requests[1]!.settledAt!,
          approval: review - requests[2]!.settledAt!,
          response: requests[3]!.settledAt! - requests[3]!.receivedAt,
          echo: follow.durations.echo,
          ...sessionTiming(start),
          ...await finishClick(diff),
        },
      };
    });
  }));
});
