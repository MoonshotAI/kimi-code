import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, it, onTestFinished } from 'vitest';

import { readKimiDeviceId } from '../src/identity';
import { KIMI_BUSINESS_ID_CACHE_FILENAME } from '../src/token-identity';
import { createTempWorkDir, spawnInlineWorkers } from './helpers';

const worker = `
  import fs from 'node:fs';
  import { syncBuiltinESMExports } from 'node:module';
  import { join } from 'node:path';

  const home = process.env.KIMI_CODE_HOME;
  const id = process.env.KIMI_WORKER_ID;
  const { createKimiDeviceId } = await import(process.env.IDENTITY_MODULE);
  const { cacheBusinessId } = await import(process.env.CACHE_MODULE);
  const mkdir = fs.mkdirSync;
  fs.mkdirSync = (path, ...args) => {
    if (path === home) {
      fs.mkdirSync = mkdir;
      syncBuiltinESMExports();
      fs.writeFileSync(join(home, 'ready-' + id), '');
      const other = join(home, 'ready-' + (1 - Number(id)));
      const deadline = Date.now() + 10000;
      const gate = new Int32Array(new SharedArrayBuffer(4));
      while (!fs.existsSync(other)) {
        if (Date.now() > deadline) throw new Error('other client did not reach its first write');
        Atomics.wait(gate, 0, 0, 5);
      }
    }
    return mkdir(path, ...args);
  };
  syncBuiltinESMExports();
  if (process.env.IDENTITY_CASE === 'device') {
    const launches = [];
    const device = createKimiDeviceId(home, { onFirstLaunch: value => launches.push(value) });
    console.log(JSON.stringify({ device, launches }));
  } else {
    await cacheBusinessId(home, 'user-' + id, id === '0' ? 'business' : '');
  }
`;

async function concurrentWrites(scenario: 'device' | 'workspace', empty = false) {
  const dir = await createTempWorkDir();
  onTestFinished(dir.cleanup);
  if (empty) await writeFile(join(dir.path, 'device_id'), '  \n');
  const workers = await spawnInlineWorkers({
    count: 2,
    inlineScript: worker,
    tmpDir: dir.path,
    shareDir: dir.path,
    env: {
      IDENTITY_CASE: scenario,
      IDENTITY_MODULE: new URL('../src/identity.ts', import.meta.url).href,
      CACHE_MODULE: new URL('../src/token-identity.ts', import.meta.url).href,
    },
  });
  for (const w of workers) expect(w.exitCode, w.stderr).toBe(0);
  return { home: dir.path, workers };
}

it.each(['missing', 'empty'])('two clients share one first launch when the device file is %s', async (state) => {
  const { home, workers } = await concurrentWrites('device', state === 'empty');
  const results = workers.map(w => JSON.parse(w.stdout) as { device: string; launches: string[] });
  const device = readKimiDeviceId(home);
  expect(device).toEqual(expect.any(String));
  expect(results.map(r => r.device)).toEqual([device, device]);
  expect(results.flatMap(r => r.launches)).toEqual([device]);
});

it('two clients caching different workspace identities keep both entries', async () => {
  const { home } = await concurrentWrites('workspace');
  const data = await readFile(join(home, KIMI_BUSINESS_ID_CACHE_FILENAME), 'utf8');
  expect(JSON.parse(data)).toEqual({ version: 1, businessIds: { 'user-0': 'business', 'user-1': '' } });
});
