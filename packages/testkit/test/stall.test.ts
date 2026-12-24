import { copyFile, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { TestProcess } from '#/fixtures/process';
import { programStandIn } from '#/fixtures/program-stand-in';
import { STALL_PRELOAD, stallLogs, stallWatchEnv, watchDisk } from '#/fixtures/stall';
import { until } from '#/fixtures/wait';

vi.setConfig({ testTimeout: 60_000 });

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'testkit-stall-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

const HELPERS = `
import { spawn } from 'node:child_process';
import { pbkdf2, pbkdf2Sync } from 'node:crypto';
import { readFileSync } from 'node:fs';
const every = (check) => new Promise((done) => { const deadline = Date.now() + 40000; const timer = setInterval(() => { if (check()) { clearInterval(timer); done(); } else if (Date.now() > deadline) { console.error('gave up waiting for ' + check); process.exit(1); } }, 100); });
const beats = (count) => every(() => (count -= 1) <= 0);
const logged = (text) => every(() => { try { return readFileSync(process.env.TESTKIT_STALL_LOG, 'utf8').includes(text); } catch { return false; } });
const freeze = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
await beats(20);
`;

interface Report {
  readonly kind: string;
  readonly state: string;
  readonly waitedMs: number;
  readonly text: string;
}

async function start(source: string, logDir = dir, before: readonly string[] = []): Promise<TestProcess> {
  const entry = join(dir, 'entry.mjs');
  await writeFile(entry, `${HELPERS}${source}`);
  return TestProcess.start({ label: 'watched process', command: { entry, imports: [...before, STALL_PRELOAD.href] }, cwd: dir, env: { PATH: process.env['PATH'] ?? '', ...stallWatchEnv(logDir, 'test') }, logDir: dir });
}

async function reportsOf(source: string, before: readonly string[] = []): Promise<Report[]> {
  const child = await start(source, dir, before);
  expect(await child.closed, child.describe()).toMatchObject({ code: 0 });
  const [log] = await stallLogs(dir);
  if (log === undefined) return [];
  return (await readFile(log.path, 'utf8')).trimEnd().split('\n').map((text) => {
    const [, kind = '', state = '', waited] = / kind=(\S+) state=(\S+) waitedMs=(\d+)/.exec(text) ?? [];
    return { kind, state, waitedMs: Number(waited), text };
  });
}

const longWaits = (reports: readonly Report[]): string[] => reports.filter(({ state, waitedMs }) => state === 'over' && waitedMs >= 2000).map(({ kind }) => kind);

it('writes nothing about waits shorter than a second', async () => {
  const reports = await reportsOf(`freeze(300); await new Promise((done) => spawn('git', ['--version']).once('close', done)); await beats(10);`);
  expect(reports.filter(({ waitedMs }) => !(waitedMs >= 1000))).toEqual([]);
  expect(longWaits(reports)).toEqual([]);
});

it('names the main thread, and not the thread pool, while the main thread is frozen', async () => {
  const reports = await reportsOf(`freeze(2600); await logged('kind=main-thread state=over');`);
  expect(longWaits(reports)).toEqual(['main-thread']);
  expect(reports.some(({ kind, state }) => kind === 'main-thread' && state === 'ongoing')).toBe(true);
});

it.each([['browser', 'main'], ['utility', 'engine']])('names the Electron %s process as %s', async (type, name) => {
  const reports = await reportsOf(`freeze(1500); await logged('kind=main-thread state=over');`, [`data:text/javascript,process.type=${JSON.stringify(type)}`]);
  expect([...new Set(reports.map(({ text }) => / process=(\S+)/.exec(text)?.[1]))]).toEqual([name]);
});

it('names the thread pool, and not the main thread, while the pool threads are taken', async () => {
  const reports = await reportsOf(`
const before = performance.now();
pbkdf2Sync('a', 'b', 200000, 64, 'sha512');
const iterations = Math.round((200000 * 3500) / (performance.now() - before));
await Promise.all(Array.from({ length: 4 }, () => new Promise((done) => pbkdf2('a', 'b', iterations, 64, 'sha512', done))));
await logged('kind=thread-pool state=over');`);
  expect(longWaits(reports)).toContain('thread-pool');
  expect(longWaits(reports)).not.toContain('main-thread');
});

it('names only the subcommand of a git command that does not finish', async () => {
  const reports = await reportsOf(`
const git = spawn('git', ['-C', process.cwd(), '-c', 'user.name=secret-name', 'hash-object', '--stdin'], { stdio: ['pipe', 'ignore', 'ignore'] });
await logged('kind=git state=ongoing');
git.stdin.end('secret-content');
await logged('kind=git state=over');`);
  expect(reports.find(({ kind, state }) => kind === 'git' && state === 'over')?.text).toMatch(/ command=hash-object phase=closed startMs=\d+ exitMs=\d+ /);
  expect(reports.map(({ text }) => text).join('\n')).not.toMatch(/secret|testkit-stall|--stdin/);
});

it('keeps timing a git command that has exited while another process holds its output open', async () => {
  const holder = join(dir, 'holder.mjs');
  await writeFile(holder, `
import { readFileSync } from 'node:fs';
const deadline = Date.now() + 30000;
const timer = setInterval(() => { if (Date.now() > deadline) process.exit(); try { if (readFileSync(process.env.TESTKIT_STALL_LOG, 'utf8').includes('phase=output-open')) clearInterval(timer); } catch {} }, 100);
`);
  const git = join(dir, process.platform === 'win32' ? 'git.exe' : 'git');
  await (process.platform === 'win32' ? copyFile : symlink)(process.execPath, git);
  await writeFile(join(dir, 'status'), `
const { spawn } = require('node:child_process');
spawn(${JSON.stringify(process.execPath)}, [${JSON.stringify(holder)}], { stdio: ['ignore', 'inherit', 'inherit'], detached: true }).unref();
`);
  const reports = await reportsOf(`
const git = spawn(${JSON.stringify(git)}, ['status'], { stdio: ['ignore', 'pipe', 'pipe'] });
git.stdout.resume();
git.stderr.resume();
await new Promise((done) => git.once('close', done));
await logged('kind=git state=over');`);
  expect(reports.some(({ kind, state, text }) => kind === 'git' && state === 'ongoing' && / command=status phase=output-open startMs=\d+ exitMs=\d+ /.test(text))).toBe(true);
  expect(reports.some(({ kind, state }) => kind === 'git' && state === 'over')).toBe(true);
});

it('leaves out a word it does not know as a git subcommand', async () => {
  const git = await programStandIn(dir, 'git', 'process.stdin.resume();');
  const reports = await reportsOf(`
const git = spawn(${JSON.stringify(git)}, ['--attr-source', 'secret', 'status'], { stdio: ['pipe', 'ignore', 'ignore'] });
await logged('kind=git state=ongoing');
git.stdin.end();
await logged('kind=git state=over');`);
  expect(reports.filter(({ kind }) => kind === 'git').map(({ text }) => / command=(\S+)/.exec(text)?.[1])).toEqual(expect.arrayContaining(['other']));
  expect(reports.map(({ text }) => text).join('\n')).not.toMatch(/secret/);
});

it('lets the process run when the log cannot be written', async () => {
  const child = await start(`freeze(1500); await beats(5); console.log('finished');`, join(dir, 'missing'));
  await child.waitForLine((line) => line === 'finished');
  expect(await child.closed).toMatchObject({ code: 0 });
  expect(child.describe()).not.toMatch(/ENOENT|Error/);
});

it('reports a disk flush that is still waiting, then how long it took', async () => {
  let release = (): void => undefined;
  let calls = 0;
  const watch = watchDisk(dir, { checkMs: 50, flush: () => (calls++ === 0 ? new Promise((done) => { release = done; }) : Promise.resolve()) });
  try {
    const read = async (): Promise<string> => { const [log] = await stallLogs(dir); return log === undefined ? '' : readFile(log.path, 'utf8'); };
    await until('the waiting flush', async () => (await read()).includes('kind=disk-flush state=ongoing') || undefined);
    release();
    expect(await until('the finished flush', async () => /state=over waitedMs=\d+ testProcessLateMs=\d+/.exec(await read())?.[0])).toBeDefined();
  } finally {
    watch.stop();
  }
});

it('says how late the test process itself was while a disk flush waited', async () => {
  let release = (): void => undefined;
  let started = false;
  const watch = watchDisk(dir, { checkMs: 50, flush: () => new Promise((done) => { started = true; release = done; }) });
  try {
    await until('a flush to start', () => started || undefined);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
    release();
    const late = await until('the finished flush', async () => {
      const [log] = await stallLogs(dir);
      return log === undefined ? undefined : / state=over waitedMs=\d+ testProcessLateMs=(\d+)/.exec(await readFile(log.path, 'utf8'))?.[1];
    });
    expect(Number(late)).toBeGreaterThanOrEqual(1000);
  } finally {
    watch.stop();
  }
});
