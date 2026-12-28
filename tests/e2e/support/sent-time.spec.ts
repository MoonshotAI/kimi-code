import { expect, test } from '@playwright/test';

import { clockTime, sentAtMatches, showsClockTime } from './sent-time';

const at = (hours: number, minutes: number, seconds = 0, day = 1): number => new Date(2030, 0, day, hours, minutes, seconds).getTime();

test('accepts the minute a message was sent in, a minute either side, and nothing else', () => {
  expect(sentAtMatches('09:13', at(9, 13, 5), at(9, 13, 9))).toBe(true);
  expect(sentAtMatches('09:14', at(9, 13, 50), at(9, 13, 55))).toBe(true);
  expect(sentAtMatches('13:09', at(9, 13, 5), at(9, 13, 9))).toBe(false);
  expect(sentAtMatches('09:16', at(9, 13, 5), at(9, 13, 9))).toBe(false);
});

test('accepts a message sent just before midnight and shown just after it', () => {
  expect(sentAtMatches('23:59', at(23, 59, 50), at(0, 0, 4, 2))).toBe(true);
  expect(sentAtMatches('00:00', at(23, 59, 50), at(0, 0, 4, 2))).toBe(true);
  expect(sentAtMatches('12:00', at(23, 59, 50), at(0, 0, 4, 2))).toBe(false);
});

test('reads the time on a 24-hour clock and leaves labels with a date to other checks', () => {
  expect(clockTime(at(15, 7))).toBe('15:07');
  expect(clockTime(at(0, 5))).toBe('00:05');
  expect(showsClockTime('15:07')).toBe(true);
  expect(showsClockTime('Yesterday 23:59')).toBe(false);
  expect(showsClockTime('2030-01-01 10:05')).toBe(false);
  expect(showsClockTime('3:07 PM')).toBe(false);
});
