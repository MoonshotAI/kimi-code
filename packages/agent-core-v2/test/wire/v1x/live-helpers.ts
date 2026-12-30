import { expect } from 'vitest';

import type { WireRecord } from '#/wire/record';
import { decode1xRecords, type Decoded1x, type DecodedLoopState1x } from '#/wire/v1x/decode1x';

import { restore1x } from './restore';

export function assertPlainFrames(records: readonly WireRecord[]): Decoded1x {
  const decoded = decode1xRecords(records);
  for (const frame of decoded.frames) {
    expect(Object.getPrototypeOf(frame.event)).toBe(Object.prototype);
    expect(frame.event.type).not.toBe('prompt.canceled');
  }
  expect(restore1x(records).input.unfinished).toBeUndefined();
  return decoded;
}

export function restoreFromRecords(records: readonly WireRecord[]): DecodedLoopState1x {
  return restore1x(records);
}
