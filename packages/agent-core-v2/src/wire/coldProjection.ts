import { createHash } from 'node:crypto';
import { createTurnNormalizer } from './human';
import type { WireRecord } from './record';
import type { WireLine } from './tree';
import { isVisibleWireTurnAppend, isWireTurnClockOnly, matchWireTurnInputRecords, wireRecordObject } from './turnInput';

function key(value: unknown) {
  const text = JSON.stringify(value);
  return text === undefined ? undefined : createHash('sha256').update(text).digest('base64');
}

async function steerPairs(blocks: AsyncIterable<WireLine[]>) {
  const headers: WireRecord[] = [];
  const lines: number[] = [];
  for await (const block of blocks) {
    for (const { record, line } of block) {
      const type = record.type;
      if (type === 'turn.steer' || type === 'turn.prompt') {
        if (isWireTurnClockOnly(record)) continue;
        headers.push({ type, promptId: record['promptId'], messageId: record['messageId'], origin: record['origin'], input: key(record['input']) });
      } else if (type === 'context.append_message') {
        const message = wireRecordObject(record['message']);
        if (message?.['role'] !== 'user') continue;
        headers.push({ type, message: { role: 'user', id: message['id'], origin: message['origin'], content: key(message['content']) } });
      } else continue;
      lines.push(line);
    }
  }
  const pairs = new Map<number, number>();
  for (const { inputIndex, appendIndex } of matchWireTurnInputRecords(headers, true)) {
    if (inputIndex !== undefined && headers[inputIndex]!.type === 'turn.steer') {
      pairs.set(lines[inputIndex]!, lines[appendIndex]!);
    }
  }
  return pairs;
}

export async function* coldProjection(blocks: () => AsyncIterable<WireLine[]>, hasSteer: boolean) {
  const pairs = hasSteer ? await steerPairs(blocks()) : undefined;
  const normalize = createTurnNormalizer();
  let pending: WireLine | undefined;
  for await (const rows of blocks()) {
    if (pending) rows.unshift(pending);
    pending = pairs && rows.length && isVisibleWireTurnAppend(rows.at(-1)!.record) ? rows.pop() : undefined;
    const moves = new Map<number, number>();
    if (pairs) {
      for (let i = 1; i < rows.length; i++) {
        if (pairs.get(rows[i]!.line) === rows[i - 1]!.line) moves.set(i, i - 1);
      }
    }
    const indexes: number[] = [];
    const records = normalize(rows.map(row => row.record), indexes, moves);
    for (const [i, record] of records.entries()) yield { record, line: rows[indexes[i]!]!.line };
  }
  if (pending) yield pending;
}
