import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { composerSchema, pastedTextNode } from '../../src/model';
import { posToTextOffset } from '../../src/model/positionMapping';
import { serializePastedText } from '../../src/model/wireCodec';

const PREFIX = 'WIRE-CACHE-';
const ops: string[] = [];

const realGet = Map.prototype.get;
const realSet = Map.prototype.set;
const realDelete = Map.prototype.delete;

function note(op: string, key: unknown): void {
  if (typeof key === 'string' && key.startsWith(PREFIX)) ops.push(`${op}:${key}`);
}

beforeEach(() => {
  ops.length = 0;
  Map.prototype.get = function get<K, V>(this: Map<K, V>, key: K): V | undefined {
    note('get', key);
    return realGet.call(this, key);
  } as typeof Map.prototype.get;
  Map.prototype.set = function set<K, V>(this: Map<K, V>, key: K, value: V): Map<K, V> {
    note('set', key);
    return realSet.call(this, key, value);
  } as typeof Map.prototype.set;
  Map.prototype.delete = function del<K, V>(this: Map<K, V>, key: K): boolean {
    note('del', key);
    return realDelete.call(this, key);
  } as typeof Map.prototype.delete;
});

afterEach(() => {
  Map.prototype.get = realGet;
  Map.prototype.set = realSet;
  Map.prototype.delete = realDelete;
});

describe('pasted text wire cache', () => {
  it('refreshes recency on a hit so the hottest block survives eviction', () => {
    const texts = Array.from({ length: 9 }, (_, index) => `${PREFIX}A${index}:${'y'.repeat(64)}`);
    for (const text of texts) serializePastedText({ text });
    expect(ops).toContain(`del:${texts[0]}`);

    ops.length = 0;
    serializePastedText({ text: texts[1]! });
    expect(ops).toContain(`del:${texts[1]}`);

    ops.length = 0;
    serializePastedText({ text: `${PREFIX}A9:${'y'.repeat(64)}` });
    expect(ops.filter((op) => op.startsWith('del:'))).toEqual([`del:${texts[2]}`]);
  });

  it('serializes a pasted-text node once per node instance', () => {
    const text = `${PREFIX}node:${'z'.repeat(64)}`;
    const doc = composerSchema.node('doc', null, [
      composerSchema.node('paragraph', null, [pastedTextNode({ text }), composerSchema.text(' please')]),
    ]);

    ops.length = 0;
    posToTextOffset(doc, 3);
    posToTextOffset(doc, 3);

    expect(ops.filter((op) => op === `get:${text}`)).toHaveLength(1);
  });
});
