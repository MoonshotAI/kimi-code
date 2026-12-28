#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '../..');
const INTERRUPTS = new Set(['SIGINT', 'SIGTERM', 'SIGHUP']);

export function commandsOf(script) {
  return script.split('&&').map((command) => command.trim());
}

export function runAll(commands, run) {
  const failed = [];
  for (const command of commands) {
    const { status, signal } = run(command);
    if (INTERRUPTS.has(signal)) return { failed, interrupted: command };
    if (status !== 0) failed.push(command);
  }
  return { failed };
}

export function summary(name, commands, { failed, interrupted }) {
  if (interrupted !== undefined) return `✗ ${name}: interrupted during \`${interrupted}\``;
  if (failed.length === 0) return `✓ ${name}: ${commands.length} checks passed`;
  return [
    `✗ ${name}: ${failed.length} of ${commands.length} checks failed. Each one is explained above; rerun one with:`,
    ...failed.map((command) => `  ${command}`),
  ].join('\n');
}

export function main(args, root = ROOT) {
  const [name] = args;
  const script = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts?.[name];
  if (args.length !== 1 || script === undefined) {
    process.stderr.write('✗ run-all: pass the name of one package.json script that joins its checks with &&. `pnpm lint` takes no arguments.\n');
    return 2;
  }
  const commands = commandsOf(script);
  const result = runAll(commands, (command) => spawnSync(command, { cwd: root, shell: true, stdio: 'inherit' }));
  const passed = result.failed.length === 0 && result.interrupted === undefined;
  (passed ? process.stdout : process.stderr).write(`${summary(name, commands, result)}\n`);
  return passed ? 0 : 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = main(process.argv.slice(2));
}
