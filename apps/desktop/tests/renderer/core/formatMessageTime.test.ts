import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatMessageTime } from '../../../src/renderer/core/lib';

function shownAt(now: Date, sent: Date): string {
  vi.setSystemTime(now);
  return formatMessageTime(sent.toISOString(), 'Yesterday');
}

describe('the time shown next to a message', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    { name: 'today, first minute', now: new Date(2026, 6, 15, 23, 59), sent: new Date(2026, 6, 15, 0, 0), shown: '00:00' },
    { name: 'yesterday, minutes ago', now: new Date(2026, 6, 15, 0, 1), sent: new Date(2026, 6, 14, 23, 59), shown: 'Yesterday 23:59' },
    { name: 'yesterday, first minute', now: new Date(2026, 6, 15, 23, 59), sent: new Date(2026, 6, 14, 0, 0), shown: 'Yesterday 00:00' },
    { name: 'yesterday in the previous month', now: new Date(2026, 2, 1, 9, 0), sent: new Date(2026, 1, 28, 18, 5), shown: 'Yesterday 18:05' },
    { name: 'yesterday in the previous year', now: new Date(2027, 0, 1, 9, 0), sent: new Date(2026, 11, 31, 18, 5), shown: 'Yesterday 18:05' },
    { name: 'two days ago', now: new Date(2026, 6, 15, 0, 1), sent: new Date(2026, 6, 13, 23, 59), shown: '07-13 23:59' },
    { name: 'the same day of last month', now: new Date(2026, 6, 15, 9, 0), sent: new Date(2026, 5, 15, 9, 0), shown: '06-15 09:00' },
    { name: 'the same day of last year', now: new Date(2026, 6, 15, 9, 0), sent: new Date(2025, 6, 15, 9, 0), shown: '2025-07-15 09:00' },
  ])('$name reads $shown', ({ now, sent, shown }) => {
    expect(shownAt(now, sent)).toBe(shown);
  });
});
