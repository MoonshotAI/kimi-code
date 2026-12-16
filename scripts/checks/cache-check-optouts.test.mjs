import assert from 'node:assert/strict';
import { test } from 'node:test';

import { countOptouts, formatReport, isCheckedFile, OPTOUTS } from './cache-check-optouts.mjs';
import { compareCounts } from './ratchet.mjs';

const FILE = 'packages/agent-core-v2/test/agent/loop/loop.test.ts';
const KAP_FILE = 'tests/scenarios/conversation.test.ts';

function countIn(text, file = FILE) {
  return countOptouts([{ file, text }]);
}

await test('isCheckedFile looks at test sources and skips the harness and the testkit that define the calls', () => {
  assert.equal(isCheckedFile(FILE), true);
  assert.equal(isCheckedFile('packages/agent-core-v2/test/features/task/stubs.ts'), true);
  assert.equal(isCheckedFile('tests/e2e/scenarios/cache/resume.e2e.ts'), true);
  assert.equal(isCheckedFile('tests/e2e/scenarios/cache/restart-keeps-the-prefix.spec.ts'), true);
  assert.equal(isCheckedFile(KAP_FILE), true);
  assert.equal(isCheckedFile('tests/scenarios/fixtures.ts'), true);
  assert.equal(isCheckedFile('packages/agent-core-v2/test/harness/agent.ts'), false);
  assert.equal(isCheckedFile('packages/agent-core-v2/src/agent/loop/loopService.ts'), false);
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
        "ctx.skipResumeCheck('the stub is bound to the live session');",
        "local.skipResumeCheck('');",
        "agent?.skipResumeCheck(reason);",
        "if (deferred) ctx.expectResumeBreak('the result gains a header only after a resume');",
      ].join('\n'),
    ),
    { skipResumeCheck: { [FILE]: 3 }, expectResumeBreak: { [FILE]: 1 } },
  );
  assert.deepEqual(
    countIn(
      [
        "kap.skipRestartCheck('the test removes the provider from the configuration');",
        "server?.skipRestartCheck('');",
        "if (resumesImages) kap.expectRestartBreak(reason, { at: 'history' });",
      ].join('\n'),
      KAP_FILE,
    ),
    { skipRestartCheck: { [KAP_FILE]: 2 }, expectRestartBreak: { [KAP_FILE]: 1 } },
  );
  const sequences = 'packages/agent-core-v2/test/integration/conversation/randomSequences/knownBugs.ts';
  assert.deepEqual(
    countIn(
      [
        'const excludeKnownBug = (bug: KnownBug): KnownBug => bug;',
        "export const UNDO_KEEPS_TURN_REMINDERS = excludeKnownBug({ issue: '084', title: 'undo keeps the reminders' });",
        "export const OTHER = excludeKnownBug({ issue: '099', title: 'another bug' });",
      ].join('\n'),
      sequences,
    ),
    { excludeKnownBug: { [sequences]: 2 } },
  );
});

await test('names that only contain a declaration do not count', () => {
  assert.deepEqual(
    countIn(
      [
        'const reason = ctx.resumeCheckSkipReason;',
        'autoskipResumeCheck();',
        'expectResumeBreaks.push(entry);',
        'await ctx.expectResumeMatches();',
        'const { skipped, breaks } = kap.restartCheck;',
        'autoskipRestartCheck();',
        'expectRestartBreaks.push(entry);',
      ].join('\n'),
    ),
    {},
  );
});

await test('a declaration added to the table counts without changing the check', () => {
  const optouts = [...OPTOUTS, { call: 'skipOtherCheck', what: 'a test that skips another check', instead: 'pass the other check' }];
  const counts = countOptouts([{ file: 'tests/e2e/scenarios/cache/a.e2e.ts', text: "harness.skipOtherCheck('the scenario ends offline');" }], optouts);
  assert.deepEqual(counts, { skipOtherCheck: { 'tests/e2e/scenarios/cache/a.e2e.ts': 1 } });
  const report = formatReport(compareCounts({}, counts), optouts).join('\n');
  assert.match(report, /skipOtherCheck\(\) in tests\/e2e\/scenarios\/cache\/a\.e2e\.ts: 0 → 1 \(a test that skips another check\)/);
  assert.match(report, /instead: pass the other check/);
});

await test('a new opt-out fails with what to do instead, and a removed one asks to lower the baseline', () => {
  const baseline = { skipResumeCheck: { [FILE]: 1 }, expectRestartBreak: { [KAP_FILE]: 1 } };
  const added = formatReport(compareCounts(baseline, { skipResumeCheck: { [FILE]: 2 }, expectRestartBreak: { [KAP_FILE]: 2 } })).join('\n');
  assert.match(added, /skipResumeCheck\(\) in packages\/agent-core-v2\/test\/agent\/loop\/loop\.test\.ts: 1 → 2/);
  assert.match(added, /instead: leave the agent able to send a request/);
  assert.match(added, /expectRestartBreak\(\) in tests\/scenarios\/conversation\.test\.ts: 1 → 2 \(a KAP test that expects the request after the server restart to break the prompt cache\)/);
  assert.match(added, /instead: declare only a rewrite the product makes on purpose/);
  assert.match(added, /--update --allow-increase/);
  const removed = formatReport(compareCounts(baseline, {})).join('\n');
  assert.match(removed, /allows more opt-outs than the tests use/);
  assert.deepEqual(formatReport(compareCounts(baseline, baseline)), []);
});
