import { expect, test } from '@playwright/test';

import { hasTaskAbove } from './tui-evidence';

test('can navigate back to the task above a previous selection after the list reorders', () => {
  expect(hasTaskAbove([
    '┌─ Tasks [all] ─────────────┐┌─ Detail ──────┐',
    '│  bash-2  failed Compile…  ││Task ID: bash-1│',
    '│❯ bash-1  killed Watch…    ││Status: killed │',
  ])).toBe(true);
});

test('does not move up from the first task or mistake the detail pane for another task', () => {
  expect(hasTaskAbove([
    '┌─ Tasks [all] ─────────────┐┌─ Detail ──────┐',
    '│❯ bash-2  failed Compile…  ││Task ID: bash-2│',
    '│  bash-1  killed Watch…    ││Status: failed │',
  ])).toBe(false);
  expect(hasTaskAbove(['│  bash-1  killed Watch…    ││❯ bash-2       │'])).toBe(false);
});
