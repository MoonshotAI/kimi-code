import assert from 'node:assert/strict';
import { test } from 'node:test';

import { expectProblems } from './e2e-expect-messages.mjs';

const FILE = 'tests/e2e/scenarios/shell/run-command.spec.ts';

await test('accepts assertions that describe what they check in Chinese', () => {
  const text = [
    "expect(model.requests('main'), '重启后没有重发：主通道只有一个请求').toHaveLength(1);",
    "expect.soft(reply, `回复里有${name}`).toContain('x');",
    "await expect.poll(() => site.saves, { message: '点了保存，站点收到一次', timeout: 5_000 }).toBe(1);",
  ].join('\n');
  assert.deepEqual(expectProblems(FILE, text), []);
});

await test('reports an assertion without a description, with its line', () => {
  assert.deepEqual(expectProblems(FILE, "const a = 1;\nexpect(a).toBe(1);\n"), [
    `${FILE}:2: expect() has no description; give it a second argument in Chinese that says what the user-visible result is`,
  ]);
});

await test('reports expect.soft and expect.poll without a description', () => {
  const problems = expectProblems(FILE, 'expect.soft(a).toBe(1);\nawait expect.poll(() => a, { timeout: 1 }).toBe(1);\nawait expect.poll(() => a).toBe(1);\n');
  assert.deepEqual(
    problems.map((problem) => problem.slice(0, problem.indexOf(';'))),
    [`${FILE}:1: expect.soft() has no description`, `${FILE}:2: expect.poll() has no description`, `${FILE}:3: expect.poll() has no description`],
  );
});

await test('reports a description that is a variable or not Chinese', () => {
  assert.deepEqual(expectProblems(FILE, "expect(a, sent).toBe(1);\nexpect(a, 'only one request').toBe(1);\n"), [
    `${FILE}:1: expect() takes its description as a string literal, so a reader sees it without running the scenario`,
    `${FILE}:2: expect() describes the check in Chinese, like the rest of the report, got "only one request"`,
  ]);
});

await test('leaves asymmetric matchers and other calls alone', () => {
  assert.deepEqual(expectProblems(FILE, "expect(a, '中文').toEqual(expect.objectContaining({ b: expect.any(String) }));\nexpectReply('x');\n"), []);
});
