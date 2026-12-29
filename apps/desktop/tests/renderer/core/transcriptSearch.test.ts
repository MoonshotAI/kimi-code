import { describe, expect, it } from 'vitest';
import {
  collapseWhitespaceWithMap,
  compileSearchQuery,
  compileSearchSegments,
  countCompiledMatches,
  foldCaseWithMap,
  isFindKeyEvent,
  matchSegmentsLazy,
  whitespaceModeOf,
} from '../../../src/renderer/core/lib/transcriptSearch';

function singleSegmentMatches(text: string, query: string): { start: number; end: number }[] {
  return [...matchSegmentsLazy([{ text, gapBefore: true }], query)].map((m) => ({ start: m.startOffset, end: m.endOffset }));
}

function keyEvent(init: {
  key: string;
  code?: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  defaultPrevented?: boolean;
}) {
  return {
    key: init.key,
    code: init.code,
    metaKey: init.metaKey ?? false,
    ctrlKey: init.ctrlKey ?? false,
    altKey: init.altKey ?? false,
    shiftKey: init.shiftKey ?? false,
    defaultPrevented: init.defaultPrevented ?? false,
  };
}

describe('isFindKeyEvent', () => {
  it('matches Cmd+F on Apple platforms and Ctrl+F elsewhere', () => {
    expect(isFindKeyEvent(keyEvent({ key: 'f', metaKey: true }), true)).toBe(true);
    expect(isFindKeyEvent(keyEvent({ key: 'f', ctrlKey: true }), false)).toBe(true);
  });

  it('ignores the non-platform modifier', () => {
    expect(isFindKeyEvent(keyEvent({ key: 'f', ctrlKey: true }), true)).toBe(false);
    expect(isFindKeyEvent(keyEvent({ key: 'f', metaKey: true }), false)).toBe(false);
  });

  it('rejects chords that add extra modifiers', () => {
    expect(isFindKeyEvent(keyEvent({ key: 'f', metaKey: true, ctrlKey: true }), true)).toBe(false);
    expect(isFindKeyEvent(keyEvent({ key: 'f', metaKey: true, altKey: true }), true)).toBe(false);
    expect(isFindKeyEvent(keyEvent({ key: 'F', metaKey: true, shiftKey: true }), true)).toBe(false);
    expect(isFindKeyEvent(keyEvent({ key: 'f' }), true)).toBe(false);
    expect(isFindKeyEvent(keyEvent({ key: 'g', metaKey: true }), true)).toBe(false);
  });

  it('matches caps-lock F', () => {
    expect(isFindKeyEvent(keyEvent({ key: 'F', metaKey: true }), true)).toBe(true);
    expect(isFindKeyEvent(keyEvent({ key: 'F', ctrlKey: true }), false)).toBe(true);
  });

  it('matches the physical KeyF on non-Latin layouts', () => {
    expect(isFindKeyEvent(keyEvent({ key: 'а', code: 'KeyF', metaKey: true }), true)).toBe(true);
    expect(isFindKeyEvent(keyEvent({ key: 'а', code: 'KeyF', ctrlKey: true }), false)).toBe(true);
    expect(isFindKeyEvent(keyEvent({ key: 'з', code: 'KeyQ', metaKey: true }), true)).toBe(false);
  });

  it('leaves keys an earlier component consumed alone', () => {
    expect(
      isFindKeyEvent(keyEvent({ key: 'f', metaKey: true, defaultPrevented: true }), true),
    ).toBe(false);
  });
});

describe('matchSegmentsLazy on a single segment', () => {
  it('finds every occurrence in order, as original-text offsets', () => {
    expect(singleSegmentMatches('foo bar foo baz foo', 'foo')).toEqual([
      { start: 0, end: 3 },
      { start: 8, end: 11 },
      { start: 16, end: 19 },
    ]);
  });

  it('matches case-insensitively', () => {
    const expected = [
      { start: 0, end: 5 },
      { start: 6, end: 11 },
      { start: 12, end: 17 },
    ];
    expect(singleSegmentMatches('Hello hELLO hello', 'hello')).toEqual(expected);
    expect(singleSegmentMatches('Hello hELLO hello', 'HELLO')).toEqual(expected);
  });

  it('matches CJK text', () => {
    expect(singleSegmentMatches('测试一下再测试', '测试')).toEqual([
      { start: 0, end: 2 },
      { start: 5, end: 7 },
    ]);
  });

  it('does not count overlapping occurrences (browser find rule)', () => {
    expect(singleSegmentMatches('aaaa', 'aa')).toEqual([
      { start: 0, end: 2 },
      { start: 2, end: 4 },
    ]);
    expect(singleSegmentMatches('aaa', 'aa')).toEqual([{ start: 0, end: 2 }]);
  });

  it('returns [] for an empty query or no match', () => {
    expect(singleSegmentMatches('anything', '')).toEqual([]);
    expect(singleSegmentMatches('', 'x')).toEqual([]);
    expect(singleSegmentMatches('abc', 'z')).toEqual([]);
  });

  it('maps offsets back to the original text when folding changes length', () => {
    expect(singleSegmentMatches('İİ', 'İ')).toEqual([
      { start: 0, end: 1 },
      { start: 1, end: 2 },
    ]);
    expect(singleSegmentMatches('İ', 'i')).toEqual([{ start: 0, end: 1 }]);
  });
});

describe('matchSegmentsLazy across segments', () => {
  it('matches across segments of one block (bold/code/highlight spans)', () => {
    expect(
      [...matchSegmentsLazy(
        [
          { text: 'foo ', gapBefore: true },
          { text: 'bar', gapBefore: false },
        ],
        'foo bar',
      )],
    ).toEqual([{ startSeg: 0, startOffset: 0, endSeg: 1, endOffset: 3 }]);
  });

  it('never matches across a block boundary, but matches on each side', () => {
    const segments = [
      { text: 'foo', gapBefore: true },
      { text: 'bar', gapBefore: true },
    ];
    expect([...matchSegmentsLazy(segments, 'foobar')]).toEqual([]);
    expect([...matchSegmentsLazy(segments, 'foo')]).toEqual([
      { startSeg: 0, startOffset: 0, endSeg: 0, endOffset: 3 },
    ]);
  });

  it('keeps case-folded offsets valid across segments', () => {
    expect(
      [...matchSegmentsLazy(
        [
          { text: 'xİ', gapBefore: true },
          { text: 'İy', gapBefore: false },
        ],
        'İİ',
      )],
    ).toEqual([{ startSeg: 0, startOffset: 1, endSeg: 1, endOffset: 1 }]);
  });

  it('matches query whitespace runs against any text whitespace run', () => {
    const collapsed = [{ text: 'foo bar', gapBefore: true }];
    expect([...matchSegmentsLazy(collapsed, 'foo  bar')]).toEqual([
      { startSeg: 0, startOffset: 0, endSeg: 0, endOffset: 7 },
    ]);
    const preserved = [{ text: 'foo  bar', gapBefore: true }];
    expect([...matchSegmentsLazy(preserved, 'foo  bar')]).toEqual([
      { startSeg: 0, startOffset: 0, endSeg: 0, endOffset: 8 },
    ]);
    expect([...matchSegmentsLazy(preserved, 'foo bar')]).toEqual([
      { startSeg: 0, startOffset: 0, endSeg: 0, endOffset: 8 },
    ]);
  });

  it('never crosses the block separator on a whitespace run', () => {
    const segments = [
      { text: 'foo', gapBefore: true },
      { text: 'bar', gapBefore: true },
    ];
    expect([...matchSegmentsLazy(segments, 'foo bar')]).toEqual([]);
  });

  it('escapes regex specials in the query', () => {
    expect(
      [...matchSegmentsLazy([{ text: 'a.b a*b', gapBefore: true }], 'a.b')],
    ).toEqual([{ startSeg: 0, startOffset: 0, endSeg: 0, endOffset: 3 }]);
  });

  it('returns [] for an empty query or no segments', () => {
    expect([...matchSegmentsLazy([{ text: 'abc', gapBefore: true }], '')]).toEqual([]);
    expect([...matchSegmentsLazy([], 'abc')]).toEqual([]);
  });
  it('dedupes folded-expansion hits that map to the same original span', () => {
    expect(singleSegmentMatches('ß', 's')).toEqual([{ start: 0, end: 1 }]);
    expect(singleSegmentMatches('ßs', 's')).toEqual([
      { start: 0, end: 1 },
      { start: 1, end: 2 },
    ]);
  });
});

describe('collapseWhitespaceWithMap', () => {
  it('collapses runs (incl. soft line breaks) in normal mode', () => {
    expect(collapseWhitespaceWithMap('foo\n  bar', 'collapse')).toEqual({
      text: 'foo bar',
      map: [0, 1, 2, 3, 6, 7, 8],
    });
  });

  it('collapses spaces/tabs but keeps newlines in pre-line mode', () => {
    expect(collapseWhitespaceWithMap('a \t b\nc', 'pre-line')).toEqual({
      text: 'a b\nc',
      map: [0, 1, 4, 5, 6],
    });
  });

  it('keeps everything verbatim in preserve mode', () => {
    expect(collapseWhitespaceWithMap('a\n  b', 'preserve')).toEqual({
      text: 'a\n  b',
      map: [0, 1, 2, 3, 4],
    });
  });

  it('maps white-space modes from computed values', () => {
    expect(whitespaceModeOf('normal')).toBe('collapse');
    expect(whitespaceModeOf('nowrap')).toBe('collapse');
    expect(whitespaceModeOf('pre-line')).toBe('pre-line');
    expect(whitespaceModeOf('pre')).toBe('preserve');
    expect(whitespaceModeOf('pre-wrap')).toBe('preserve');
    expect(whitespaceModeOf('break-spaces')).toBe('preserve');
  });
  it('folds uppercase supplement forms the same as lowercase (ẞ/ß)', () => {
    expect(singleSegmentMatches('ẞ', 'ß')).toEqual([{ start: 0, end: 1 }]);
    expect(singleSegmentMatches('ß', 'ẞ')).toEqual([{ start: 0, end: 1 }]);
    expect(singleSegmentMatches('groẞe', 'grosse')).toEqual([{ start: 0, end: 5 }]);
  });
});

describe('foldCaseWithMap', () => {
  it('records which original code point produced each folded unit', () => {
    expect(foldCaseWithMap('aİb')).toEqual({
      folded: 'ai̇b',
      map: [
        { start: 0, length: 1 },
        { start: 1, length: 1 },
        { start: 1, length: 1 },
        { start: 2, length: 1 },
      ],
    });
    expect(foldCaseWithMap('')).toEqual({ folded: '', map: [] });
  });

  it('folds per code point so both sides agree (Greek, supplementary plane)', () => {
    expect(singleSegmentMatches('ΟΣ χ', 'ος')).toEqual([{ start: 0, end: 2 }]);
    expect(singleSegmentMatches('ος χ', 'ΟΣ')).toEqual([{ start: 0, end: 2 }]);
    expect(singleSegmentMatches('𐐀𐐨', '𐐨')).toEqual([
      { start: 0, end: 2 },
      { start: 2, end: 4 },
    ]);
  });
});

describe('compileSearchSegments and countCompiledMatches', () => {
  it.each([
    { name: 'plain repeated matches', segments: [{ text: 'foo bar foo baz foo', gapBefore: true }], query: 'foo' },
    { name: 'cross-inline-segment matches', segments: [{ text: 'the ser', gapBefore: true }, { text: 'ver po', gapBefore: false }, { text: 'rt', gapBefore: false }], query: 'server port' },
    { name: 'never crosses block boundaries', segments: [{ text: 'server', gapBefore: true }, { text: 'port', gapBefore: true }], query: 'server port' },
    { name: 'expanded case fold dedupes same original span (ß vs s)', segments: [{ text: 'ß ßs groẞe', gapBefore: true }], query: 's' },
    { name: 'expanded case fold matches ligatures and Turkish I', segments: [{ text: 'ﬁle İİ STRASSE Straße', gapBefore: true }], query: 'strasse' },
    { name: 'supplementary plane case fold', segments: [{ text: '𐐀𐐨 𐐀', gapBefore: true }], query: '𐐨' },
    { name: 'whitespace collapse in query', segments: [{ text: 'a   b\tc', gapBefore: true }], query: 'a b c' },
    { name: 'regex special chars', segments: [{ text: 'a.b (c) [d] a*b', gapBefore: true }], query: 'a.b (' },
  ])('matches matchSegmentsLazy count exactly: $name', ({ segments, query }) => {
    const expected = [...matchSegmentsLazy(segments, query)].length;
    const compiled = compileSearchSegments(segments);
    const compiledQuery = compileSearchQuery(query);
    expect(countCompiledMatches(compiled, compiledQuery)).toEqual({ count: expected, truncated: false });
  });

  it('respects the match limit and reports truncation', () => {
    const compiled = compileSearchSegments([{ text: 'zz '.repeat(10), gapBefore: true }]);
    const compiledQuery = compileSearchQuery('zz');
    expect(countCompiledMatches(compiled, compiledQuery, 10)).toEqual({ count: 10, truncated: false });
    expect(countCompiledMatches(compiled, compiledQuery, 9)).toEqual({ count: 9, truncated: true });
    expect(countCompiledMatches(compiled, compileSearchQuery(''), 10)).toEqual({ count: 0, truncated: false });
  });
});

