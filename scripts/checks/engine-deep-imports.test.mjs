import assert from 'node:assert/strict';
import { test } from 'node:test';

import { compareCounts } from './ratchet.mjs';
import { countDeepImports, formatReport, hostOfFile, isCheckedFile, isDeepImport, totalsByHost } from './engine-deep-imports.mjs';

const FILE = 'packages/kap-server/src/routes/sessions.ts';

function countIn(text, file = FILE) {
  return countDeepImports([{ file, text }]);
}

await test('isCheckedFile looks at host sources and skips the engine, tests and declarations', () => {
  assert.equal(isCheckedFile(FILE), true);
  assert.equal(isCheckedFile('apps/desktop/src/main/server/embedded-server.ts'), true);
  assert.equal(isCheckedFile('apps/desktop/src/renderer/App.vue'), true);
  assert.equal(isCheckedFile('packages/agent-core-v2/src/app/bootstrap.ts'), false);
  assert.equal(isCheckedFile('packages/kap-server/test/boot.test.ts'), false);
  assert.equal(isCheckedFile('packages/node-sdk/src/session.test.ts'), false);
  assert.equal(isCheckedFile('packages/node-sdk/src/types.d.ts'), false);
  assert.equal(isCheckedFile('packages/klient/node_modules/x/src/a.ts'), false);
  assert.equal(isCheckedFile('tests/scenarios/kap.test.ts'), false);
  assert.equal(isCheckedFile('scripts/checks/engine-deep-imports.mjs'), false);
});

await test('only internal paths of the engine are deep imports', () => {
  assert.equal(isDeepImport('@moonshot-ai/agent-core-v2/app/git/git'), true);
  assert.equal(isDeepImport('@moonshot-ai/agent-core-v2/_base/utils/workdir-slug'), true);
  assert.equal(isDeepImport('@moonshot-ai/agent-core-v2'), false);
  assert.equal(isDeepImport('@moonshot-ai/agent-core-v2/remote'), false);
  assert.equal(isDeepImport('@moonshot-ai/agent-core-v2/remote/server'), false);
  assert.equal(isDeepImport('@moonshot-ai/agent-core-v2/package.json'), false);
  assert.equal(isDeepImport('@moonshot-ai/agent-core-v2/remote/client'), true);
  assert.equal(isDeepImport('@moonshot-ai/agent-core-v2/protocol'), false);
  assert.equal(isDeepImport('@moonshot-ai/agent-core-v2/protocol/error-codes'), false);
  assert.equal(isDeepImport('@moonshot-ai/agent-core-v2/kap/protocol/error-codes'), true);
  assert.equal(isDeepImport('@moonshot-ai/agent-core-v2/protocols'), true);
  assert.equal(isDeepImport('@moonshot-ai/agent-core-v2-extra/app'), false);
  assert.equal(isDeepImport('@moonshot-ai/core/loop'), false);
});

await test('every import form counts once per statement, type-only included', () => {
  const text = [
    "import { bootstrap } from '@moonshot-ai/agent-core-v2';",
    "import { gitStatus } from '@moonshot-ai/agent-core-v2/app/git/git';",
    "import type { SessionMeta } from '@moonshot-ai/agent-core-v2/session/sessionMetadata/sessionMetaEvents';",
    "export { workdirSlug } from '@moonshot-ai/agent-core-v2/_base/utils/workdir-slug';",
    "export * from '@moonshot-ai/agent-core-v2/app/region/region';",
    "const lazy = await import('@moonshot-ai/agent-core-v2/features/providerCatalog/config/configSection');",
    "import { startExecServer } from '@moonshot-ai/agent-core-v2/remote/server';",
    "const name = '@moonshot-ai/agent-core-v2/not/an/import';",
  ].join('\n');
  assert.deepEqual(countIn(text), { 'deep-import': { [FILE]: 5 } });
});

await test('files outside the scan and files without deep imports leave no entry', () => {
  assert.deepEqual(countIn("import { bootstrap } from '@moonshot-ai/agent-core-v2';"), {});
  assert.deepEqual(countIn("import { x } from '@moonshot-ai/agent-core-v2/app/git/git';", 'packages/kap-server/test/git.test.ts'), {});
  assert.deepEqual(countIn("import { x } from '@moonshot-ai/agent-core-v2/app/git/git';", 'packages/agent-core-v2/src/index.ts'), {});
});

await test('totals group files by the app or package that hosts them', () => {
  assert.equal(hostOfFile(FILE), 'packages/kap-server');
  assert.equal(hostOfFile('apps/desktop/src/main/index.ts'), 'apps/desktop');
  assert.deepEqual(
    totalsByHost({
      'deep-import': {
        [FILE]: 3,
        'packages/kap-server/src/start.ts': 2,
        'apps/desktop/src/main/index.ts': 4,
      },
    }),
    { 'packages/kap-server': 5, 'apps/desktop': 4 },
  );
  assert.deepEqual(totalsByHost({}), {});
});

await test('a new deep import fails with the declared-entry alternative, and a removed one asks to lower the baseline', () => {
  const baseline = { 'deep-import': { [FILE]: 2 } };
  const added = formatReport(compareCounts(baseline, { 'deep-import': { [FILE]: 3 } })).join('\n');
  assert.match(added, /packages\/kap-server\/src\/routes\/sessions\.ts: 2 → 3/);
  assert.match(added, /import from `@moonshot-ai\/agent-core-v2`/);
  const removed = formatReport(compareCounts(baseline, {})).join('\n');
  assert.match(removed, /allows more internal-path imports than the code has/);
  assert.deepEqual(formatReport(compareCounts(baseline, baseline)), []);
});
