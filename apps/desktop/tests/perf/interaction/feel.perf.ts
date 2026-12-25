import { mkdir, readdir, readFile, readlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { scheduler } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';

import { LONG_SESSION_NOTES, longSessionNotes, runTurns } from '@moonshot-ai/testkit/kap';
import { grep, paced, read, say } from '@moonshot-ai/testkit/model';
import type { CDPSession, Page } from '@playwright/test';
import { expect, it } from 'vitest';

import { input, withRenderer } from './browser';
import { record, summarize, usage, type Injection } from './feel';
import { current, seed, withSession, type Session } from './fixture';

const lengths = (process.env['FEEL_TURNS'] ?? '2,10,30,80').split(',').map(Number);
const rounds = Number(process.env['FEEL_ROUNDS'] ?? 3);
const label = process.env['FEEL_LABEL'] ?? 'sweep';
const profiling = process.env['FEEL_CPU'] === '1';
const tracing = process.env['FEEL_TRACE'] === '1';
const directory = process.env['PERF_SAMPLES_DIR'];
const reference = process.env['PERF_REFERENCE_ENTRY'];
const sides = reference ? [{ side: 'old', entry: reference }, { side: 'new', entry: current }] : [{ side: label, entry: current }];
const [on, ms] = (process.env['FEEL_INJECT'] ?? '').split(':');
const injection = on === 'key' || on === 'frame' ? { on, ms: Number(ms) } satisfies Injection : undefined;
const passes = Number(process.env['FEEL_PASSES'] ?? 1);
const oneGesture = process.env['FEEL_GESTURE'] === 'one';
const keyMs = Number(process.env['FEEL_KEY_MS'] ?? 60);
const draft = 'please check the layout of this pane again and then compare the two'.slice(0, Math.floor(3960 / keyMs)).trim();
const liveSteps = 12;
const finalLine = 'Everything in this review is complete.';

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

function pastTurn(turn: number) {
  return {
    prompt: `Check part ${turn} of the module and tell me what is left.`,
    steps: [
      read(LONG_SESSION_NOTES, { text: `Reading the notes for part ${turn}.` }),
      grep({ pattern: 'notes', path: LONG_SESSION_NOTES }, { text: 'Looking for other call sites.' }),
      read(LONG_SESSION_NOTES),
      say(`${section(turn)}\n\n${section(turn + 1)}`),
    ],
  };
}

function streamed() {
  const text = `Starting the review now.\n\n${Array.from({ length: 11 }, (_, i) => section(100 + i)).join('\n\n')}\n\n${finalLine}`;
  return paced(20, say(text.match(/[\s\S]{1,14}/g)!));
}

async function measure(page: Page, devtools: CDPSession, file: string, act: () => Promise<void>, text = '') {
  await devtools.send('Performance.enable');
  if (profiling) {
    await devtools.send('Profiler.enable');
    await devtools.send('Profiler.setSamplingInterval', { interval: 500 });
    await devtools.send('Profiler.start');
  }
  const trace: unknown[] = [];
  const collect = ({ value }: { value: unknown[] }) => { trace.push(...value); };
  if (tracing) {
    devtools.on('Tracing.dataCollected', collect);
    await devtools.send('Tracing.start', {
      transferMode: 'ReportEvents',
      traceConfig: { recordMode: 'recordContinuously', includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'cc', 'viz', 'gpu', 'toplevel', 'blink.user_timing', ...(process.env['FEEL_TRACE_MORE'] ?? '').split(',').filter(Boolean)], excludedCategories: ['*'] },
    });
  }
  const before = await usage(devtools);
  const stop = await record(page, text, injection);
  await act();
  const sample = await stop();
  const after = await usage(devtools);
  if (profiling && directory) {
    const { profile } = await devtools.send('Profiler.stop');
    await writeFile(join(directory, `${file}.cpuprofile`), JSON.stringify(profile));
  }
  if (tracing && directory) {
    const complete = new Promise<void>(resolve => { devtools.once('Tracing.tracingComplete', () => { resolve(); }); });
    await devtools.send('Tracing.end');
    await complete;
    devtools.off('Tracing.dataCollected', collect);
    await writeFile(join(directory, `${file}.trace.json.gz`), gzipSync(JSON.stringify({ traceEvents: trace })));
  }
  expect(sample.hidden).toBe(false);
  return { ...summarize(sample, before, after), raw: sample };
}

async function type(page: Page) {
  const start = performance.now();
  const strokes = [];
  for (const [i, ch] of Array.from(draft).entries()) {
    const wait = start + i * keyMs - performance.now();
    if (wait > 0) await scheduler.wait(wait);
    strokes.push(page.keyboard.press(ch === ' ' ? 'Space' : ch));
  }
  await Promise.all(strokes);
  await expect.poll(async () => (await input(page).textContent())?.trim()).toBe(draft);
}

async function clear(page: Page) {
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Backspace');
  await expect.poll(async () => (await input(page).textContent())?.trim()).toBe('');
}

async function wheel(page: Page, devtools: CDPSession, ticks: number, deltaY: number) {
  const box = await page.locator('.panes.chat-scroll').boundingBox();
  if (!box) throw new Error('No conversation to scroll');
  const point = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 3) };
  await page.mouse.move(point.x, point.y);
  const start = performance.now();
  const sent = [];
  for (let i = 0; i < ticks; i++) {
    const wait = start + i * 16.7 - performance.now();
    if (wait > 0) await scheduler.wait(wait);
    sent.push(devtools.send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...point, deltaX: 0, deltaY }));
  }
  await Promise.all(sent);
}

async function scrollUp(page: Page, devtools: CDPSession) {
  if (!oneGesture) return wheel(page, devtools, 150, -60);
  const box = await page.locator('.panes.chat-scroll').boundingBox();
  if (!box) throw new Error('No conversation to scroll');
  const point = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 3) };
  await page.mouse.move(point.x, point.y);
  await devtools.send('Input.synthesizeScrollGesture', { ...point, yDistance: 9000, speed: 3600, gestureSourceType: 'mouse', preventFling: true });
}

async function toBottom(page: Page, devtools: CDPSession) {
  await expect.poll(async () => {
    await wheel(page, devtools, 4, 4000);
    return page.locator('.panes.chat-scroll').evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight);
  }).toBeLessThan(4);
}

async function journey(page: Page, session: Session, id: string, turns: number, name: string) {
  const { model, server } = session;
  await page.locator(`[data-session-id="${id}"] .t`).click();
  await page.waitForURL(url => url.pathname.includes(id) || url.hash.includes(id));
  await page.getByText(`Finding ${turns + 1}`, { exact: true }).last().waitFor();
  const devtools = await page.context().newCDPSession(page);
  const phases: Record<string, Awaited<ReturnType<typeof measure>>> = {};
  const run = async (phase: string, act: () => Promise<void>, text?: string) => {
    phases[phase] = await measure(page, devtools, `${name}-${phase}`, act, text);
  };
  try {
    await scheduler.wait(1500);
    await run('rest', () => scheduler.wait(2000));
    await input(page).click();
    await run('type', () => type(page), draft);
    await clear(page);
    for (let pass = 1; pass <= passes; pass++) {
      await run(pass === 1 ? 'scroll' : `scroll-${pass}`, () => scrollUp(page, devtools));
      await toBottom(page, devtools);
    }

    const before = model.requests('main').length;
    const steps = Array.from({ length: liveSteps }, (_, i) => read(LONG_SESSION_NOTES, { text: `Step ${i + 1} reads the notes again.` }));
    model.script(...steps.map(step => paced(30, step)), streamed());
    await input(page).click();
    await page.keyboard.insertText('Review everything once more.');
    await run('steps', async () => {
      await page.keyboard.press('Enter');
      await page.getByText('Starting the review now.', { exact: false }).last().waitFor();
    });
    const last = () => model.requests('main').at(-1)!;
    const streaming = () => {
      expect(model.requests('main').length - before).toBe(liveSteps + 1);
      expect(last().state).toBe('streaming');
    };
    streaming();
    await run('stream', () => scheduler.wait(4000));
    streaming();
    await input(page).click();
    await run('stream-type', () => type(page), draft);
    streaming();
    for (let pass = 1; pass <= passes; pass++) {
      if (pass > 1) await toBottom(page, devtools);
      await run(pass === 1 ? 'stream-scroll' : `stream-scroll-${pass}`, () => scrollUp(page, devtools));
      streaming();
    }
    expect((await server.waitIdle(id, { timeoutMs: 60_000 })).last_turn_outcome).toBe('completed');
    await toBottom(page, devtools);
    await page.getByText(finalLine, { exact: true }).last().waitFor();
    for (const phase of ['type', 'stream-type']) {
      expect(phases[phase]!.keys).toBe(draft.length);
      expect(phases[phase]!.raw.echoes).toHaveLength(draft.length);
    }
    for (const phase of Object.keys(phases).filter(key => key.includes('scroll'))) expect(phases[phase]!.travelled).toBeGreaterThan(1000);
    const viewport = await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]);
    return { phases, viewport };
  } finally {
    await devtools.detach();
  }
}

const testDefaults = { KIMI_CODE_PERSISTENCE_MINIDB_READMODEL: 'false', KIMI_CODE_MODEL_CATALOG_REFRESH_ON_START: '0', KIMI_CODE_MODEL_CATALOG_REFRESH_INTERVAL_MS: '0' };
const userDefaults = { KIMI_CODE_PERSISTENCE_MINIDB_READMODEL: undefined, KIMI_CODE_MODEL_CATALOG_REFRESH_ON_START: undefined, KIMI_CODE_MODEL_CATALOG_REFRESH_INTERVAL_MS: undefined };

async function prepare(session: Session) {
  await writeFile(join(session.home.workspace, LONG_SESSION_NOTES), longSessionNotes());
  for (let i = 0; i < 12; i++) await seed(session, `Earlier task ${i + 1}`, 'Done.');
}

async function visit(session: Session, side: string, entry: string, turns: number, round: number) {
  const { server, model } = session;
  const { id } = await server.createSession({ title: `Review round ${round + 1} ${side}` });
  await runTurns(server, model, { sessionId: id, from: 1, to: turns, turn: pastTurn });
  await server.restart();
  const name = `${side}-${turns}-${round}`;
  const { phases, viewport } = await withRenderer({ ...session, entry }, page => journey(page, session, id, turns, name));
  if (directory) await writeFile(join(directory, `${name}.json`), JSON.stringify({ label: side, turns, round, injection, viewport, platform: process.platform, phases }));
  for (const [phase, { raw, ...row }] of Object.entries(phases)) {
    const shown = Object.fromEntries(Object.entries(row).map(([key, value]) => [key, Math.round(value * 10) / 10]));
    process.stdout.write(`FEEL ${side} turns=${turns} round=${round} ${phase} ${JSON.stringify(shown)} raw=${raw.gaps.length}\n`);
  }
}

async function evidence({ home, server }: Session) {
  const proc = `/proc/${server.pid}`;
  const set = (await readFile(`${proc}/environ`, 'utf8')).split('\0').filter(row => /MINIDB_READMODEL|MODEL_CATALOG_REFRESH/.test(row));
  const links = await Promise.all((await readdir(`${proc}/fd`)).map(fd => readlink(`${proc}/fd/${fd}`).catch(() => '')));
  const open = links.filter(path => path.startsWith(home.dataDir)).map(path => path.slice(home.dataDir.length));
  const files = (await readdir(home.dataDir, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name).slice(home.dataDir.length)).filter(path => !path.startsWith('/sessions'));
  return { set, open, files: files.slice(0, 60) };
}

it.skipIf(process.env['FEEL_ENV'] !== 'compare')('feels the same with the test and the user defaults', async () => {
  if (directory) await mkdir(directory, { recursive: true });
  const variants = [{ side: 'old', env: testDefaults }, { side: 'new', env: userDefaults }];
  for (let round = 0; round < rounds; round++) {
    for (const { side, env } of round % 2 ? variants.toReversed() : variants) {
      await withSession(current, async session => {
        await prepare(session);
        await visit(session, side, current, lengths[0]!, round);
        process.stdout.write(`ENV ${side} round=${round} ${JSON.stringify(await evidence(session))}\n`);
      }, { maxContextSize: 8_000_000 }, env);
    }
  }
}, 40 * 60_000);

it.skipIf(process.env['FEEL_ENV'] === 'compare')('types, scrolls and follows a reply in conversations of several lengths', async () => {
  if (directory) await mkdir(directory, { recursive: true });
  for (const turns of lengths) {
    await withSession(current, async session => {
      await prepare(session);
      for (let round = 0; round < rounds; round++) {
        for (const { side, entry } of round % 2 ? sides.toReversed() : sides) await visit(session, side, entry, turns, round);
      }
    }, { maxContextSize: 8_000_000 }, userDefaults);
  }
}, 40 * 60_000);
