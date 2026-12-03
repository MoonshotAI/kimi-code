import assert from 'node:assert/strict';
import { test } from 'node:test';

import { countOptouts, formatReport, isCheckedFile, OPTOUTS } from './cache-check-optouts.mjs';
import { compareCounts } from './ratchet.mjs';

const FILE = 'packages/agent-core-v2/test/agent/loop/loop.test.ts';

function countIn(text) {
  return countOptouts([{ file: FILE, text }]);
}

await test('isCheckedFile looks at test sources and skips the harness that defines the calls', () => {
  assert.equal(isCheckedFile(FILE), true);
  assert.equal(isCheckedFile('packages/agent-core-v2/test/agent/task/stubs.ts'), true);
  assert.equal(isCheckedFile('tests/e2e/scenarios/cache/resume.e2e.ts'), true);
  assert.equal(isCheckedFile('packages/agent-core-v2/test/harness/agent.ts'), false);
  assert.equal(isCheckedFile('packages/agent-core-v2/src/agent/loop/loopService.ts'), false);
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
});

await test('names that only contain a declaration do not count', () => {
  assert.deepEqual(
    countIn(
      [
        'const reason = ctx.resumeCheckSkipReason;',
        'autoskipResumeCheck();',
        'expectResumeBreaks.push(entry);',
        'await ctx.expectResumeMatches();',
      ].join('\n'),
    ),
    {},
  );
});

await test('a declaration added to the table counts without changing the check', () => {
  const optouts = [...OPTOUTS, { call: 'skipRestartCheck', what: 'a scenario that skips the restart check', instead: 'restart after the scenario' }];
  const counts = countOptouts([{ file: 'tests/e2e/scenarios/cache/a.e2e.ts', text: "harness.skipRestartCheck('the scenario ends offline');" }], optouts);
  assert.deepEqual(counts, { skipRestartCheck: { 'tests/e2e/scenarios/cache/a.e2e.ts': 1 } });
  const report = formatReport(compareCounts({}, counts), optouts).join('\n');
  assert.match(report, /skipRestartCheck\(\) in tests\/e2e\/scenarios\/cache\/a\.e2e\.ts: 0 → 1 \(a scenario that skips the restart check\)/);
  assert.match(report, /instead: restart after the scenario/);
});

await test('a new opt-out fails with what to do instead, and a removed one asks to lower the baseline', () => {
  const baseline = { skipResumeCheck: { [FILE]: 1 } };
  const added = formatReport(compareCounts(baseline, { skipResumeCheck: { [FILE]: 2 } })).join('\n');
  assert.match(added, /skipResumeCheck\(\) in packages\/agent-core-v2\/test\/agent\/loop\/loop\.test\.ts: 1 → 2/);
  assert.match(added, /instead: leave the agent able to send a request/);
  assert.match(added, /--update --allow-increase/);
  const removed = formatReport(compareCounts(baseline, {})).join('\n');
  assert.match(removed, /allows more opt-outs than the tests use/);
  assert.deepEqual(formatReport(compareCounts(baseline, baseline)), []);
});
