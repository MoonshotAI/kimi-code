import { existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

function resolveProbeTarget(root, target) {
  const absolute = resolve(root, target);
  if (!absolute.startsWith(root)) {
    throw new Error(`probe target escapes the repository: ${target}`);
  }
  return absolute;
}

function packageDirOf(root, target) {
  let dir = dirname(target);
  while (dir.startsWith(root)) {
    if (existsSync(join(dir, 'package.json'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return root;
}

export function runTestProbe(root, probe) {
  const body = probe.slice('test:'.length);
  const separator = body.indexOf('#');
  if (separator === -1) throw new Error(`test probe needs <path>#<name>: ${probe}`);
  const path = body.slice(0, separator).trim();
  const name = body.slice(separator + 1).trim();
  const absolute = resolveProbeTarget(root, path);
  if (!existsSync(absolute)) return { ok: false, detail: `missing file ${path}` };
  const cwd = packageDirOf(root, absolute);
  const target = relative(cwd, absolute).split('\\').join('/');
  const result = Bun.spawnSync(['bun', 'test', '--isolate', '--test-name-pattern', name, target], {
    cwd,
  });
  const output = `${result.stdout.toString()}${result.stderr.toString()}`;
  if (result.exitCode !== 0) return { ok: false, detail: `test exited ${result.exitCode}` };
  if (!output.includes(name)) return { ok: false, detail: `test name never ran: ${name}` };
  const passed = /(\d+)\s+pass/.exec(output);
  if (passed && Number(passed[1]) === 0) return { ok: false, detail: 'zero tests passed' };
  return { ok: true, detail: passed ? `${passed[1]} pass` : 'pass' };
}

function runRipgrep(root, pattern, target) {
  const result = Bun.spawnSync(
    ['rg', '--no-config', '-n', '--no-messages', '-e', pattern, target],
    {
      cwd: root,
    },
  );
  if (result.exitCode === 0) {
    return { status: 'found', detail: result.stdout.toString().trim().split('\n')[0] };
  }
  if (result.exitCode === 1) return { status: 'absent', detail: '' };
  return { status: 'unavailable', detail: `rg exited ${result.exitCode}` };
}

export function runPatternProbe(root, probe, shouldExist) {
  const kind = shouldExist ? 'grep:' : 'absent:';
  const body = probe.slice(kind.length);
  const separator = body.lastIndexOf('@');
  if (separator === -1) throw new Error(`${kind} probe needs <pattern>@<path>: ${probe}`);
  const pattern = body.slice(0, separator).trim();
  const target = resolveProbeTarget(root, body.slice(separator + 1).trim());
  const hit = runRipgrep(root, pattern, target);
  if (hit.status === 'unavailable') {
    return { ok: false, detail: `probe could not run (${hit.detail})` };
  }
  if (hit.status === 'found') {
    return shouldExist
      ? { ok: true, detail: hit.detail }
      : { ok: false, detail: `pattern still present at ${hit.detail}` };
  }
  return shouldExist ? { ok: false, detail: 'pattern not found' } : { ok: true, detail: 'absent' };
}
