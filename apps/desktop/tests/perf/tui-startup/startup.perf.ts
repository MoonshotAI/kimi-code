import { execFile } from 'node:child_process';
import { appendFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { cpus, loadavg } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import { createTestHome, kimiCliEnv, repoPath, TIMEOUTS, writeKimiConfig, type TestHome } from '@moonshot-ai/testkit/fixtures';
import { createFakeModel, fakeModelConfig, FAKE_PROVIDER_DEFAULTS, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { spawn } from 'node-pty-for-tests';
import { expect, it } from 'vitest';

const exec = promisify(execFile);
const PROMPT = 'Review the patch';
const AGED_SESSIONS = 40;
const executable = process.platform === 'win32' ? 'kimi.exe' : 'kimi';
const native = process.env['PERF_NATIVE'] ?? repoPath('apps', 'kimi-code', 'dist-native', 'bin', `${process.platform}-${process.arch}`, executable);
const base = process.env['PERF_BASE_NATIVE'];
const baseNpm = process.env['PERF_BASE_NPM'];
const npmEntry = repoPath('apps', 'kimi-code', 'dist', 'main.mjs');
const rounds = Number(process.env['PERF_ROUNDS'] ?? 10);
const profiles = Number(process.env['PERF_PROFILES'] ?? 3);
const out = process.env['PERF_SAMPLES_DIR'];
const extra = JSON.parse(process.env['PERF_EXTRA'] ?? '{}') as Record<string, string>;

interface Command {
  readonly file: string;
  readonly args: readonly string[];
}

interface Launch {
  readonly firstByte: number;
  readonly shown: number;
  readonly ready: number;
  readonly full: number;
  readonly exit: number;
}

interface Condition {
  readonly name: string;
  readonly command: Command;
  readonly home: () => Promise<TestHome>;
  readonly env?: Readonly<Record<string, string>>;
}

const nativeCommand: Command = { file: native, args: [] };
const npmCommand: Command = { file: process.execPath, args: [npmEntry] };

const ABLATIONS: Record<string, Record<string, string>> = {
  'no color query': { CI: '1' },
  'no telemetry': { KIMI_DISABLE_TELEMETRY: '1' },
  'no update check': { KIMI_CODE_NO_AUTO_UPDATE: '1' },
  'no catalog refresh': { KIMI_CODE_MODEL_CATALOG_REFRESH_ON_START: '0', KIMI_CODE_MODEL_CATALOG_REFRESH_INTERVAL_MS: '0' },
  'trusted by env': { KIMI_CODE_TRUST_WORKSPACE: '1' },
};
const BOX = '\u2502 >';
const TEST_SWITCHES = { PERF_TEST_SWITCHES: '1' };
let trustAnswers = 0;

function launchEnv(home: TestHome, set: Readonly<Record<string, string>> = {}): Record<string, string> {
  const userDefaults = set['PERF_TEST_SWITCHES'] === '1' ? {} : {
    KIMI_CODE_MODEL_CATALOG_REFRESH_ON_START: undefined,
    KIMI_CODE_MODEL_CATALOG_REFRESH_INTERVAL_MS: undefined,
    KIMI_DISABLE_TELEMETRY: undefined,
    KIMI_CODE_NO_AUTO_UPDATE: undefined,
    KIMI_CODE_TRUST_WORKSPACE: undefined,
    GIT_CONFIG_NOSYSTEM: undefined,
    GIT_CONFIG_GLOBAL: undefined,
    CI: undefined,
    GITHUB_ACTIONS: undefined,
  };
  const env = kimiCliEnv(home, {
    ...userDefaults,
    TERM: 'xterm-256color',
    TERM_PROGRAM: undefined,
    TMUX: undefined,
    KIMI_CODE_PERSISTENCE_MINIDB_READMODEL: undefined,
    NODE_ENV: undefined,
    NODE_OPTIONS: undefined,
    ...set,
  });
  return Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith('VITEST')));
}

async function within<T>(label: string, work: Promise<T>, describe: () => string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}\n${describe()}`)), TIMEOUTS.server);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

let savedEvents: string | undefined;

async function resetSavedEvents(home: TestHome, copies: number): Promise<void> {
  const dir = join(home.dataDir, 'telemetry');
  if (savedEvents === undefined) {
    const file = (await readdir(dir).catch(() => [])).find((name) => name.startsWith('failed_') && name.endsWith('.jsonl'));
    if (file !== undefined) savedEvents = await readFile(join(dir, file), 'utf8');
  }
  await rm(dir, { recursive: true, force: true });
  if (copies === 0) return;
  if (savedEvents === undefined) throw new Error('No launch has saved unsent events yet');
  await mkdir(dir, { recursive: true });
  for (let index = 0; index < copies; index += 1) await writeFile(join(dir, `failed_${index.toString(16).padStart(12, '0')}.jsonl`), savedEvents);
}

async function launch(command: Command, home: TestHome, set?: Readonly<Record<string, string>>): Promise<Launch> {
  await resetSavedEvents(home, Number(set?.['PERF_SAVED_EVENTS'] ?? 0));
  const screen = new VirtualTerminal(120, 40);
  const env = launchEnv(home, set);
  const started = performance.now();
  const child = spawn(command.file, [...command.args], { name: 'xterm-256color', cols: 120, rows: 40, cwd: home.workspace, env });
  let exited = false;
  let firstByte: number | undefined;
  const closed = new Promise<number>((resolve) => child.onExit(({ exitCode }) => {
    exited = true;
    resolve(exitCode);
  }));
  const watchers = new Set<(lines: readonly string[], at: number) => void>();
  screen.onReply((reply) => { if (!exited) child.write(reply); });
  child.onData((text) => {
    const at = performance.now();
    firstByte ??= at;
    screen.write(text);
    answerLikeATerminal(child, text);
    void screen.flush().then(() => {
      if (watchers.size === 0) return;
      const lines = screen.getViewport();
      for (const watcher of watchers) watcher(lines, at);
    });
  });
  const visible = (text: string) => within(`"${text}"`, new Promise<number>((resolve) => {
    const watcher = (lines: readonly string[], at: number) => {
      if (!lines.some((line) => line.includes(text))) return;
      watchers.delete(watcher);
      resolve(at);
    };
    watchers.add(watcher);
  }), () => screen.getViewport().join('\n'));
  try {
    const loaded = visible(FAKE_PROVIDER_DEFAULTS.modelName);
    const shown = await visible(BOX);
    const echoed = visible(`> ${PROMPT}`);
    child.write(`\x1b[200~${PROMPT}\x1b[201~`);
    const ready = await echoed;
    const full = await loaded;
    const leaving = performance.now();
    child.write('\x03');
    child.write('\x1b[200~/exit\x1b[201~\r');
    expect(await within('exit', closed, () => screen.getViewport().join('\n')), screen.getScrollBuffer().join('\n')).toBe(0);
    return { firstByte: firstByte! - started, shown: shown - started, full: full - started, ready: ready - started, exit: performance.now() - leaving };
  } finally {
    if (!exited) child.kill();
  }
}

function answerLikeATerminal(child: { write(text: string): void }, text: string): void {
  if (text.includes('\x1b]11;?')) child.write('\x1b]11;rgb:1e1e/1e1e/1e1e\x07');
}

async function trustWorkspace(command: Command, home: TestHome): Promise<void> {
  const app = open(command, home, TEST_SERVICE);
  try {
    const asked = await Promise.race([
      app.visible('Trust and continue').then(() => true),
      app.visible(FAKE_PROVIDER_DEFAULTS.modelName).then(() => false),
    ]);
    if (asked) {
      trustAnswers += 1;
      app.child.write('\x1b[A');
      app.child.write('\r');
      await app.visible(FAKE_PROVIDER_DEFAULTS.modelName);
    }
  } finally {
    await app.kill();
  }
}

const TEST_SERVICE: Record<string, string> = {};

function open(command: Command, home: TestHome, set?: Readonly<Record<string, string>>) {
  const screen = new VirtualTerminal(120, 40);
  const started = performance.now();
  const child = spawn(command.file, [...command.args], { name: 'xterm-256color', cols: 120, rows: 40, cwd: home.workspace, env: launchEnv(home, set) });
  let exited = false;
  const closed = new Promise<void>((resolve) => child.onExit(() => { exited = true; resolve(); }));
  const checks = new Set<(at: number) => void>();
  screen.onReply((reply) => { if (!exited) child.write(reply); });
  child.onData((text) => {
    const at = performance.now();
    screen.write(text);
    answerLikeATerminal(child, text);
    void screen.flush().then(() => { for (const check of checks) check(at); });
  });
  const visible = (text: string) => within(`"${text}"`, new Promise<number>((resolve) => {
    const check = (at: number) => {
      if (!screen.getViewport().some((line) => line.includes(text))) return;
      checks.delete(check);
      resolve(at);
    };
    checks.add(check);
    check(performance.now());
  }), () => screen.getViewport().join('\n'));
  const kill = async () => {
    if (!exited) child.kill(process.platform === 'win32' ? undefined : 'SIGKILL');
    await closed;
  };
  return { started, child, visible, kill, view: () => screen.getViewport().join('\n') };
}

async function sendAtOnce(command: Command, home: TestHome, model: FakeModel, set: Readonly<Record<string, string>>, wait: boolean): Promise<{ sent: number | null; view: string }> {
  const before = model.requests().length;
  model.script(say('Received.'));
  await resetSavedEvents(home, Number(process.env['PERF_USAGE_SAVED'] ?? 0));
  const app = open(command, home, set);
  try {
    if (wait) await app.visible(BOX);
    app.child.write(`\x1b[200~${PROMPT}\x1b[201~`);
    app.child.write('\r');
    const received = await Promise.race([
      app.visible('Received.').then(() => true, () => false),
      new Promise<false>((resolve) => { setTimeout(() => { resolve(false); }, 6000); }),
    ]);
    const request = model.requests()[before];
    if (!received || request === undefined || !request.firstUserText.includes(PROMPT)) return { sent: null, view: app.view() };
    return { sent: request.receivedAt - app.started, view: '' };
  } finally {
    await app.kill();
  }
}

async function typeWhileLoading(command: Command, home: TestHome, set: Readonly<Record<string, string>>): Promise<number[]> {
  await resetSavedEvents(home, Number(process.env['PERF_USAGE_SAVED'] ?? 0));
  const app = open(command, home, set);
  const text = 'abcdefghijklmnopqrstuvwxyz0123456789';
  try {
    await app.visible(BOX);
    const waits: Promise<number>[] = [];
    for (let index = 0; index < text.length; index += 1) {
      const written = performance.now();
      waits.push(app.visible(`> ${text.slice(0, index + 1)}`).then((at) => at - written));
      app.child.write(text[index]!);
      await new Promise((resolve) => { setTimeout(resolve, 25); });
    }
    return await Promise.all(waits);
  } finally {
    await app.kill();
  }
}

async function firstOutput(command: Command, home: TestHome): Promise<number> {
  const started = performance.now();
  const child = spawn(command.file, [...command.args], { name: 'xterm-256color', cols: 120, rows: 40, cwd: home.workspace, env: launchEnv(home) });
  let seen = '';
  let at: number | undefined;
  child.onData((text) => {
    seen += text;
    if (/\d+\.\d+\.\d+/.test(seen)) at ??= performance.now();
  });
  const code = await within('exit', new Promise<number>((resolve) => child.onExit(({ exitCode }) => resolve(exitCode))), () => seen);
  expect(code).toBe(0);
  if (at === undefined) throw new Error(`No version in the output: ${seen}`);
  return at - started;
}

async function startService(delayMs: number) {
  let policyRequests = 0;
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => { body += chunk.toString(); });
    request.on('end', () => {
      if (body.includes('client_upgrade_policy')) policyRequests += 1;
      setTimeout(() => {
        response.writeHead(404, { 'content-type': 'application/json' });
        response.end('{}');
      }, delayMs);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    env: { KIMI_CODE_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` },
    policyRequests: () => policyRequests,
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}

async function newHome(model: FakeModel): Promise<TestHome> {
  const home = await createTestHome('tui-startup');
  await writeKimiConfig(home.dataDir, fakeModelConfig(model));
  return home;
}

async function addSessions(home: TestHome, model: FakeModel) {
  model.script(...Array.from({ length: AGED_SESSIONS }, () => say('Ready.')));
  const remaining = Array.from({ length: AGED_SESSIONS }, (_, index) => index);
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let index = remaining.shift(); index !== undefined; index = remaining.shift()) {
      await exec(native, ['-p', `Say ready ${index}.`], { cwd: home.workspace, env: launchEnv(home), timeout: TIMEOUTS.server });
    }
  }));
}

function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function shuffled<T>(items: readonly T[], random: () => number): T[] {
  return items.map((item) => ({ item, key: random() })).toSorted((a, b) => a.key - b.key).map(({ item }) => item);
}

function summary(values: readonly number[]) {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = sorted.length / 2;
  const median = sorted.length % 2 === 1 ? sorted[Math.floor(middle)]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
  return { median, min: sorted[0]!, max: sorted.at(-1)!, samples: values };
}

it('measures the terminal from process start until typed text appears', async () => {
  if (!isAbsolute(native)) throw new Error('PERF_NATIVE must be an absolute path');
  if (out === undefined) throw new Error('Set PERF_SAMPLES_DIR');
  await mkdir(out, { recursive: true });
  const homes: TestHome[] = [];
  const quick = await startService(0);
  const slow = await startService(200);
  const model = createFakeModel({ checkPromptCache: false, checkRequests: false, checkMessages: false, checkCalls: false });
  await model.listen();
  Object.assign(TEST_SERVICE, quick.env);
  const own = async () => {
    const home = await newHome(model);
    await trustWorkspace(nativeCommand, home);
    homes.push(home);
    return home;
  };
  const kept = async () => {
    const home = await own();
    return async () => home;
  };
  try {
    const agedHome = await own();
    await addSessions(agedHome, model);
    const shared = await kept();
    const conditions: Condition[] = [
      { name: 'native', command: nativeCommand, home: shared },
      { name: 'native, test switches', command: nativeCommand, home: shared, env: TEST_SWITCHES },
      ...Object.entries(ABLATIONS).map(([name, env]) => ({ name: `native, ${name}`, command: nativeCommand, home: shared, env })),
      { name: 'native, 20 saved', command: nativeCommand, home: shared, env: { PERF_SAVED_EVENTS: '20' } },
      { name: 'native, 100 saved', command: nativeCommand, home: shared, env: { PERF_SAVED_EVENTS: '100' } },
      ...(base === undefined ? [] : ['20', '100'].map((count) => ({ name: `native-base, ${count} saved`, command: { file: base, args: [] }, home: shared, env: { PERF_SAVED_EVENTS: count } }))),
      { name: 'native-again', command: nativeCommand, home: shared },
      { name: 'native+50', command: nativeCommand, home: shared, env: { PERF_INJECT_MS: '50' } },
      { name: 'native+200', command: nativeCommand, home: shared, env: { PERF_INJECT_MS: '200' } },
      { name: 'native, service+200', command: nativeCommand, home: shared, env: slow.env },
      { name: 'native-first-launch', command: nativeCommand, home: own },
      { name: 'native-40-sessions', command: nativeCommand, home: async () => agedHome },
      { name: 'npm', command: npmCommand, home: shared },
      ...(base === undefined ? [] : [
        { name: 'native-base', command: { file: base, args: [] }, home: shared },
        { name: 'native-base, test switches', command: { file: base, args: [] }, home: shared, env: TEST_SWITCHES },
        { name: 'native-base, service+200', command: { file: base, args: [] }, home: shared, env: slow.env },
      ]),
      ...(baseNpm === undefined ? [] : [{ name: 'npm-base', command: { file: process.execPath, args: [baseNpm] }, home: shared }]),
      ...Object.entries(extra).map(([name, file]) => ({ name, command: { file, args: [] }, home: shared })),
    ].filter(({ name }) => !process.env['PERF_CONDITIONS'] || process.env['PERF_CONDITIONS'].split(';').includes(name));
    for (const { command, home, env } of conditions) for (let i = 0; i < 2; i += 1) await launch(command, await home(), { ...quick.env, ...env });

    const requestsBefore = model.requests().length;
    const samples = new Map<string, Launch[]>(conditions.map(({ name }) => [name, []]));
    const random = seededRandom(20261225);
    let order: Condition[] = [];
    for (let round = 0; round < rounds; round += 1) {
      if (round % 2 === 0) order = shuffled(conditions, random);
      else order.reverse();
      for (const { name, command, home, env } of order) samples.get(name)!.push(await launch(command, await home(), { ...quick.env, ...env }));
    }
    expect(model.requests()).toHaveLength(requestsBefore);
    const policyRequests = { quick: quick.policyRequests(), slow: slow.policyRequests() };

    const floorHome = await own();
    const floors: Record<string, Command> = {
      'node --version': { file: process.execPath, args: ['--version'] },
      'node -p': { file: process.execPath, args: ['-p', 'process.versions.node'] },
      'native --version': { file: native, args: ['--version'] },
      'npm --version': { file: process.execPath, args: [npmEntry, '--version'] },
    };
    const floorSamples = new Map(Object.keys(floors).map((name) => [name, [] as number[]]));
    for (let round = 0; round <= rounds; round += 1) {
      for (const [name, command] of Object.entries(floors)) {
        const value = await firstOutput(command, floorHome);
        if (round > 0) floorSamples.get(name)!.push(value);
      }
    }

    for (const [name, file] of Object.entries(JSON.parse(process.env['PERF_PRINTERS'] ?? '{}') as Record<string, string>)) {
      const values: number[] = [];
      for (let round = 0; round <= rounds; round += 1) {
        const value = await firstOutput({ file, args: [] }, floorHome);
        if (round > 0) values.push(value);
      }
      floorSamples.set(name, values);
    }
    const typing: Record<string, unknown> = {};
    if (process.env['PERF_USE'] !== undefined) {
      const files: [string, string][] = [['native', native], ...Object.entries(JSON.parse(process.env['PERF_USE']) as Record<string, string>)];
      const sent = new Map<string, { sent: number | null; view: string }[]>(files.map(([name]) => [name, []]));
      const blind = new Map<string, { sent: number | null; view: string }[]>(files.map(([name]) => [name, []]));
      const echoes = new Map<string, number[][]>(files.map(([name]) => [name, []]));
      const usageHome = await own();
      for (const [, file] of files) await launch({ file, args: [] }, usageHome, quick.env);
      for (let round = 0; round < rounds; round += 1) {
        for (const [name, file] of round % 2 === 0 ? files : files.toReversed()) {
          sent.get(name)!.push(await sendAtOnce({ file, args: [] }, usageHome, model, quick.env, true));
          blind.get(name)!.push(await sendAtOnce({ file, args: [] }, usageHome, model, quick.env, false));
          echoes.get(name)!.push(await typeWhileLoading({ file, args: [] }, usageHome, { ...quick.env, PERF_SLICES: join(out, `slices-${name}.jsonl`) }));
        }
      }
      for (const [name] of files) typing[name] = { sent: sent.get(name)!, blind: blind.get(name)!, echoes: echoes.get(name)! };
      await writeFile(join(out, 'usage.json'), JSON.stringify(typing));
    }

    const diagnosticHome = await own();
    const phases = process.env['PERF_PHASES_NATIVE'];
    for (let index = 0; phases !== undefined && index <= rounds; index += 1) {
      const row = await launch({ file: phases, args: [] }, await shared(), { ...quick.env, PERF_PHASES: join(out, 'phases.jsonl') });
      await appendFile(join(out, 'phases-outside.jsonl'), `${JSON.stringify(row)}\n`);
    }
    const profileDir = join(out, 'cpu');
    await mkdir(profileDir, { recursive: true });
    await launch(nativeCommand, diagnosticHome, quick.env);
    for (let index = 0; index < profiles; index += 1) {
      const trace = join(out, `trace-${index}.log`);
      await launch(nativeCommand, diagnosticHome, { ...quick.env, KIMI_STARTUP_TRACE: '1', KIMI_STARTUP_TRACE_LOG: trace });
      expect(await readFile(trace, 'utf8')).toContain('eventLoop:started');
      await launch(nativeCommand, diagnosticHome, { ...quick.env, NODE_OPTIONS: `--cpu-prof --cpu-prof-interval=200 --cpu-prof-dir=${profileDir}` });
    }

    const report = {
      platform: process.platform, arch: process.arch, node: process.version, commit: process.env['GITHUB_SHA'], run: process.env['GITHUB_RUN_ID'],
      cpu: cpus()[0]?.model, cores: cpus().length, load: loadavg(), rounds, policyRequests, trustAnswers, savedEvents: savedEvents?.length,
      environment: Object.fromEntries(Object.entries(launchEnv(floorHome, quick.env)).filter(([key]) => /^(KIMI_|CI$|GIT|TERM|NODE_|COLOR|NO_COLOR|FORCE_COLOR)/.test(key))),
      conditions: Object.fromEntries([...samples].map(([name, rows]) => [name, {
        ready: summary(rows.map((row) => row.ready)),
        shown: summary(rows.map((row) => row.shown)),
        full: summary(rows.map((row) => row.full)),
        firstByte: summary(rows.map((row) => row.firstByte)),
        exit: summary(rows.map((row) => row.exit)),
      }])),
      floors: Object.fromEntries([...floorSamples].map(([name, values]) => [name, summary(values)])),
    };
    await writeFile(join(out, 'startup.json'), `${JSON.stringify(report, null, 2)}\n`);
    const cell = ({ median, min, max }: ReturnType<typeof summary>) => `${median.toFixed(0)} (${min.toFixed(0)}–${max.toFixed(0)})`;
    const lines = [
      `### ${report.platform}-${report.arch}, ${report.cpu}, ${report.cores} cores, ${rounds} rounds`, '',
      '| condition | first byte | model shown | typed text shown | exit |', '|---|---|---|---|---|',
      ...Object.entries(report.conditions).map(([name, row]) => `| ${name} | ${cell(row.firstByte)} | ${cell(row.shown)} | ${cell(row.ready)} | ${cell(row.exit)} |`), '',
      '| floor | version printed |', '|---|---|',
      ...Object.entries(report.floors).map(([name, row]) => `| ${name} | ${cell(row)} |`), '',
    ].join('\n');
    process.stdout.write(`${lines}\n`);
    if (process.env['GITHUB_STEP_SUMMARY']) await appendFile(process.env['GITHUB_STEP_SUMMARY'], lines);
  } finally {
    await Promise.all([model.close(), quick.close(), slow.close()]);
    for (const home of homes) await home.remove();
  }
});
