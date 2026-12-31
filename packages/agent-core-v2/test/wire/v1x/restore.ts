import type { WireRecord } from '#/wire/record';
import { decode1xRecords, decodeLoopState1x, type DecodedLoopState1x } from '#/wire/v1x/decode1x';

export function restore1x(records: readonly WireRecord[]): DecodedLoopState1x {
  return decodeLoopState1x(decode1xRecords(records));
}
