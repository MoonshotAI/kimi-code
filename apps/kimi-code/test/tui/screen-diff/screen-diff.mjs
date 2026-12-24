import { spawn, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';

const TOOL_DIR = import.meta.dirname;
const REPO = resolve(TOOL_DIR, '../../../../..');
const APP = join(REPO, 'apps/kimi-code');
const TOOL_PATH = relative(REPO, TOOL_DIR);
const TOOL_FILES = ['scenarios.ts', 'screens.capture.ts', 'vitest.config.ts', 'screen-diff.mjs'];
const HOSTS = ['main', 'alt', 'dom'];
const MAX_FRAMES_SHOWN = 30;
const MAX_ROWS_SHOWN = 8;
const BLANK = [' ', 1, ''];
const TEXT = ['a string', (value) => typeof value === 'string'];
const RANGE = [
  '[from, to]',
  (value) => Array.isArray(value) && value.length === 2 && value.every(Number.isInteger),
];
const EXPECTATION_KEYS = {
  scenario: TEXT,
  why: TEXT,
  hosts: [
    `a list out of ${HOSTS.join(', ')}`,
    (value) => Array.isArray(value) && value.every((host) => HOSTS.includes(host)),
  ],
  widths: [
    'a list of column counts',
    (value) => Array.isArray(value) && value.every(Number.isInteger),
  ],
  label: TEXT,
  rows: RANGE,
  columns: RANGE,
  text: TEXT,
};
const USAGE = `Usage: node ${TOOL_PATH}/screen-diff.mjs --base <git ref | checkout directory> [options]

Plays the same transcript scenarios in the base checkout and in this one at 80, 120 and 40 columns, and compares
every cell: characters, width, colors, attributes and link target. The tool files are copied into the base while it
runs, so both sides play the same scenarios, and put back when it ends or is stopped. Rows count from the top of the
scrollback on main and from the top of the screen on alt and dom.

  --base <ref|dir>   a git ref, exported to a temporary directory and installed there, or an installed checkout
  --hosts <list>     comma-separated, out of main (TuiMainScreen), alt (TuiAltScreen) and dom (TuiDomScreen);
                     default main,alt
  --scenario <name>  play one scenario only
  --expect <file>    a JSON array of intended differences, each {"scenario", "why"} narrowed by any of "hosts",
                     "widths", "label", "rows": [from, to], "columns": [from, to] and "text" (in the base or new
                     row); differences they cover pass, and an entry that covers none fails
  --keep             keep the exported base checkout`;

class Failure extends Error {}

const cleanups = [];
const children = new Set();

function onExit(cleanup) {
  cleanups.push(cleanup);
}

function cleanUp() {
  while (cleanups.length > 0) cleanups.pop()();
}

for (const [signal, code] of [
  ['SIGINT', 130],
  ['SIGTERM', 143],
]) {
  process.once(signal, () => {
    process.stderr.write(`✗ screen-diff: stopped by ${signal}\n`);
    for (const child of children) child.kill('SIGTERM');
    cleanUp();
    process.exit(code);
  });
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
  if (result.status !== 0) {
    throw new Failure(
      `${command} ${args.join(' ')} exited with ${result.status}\n${result.stderr ?? ''}${result.stdout ?? ''}`.trimEnd(),
    );
  }
  return result.stdout;
}

function exportBase(ref, keep) {
  const sha = run('git', ['-C', REPO, 'rev-parse', '--verify', `${ref}^{commit}`]).trim();
  const dir = mkdtempSync(join(tmpdir(), `screen-diff-${sha.slice(0, 10)}-`));
  const cleanup = () =>
    keep ? process.stdout.write(`… kept ${dir}\n`) : rmSync(dir, { recursive: true, force: true });
  try {
    process.stdout.write(`… exporting ${ref} (${sha.slice(0, 10)}) to ${dir}\n`);
    const archive = join(dir, 'base.tar');
    run('git', ['-C', REPO, 'archive', '--output', archive, sha]);
    run('tar', ['-xf', archive, '-C', dir]);
    rmSync(archive);
    process.stdout.write('… installing its dependencies\n');
    const offline = spawnSync('pnpm', ['install', '--frozen-lockfile', '--offline'], {
      cwd: dir,
      encoding: 'utf8',
    });
    if (offline.status !== 0) run('pnpm', ['install', '--frozen-lockfile'], { cwd: dir });
  } catch (error) {
    cleanup();
    throw error;
  }
  return { dir, cleanup };
}

function placeTool(dir) {
  if (realpathSync(dir) === realpathSync(REPO)) return;
  const target = join(dir, TOOL_PATH);
  const created = mkdirSync(target, { recursive: true });
  const previous = TOOL_FILES.map((file) => {
    const path = join(target, file);
    return { path, bytes: existsSync(path) ? readFileSync(path) : undefined };
  });
  onExit(() => {
    for (const { path, bytes } of previous) {
      if (bytes === undefined) rmSync(path, { force: true });
      else writeFileSync(path, bytes);
    }
    if (created !== undefined) rmSync(created, { recursive: true, force: true });
  });
  for (const file of TOOL_FILES) copyFileSync(join(TOOL_DIR, file), join(target, file));
}

function capture(dir, out, options) {
  const env = {
    ...process.env,
    SCREEN_DIFF_OUT: out,
    SCREEN_DIFF_HOSTS: options.hosts,
    TZ: 'UTC',
    LANG: 'en_US.UTF-8',
    LC_ALL: 'en_US.UTF-8',
    TERM: 'xterm-256color',
  };
  for (const key of ['TERM_PROGRAM', 'TERM_PROGRAM_VERSION', 'TMUX', 'STY', 'COLORTERM'])
    delete env[key];
  if (options.scenario !== undefined) env.SCREEN_DIFF_SCENARIO = options.scenario;
  const config = join(relative(APP, TOOL_DIR), 'vitest.config.ts');
  return new Promise((done) => {
    const child = spawn('npx', ['vitest', 'run', '--config', config], {
      cwd: join(dir, 'apps/kimi-code'),
      env,
    });
    children.add(child);
    child.on('exit', () => children.delete(child));
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('error', (error) => done({ dir, code: -1, output: String(error) }));
    child.on('close', (code) => done({ dir, code, output }));
  });
}

function load(path) {
  const { rows, frames } = JSON.parse(gunzipSync(readFileSync(path)).toString('utf8'));
  return new Map(Object.entries(frames).map(([key, ids]) => [key, ids.map((id) => rows[id])]));
}

function decodeRow(text) {
  if (text === undefined) return [];
  const [chars, widths, runs] = JSON.parse(text);
  const styles = runs.flatMap(([style, count]) => Array.from({ length: count }, () => style));
  return chars.map((value, index) => [value, Number(widths[index]), styles[index]]);
}

function rowText(row) {
  return row
    .map((cell) => cell[0])
    .join('')
    .trimEnd();
}

function diffFrame(base, next) {
  const diffs = [];
  for (let y = 0; y < Math.max(base.length, next.length); y++) {
    if (base[y] === next[y]) continue;
    const baseRow = decodeRow(base[y]);
    const nextRow = decodeRow(next[y]);
    const texts = { baseText: rowText(baseRow), nextText: rowText(nextRow) };
    for (let x = 0; x < Math.max(baseRow.length, nextRow.length); x++) {
      const before = baseRow[x] ?? BLANK;
      const after = nextRow[x] ?? BLANK;
      if (before.some((value, index) => value !== after[index]))
        diffs.push({ y, x, before, after, ...texts });
    }
  }
  return diffs;
}

function within(range, value) {
  return range === undefined || (value >= range[0] && value <= range[1]);
}

function covers(expectation, frame, diff) {
  return (
    expectation.scenario === frame.scenario &&
    (expectation.hosts === undefined || expectation.hosts.includes(frame.host)) &&
    (expectation.widths === undefined || expectation.widths.includes(frame.width)) &&
    (expectation.label === undefined || expectation.label === frame.label) &&
    within(expectation.rows, diff.y) &&
    within(expectation.columns, diff.x) &&
    (expectation.text === undefined ||
      diff.baseText.includes(expectation.text) ||
      diff.nextText.includes(expectation.text))
  );
}

function describeCell([chars, width, style]) {
  return `${JSON.stringify(chars)}${width === 1 ? '' : ` width ${width}`} ${style || 'default'}`;
}

function columnChanges(diffs) {
  const spans = [];
  for (const { x, before, after } of diffs) {
    const styleOnly = before[0] === after[0] && before[1] === after[1];
    const change = styleOnly
      ? `${before[2] || 'default'} → ${after[2] || 'default'}`
      : `${describeCell(before)} → ${describeCell(after)}`;
    const last = spans.at(-1);
    if (styleOnly && last?.styleOnly && last.change === change && last.to === x - 1) last.to = x;
    else spans.push({ from: x, to: x, change, styleOnly });
  }
  return spans.map(
    ({ from, to, change }) =>
      `      ${from === to ? `col ${from}` : `cols ${from}-${to}`}  ${change}`,
  );
}

function formatFrame(key, diffs) {
  const rows = [...new Set(diffs.map((diff) => diff.y))];
  const lines = [`✗ ${key}: ${diffs.length} cell(s) differ in ${rows.length} row(s)`];
  for (const y of rows.slice(0, MAX_ROWS_SHOWN)) {
    const inRow = diffs.filter((diff) => diff.y === y);
    lines.push(
      `    row ${y}`,
      `      base │${inRow[0].baseText}`,
      `      new  │${inRow[0].nextText}`,
      ...columnChanges(inRow),
    );
  }
  if (rows.length > MAX_ROWS_SHOWN) lines.push(`    … ${rows.length - MAX_ROWS_SHOWN} more row(s)`);
  return lines;
}

function compare(baseFrames, nextFrames, expectations) {
  const lines = [];
  const used = new Set();
  let differing = 0;
  let expectedCells = 0;
  const keys = [...new Set([...baseFrames.keys(), ...nextFrames.keys()])];
  for (const key of keys) {
    const base = baseFrames.get(key);
    const next = nextFrames.get(key);
    if (base === undefined || next === undefined) {
      differing++;
      lines.push(`✗ ${key}: captured only in the ${base === undefined ? 'new' : 'base'} checkout`);
      continue;
    }
    const [scenario, host, width, label] = key.split(' | ');
    const frame = { scenario, host, width: Number(width), label };
    const unexpected = diffFrame(base, next).filter((diff) => {
      const covering = expectations.flatMap((expectation, index) =>
        covers(expectation, frame, diff) ? [index] : [],
      );
      if (covering.length === 0) return true;
      for (const index of covering) used.add(index);
      expectedCells++;
      return false;
    });
    if (unexpected.length === 0) continue;
    differing++;
    if (differing <= MAX_FRAMES_SHOWN) lines.push(...formatFrame(key, unexpected));
  }
  if (differing > MAX_FRAMES_SHOWN)
    lines.push(`… ${differing - MAX_FRAMES_SHOWN} more frame(s) differ`);
  const unused = expectations.filter((_, index) => !used.has(index));
  for (const expectation of unused)
    lines.push(`✗ expected difference not seen: ${JSON.stringify(expectation)}`);
  return { lines, frames: keys.length, differing, expectedCells, unused: unused.length };
}

function expectationProblem(entry) {
  if (typeof entry?.scenario !== 'string' || typeof entry.why !== 'string')
    return 'needs a scenario and a why';
  for (const [key, value] of Object.entries(entry)) {
    if (!Object.hasOwn(EXPECTATION_KEYS, key))
      return `has an unknown key "${key}"; the keys are ${Object.keys(EXPECTATION_KEYS).join(', ')}`;
    const [shape, valid] = EXPECTATION_KEYS[key];
    if (!valid(value)) return `needs "${key}" to be ${shape}`;
  }
  return undefined;
}

function readExpectations(path) {
  if (path === undefined) return [];
  const list = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(list)) throw new Failure(`${path} must hold a JSON array`);
  for (const entry of list) {
    const problem = expectationProblem(entry);
    if (problem !== undefined)
      throw new Failure(`an entry in ${path} ${problem}: ${JSON.stringify(entry)}`);
  }
  return list;
}

async function main() {
  const { values } = parseArgs({
    options: {
      base: { type: 'string' },
      hosts: { type: 'string', default: 'main,alt' },
      scenario: { type: 'string' },
      expect: { type: 'string' },
      keep: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help || values.base === undefined) {
    process.stdout.write(`${USAGE}\n`);
    return values.help ? 0 : 2;
  }
  const hosts = values.hosts.split(',');
  const unknown = hosts.filter((host) => !HOSTS.includes(host));
  if (unknown.length > 0)
    throw new Failure(`unknown host ${unknown.join(', ')}; choose from ${HOSTS.join(', ')}`);
  const expectations = readExpectations(values.expect);
  const base = existsSync(values.base)
    ? { dir: resolve(values.base), cleanup: () => {} }
    : exportBase(values.base, values.keep);
  onExit(base.cleanup);
  const work = mkdtempSync(join(tmpdir(), 'screen-diff-frames-'));
  onExit(() => rmSync(work, { recursive: true, force: true }));
  placeTool(base.dir);
  process.stdout.write(`… playing scenarios on ${hosts.join(', ')} in ${base.dir} and ${REPO}\n`);
  const options = { hosts: hosts.join(','), scenario: values.scenario };
  const runs = await Promise.all([
    capture(base.dir, join(work, 'base.json.gz'), options),
    capture(REPO, join(work, 'new.json.gz'), options),
  ]);
  for (const result of runs) {
    if (result.code !== 0)
      throw new Failure(`the scenarios failed in ${result.dir}\n${result.output.slice(-6000)}`);
  }
  const report = compare(
    load(join(work, 'base.json.gz')),
    load(join(work, 'new.json.gz')),
    expectations,
  );
  if (report.lines.length > 0) process.stdout.write(`${report.lines.join('\n')}\n`);
  const expected =
    report.expectedCells > 0 ? `; ${report.expectedCells} cell(s) differ as expected` : '';
  if (report.differing > 0 || report.unused > 0) {
    process.stdout.write(
      `✗ screen-diff: ${report.differing} of ${report.frames} frame(s) differ${expected}\n`,
    );
    return 1;
  }
  const verdict =
    report.expectedCells > 0 ? 'show no unexpected difference' : 'match cell for cell';
  process.stdout.write(`✓ screen-diff: ${report.frames} frame(s) ${verdict}${expected}\n`);
  return 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  process.stderr.write(
    `✗ screen-diff: ${error instanceof Failure ? error.message : error.stack}\n`,
  );
  process.exitCode = 2;
} finally {
  cleanUp();
}
