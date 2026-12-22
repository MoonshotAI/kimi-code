import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  checkContractClosure,
  checkProtocolDirectory,
  checkTypeOnlyConsumers,
} from './contract-boundaries.mjs';

void test('contract closure accepts zod and local modules while rejecting engine and node runtime imports', () => {
  const sources = {
    'packages/kap-server/src/contract.ts': [
      "export * from './protocol/session';",
      "export * from './protocol/pure';",
      "import type { ClientKind } from '@moonshot-ai/agent-core-v2';",
      'export type Anchor = ClientKind;',
    ].join('\n'),
    'packages/kap-server/src/protocol/session.ts': [
      "import { z } from 'zod';",
      "import { UI_PREFERENCE_KEY_PATTERN } from '@moonshot-ai/kimi-code-product/ui-preferences';",
      'export const s = z.string().regex(UI_PREFERENCE_KEY_PATTERN);',
    ].join('\n'),
    'packages/kap-server/src/protocol/pure.ts': "import { z } from 'zod'; export const p = z.string();",
  };
  const clean = checkContractClosure({
    readText: (file) => sources[file],
    resolveLocal: (_from, specifier) => `packages/kap-server/src/${specifier.slice(2)}.ts`,
  });
  assert.deepEqual(clean.findings, []);
  assert.equal(clean.visited.size, 3);

  const dirty = checkContractClosure({
    readText: (file) =>
      file.endsWith('session.ts')
        ? "import { isoDateTimeSchema } from '@moonshot-ai/agent-core-v2/_base/utils/isoDateTime'; export const s = isoDateTimeSchema;"
        : sources[file],
    resolveLocal: (_from, specifier) => `packages/kap-server/src/${specifier.slice(2)}.ts`,
  });
  assert.equal(dirty.findings.length, 1);
  assert.match(dirty.findings[0], /forbidden runtime import "@moonshot-ai\/agent-core-v2/);
});

void test('protocol directory rejects fastify and node imports even before they are re-exported', () => {
  const findings = checkProtocolDirectory({
    files: ['packages/kap-server/src/protocol/bad.ts'],
    readText: () => "import { readFileSync } from 'node:fs'; export const x = readFileSync;",
  });
  assert.equal(findings.length, 1);
  assert.match(findings[0], /pure protocol directory/);
});

void test('browser and SDK consumers may only import kap-server types and keep it out of runtime dependencies', () => {
  const findings = checkTypeOnlyConsumers({
    files: ['apps/desktop/packages/app-core/src/api/daemon/wire.ts', 'packages/klient/src/contract/good.ts'],
    readText: (file) =>
      file.includes('wire.ts')
        ? "export * from '@moonshot-ai/kap-server/contract';"
        : "import type { Session } from '@moonshot-ai/kap-server/contract'; export type S = Session;",
    readManifest: () => JSON.stringify({ dependencies: { '@moonshot-ai/kap-server': 'workspace:^' } }),
  });
  assert.equal(findings.length, 4);
  assert.ok(findings.some((line) => line.includes('import type / export type only')));
  assert.ok(findings.every((line) => !line.includes('good.ts')));
});
