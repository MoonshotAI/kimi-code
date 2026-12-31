import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { held, say, withoutReminders, type FakeModel, type ModelRequest } from '@moonshot-ai/testkit/model';
import type { Page } from '@playwright/test';
import { expect, it } from 'vitest';

import { measureAction } from './action';
import { input, waitForFeedback, withRenderer } from './browser';
import { codingVisible } from './coding-view';
import { seed, withSession } from './fixture';
import { screenshot } from './images';
import { paired } from './paired';
import { syncClock } from './sampling';

type Mode = 'pending' | 'settled' | 'off' | 'image';
const welcome = 'Ready for your question.';
const question = 'Please check the layout.';
const reply = 'I checked the layout.';
const next = 'which part needs work?';
const answer = 'The footer needs work.';
const file = 'layout.png';
const title = 'Layout review';
const empty = say(JSON.stringify({ show: 'no', message: '' }));

async function attach(page: Page, path: string) {
  await page.getByRole('button', { name: 'Add', exact: true }).first().click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: /^Files\b/ }).click();
  const picker = await chooser;
  const clock = await syncClock(page);
  const picked = performance.now();
  const [frame] = await Promise.all([page.waitForFunction(codingVisible, { thumbnail: file }), picker.setFiles(path)]);
  const shown = await frame.jsonValue();
  await frame.dispose();
  const end = await syncClock(page);
  expect(Math.max(clock.uncertainty, end.uncertainty, Math.abs(clock.offset - end.offset))).toBeLessThanOrEqual(25);
  if (typeof shown !== 'number') throw new Error('Missing the screenshot preview frame');
  return { picked, preview: shown + clock.offset - picked };
}

async function send(page: Page, session: string, message: string) {
  await waitForFeedback(page.getByRole('button', { name: 'Send ↵', exact: true, disabled: false }));
  let sent = 0;
  const echo = await measureAction(page, { key: 'enter' }, { session, message, draft: '' }, async () => {
    sent = performance.now();
    await page.keyboard.press('Enter');
  });
  return { sent, echo };
}

function images(request: ModelRequest) {
  return request.view.messages.flatMap(m => m.parts.flatMap(p => p.type === 'image' ? [p.url] : []));
}

function verifyPrompts(model: FakeModel) {
  const requests = model.requests();
  const main = model.requests('main');
  for (const [index, current] of main.entries()) {
    if (index === 0) continue;
    const previous = main[index - 1]!;
    expect(model.promptDifference(previous.index, current.index, { keepsBefore: index === 1 ? title : question })).toBeUndefined();
  }
  for (const change of model.promptCache()) {
    if (!change.break) continue;
    expect(change.break.previous).toBe('params');
    expect(change.break.detail).toContain('response_format');
    const from = requests[change.baseline!]!;
    const to = requests[change.request]!;
    expect([from.lane, to.lane].toSorted()).toEqual(['main', 'prediction']);
    for (const key of ['model', 'reasoning_effort', 'thinking']) {
      expect((from.body as Record<string, unknown>)[key]).toEqual((to.body as Record<string, unknown>)[key]);
    }
    model.allowCacheBreak(change.request, 'Only next-prompt predictions request a structured response');
  }
}

function bytes(rows: readonly ModelRequest[]) {
  return rows.reduce((sum, r) => sum + Buffer.byteLength(r.rawBody), 0);
}

async function measure(entry: string, mode: Mode, png: Buffer) {
  const enabled = mode !== 'off';
  const pending = mode === 'pending' || mode === 'image';
  return withSession(entry, async session => {
    const { model, server, home } = session;
    const predictions = model.route('prediction', r => {
      const body = r.body as { response_format?: { json_schema?: { name?: string } } };
      return body.response_format?.json_schema?.name === 'next_prompt_prediction';
    });
    if (enabled) predictions.script(empty, pending ? held('prediction', empty) : empty, empty);
    const id = await seed(session, title, welcome);
    if (enabled) await expect.poll(() => predictions.requests()[0]?.state).toBe('finished');
    const path = join(home.workspace, file);
    if (mode === 'image') await writeFile(path, png);
    return withRenderer(session, async page => {
      await page.getByText(welcome, { exact: true }).first().waitFor();
      const socket = await server.connect();
      await socket.subscribe(id);
      const field = input(page);
      const first = model.hold('review');
      const forecast = model.hold('prediction');
      model.script(held('review', say(reply)), say(answer));
      try {
        const attachment = mode === 'image' ? await attach(page, path) : undefined;
        await field.click();
        await page.keyboard.insertText(question);
        const ask = await send(page, id, question);
        const request = await first.reached();
        await page.getByRole('button', { name: 'Interrupt', exact: true }).waitFor();
        const ended = socket.waitFor(f => f.type === 'turn.ended' && f['session_id'] === id && f['agent_id'] === 'main',
          { after: socket.frames.length }).then(() => performance.now());
        first.release();
        const done = await ended;
        // The prediction normally leaves within a few milliseconds. On a busy runner it once left after the first key.
        if (pending) await forecast.reached();
        const typed = await measureAction(page, { key: 'w' }, { session: id, message: reply, draft: 'w', focused: true }, async () => {
          await field.click();
          await page.keyboard.press('w');
        });
        await page.keyboard.insertText(next.slice(1));
        expect((await field.innerText()).trim()).toBe(next);
        if (mode === 'settled') await expect.poll(() => predictions.requests()[1]?.state).toBe('finished');
        const prediction = predictions.requests()[1];
        expect(prediction?.state).toBe(pending ? 'held' : enabled ? 'finished' : undefined);
        const follow = await send(page, id, next);
        await page.getByText(answer, { exact: true }).last().waitFor();
        expect((await server.waitIdle(id)).last_turn_outcome).toBe('completed');
        if (enabled) await expect.poll(() => predictions.requests().map(r => r.state))
          .toEqual(['finished', pending ? 'aborted' : 'finished', 'finished']);
        else expect(predictions.requests()).toHaveLength(0);
        const main = model.requests('main');
        expect(main.map(r => r.state)).toEqual(['finished', 'finished', 'finished']);
        const received = main[2]!;
        expect(request.index).toBe(main[1]!.index);
        expect(request.receivedAt).toBeGreaterThan(ask.sent);
        expect(received.receivedAt).toBeGreaterThan(follow.sent);
        expect(received.userTextsSinceReply).toEqual([next]);
        expect(received.texts('assistant')).toEqual([welcome, reply]);
        const users = (r: ModelRequest) => r.texts('user').map(withoutReminders).filter(Boolean)
          .map(text => text.replace(/<image [^>]+><\/image>$/, ''));
        expect(users(request)).toEqual([title, question]);
        expect(users(received)).toEqual([title, question, next]);
        expect(await server.turns(id)).toHaveLength(3);
        expect((await field.innerText()).trim()).toBe('');
        if (pending) expect(prediction!.settledAt!).toBeGreaterThanOrEqual(follow.sent);
        if (enabled) expect(predictions.requests().map(r => r.texts('assistant').at(-1))).toEqual([welcome, reply, answer]);
        verifyPrompts(model);
        const uploads = model.uploads();
        expect(uploads).toHaveLength(attachment ? 1 : 0);
        if (attachment) {
          const upload = uploads[0]!;
          expect(upload.state).toBe('stored');
          expect(Buffer.from(await upload.fileBytes()).equals(png)).toBe(true);
          expect(images(request)).toEqual([`ms://${upload.id}`]);
        } else expect(images(request)).toHaveLength(0);
        for (const r of model.requests().filter(row => row.index > request.index)) expect(images(r)).toEqual(images(request));
        return {
          attachment, ask, follow, typed, done,
          first: request.receivedAt - ask.sent,
          dispatch: received.receivedAt - follow.sent,
          total: received.receivedAt - done,
          mainRequests: main.length - 1, mainBytes: bytes(main.slice(1)),
          predictions: predictions.requests().slice(1).map(r => r.state), predictionBytes: bytes(predictions.requests().slice(1)),
          predictionStart: prediction && prediction.receivedAt - done,
          predictionEnd: prediction && prediction.settledAt! - follow.sent,
        };
      } finally {
        for (const gate of [first, forecast]) if (gate.isReached && !gate.isSettled) gate.release();
      }
    });
  }, { capabilities: ['image_in'], ...(enabled && { prediction: 'default' as const }) });
}

it('submits a screenshot and follows up while next-prompt prediction is still pending', async () => {
  const png = screenshot(1);
  const dispatch = { extraMs: 100, ratio: 1.5 };
  const feedback = { extraMs: 150, ratio: 1.5 };
  const full = { extraMs: 250, ratio: 1.5 };
  await paired('submit', {
    text: dispatch, preview: feedback, image_echo: feedback, image_dispatch: full, image_total: full,
    input: feedback, echo: feedback, dispatch, total: full, settled: dispatch, off: dispatch, after_image: dispatch,
  }, async (entry, _side, pair) => {
    const order: Mode[] = ['pending', 'image', 'settled', 'off'];
    if (pair % 2) order.reverse();
    const samples = new Map<Mode, Awaited<ReturnType<typeof measure>>>();
    for (const mode of order) samples.set(mode, await measure(entry, mode, png));
    const text = samples.get('pending')!;
    const image = samples.get('image')!;
    const settled = samples.get('settled')!;
    const off = samples.get('off')!;
    return {
      durations: {
        text: text.first, preview: image.attachment!.preview, image_echo: image.ask.echo.feedback,
        image_dispatch: image.first, image_total: image.ask.sent - image.attachment!.picked + image.first,
        input: text.typed.shownAt - text.done, echo: text.follow.echo.feedback, dispatch: text.dispatch,
        total: text.total, settled: settled.dispatch, off: off.dispatch, after_image: image.dispatch,
      },
      counters: { main_bytes: text.mainBytes, prediction_bytes: text.predictionBytes, uploaded_bytes: png.length },
      details: { text, image, settled, off },
    };
  });
});
