import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadsPreset, presetProblems } from './test-preset.mjs';

const PRESET = "import { useIsolatedTestProcess } from '@moonshot-ai/testkit/vitest';\n\nuseIsolatedTestProcess();\n";
const files = {
  'packages/a/test/setup.ts': PRESET,
  'packages/b/test/setup.ts': "import { useIsolatedTestProcess } from '@moonshot-ai/testkit/vitest';\n\nuseIsolatedTestProcess({ set: { KIMI_LOG_LEVEL: 'off' } });\n",
  'packages/c/test/setup.ts': "import { cleanup } from '@testing-library/react';\n",
};
const readText = (file) => files[file];
const project = (name, setupFiles) => ({ name, root: `packages/${name}`, setupFiles });

await test('recognizes a setup file that imports the preset and calls it at the top level', () => {
  assert.equal(loadsPreset(PRESET), true);
  assert.equal(loadsPreset("import { useIsolatedTestProcess } from '#/vitest/index';\n\nuseIsolatedTestProcess();\n"), true);
  assert.equal(loadsPreset("import { useIsolatedTestProcess } from '@moonshot-ai/testkit/vitest';\n"), false);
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
    'c (packages/c) has setupFiles packages/c/test/setup.ts, but none of them imports useIsolatedTestProcess from @moonshot-ai/testkit/vitest and calls it',
  ]);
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
