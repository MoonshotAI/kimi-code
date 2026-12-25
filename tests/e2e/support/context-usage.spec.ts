import { expect, test } from '@playwright/test';

import { figureMatches, usageMismatch } from './context-usage';

test('reads a token figure as a rounded count in thousands of either size', () => {
  expect(figureMatches('13.8k', 14_131)).toBe(true);
  expect(figureMatches('14.1k', 14_131)).toBe(true);
  expect(figureMatches('256k', 262_144)).toBe(true);
  expect(figureMatches('812', 812)).toBe(true);
  expect(figureMatches('813', 812)).toBe(false);
  expect(figureMatches('13.8k', 28_262)).toBe(false);
  expect(figureMatches('21.6k', 14_131)).toBe(false);
  expect(figureMatches('1.2M', 1_258_291)).toBe(true);
  expect(figureMatches('about 14k', 14_000)).toBe(false);
});

test('accepts the shown share only when it follows from the shown figures', () => {
  expect(usageMismatch({ used: '13.8k', max: '256k', percent: 6 }, 14_131, 262_144)).toBeUndefined();
  expect(usageMismatch({ used: '13.8k', max: '256k', percent: 1 }, 14_131, 262_144)).toContain('shows 1%');
  expect(usageMismatch({ used: '13.8k', max: '256k', percent: 60 }, 14_131, 262_144)).toContain('shows 60%');
  expect(usageMismatch({ used: '27.6k', max: '256k', percent: 11 }, 14_131, 262_144)).toContain('27.6k used instead of 14131');
  expect(usageMismatch({ used: '13.8k', max: '0', percent: 6 }, 14_131, 262_144)).toContain('window');
  expect(usageMismatch({ used: '13.8k', max: '128k', percent: 11 }, 14_131, 262_144)).toContain('instead of the 262144 tokens');
});
