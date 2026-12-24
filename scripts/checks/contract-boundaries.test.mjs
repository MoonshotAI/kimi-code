import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  checkContractClosure,
  checkProtocolDirectory,
  checkTypeOnlyConsumers,
} from './contract-boundaries.mjs';

void test('contract closure accepts zod and local modules while rejecting engine and node runtime imports', () => {
  const sources = {
    'packages/agent-core-v2/src/kap/protocol/index.ts': [
      "export * from './session';",
      "export * from './pure';",
      "import type { ClientKind } from '@moonshot-ai/agent-core-v2';",
      'export type Anchor = ClientKind;',
    ].join('\n'),
    'packages/agent-core-v2/src/kap/protocol/session.ts': [
      "import { z } from 'zod';",
      "import { KEY_PATTERN } from './pure';",
      'export const s = z.string().regex(KEY_PATTERN);',
    ].join('\n'),
    'packages/agent-core-v2/src/kap/protocol/pure.ts': "import { z } from 'zod'; export const KEY_PATTERN = /^[a-z]+$/; export const p = z.string();",
  };
  const clean = checkContractClosure({
    readText: (file) => sources[file],
    resolveLocal: (_from, specifier) => `packages/agent-core-v2/src/kap/protocol/${specifier.slice(2)}.ts`,
  });
  assert.deepEqual(clean.findings, []);
  assert.equal(clean.visited.size, 3);

  const dirty = checkContractClosure({
    readText: (file) =>
      file.endsWith('session.ts')
        ? "import { isoDateTimeSchema } from '@moonshot-ai/agent-core-v2/_base/utils/isoDateTime'; export const s = isoDateTimeSchema;"
        : sources[file],
    resolveLocal: (_from, specifier) => `packages/agent-core-v2/src/kap/protocol/${specifier.slice(2)}.ts`,
  });
  assert.equal(dirty.findings.length, 1);
  assert.match(dirty.findings[0], /forbidden runtime import "@moonshot-ai\/agent-core-v2/);

  const product = checkContractClosure({
    readText: (file) =>
      file.endsWith('session.ts')
        ? "import { UI_PREFERENCE_KEY_PATTERN } from '@moonshot-ai/kimi-code-product/ui-preferences'; export const s = UI_PREFERENCE_KEY_PATTERN;"
        : sources[file],
    resolveLocal: (_from, specifier) => `packages/agent-core-v2/src/kap/protocol/${specifier.slice(2)}.ts`,
  });
  assert.equal(product.findings.length, 1);
  assert.match(product.findings[0], /forbidden runtime import "@moonshot-ai\/kimi-code-product\/ui-preferences"/);
});

void test('protocol directory rejects fastify and node imports even before they are re-exported', () => {
  const findings = checkProtocolDirectory({
    files: ['packages/agent-core-v2/src/kap/protocol/bad.ts'],
    readText: () => "import { readFileSync } from 'node:fs'; export const x = readFileSync;",
  });
  assert.equal(findings.length, 1);
  assert.match(findings[0], /pure protocol directory/);
});

void test('protocol directory rejects engine imports even when they are type-only', () => {
  const sources = {
    'packages/agent-core-v2/src/kap/protocol/typed.ts': "import type { HookEventType } from '@moonshot-ai/agent-core-v2'; export type E = HookEventType;",
    'packages/agent-core-v2/src/kap/protocol/deep.ts': "import type { PluginTrustLevel } from '@moonshot-ai/agent-core-v2/features/plugin/plugin'; export type T = PluginTrustLevel;",
    'packages/agent-core-v2/src/kap/protocol/alias.ts': "import type { Scope } from '#/_base/di/scope'; export type A = Scope;",
    'packages/agent-core-v2/src/kap/protocol/parent.ts': "import type { Turn } from '../events/turn'; export type P = Turn;",
    'packages/agent-core-v2/src/kap/protocol/other.ts': "import type { Shape } from 'some-types'; import { z } from 'zod'; import { p } from './pure'; export const s = z.string(); export type S = Shape; export const q = p;",
  };
  const findings = checkProtocolDirectory({ files: Object.keys(sources), readText: (file) => sources[file] });
  assert.equal(findings.length, 4);
  assert.ok(findings.every((line) => line.includes('does not depend on the engine')));
  assert.ok(findings.some((line) => line.startsWith('packages/agent-core-v2/src/kap/protocol/alias.ts')));
  assert.ok(findings.some((line) => line.startsWith('packages/agent-core-v2/src/kap/protocol/parent.ts')));
  assert.ok(findings.some((line) => line.startsWith('packages/agent-core-v2/src/kap/protocol/typed.ts')));
  assert.ok(findings.some((line) => line.startsWith('packages/agent-core-v2/src/kap/protocol/deep.ts')));
});

void test('browser and SDK consumers may only import kap-server types and keep it out of runtime dependencies', () => {
  const findings = checkTypeOnlyConsumers({
    files: ['apps/desktop/src/renderer/core/api/daemon/wire.ts', 'packages/klient/src/contract/good.ts'],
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
