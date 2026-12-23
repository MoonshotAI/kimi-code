import { expect, test } from '@playwright/test';

import { checkActionArguments } from '../support/scenario';
import type { ToolExpectation } from '../support/verbs';

const command = { name: 'Bash', target: 'printf rea%s dy', status: 'done' } as const;
const line = 'one line of printable ASCII';
const bashOnly = 'only for Bash';
const invalid: readonly [string, unknown, string][] = [
  ['command echo', { ...command, output: 'printf' }, 'part of the command'],
  ['empty line', { ...command, output: '' }, line],
  ['second line', { ...command, output: 'rea\ndy' }, line],
  ['leading space', { ...command, output: ' ready' }, line],
  ['trailing space', { ...command, output: 'ready ' }, line],
  ['terminal control', { ...command, output: 'ready\x1b' }, line],
  ['non-ASCII output', { ...command, output: '完成' }, line],
  ['unobserved running command', { ...command, status: 'running' }, 'only together with output'],
  ['rejected command', { ...command, status: 'rejected', output: 'ready' }, 'it never ran'],
  ['running edit', { name: 'Edit', target: 'b.txt', status: 'running', output: 'ready' }, bashOnly],
  ['finished edit', { name: 'Edit', target: 'b.txt', status: 'done', output: 'ready' }, bashOnly],
  ['wait with command output', { name: 'TaskOutput', status: 'running', output: 'ready' }, bashOnly],
];

for (const [label, value, reason] of invalid) {
  test(`expectTool rejects ${label} before dispatch`, () => {
    expect(() => checkActionArguments('expectTool', [value])).toThrow(reason);
  });
}

test('expectTool accepts observable commands, file tools and waits after validation errors', () => {
  const valid: ToolExpectation[] = [
    { ...command, output: 'ready' },
    { ...command, status: 'running', output: 'ready' },
    { ...command, status: 'failed', output: 'failed' },
    { ...command, status: 'rejected' },
    { name: 'Read', target: 'b.txt', status: 'done' },
    { name: 'TaskOutput', status: 'running' },
    { name: 'TaskOutput', status: 'done', outcome: 'finished' },
  ];
  for (const input of valid) expect(() => checkActionArguments('expectTool', [input])).not.toThrow();
});
