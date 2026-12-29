import { expect, test } from '@playwright/test';

import { approvalRecords, screenOf } from './tui';
import { rowsSince } from './tui-evidence';

const ASKED = [' ◐ Bash (echo second)', ''];
const FIRST_TURN = [' ❯ Run the first check.', '', ' ● Bash (echo first)', '   Approved: Running: echo first', '', ' ● The first check passed.', ''];
const SECOND_TURN = [' ❯ Run the second check.', '', ' ● Bash (echo second)'];
const RECORD = '   Approved: Running: echo second';
const ANSWER = ['', ' ● The second check passed.'];

function found(rows: readonly string[], otherMessages: readonly string[] = []): number {
  return approvalRecords(screenOf(rowsSince(ASKED, rows), []), 'Approved: ', otherMessages);
}

test('a record of the turn before does not stand in for a missing one', () => {
  expect(found([...FIRST_TURN, ...SECOND_TURN, ...ANSWER])).toBe(0);
  expect(found([...FIRST_TURN, ...SECOND_TURN, RECORD, ...ANSWER])).toBe(1);
});

test('a message steered into the turn or sent after it does not hide the record above it', () => {
  const later = 'Run the third check too.';
  expect(found([...FIRST_TURN, ...SECOND_TURN, RECORD, ...ANSWER, '', ` ❯ ${later}`, '', ' ● Starting.'], [later])).toBe(1);
  expect(found([...FIRST_TURN, ...SECOND_TURN, ...ANSWER, '', ` ❯ ${later}`, '', ' ● Starting.'], [later])).toBe(0);
});
