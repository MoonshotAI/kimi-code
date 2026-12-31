import assert from 'node:assert/strict';
import { test } from 'node:test';

import { directoryProblems, indexProblems, readCaseTable } from './e2e-readme.mjs';

const DIRECTORY = 'tests/e2e/scenarios/errors';
const readme = (rows, header = '| 场景 | 保障什么 | 来源 | 改动须知 |') =>
  ['# 出错与重试', '', '## 用例', '', header, '|---|---|---|---|', ...rows, '', '## 不在这里', '', '| `not-a-case` | x | #1 | y |'].join('\n');
const row = (name, source = '#5373') => `| \`${name}\` | 保障 | ${source} | 契约 |`;
const index = (names) => ['# 新 E2E', '', '## 目录', '', '| 目录 | 保障什么 |', '|---|---|', ...names.map((name) => `| [\`${name}/\`](scenarios/${name}/README.md) | x |`), '', '## 维护'].join('\n');

await test('accepts a README that lists every scenario of its directory once', () => {
  assert.deepEqual(directoryProblems(DIRECTORY, ['retry', 'stop'], readme([row('retry'), row('stop', '修 bug #5460（TUI）')])), []);
});

await test('lets the source stay empty or name no pull request', () => {
  assert.deepEqual(readCaseTable(readme([row('retry', ''), row('stop', '第一期')])).problems, []);
});

await test('reads only the rows of the case table', () => {
  assert.deepEqual(
    readCaseTable(readme([row('retry')])).rows.map((each) => each.name),
    ['retry'],
  );
});

await test('requires a README in every scenario directory', () => {
  assert.deepEqual(directoryProblems(DIRECTORY, ['retry'], undefined), [
    'tests/e2e/scenarios/errors/README.md is missing; every scenario directory needs one (see tests/e2e/README.md)',
  ]);
});

await test('reports a scenario missing from the table, a listed scenario without a file and a scenario listed twice', () => {
  assert.deepEqual(directoryProblems(DIRECTORY, ['retry', 'stop'], readme([row('retry'), row('retry'), row('gone')])), [
    'tests/e2e/scenarios/errors/README.md lists retry more than once',
    'tests/e2e/scenarios/errors/README.md lists gone, but tests/e2e/scenarios/errors/gone.spec.ts does not exist',
    'tests/e2e/scenarios/errors/stop.spec.ts is not in the case table of tests/e2e/scenarios/errors/README.md',
  ]);
});

await test('requires the case section, its columns, a file name in the first cell and every other cell filled', () => {
  assert.deepEqual(readCaseTable('# 出错与重试\n').problems, ['has no "## 用例" section']);
  assert.deepEqual(readCaseTable('## 用例\n\n没有表格\n').problems, ['the "## 用例" section has no table']);
  assert.deepEqual(readCaseTable(readme([row('retry')], '| 用例 | 说明 | 改动须知 | 备注 |')).problems, [
    'the first column of the case table must be "场景", got "用例"',
    'the case table needs a "保障什么" column',
  ]);
  assert.deepEqual(readCaseTable(readme(['| retry.spec.ts | 保障 | #1 | 契约 |', '| `retry` |  | #1 | 契约 |'])).problems, [
    'the first cell must be a scenario file name without .spec.ts in backticks: | retry.spec.ts | 保障 | #1 | 契约 |',
    'retry: every column except 来源 needs a value',
  ]);
});

await test('requires the index to link every scenario directory README once and nothing else', () => {
  assert.deepEqual(indexProblems(['errors', 'turn'], index(['errors', 'turn'])), []);
  assert.deepEqual(indexProblems(['errors', 'turn'], index(['errors', 'errors', 'gone'])), [
    'tests/e2e/README.md links scenarios/errors/README.md more than once',
    'tests/e2e/README.md links scenarios/gone/README.md, but there is no scenario directory gone',
    'tests/e2e/README.md does not link scenarios/turn/README.md in its "## 目录" table',
  ]);
  assert.deepEqual(indexProblems(['errors'], undefined), ['tests/e2e/README.md is missing']);
  assert.deepEqual(indexProblems(['errors'], '# 新 E2E\n'), ['tests/e2e/README.md has no "## 目录" section']);
});
