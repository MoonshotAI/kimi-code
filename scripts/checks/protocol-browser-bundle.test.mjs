import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { bundleForBrowser, formatReport } from './protocol-browser-bundle.mjs';

async function bundle(files) {
  const dir = mkdtempSync(join(tmpdir(), 'kimi-protocol-bundle-test-'));
  try {
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(dir, name), text);
    }
    return await bundleForBrowser(join(dir, 'index.ts'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

await test('a protocol made of its own files bundles with nothing left to import', async () => {
  const { external, bytes } = await bundle({
    'index.ts': "export * from './session';\n",
    'session.ts': 'export const SESSION_KINDS: readonly string[] = ["main", "child"];\n',
  });
  assert.deepEqual(external, []);
  assert.ok(bytes > 0);
});

await test('a Node module imported by a protocol file is reported', async () => {
  const { external } = await bundle({
    'index.ts': "export * from './session';\n",
    'session.ts': "import { readFileSync } from 'node:fs';\nexport const read = readFileSync;\n",
  });
  assert.deepEqual(external, ['node:fs']);
});

await test('a module loaded on demand is reported too', async () => {
  const { external } = await bundle({
    'index.ts': "export const load = () => import('node:path');\n",
  });
  assert.deepEqual(external, ['node:path']);
});

await test('a type-only import leaves nothing to load', async () => {
  const { external } = await bundle({
    'index.ts': "import type { Stats } from 'node:fs';\nexport type FileStats = Stats;\nexport const KIND = 'file';\n",
  });
  assert.deepEqual(external, []);
});

await test('the report names what is left and stays empty for a clean bundle', () => {
  assert.deepEqual(formatReport([]), []);
  const report = formatReport(['node:fs', 'node:path']);
  assert.match(report[0], /^✗ protocol-browser-bundle: .*"node:fs", "node:path"$/);
  assert.match(report[1], /^ {2}Why: /);
  assert.match(report[2], /^ {2}What to do: /);
});
