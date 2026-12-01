import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = join(appRoot, 'rust', 'Cargo.toml');
const binaryName = process.platform === 'win32' ? 'kimi-superagent-host.exe' : 'kimi-superagent-host';
const target = `${process.platform}-${process.arch}`;

const build = spawnSync('cargo', ['build', '--release', '--manifest-path', manifest], {
  stdio: 'inherit',
});
if (build.status !== 0) {
  process.exit(build.status ?? 1);
}

const source = join(appRoot, 'rust', 'target', 'release', binaryName);
const destinationDir = join(appRoot, 'native', 'superagent-host', target);
mkdirSync(destinationDir, { recursive: true });
copyFileSync(source, join(destinationDir, binaryName));
process.stdout.write(`${join(destinationDir, binaryName)}\n`);
