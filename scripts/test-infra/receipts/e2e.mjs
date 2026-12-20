import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { execute, reporters } from './execute.mjs';
import { digest, git, read } from './inventory.mjs';

const identity = row => JSON.stringify([row.project, row.file, row.id]);
const signature = rows => digest(rows.map(identity).toSorted());

export function partition(tests, queue, os) {
  const files = new Set(queue.e2e.filter(r => r.os === os && r.tier < 2).map(r => JSON.stringify([r.project, r.file])));
  const first = [];
  const rest = [];
  for (const row of tests) {
    (files.has(JSON.stringify([row.project, row.file])) ? first : rest).push(row);
  }
  return { first, rest };
}

export function testList(tests) {
  const lines = [];
  for (const test of tests) {
    for (const path of new Set([test.file, test.location])) {
      const parts = ['[' + test.project + ']', path, ...test.names];
      if (parts.some(p => /[›\r\n]/.test(p) || p.trim() !== p)) throw new Error('Unsafe test list');
      lines.push(parts.join(' › '));
    }
  }
  return lines.join('\n') + '\n';
}

export function orderedRuns(queue, platform, args, list, temp) {
  const tests = list(args);
  const { first, rest } = partition(tests, queue, platform);
  const original = [{ name: first.length ? 'first' : 'rest', args, count: tests.length, signature: signature(tests) }];
  if (!first.length || !rest.length) return original;
  if (new Set(tests.map(identity)).size !== tests.length) throw new Error('Repeated identities');
  return Object.entries({ first, rest }).map(([name, rows]) => {
    const file = join(temp, name + '.txt');
    writeFileSync(file, testList(rows));
    const filtered = [...args.filter(a => !a.startsWith('--shard=')), '--test-list=' + file];
    if (signature(list(filtered)) !== signature(rows)) throw new Error('Native test list changed');
    return { name, args: filtered, count: rows.length, signature: signature(rows) };
  });
}

export async function runE2E(queue, output, stage, source, report, mode = 'complete') {
  const cwd = resolve('tests/e2e');
  const dir = resolve(output);
  const temp = mkdtempSync(join(tmpdir(), 'e2e-order-'));
  const cli = createRequire(join(cwd, 'package.json')).resolve('@playwright/test/cli');
  const reporter = '--reporter=' + join(reporters, 'playwright.mjs');
  const env = { RECEIPT_STAGE: stage, RECEIPT_TREE: git('write-tree').trim(), TESTKIT_CLI_BUILD: 'dist' };
  if (report.platform !== process.platform || !report.projects.length || report.projects.some(p => !/^[\w-]+$/.test(p))) throw new Error('Wrong worker');
  const args = report.projects.map(p => '--project=' + p);
  if (report.shard) args.push('--shard=' + report.shard.current + '/' + report.shard.total);
  let index = 0;
  function list(flags) {
    const path = join(temp, 'list-' + index++ + '.jsonl');
    execFileSync(process.execPath, [cli, 'test', ...flags, '--list', reporter], {
      cwd, stdio: 'inherit', timeout: 90_000,
      env: { ...process.env, ...env, RECEIPT_SOURCE: source, TEST_RECEIPT: path },
    });
    const rows = readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    if (rows.at(-1)?.reason !== 'passed' || !rows[1]?.expected?.length) throw new Error('Missing collection');
    return rows[1].expected;
  }
  try {
    const started = Date.now();
    let runs;
    try {
      runs = mode === 'baseline' ? [{ name: 'baseline', args }] : orderedRuns(queue, process.platform, args, list, temp);
    } catch {
      console.warn('Order unavailable. Retaining the original complete shard.');
      runs = [{ name: 'fallback', args }];
    }
    const plan = { source, started, ready: Date.now(), runs: runs.map(({ name, count, signature }) => ({ name, count, signature })) };
    const results = [];
    for (const run of runs) {
      if (mode === 'list' || (mode === 'first' && run.name === 'rest')) continue;
      const id = stage + '-' + source + '-' + run.name;
      const remaining = Math.max(1, started + 52 * 60_000 - Date.now());
      const row = await execute(process.execPath, [cli, 'test', ...run.args, reporter], id, dir, env, remaining, cwd);
      results.push(row);
    }
    return { ...plan, results };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [input, output, stage, source, catalog, mode] = process.argv.slice(2);
  const report = read(catalog).reports.find(r => r.source === source);
  const result = await runE2E(read(input), output, stage, source, report, mode);
  writeFileSync(join(output, stage + '-' + source + '.json'), JSON.stringify(result) + '\n');
}
