import { mkdir, realpath, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const dist = fileURLToPath(new URL('./dist', import.meta.url));
await mkdir(dist, { recursive: true });

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with ${result.status}`);
}

if (process.platform === 'darwin') {
  const nodeInclude = join(dirname(await realpath(process.execPath)), '..', 'include', 'node');
  for (const arch of ['arm64', 'x86_64']) {
    run('xcrun', [
      'clang++', '-std=c++17', '-O2', '-fobjc-arc', '-bundle', '-undefined', 'dynamic_lookup',
      '-target', `${arch}-apple-macosx12.0`, '-DNAPI_VERSION=8', '-I', nodeInclude,
      '-framework', 'Foundation', '-framework', 'Network',
      'macos/probe.mm', '-o', `dist/local-network-probe-${arch}.node`,
    ]);
  }
  run('lipo', [
    '-create', '-output', 'dist/local-network-probe.node',
    'dist/local-network-probe-arm64.node', 'dist/local-network-probe-x86_64.node',
  ]);
  await rm(`${dist}/local-network-probe-arm64.node`);
  await rm(`${dist}/local-network-probe-x86_64.node`);
}
