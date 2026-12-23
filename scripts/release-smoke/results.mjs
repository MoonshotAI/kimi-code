import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const OUTPUT_TAIL = 40;

export function outputTail(text, lines = OUTPUT_TAIL) {
  return text.trimEnd().split(/\r?\n/).slice(-lines).join('\n');
}

export function needsShell(command, platform = process.platform) {
  return platform === 'win32' && (/\.(cmd|bat)$/i.test(command) || ['npm', 'pnpm'].includes(command));
}

export function shellArg(arg) {
  return /^[\w@%+=:,./\\-]+$/.test(arg) ? arg : `"${arg.replaceAll('"', '""')}"`;
}

export function run(command, args, options = {}) {
  const shell = needsShell(command);
  const result = spawnSync(shell ? [command, ...args].map(shellArg).join(' ') : command, shell ? [] : args, {
    cwd: options.cwd,
    env: options.env ?? { ...process.env, NODE_PATH: '' },
    encoding: 'utf8',
    shell,
    maxBuffer: 64 * 1024 * 1024,
  });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  if (result.error !== undefined) return { ok: false, output, note: `${command} could not start: ${result.error.message}` };
  if (result.status !== 0) return { ok: false, output, note: `${command} ${args.join(' ')} exited with ${result.status ?? result.signal}\n${outputTail(output)}` };
  return { ok: true, output, stdout: result.stdout, note: '' };
}

export function resultsOf({ project, platform, artifact, errors, checks }) {
  const failures = checks
    .filter((check) => !check.passed)
    .map((check) => ({ project, file: artifact.file ?? artifact.kind, title: check.title, status: 'failed', note: check.note }));
  return {
    suite: 'artifacts',
    platform,
    shard: null,
    status: errors.length + failures.length === 0 ? 'passed' : 'failed',
    artifact,
    ran: checks.length,
    errors,
    failures,
  };
}

export function report(results, file) {
  for (const failure of results.failures) console.log(`FAIL ${failure.title}: ${failure.note}`);
  for (const error of results.errors) console.error(`ERROR ${error}`);
  if (file === undefined) return;
  mkdirSync(dirname(resolve(file)), { recursive: true });
  writeFileSync(file, `${JSON.stringify(results, null, 2)}\n`);
}
