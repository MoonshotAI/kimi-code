import assert from 'node:assert/strict';
import { test } from 'node:test';

import { compareCounts } from './ratchet.mjs';
import { countAccessorGets, countRouteEngineAccess, formatReport, isCheckedFile } from './route-engine-access.mjs';

const FILE = 'packages/kap-server/src/routes/prompts.ts';

await test('isCheckedFile looks only at KAP route sources', () => {
  assert.equal(isCheckedFile(FILE), true);
  assert.equal(isCheckedFile('packages/kap-server/src/routes/nested/admin.ts'), true);
  assert.equal(isCheckedFile('packages/kap-server/src/services/conversation/conversationFold.ts'), false);
  assert.equal(isCheckedFile('packages/kap-server/src/transport/ws/v1/taskState.ts'), false);
  assert.equal(isCheckedFile('packages/kap-server/test/routes/prompts.test.ts'), false);
  assert.equal(isCheckedFile('packages/kap-server/src/routes/types.d.ts'), false);
  assert.equal(isCheckedFile('packages/kap-server/src/routes/README.md'), false);
});

await test('accessor.get counts on any receiver and across line breaks', () => {
  const text = [
    'const sessions = core.accessor.get(ISessionService);',
    'const loop = agent.accessor.get(IAgentLoop);',
    'const meta = resolved.handle.accessor.get(ISessionMetadata);',
    'const gate = accessor.get(ISessionRunGate);',
    'const chained = session.accessor',
    '  .get(IWorkspaceRoots)',
    '  .list();',
  ].join('\n');
  assert.equal(countAccessorGets(text), 5);
});

await test('other lookups do not count', () => {
  const text = [
    'const value = map.get(key);',
    'const header = request.headers.get("x-kimi");',
    'const accessorGetter = makeAccessor();',
    'const item = sessionAccessor.get(id);',
    'const fromScope = scope.accessors.get(id);',
  ].join('\n');
  assert.equal(countAccessorGets(text), 0);
});

await test('counts are kept per route file and skip files without calls', () => {
  assert.deepEqual(
    countRouteEngineAccess([
      { file: FILE, text: 'core.accessor.get(A); core.accessor.get(B);' },
      { file: 'packages/kap-server/src/routes/meta.ts', text: 'export const version = 1;' },
      { file: 'packages/kap-server/src/services/hosts/hostProviders.ts', text: 'core.accessor.get(A);' },
    ]),
    { 'accessor-get': { [FILE]: 2 } },
  );
});

await test('a new call fails with the service alternative, and a removed one asks to lower the baseline', () => {
  const baseline = { 'accessor-get': { [FILE]: 12 } };
  const added = formatReport(compareCounts(baseline, { 'accessor-get': { [FILE]: 13 } })).join('\n');
  assert.match(added, /packages\/kap-server\/src\/routes\/prompts\.ts: 12 → 13 accessor\.get\(\) calls/);
  assert.match(added, /put the logic in a service or operation/);
  const removed = formatReport(compareCounts(baseline, { 'accessor-get': { [FILE]: 4 } })).join('\n');
  assert.match(removed, /allows more accessor\.get\(\) calls than the routes make/);
  assert.deepEqual(formatReport(compareCounts(baseline, baseline)), []);
});
