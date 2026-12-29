import { afterEach, describe, expect, it, vi } from 'vitest';

import { matchFramesToDisplays, type DisplayLike, type FrameSourceLike } from '../../../src/main/screenshot/controller';

function display(id: number, bounds: { x: number; y: number; width: number; height: number }, scaleFactor = 2): DisplayLike {
  return { id, bounds, scaleFactor };
}

function source(displayId: string, width: number, height: number, empty = false): FrameSourceLike {
  return { display_id: displayId, thumbnailSize: { width, height }, thumbnailEmpty: empty };
}

describe('matchFramesToDisplays', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('pairs each display with its source by display_id', () => {
    const displays = [display(1, { x: 0, y: 0, width: 1440, height: 900 }), display(2, { x: 1440, y: 0, width: 1920, height: 1080 })];
    const sources = [source('2', 3840, 2160), source('1', 2880, 1800)];
    const { matched, skipped } = matchFramesToDisplays(sources, displays);
    expect(matched.map((m) => m.display.id)).toEqual([1, 2]);
    expect(matched[0]?.source.thumbnailSize.width).toBe(2880);
    expect(skipped).toEqual([]);
  });

  it('skips displays without a matching source (hotplug race)', () => {
    const displays = [display(1, { x: 0, y: 0, width: 1440, height: 900 }), display(3, { x: -1920, y: 0, width: 1920, height: 1080 })];
    const sources = [source('1', 2880, 1800)];
    const { matched, skipped } = matchFramesToDisplays(sources, displays);
    expect(matched.map((m) => m.display.id)).toEqual([1]);
    expect(skipped.map((d) => d.id)).toEqual([3]);
  });

  it('skips displays whose thumbnail is empty (granted but needs restart)', () => {
    const displays = [display(1, { x: 0, y: 0, width: 1440, height: 900 }), display(2, { x: 1440, y: 0, width: 1920, height: 1080 })];
    const sources = [source('1', 2880, 1800, true), source('2', 3840, 2160)];
    const { matched, skipped } = matchFramesToDisplays(sources, displays);
    expect(matched.map((m) => m.display.id)).toEqual([2]);
    expect(skipped.map((d) => d.id)).toEqual([1]);
  });

  it('falls back to the only non-empty source with an empty display_id on a single display', () => {
    const displays = [display(1, { x: 0, y: 0, width: 1920, height: 1080 }, 1)];
    const sources = [source('', 1920, 1080)];
    const { matched, skipped } = matchFramesToDisplays(sources, displays);
    expect(matched).toEqual([{ display: displays[0], source: sources[0] }]);
    expect(skipped).toEqual([]);
  });

  it('does not fall back to an empty thumbnail', () => {
    const displays = [display(1, { x: 0, y: 0, width: 1920, height: 1080 }, 1)];
    const sources = [source('', 0, 0, true)];
    const { matched, skipped } = matchFramesToDisplays(sources, displays);
    expect(matched).toEqual([]);
    expect(skipped).toEqual(displays);
  });

  it('does not fall back when there are multiple displays', () => {
    const displays = [display(1, { x: 0, y: 0, width: 1920, height: 1080 }), display(2, { x: 1920, y: 0, width: 1920, height: 1080 })];
    const sources = [source('', 1920, 1080)];
    const { matched, skipped } = matchFramesToDisplays(sources, displays);
    expect(matched).toEqual([]);
    expect(skipped).toEqual(displays);
  });

  it('does not fall back when a single display has ambiguous sources', () => {
    const displays = [display(1, { x: 0, y: 0, width: 1920, height: 1080 }, 1)];
    const sources = [source('', 1920, 1080), source('', 1920, 1080)];
    const { matched, skipped } = matchFramesToDisplays(sources, displays);
    expect(matched).toEqual([]);
    expect(skipped).toEqual(displays);
  });

  it('pairs the only Linux screen source with the display despite mismatched IDs', () => {
    vi.stubGlobal('process', { ...process, platform: 'linux' });
    const screen = display(61, { x: 0, y: 0, width: 1536, height: 960 }, 1.25);
    const frame = source('66', 1920, 1200);
    expect(matchFramesToDisplays([frame], [screen])).toEqual({
      matched: [{ display: screen, source: frame }],
      skipped: [],
    });
  });

  it.each(['darwin', 'win32'])('rejects a mismatched display_id on %s', (platform) => {
    vi.stubGlobal('process', { ...process, platform });
    const displays = [display(1, { x: 0, y: 0, width: 1920, height: 1080 }, 1)];
    const sources = [source('2', 1920, 1080)];
    const { matched, skipped } = matchFramesToDisplays(sources, displays);
    expect(matched).toEqual([]);
    expect(skipped).toEqual(displays);
  });
});
