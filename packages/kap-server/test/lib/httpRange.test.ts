import { describe, expect, it } from 'bun:test';

import { parseRangeHeader } from '../../src/lib/httpRange';

describe('parseRangeHeader', () => {
  it('accepts well-formed ranges', () => {
    expect(parseRangeHeader('bytes=0-4', 10)).toEqual({ start: 0, end: 4, length: 5 });
    expect(parseRangeHeader('bytes=5-', 10)).toEqual({ start: 5, end: 9, length: 5 });
    expect(parseRangeHeader('bytes=-3', 10)).toEqual({ start: 7, end: 9, length: 3 });
    expect(parseRangeHeader('bytes=0-99', 10)).toEqual({ start: 0, end: 9, length: 10 });
  });

  it('rejects a numeric field that is not a plain integer', () => {
    for (const raw of [
      'bytes=5abc-',
      'bytes=1e3-',
      'bytes=0-5abc',
      'bytes=0x10-',
      'bytes=+5-',
      'bytes=-5abc',
      'bytes= 5-',
    ]) {
      expect(parseRangeHeader(raw, 10)).toBeNull();
    }
  });

  it('rejects multi-range and out-of-bounds specs', () => {
    expect(parseRangeHeader('bytes=0-1,3-4', 10)).toBeNull();
    expect(parseRangeHeader('bytes=10-', 10)).toBeNull();
    expect(parseRangeHeader('bytes=-', 10)).toBeNull();
    expect(parseRangeHeader('items=0-1', 10)).toBeNull();
  });
});
