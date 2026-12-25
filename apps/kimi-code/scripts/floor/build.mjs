import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

import { run } from '../native/exec.mjs';
import { appRoot, nativeSeaConfigPath, SEA_SENTINEL_FUSE } from '../native/paths.mjs';
import { SEA_EXEC_ARGV } from '../native/sea-options.mjs';
import { wrapStartupSource } from '../native/startup-assets.mjs';

const tsdown = createRequire(import.meta.url).resolve('tsdown/run');
const here = import.meta.dirname;
const shipped = JSON.parse(await readFile(nativeSeaConfigPath(), 'utf8'));
const loader = resolve(here, '../native/startup-loader.cjs');

async function pack(name, main, assets) {
  const dir = resolve(appRoot, 'dist-floor', name);
  await mkdir(dir, { recursive: true });
  const config = resolve(dir, 'sea.json');
  const out = resolve(dir, 'kimi');
  await writeFile(config, JSON.stringify({ ...shipped, main, output: resolve(dir, 'blob'), assets }));
  await run(process.execPath, ['--experimental-sea-config', config]);
  await copyFile(process.execPath, out);
  await run(resolve(appRoot, 'node_modules/.bin/postject'), [out, 'NODE_SEA_BLOB', resolve(dir, 'blob'), '--sentinel-fuse', SEA_SENTINEL_FUSE]);
  console.log(`FLOOR ${name}: ${(await stat(out)).size} bytes`);
}

await pack('hello', resolve(here, 'hello.cjs'), {});
await pack('hello-all-assets', resolve(here, 'hello.cjs'), shipped.assets);
await pack('phases', resolve(here, 'phases-loader.cjs'), shipped.assets);

for (const entry of ['bare', 'input', 'early']) {
  await run(process.execPath, [tsdown, '--config', 'tsdown.native.config.ts'], { env: { ...process.env, FLOOR_ENTRY: entry } });
  const dir = resolve(appRoot, 'dist-floor', entry);
  const source = resolve(dir, 'startup.cjs');
  const cache = resolve(dir, 'startup.cache');
  const text = wrapStartupSource(await readFile(resolve(dir, 'main.cjs'), 'utf8'));
  await writeFile(source, text);
  await run(process.execPath, [...SEA_EXEC_ARGV, resolve(here, '../native/record-code-cache.cjs'), source, cache, 'startup-cache-model']);
  console.log(`FLOOR ${entry}: source ${Buffer.byteLength(text)} bytes, cache ${(await stat(cache)).size} bytes`);
  if (entry === 'early') {
    await pack('staged', resolve(here, 'staged-loader.cjs'), { ...shipped.assets, 'startup/early.cjs': source, 'startup/early.cache': cache });
    continue;
  }
  await pack(entry, loader, { ...shipped.assets, 'startup/main.cjs': source, 'startup/main.cache': cache });
}
