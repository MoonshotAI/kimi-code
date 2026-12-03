import assert from 'node:assert/strict';
import { test } from 'node:test';

import { countOptouts, formatReport, isCheckedFile, OPTOUTS } from './cache-check-optouts.mjs';
import { compareCounts } from './ratchet.mjs';

const FILE = 'tests/scenarios/conversation.test.ts';

function countIn(text) {
  return countOptouts([{ file: FILE, text }]);
}

await test('isCheckedFile looks at test sources and skips the testkit that defines the calls', () => {
  assert.equal(isCheckedFile(FILE), true);
  assert.equal(isCheckedFile('tests/scenarios/fixtures.ts'), true);
  assert.equal(isCheckedFile('tests/e2e/scenarios/cache/restart-keeps-the-prefix.spec.ts'), true);
  assert.equal(isCheckedFile('packages/testkit/test/kap.test.ts'), false);
  assert.equal(isCheckedFile('packages/testkit/src/kap/harness.ts'), false);
  assert.equal(isCheckedFile('packages/kap-server/src/server.ts'), false);
  assert.equal(isCheckedFile('scripts/checks/cache-check-optouts.test.mjs'), false);
  assert.equal(isCheckedFile('packages/klient/node_modules/x/test/a.test.ts'), false);
});

await test('every declaration counts per file, whatever object it is called on and whatever its reason', () => {
  assert.deepEqual(
    countIn(
      [
        "kap.skipRestartCheck('the test removes the provider from the configuration');",
        "server?.skipRestartCheck('');",
        "if (resumesImages) kap.expectRestartBreak(reason, { at: 'history' });",
      ].join('\n'),
    ),
    { skipRestartCheck: { [FILE]: 2 }, expectRestartBreak: { [FILE]: 1 } },
  );
});

await test('names that only contain a declaration do not count', () => {
  assert.deepEqual(
    countIn(['const { skipped, breaks } = kap.restartCheck;', 'autoskipRestartCheck();', 'expectRestartBreaks.push(entry);'].join('\n')),
    {},
  );
});

await test('a declaration added to the table counts without changing the check', () => {
  const optouts = [...OPTOUTS, { call: 'skipOtherCheck', what: 'a test that skips another check', instead: 'pass the other check' }];
  const counts = countOptouts([{ file: FILE, text: "kap.skipOtherCheck('the scenario ends offline');" }], optouts);
  assert.deepEqual(counts, { skipOtherCheck: { [FILE]: 1 } });
  const report = formatReport(compareCounts({}, counts), optouts).join('\n');
  assert.match(report, /skipOtherCheck\(\) in tests\/scenarios\/conversation\.test\.ts: 0 → 1 \(a test that skips another check\)/);
  assert.match(report, /instead: pass the other check/);
});

await test('a new opt-out fails with what to do instead, and a removed one asks to lower the baseline', () => {
  const baseline = { expectRestartBreak: { [FILE]: 1 } };
  const added = formatReport(compareCounts(baseline, { expectRestartBreak: { [FILE]: 2 } })).join('\n');
  assert.match(added, /expectRestartBreak\(\) in tests\/scenarios\/conversation\.test\.ts: 1 → 2 \(a KAP test that expects the request after the server restart to break the prompt cache\)/);
  assert.match(added, /instead: declare only a rewrite the product makes on purpose/);
  assert.match(added, /--update --allow-increase/);
  const removed = formatReport(compareCounts(baseline, {})).join('\n');
  assert.match(removed, /allows more opt-outs than the tests use/);
  assert.deepEqual(formatReport(compareCounts(baseline, baseline)), []);
});
