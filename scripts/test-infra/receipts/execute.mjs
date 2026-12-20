import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { git, read } from './inventory.mjs';

export const reporters = import.meta.dirname;

export async function execute(command, args, source, output, env, timeout = 12 * 60_000, cwd = process.cwd()) {
  if (!/^[a-zA-Z0-9-]+$/.test(source)) throw new Error('Invalid shard name');
  const name = join(output, source);
  const started = Date.now();
  mkdirSync(output, { recursive: true });
  const detached = process.platform !== 'win32';
  const child = spawn(command, args, {
    cwd, detached, stdio: 'inherit', env: {
      ...process.env, ...env, TEST_RECEIPT: name + '.jsonl', RECEIPT_SOURCE: source, RECEIPT_ROOT: process.cwd(),
    },
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    if (!child.pid) return;
    try {
      if (detached) process.kill(-child.pid, 'SIGKILL');
      else spawn('taskkill', ['/PID', String(child.pid), '/T', '/F']);
    } catch {
      console.warn('Worker already stopped');
    }
  }, timeout);
  const code = await new Promise(done => {
    child.on('error', () => done(-1));
    child.on('close', value => done(value ?? -1));
  });
  clearTimeout(timer);
  const row = { source, started, ended: Date.now(), timedOut, code };
  appendFileSync(join(output, 'commands.jsonl'), JSON.stringify(row) + '\n');
  console.log('Advisory receipt', row);
  return row;
}

export function batches(units, mode) {
  const early = new Set(units.filter(u => u.tier < 2).map(u => u.file));
  const files = new Map(units.map(u => [u.file, u]));
  return ['first', 'rest'].flatMap(group => {
    if (mode === 'first' && group === 'rest') return [];
    const batch = [...files.values()].filter(u => early.has(u.file) === (group === 'first'));
    return ['vitest', 'scripts', 'pi-tui', 'built'].flatMap(name => {
      const chosen = batch.filter(u => {
        if (u.runner === 'node') return name === u.project;
        return name === (u.file.includes('/test/reconnect/') ? 'built' : 'vitest');
      }).map(u => u.file);
      return chosen.length ? [{ group, name, files: chosen }] : [];
    });
  });
}

export async function runUnits(queue, output, stage, mode, shard = '1/1') {
  if (!['first', 'complete'].includes(mode) || !/^[1-9]\d*\/[1-9]\d*$/.test(shard)) throw new Error('Invalid run');
  const dir = resolve(output);
  const rows = [];
  const env = { RECEIPT_STAGE: stage, RECEIPT_TREE: git('write-tree').trim() };
  for (const batch of batches(queue.units, mode)) {
    const { group, name, files } = batch;
    const source = [stage, group, name, shard.split('/')[0]].join('-');
    if (files.some(file => file.startsWith('-') || file.includes('..') || file.startsWith('/'))) throw new Error('Unexpected test path');
    if (name !== 'vitest' && !shard.startsWith('1/')) continue;
    if (name === 'vitest' || name === 'built') {
      const flags = name === 'vitest' ? ['--shard=' + shard, '--passWithNoTests'] : [];
      if (mode === 'complete' && group === 'rest' && name === 'vitest') {
        flags.push('--exclude=**/test/reconnect/**');
      }
      const args = ['node_modules/vitest/vitest.mjs', 'run', ...flags, '--includeTaskLocation', '--reporter=' + join(reporters, 'record.mjs')];
      if (process.env.RECEIPT_WORKERS) args.push('--maxWorkers=' + process.env.RECEIPT_WORKERS);
      const options = name === 'built' ? { ...env, TESTKIT_CLI_BUILD: 'dist' } : env;
      rows.push(await execute(process.execPath, [...args, ...files], source, dir, options));
    } else {
      const cwd = name === 'pi-tui' ? resolve('packages/pi-tui') : process.cwd();
      const args = ['--test', '--test-reporter=' + join(reporters, 'node.mjs'), ...files.map(file => resolve(file))];
      rows.push(await execute(process.execPath, args, source, dir, { ...env, RECEIPT_PROJECT: name }, 6 * 60_000, cwd));
    }
  }
  return rows;
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [plan, output, stage, mode, shard] = process.argv.slice(2);
  await runUnits(read(plan), output, stage, mode, shard);
}
