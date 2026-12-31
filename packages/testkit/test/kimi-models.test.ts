import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { expect, it } from 'vitest';

import { KIMI_MODELS } from '#/model/kimi-models';

const REPOSITORY = join(import.meta.dirname, '../../..');

/** Where the product names a Kimi model in its code, and what makes the tests take that branch. */
const NAMED_IN_THE_PRODUCT: Readonly<Record<string, string>> = {
  'packages/agent-core-v2/src/agent/loop/subagentRestrictionPolicy.ts k3.1-pro': 'the default model of the end-to-end scenarios',
  'packages/agent-core-v2/src/agent/loop/subagentRestrictionPolicy.ts k3.1-pro-highspeed': 'the same branch as k3.1-pro',
  'packages/acp-server/src/model-catalog.ts kimi-for-coding': 'the unit tests of the model catalog; the model retires on 2027-01-12',
  'packages/node-sdk/src/kimi-code-model-provider.ts kimi-for-coding': 'a default and a provider name, no branch',
  'apps/desktop/src/renderer/core/lib/providerPresets.ts kimi-for-coding': 'the name of a provider, not of a model',
};

it('knows every Kimi model the product treats by name, and how the tests reach that code', async () => {
  const { stdout } = await promisify(execFile)('git', ['ls-files', '-z', 'packages/*/src/*', 'apps/*/src/*'], { cwd: REPOSITORY, maxBuffer: 64 * 1024 * 1024 });
  const files = stdout.split('\0').filter((file) => /\.(?:ts|tsx|vue)$/.test(file) && !file.startsWith('packages/testkit/') && !/\/testing\/|\.test\./.test(file));
  const known = new Set<string>(KIMI_MODELS.map((model) => model.id));
  const named = new Set<string>();
  for (const file of files) {
    const source = await readFile(join(REPOSITORY, file), 'utf8');
    for (const [, name = ''] of source.matchAll(/['"`](k\d[a-z\d.]*(?:-[a-z\d.]+)*|kimi-for-coding(?:-highspeed)?)['"`]/g)) {
      if (known.has(name) || /^k\d+(?:\.\d+)?(?:-|$)/.test(name)) named.add(`${file} ${name}`);
    }
  }

  const listed = Object.keys(NAMED_IN_THE_PRODUCT);
  expect(
    [...named].filter((entry) => !listed.includes(entry)),
    'The product code names a Kimi model that this list does not have. Its users take a path no other model takes: run at least one scenario on it (provider: kimiModelOptions(...)), then add the entry. A model the service has added also goes into KIMI_MODELS.',
  ).toEqual([]);
  expect(listed.filter((entry) => !named.has(entry)), 'These entries are no longer in the product code; remove them.').toEqual([]);
});
