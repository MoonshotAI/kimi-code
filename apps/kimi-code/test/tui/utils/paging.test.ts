import { describe, expect, it } from 'bun:test';

import {
  centeredPageView,
  centeredWindow,
  centeredWindowByLines,
  pageView,
} from '@/tui/utils/paging';

describe('pageView', () => {
  it('keeps the selected index on the first page', () => {
    expect(pageView(60, 3, 8)).toEqual({ page: 0, pageCount: 8, start: 0, end: 8 });
  });

  it('derives the page containing the selected index', () => {
    expect(pageView(60, 12, 8)).toEqual({ page: 1, pageCount: 8, start: 8, end: 16 });
  });

  it('clamps the final page slice to the total', () => {
    expect(pageView(60, 59, 8)).toEqual({ page: 7, pageCount: 8, start: 56, end: 60 });
  });

  it('clamps a selectedIndex past the end onto the last page', () => {
    expect(pageView(10, 999, 4)).toEqual({ page: 2, pageCount: 3, start: 8, end: 10 });
  });

  it('clamps a negative selectedIndex to the first page', () => {
    expect(pageView(10, -5, 4)).toEqual({ page: 0, pageCount: 3, start: 0, end: 4 });
  });

  it('returns a single page when pageSize exceeds the total', () => {
    expect(pageView(5, 4, 8)).toEqual({ page: 0, pageCount: 1, start: 0, end: 5 });
  });

  it('returns a single empty page for an empty list', () => {
    expect(pageView(0, 0, 8)).toEqual({ page: 0, pageCount: 1, start: 0, end: 0 });
  });

  it('treats a non-positive pageSize as size 1', () => {
    expect(pageView(3, 2, 0)).toEqual({ page: 2, pageCount: 3, start: 2, end: 3 });
  });
});

describe('centeredWindow', () => {
  it('centers the window on the selected index', () => {
    expect(centeredWindow(60, 30, 8)).toEqual({ start: 26, end: 34 });
  });

  it('keeps the window at the top when the selection is near the start', () => {
    expect(centeredWindow(60, 0, 8)).toEqual({ start: 0, end: 8 });
    expect(centeredWindow(60, 2, 8)).toEqual({ start: 0, end: 8 });
  });

  it('keeps the window at the end when the selection is near the end', () => {
    expect(centeredWindow(60, 59, 8)).toEqual({ start: 52, end: 60 });
    expect(centeredWindow(60, 57, 8)).toEqual({ start: 52, end: 60 });
  });

  it('returns the whole list when it fits the window size', () => {
    expect(centeredWindow(5, 4, 8)).toEqual({ start: 0, end: 5 });
  });

  it('returns an empty window for an empty list', () => {
    expect(centeredWindow(0, 0, 8)).toEqual({ start: 0, end: 0 });
  });

  it('slides one row at a time rather than jumping page boundaries', () => {
    // pageView would keep the selection on the bottom row of page 1
    // (start 8, selection 15 in the last slot) and then jump a whole page.
    expect(centeredWindow(60, 15, 8)).toEqual({ start: 11, end: 19 });
  });
});

describe('centeredPageView', () => {
  it('centers the slice while page/pageCount keep counting page-sized chunks', () => {
    expect(centeredPageView(60, 30, 8)).toEqual({ page: 3, pageCount: 8, start: 26, end: 34 });
  });

  it('matches pageView at the ends of the list', () => {
    expect(centeredPageView(60, 0, 8)).toEqual({ page: 0, pageCount: 8, start: 0, end: 8 });
    expect(centeredPageView(60, 59, 8)).toEqual({ page: 7, pageCount: 8, start: 52, end: 60 });
  });

  it('returns a single full page when the list fits', () => {
    expect(centeredPageView(5, 4, 8)).toEqual({ page: 0, pageCount: 1, start: 0, end: 5 });
    expect(centeredPageView(0, 0, 8)).toEqual({ page: 0, pageCount: 1, start: 0, end: 0 });
  });
});

describe('centeredWindowByLines', () => {
  it('matches centeredWindow for uniform one-line rows', () => {
    const heights = Array.from({ length: 60 }, () => 1);
    expect(centeredWindowByLines(heights, 30, 8)).toEqual({ start: 26, end: 34 });
  });

  it('fits variable heights within the line budget around the selection', () => {
    const heights = [3, 3, 10, 3, 3, 3, 3];
    const view = centeredWindowByLines(heights, 3, 12);
    expect(view.start).toBeLessThanOrEqual(3);
    expect(view.end).toBeGreaterThan(3);
    const used = heights.slice(view.start, view.end).reduce((sum, h) => sum + h, 0);
    expect(used).toBeLessThanOrEqual(12);
  });

  it('fills from the other side at the ends of the list', () => {
    const heights = Array.from({ length: 20 }, () => 2);
    expect(centeredWindowByLines(heights, 0, 8)).toEqual({ start: 0, end: 4 });
    expect(centeredWindowByLines(heights, 19, 8)).toEqual({ start: 16, end: 20 });
  });

  it('returns a single row taller than the budget on its own', () => {
    expect(centeredWindowByLines([2, 30, 2], 1, 8)).toEqual({ start: 1, end: 2 });
    expect(centeredWindowByLines([], 0, 8)).toEqual({ start: 0, end: 0 });
  });
});
