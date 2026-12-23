import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { changedTests, failureCard, LONGEST_COMMAND, selection } from './windows-changed-tests.mjs';

const RUN = 'https://github.com/example/repo/actions/runs/7';
const failed = { status: 'failed', platform: 'win32', failures: [{ project: 'kap-server', title: 'test/a.test.ts > reinstalls a plugin', status: 'failed', note: 'Error: EBUSY' }], errors: [] };

await test('runs each unit test file a push added or changed, once', () => {
  const changed = ['packages/core/test/b.test.ts', 'packages/core/test/a.e2e.ts', 'apps/kimi-code/test/tui/c.test.tsx', 'packages/core/src/index.ts', 'packages/core/test/helpers.ts', 'packages/core/test/__snapshots__/b.test.ts.snap'];
  assert.deepEqual(changedTests(changed, () => true), ['apps/kimi-code/test/tui/c.test.tsx', 'packages/core/test/a.e2e.ts', 'packages/core/test/b.test.ts']);
});

await test('runs the test file whose snapshot changed alone', () => {
  assert.deepEqual(changedTests(['packages/core/test/__snapshots__/b.test.ts.snap'], () => true), ['packages/core/test/b.test.ts']);
});

await test('leaves out deleted files and files no Vitest project collects', () => {
  const changed = ['packages/core/test/gone.test.ts', 'packages/pi-tui/test/editor.test.ts', 'tests/e2e/self-test/a.test.ts', 'tests/scenarios/nightly/b.test.ts', 'packages/testkit/test-fixtures/test/cleanup.test.ts'];
  assert.deepEqual(changedTests(changed, path => !path.includes('gone')), []);
  const root = fileURLToPath(new URL('../', import.meta.url));
  for (const dir of ['packages/pi-tui/test', 'packages/testkit/test-fixtures/test', 'tests/scenarios/nightly', 'tests/e2e/self-test']) assert.ok(readdirSync(`${root}${dir}`).length > 0, `${dir} moved, so the list of files left out is stale`);
});

await test('leaves a push to the nightly run when its paths cannot be passed to one Windows command', () => {
  assert.deepEqual(selection([]), { tests: '', summary: 'No unit test file changed.' });
  assert.equal(selection(['a.test.ts', 'b.test.ts']).tests, 'a.test.ts b.test.ts');
  const many = Array.from({ length: Math.ceil(LONGEST_COMMAND / 10) }, (_, index) => `t${index}.test.ts`);
  for (const tests of [many, ['a b.test.ts'], ['$(whoami).test.ts'], ['a&b.test.ts']]) {
    const { tests: selected, summary } = selection(tests);
    assert.equal(selected, '');
    assert.match(summary, /nightly run covers them/);
  }
});

await test('the card names the failed case, the commits of the push and the person who looks into it', () => {
  const text = JSON.stringify(failureCard({ results: [failed], commits: [{ sha: 'abcdef0123456789', subject: 'feat: change plugins (#77)', author: 'octocat' }], runUrl: RUN, triage: 'triage' }));
  for (const part of ['reinstalls a plugin（kap-server）：Error: EBUSY', 'abcdef012 feat: change plugins (#77)（octocat）', RUN, '@triage']) assert.ok(text.includes(part), part);
});

await test('the card says so when the job stopped before any test ran', () => {
  const text = JSON.stringify(failureCard({ results: [], commits: [], runUrl: RUN }));
  assert.match(text, /可能在开始跑测试之前就停了/);
  assert.doesNotMatch(text, /这次合入的提交/);
});
