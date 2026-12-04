import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadsPreset, presetProblems } from './test-preset.mjs';

const PRESET = "import { useIsolatedTestProcess } from '@moonshot-ai/testkit/vitest/preset';\n\nuseIsolatedTestProcess();\n";
const files = {
  'packages/a/test/setup.ts': PRESET,
  'packages/b/test/setup.ts': "import { useIsolatedTestProcess } from '@moonshot-ai/testkit/vitest/preset';\n\nuseIsolatedTestProcess({ set: { KIMI_LOG_LEVEL: 'off' } });\n",
  'packages/d/test/setup.ts': "import { useIsolatedTestProcess } from '@moonshot-ai/testkit/vitest';\n\nuseIsolatedTestProcess();\n",
  'packages/e/test/setup.ts': "import { useIsolatedTestProcess } from '@moonshot-ai/testkit/vitest/preset';\nimport {\n  useKimiServices,\n} from '@moonshot-ai/testkit/vitest';\nimport type { KapFixtures } from '@moonshot-ai/testkit/vitest';\n\nuseIsolatedTestProcess();\nuseKimiServices();\n",
  'packages/c/test/setup.ts': "import { cleanup } from '@testing-library/react';\n",
  'packages/f/test/setup.ts': "import { useIsolatedTestProcess } from '@moonshot-ai/testkit/vitest/preset';\nimport type { KapFixtures } from '@moonshot-ai/testkit/vitest';\n\nuseIsolatedTestProcess();\n",
};
const readText = (file) => files[file];
const project = (name, setupFiles) => ({ name, root: `packages/${name}`, setupFiles });

await test('recognizes a setup file that imports the preset and calls it at the top level', () => {
  assert.equal(loadsPreset(PRESET), true);
  assert.equal(loadsPreset("import { useIsolatedTestProcess } from '#/vitest/preset';\n\nuseIsolatedTestProcess();\n"), true);
  assert.equal(loadsPreset("import { useIsolatedTestProcess } from '@moonshot-ai/testkit/vitest/preset';\n"), false);
  assert.equal(loadsPreset("import { useIsolatedTestProcess } from './local';\n\nuseIsolatedTestProcess();\n"), false);
  assert.equal(loadsPreset('useIsolatedTestProcess();\n'), false);
});

await test('accepts projects whose setup files load the preset, among other setup files', () => {
  assert.deepEqual(presetProblems([project('a', ['packages/a/test/setup.ts']), project('b', ['packages/c/test/setup.ts', 'packages/b/test/setup.ts'])], [], readText), []);
});

await test('reports a project without setup files and one whose setup files skip the preset, once each', () => {
  const c = project('c', ['packages/c/test/setup.ts']);
  assert.deepEqual(presetProblems([project('none', []), c, c], [], readText), [
    'none (packages/none) has no setupFiles, so nothing calls useIsolatedTestProcess()',
    'c (packages/c) has setupFiles packages/c/test/setup.ts, but none of them imports useIsolatedTestProcess from @moonshot-ai/testkit/vitest/preset and calls it',
  ]);
});

await test('reports a setup file that imports the full vitest entry, which drags the KAP harness into every test file, once per project', () => {
  assert.equal(loadsPreset(files['packages/d/test/setup.ts']), false);
  assert.equal(loadsPreset("import { useIsolatedTestProcess } from '#/vitest/index';\n\nuseIsolatedTestProcess();\n"), false);
  assert.equal(loadsPreset(files['packages/e/test/setup.ts']), true);
  const fullEntry = (name) =>
    `${name} (packages/${name}) imports the full @moonshot-ai/testkit/vitest entry in packages/${name}/test/setup.ts; a setup file runs before every test file, so import useIsolatedTestProcess from @moonshot-ai/testkit/vitest/preset (#/vitest/preset inside testkit) and leave the full entry, which also loads the KAP harness, the fake model and their dependencies, to the test files that use them`;
  assert.deepEqual(presetProblems([project('d', ['packages/c/test/setup.ts', 'packages/d/test/setup.ts']), project('e', ['packages/e/test/setup.ts'])], [], readText), [fullEntry('d'), fullEntry('e')]);
});

await test('accepts a setup file that takes only types from the full vitest entry, because type imports load nothing at run time', () => {
  assert.deepEqual(presetProblems([project('f', ['packages/f/test/setup.ts'])], [], readText), []);
});

await test('reports a setup file that does not exist as not loading the preset', () => {
  assert.equal(presetProblems([project('gone', ['packages/gone/test/setup.ts'])], [], readText).length, 1);
});

await test('accepts a listed exception and reports exceptions that are stale or have no reason', () => {
  const exceptions = [
    { project: 'none', reason: 'runs node:test' },
    { project: 'a', reason: 'was excepted before' },
    { project: 'missing', reason: 'no longer exists' },
    { project: 'none', reason: ' ' },
  ];
  assert.deepEqual(presetProblems([project('none', []), project('a', ['packages/a/test/setup.ts'])], exceptions, readText), [
    'a loads the preset now; remove its entry from scripts/checks/test-preset.json',
    'scripts/checks/test-preset.json lists missing, which no Vitest config defines; remove the entry',
    'scripts/checks/test-preset.json lists none without a reason',
  ]);
});
