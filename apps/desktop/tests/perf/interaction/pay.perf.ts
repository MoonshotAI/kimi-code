import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { scheduler } from 'node:timers/promises';

import { LONG_SESSION_NOTES, longSessionNotes, runTurns } from '@moonshot-ai/testkit/kap';
import { grep, read, say } from '@moonshot-ai/testkit/model';
import type { CDPSession, Page } from '@playwright/test';
import { expect, it } from 'vitest';

import { input, withRenderer } from './browser';
import { record, summarize, usage } from './feel';
import { current, withSession } from './fixture';

const lengths = (process.env['FEEL_TURNS'] ?? '10,30').split(',').map(Number);
const rounds = Number(process.env['FEEL_ROUNDS'] ?? 6);
const directory = process.env['PERF_SAMPLES_DIR'];
const reference = process.env['PERF_REFERENCE_ENTRY'];
const sides = reference ? [{ side: 'old', entry: reference }, { side: 'new', entry: current }] : [{ side: 'new', entry: current }];
const draft = 'check the pane';
const other = 200;

function code(turn: number, lines: number) {
  return `\`\`\`ts\n${Array.from({ length: lines }, (_, i) => `export function handle${turn}_${i}(input: string, retries = ${i}): string { return input.repeat(retries); }`).join('\n')}\n\`\`\``;
}

function section(turn: number) {
  return [
    `### Finding ${turn}`,
    'The current implementation handles the common path. The retry path counts **twice** when the first attempt times out, and `empty` input is not validated.',
    '- Validate the input before the call\n- Keep the retry count in one place\n- Cover the timeout path with a test',
    code(turn, 8 + (turn % 8)),
    '| Case | Before | After |\n|---|---|---|\n| cold | 420 ms | 180 ms |\n| warm | 60 ms | 25 ms |',
    'The remaining change is small, and it does not touch the public interface of the module.',
  ].join('\n\n');
}

const longCode = process.env['PAY_SCENE'] === 'code';

function pastTurn(turn: number) {
  return {
    prompt: `Check part ${turn} of the module and tell me what is left.`,
    steps: [
      read(LONG_SESSION_NOTES, { text: `Reading the notes for part ${turn}.` }),
      grep({ pattern: 'notes', path: LONG_SESSION_NOTES }, { text: 'Looking for other call sites.' }),
      read(LONG_SESSION_NOTES),
      say(`${section(turn)}\n\n${longCode ? section(turn + 1).replace(code(turn + 1, 8 + ((turn + 1) % 8)), code(turn + 1, 120)) : section(turn + 1)}`),
    ],
  };
}

async function colored(page: Page, last: number) {
  return page.evaluate(name => new Promise<number>((done, fail) => {
    const start = performance.now();
    const look = () => {
      const lines = [...document.querySelectorAll('diffs-container')].flatMap(host => [...host.shadowRoot?.querySelectorAll('[data-line]') ?? []]);
      const line = lines.find(row => row.textContent?.includes(name));
      if (line && line.querySelectorAll('span').length > 2) done(performance.now() - start);
      else if (performance.now() - start > 20_000) fail(new Error(`No colored ${name}`));
      else requestAnimationFrame(look);
    };
    look();
  }), `handle${last}_0(`);
}

async function open(page: Page, id: string, last: number) {
  const row = page.locator(`[data-session-id="${id}"] .t`);
  await row.waitFor();
  const start = performance.now();
  await row.click();
  await page.waitForURL(url => url.pathname.includes(id) || url.hash.includes(id));
  await page.getByText(`Finding ${last}`, { exact: true }).last().waitFor();
  await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  return performance.now() - start;
}

async function measure(page: Page, devtools: CDPSession, act: () => Promise<void>, text = '') {
  const before = await usage(devtools);
  const stop = await record(page, text);
  await act();
  const sample = await stop();
  const after = await usage(devtools);
  expect(sample.hidden).toBe(false);
  return { ...summarize(sample, before, after), echoes: sample.echoes, busyMs: (after['TaskDuration']! - before['TaskDuration']!) * 1000 };
}

async function memory(devtools: CDPSession, memoryMb: () => Promise<number>) {
  await devtools.send('HeapProfiler.collectGarbage');
  await scheduler.wait(500);
  const now = await usage(devtools);
  return { processMb: await memoryMb(), heapMb: now['JSHeapUsedSize']! / 1e6, nodes: now['Nodes']! };
}

async function typeSlowly(page: Page) {
  for (const ch of draft) {
    await page.keyboard.press(ch === ' ' ? 'Space' : ch);
    await scheduler.wait(400);
  }
}

async function readBack(page: Page, devtools: CDPSession) {
  const box = await page.locator('.panes.chat-scroll').boundingBox();
  if (!box) throw new Error('No conversation to scroll');
  const point = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 3) };
  await page.mouse.move(point.x, point.y);
  for (let stop = 0; stop < 3; stop++) {
    for (let i = 0; i < 60; i++) {
      await devtools.send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...point, deltaX: 0, deltaY: -60 });
    }
    await scheduler.wait(2000);
  }
}

it('opens conversations, types right away and keeps memory while reading back', async () => {
  if (directory) await mkdir(directory, { recursive: true });
  for (const turns of lengths) {
    await withSession(current, async session => {
      const { home, server, model } = session;
      await writeFile(join(home.workspace, LONG_SESSION_NOTES), longSessionNotes());
      for (let round = 0; round < rounds; round++) {
        for (const { side, entry } of round % 2 ? sides.toReversed() : sides) {
          const ids: string[] = [];
          for (const offset of [0, other]) {
            const { id } = await server.createSession({ title: `Open round ${round + 1} ${side} ${offset}` });
            await runTurns(server, model, { sessionId: id, from: 1, to: turns, turn: turn => pastTurn(turn + offset) });
            ids.push(id);
          }
          await server.restart();
          const result = await withRenderer({ ...session, entry }, async (page, memoryMb) => {
            const devtools = await page.context().newCDPSession(page);
            await devtools.send('Performance.enable');
            const openMs = await open(page, ids[0]!, turns + 1);
            const colorMs = openMs + await colored(page, turns + 1);
            const settle = await measure(page, devtools, () => scheduler.wait(4000));
            const opened = await memory(devtools, memoryMb);
            const switchMs = await open(page, ids[1]!, other + turns + 1);
            const switchColorMs = switchMs + await colored(page, other + turns + 1);
            await input(page).click();
            const typing = await measure(page, devtools, () => typeSlowly(page), draft);
            expect(typing.keys).toBe(draft.length);
            await readBack(page, devtools);
            const readBackMemory = await memory(devtools, memoryMb);
            await scheduler.wait(40_000);
            const idle = await memory(devtools, memoryMb);
            await devtools.detach();
            return { idle, openMs, colorMs, switchMs, switchColorMs, settle, typing, opened, readBack: readBackMemory };
          });
          const name = `pay-${side}-${turns}-${round}.json`;
          if (directory) await writeFile(join(directory, name), JSON.stringify({ side, turns, round, platform: process.platform, ...result }));
          process.stdout.write(`PAY ${name} ${JSON.stringify(result)}\n`);
        }
      }
    }, { maxContextSize: 8_000_000 });
  }
}, 60 * 60_000);
