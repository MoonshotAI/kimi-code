import { describe, expect, it } from 'vitest';
import { keepEqual } from '../../../src/renderer/features/chat/keepEqual';

describe('keepEqual', () => {
  it.each([
    ['sets', () => new Set(['a', 'b'])],
    ['maps of records', () => new Map([['a', { changes: [{ path: 'a.ts', added: 1 }], expected: 2 }]])],
    ['nested lists', () => [['a'], ['b']]],
  ])('returns the previous value for equal %s', (_, create) => {
    const previous = create();
    expect(keepEqual<unknown>(previous, create())).toBe(previous);
  });

  it.each([
    ['a different set member', new Set(['a']), new Set(['b'])],
    ['a different map key', new Map([['a', 1]]), new Map([['b', 1]])],
    ['a nested change', new Map([['a', { changes: [{ added: 1 }] }]]), new Map([['a', { changes: [{ added: 2 }] }]])],
    ['a missing field', { a: 1, b: undefined }, { a: 1, c: undefined }],
    ['a different kind of container', new Set(['a']), ['a']],
    ['separate class instances', new Date(0), new Date(0)],
  ])('returns the next value for %s', (_, previous, next) => {
    expect(keepEqual<unknown>(previous, next)).toBe(next);
  });

  it('returns the next value when there is no previous one', () => {
    const next = new Set(['a']);
    expect(keepEqual(undefined, next)).toBe(next);
  });
});
