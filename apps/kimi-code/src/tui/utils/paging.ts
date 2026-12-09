export interface PageView {
  readonly page: number;
  readonly pageCount: number;
  readonly start: number;
  readonly end: number;
}

export interface WindowRange {
  readonly start: number;
  readonly end: number;
}

/**
 * The `size`-row window that keeps `selectedIndex` in the middle, sliding one
 * row at a time as the selection moves instead of jumping at page boundaries
 * (where {@link pageView} strands the selection on the bottom row before the
 * jump). The window only stops centering at the two ends of the list, where
 * there is nothing beyond to fill the other side.
 */
export function centeredWindow(total: number, selectedIndex: number, size: number): WindowRange {
  const windowSize = Math.max(1, Math.floor(size));
  if (total <= 0) return { start: 0, end: 0 };
  if (total <= windowSize) return { start: 0, end: total };
  const safeIndex = Math.min(Math.max(0, selectedIndex), total - 1);
  const start = Math.min(Math.max(0, safeIndex - Math.floor(windowSize / 2)), total - windowSize);
  return { start, end: start + windowSize };
}

/**
 * The contiguous row range around `selectedIndex` whose total height fits
 * `maxLines`, grown alternately upward and downward so the selection stays
 * near the middle. Rows are counted in lines, not items — for lists whose
 * rows wrap to different heights. A single row taller than the budget is
 * returned on its own (it cannot be split, only truncated by the caller).
 */
export function centeredWindowByLines(
  heights: readonly number[],
  selectedIndex: number,
  maxLines: number,
): WindowRange {
  const total = heights.length;
  if (total <= 0) return { start: 0, end: 0 };
  const budget = Math.max(1, Math.floor(maxLines));
  const selected = Math.min(Math.max(0, selectedIndex), total - 1);
  let start = selected;
  let end = selected + 1;
  let used = Math.max(1, heights[selected] ?? 1);
  for (;;) {
    const aboveFirst = selected - start <= end - 1 - selected;
    let progressed = false;
    for (const above of aboveFirst ? [true, false] : [false, true]) {
      const index = above ? start - 1 : end;
      if (index < 0 || index >= total) continue;
      const height = Math.max(1, heights[index] ?? 1);
      if (used + height > budget) continue;
      if (above) start = index;
      else end = index + 1;
      used += height;
      progressed = true;
    }
    if (!progressed) return { start, end };
  }
}

/**
 * A {@link PageView} whose slice is the {@link centeredWindow} around the
 * selection while `page`/`pageCount` keep counting page-sized chunks, so a
 * "page x of y" label still names the chunk the selection falls in even
 * though the visible window straddles chunk boundaries.
 */
export function centeredPageView(total: number, selectedIndex: number, size: number): PageView {
  const windowSize = Math.max(1, Math.floor(size));
  const pageCount = Math.max(1, Math.ceil(total / windowSize));
  const safeIndex = total <= 0 ? 0 : Math.min(Math.max(0, selectedIndex), total - 1);
  const page = Math.min(Math.floor(safeIndex / windowSize), pageCount - 1);
  const { start, end } = centeredWindow(total, safeIndex, windowSize);
  return { page, pageCount, start, end };
}

export function pageView(total: number, selectedIndex: number, pageSize: number): PageView {
  const size = Math.max(1, Math.floor(pageSize));
  const pageCount = Math.max(1, Math.ceil(total / size));
  const safeIndex = total <= 0 ? 0 : Math.min(Math.max(0, selectedIndex), total - 1);
  const page = Math.min(Math.floor(safeIndex / size), pageCount - 1);
  const start = page * size;
  const end = Math.min(start + size, total);
  return { page, pageCount, start, end };
}
