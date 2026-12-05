import { describe, expect, it } from 'bun:test';

import {
  MIN_SPLIT_WIDTH,
  planSurface,
  splitColumns,
  SURFACE_INSET,
  SURFACE_SIDE_PADDING,
} from '#/tui/components/chrome/status-surface/layout';
import type {
  RegionId,
  RegionPlacement,
  RegionRenderContext,
  StatusRegion,
} from '#/tui/components/chrome/status-surface/region';

interface PlanRegionOptions {
  readonly placement?: RegionPlacement;
  readonly priority?: number;
  readonly want?: number;
  readonly empty?: boolean;
  readonly blocking?: boolean;
  readonly minRows?: number;
}

/** A region that records the widths it was measured at; nothing here paints. */
class PlanRegion implements StatusRegion {
  readonly priority: number;
  readonly blocking: boolean | undefined;
  readonly minRows: number | undefined;
  readonly measuredWidths: number[] = [];
  private expanded = false;

  constructor(
    readonly id: RegionId,
    private readonly options: PlanRegionOptions = {},
  ) {
    this.priority = options.priority ?? 10;
    this.blocking = options.blocking;
    this.minRows = options.minRows;
  }

  placement(): RegionPlacement {
    return this.options.placement ?? 'left';
  }

  isEmpty(): boolean {
    return this.options.empty === true;
  }

  measure(width: number): number {
    this.measuredWidths.push(width);
    return this.options.want ?? 2;
  }

  render(ctx: RegionRenderContext): string[] {
    return Array.from({ length: ctx.budget }, (_, index) => `${this.id}-${index}`);
  }

  isExpanded(): boolean {
    return this.expanded;
  }

  setExpanded(expanded: boolean): void {
    this.expanded = expanded;
  }

  hasHiddenContent(): boolean {
    return false;
  }
}

describe('splitColumns', () => {
  it('returns one full-width column below the split threshold', () => {
    const [left, right, full] = splitColumns(MIN_SPLIT_WIDTH - 1);
    expect(left).toEqual({ col: 0, width: MIN_SPLIT_WIDTH - 1 });
    expect(right).toEqual(left);
    expect(full).toEqual(left);
  });

  it('splits the width in half with a one-cell gap', () => {
    const [left, right, full] = splitColumns(76);
    expect(left).toEqual({ col: 0, width: 38 });
    expect(right).toEqual({ col: 39, width: 37 });
    expect(full).toEqual({ col: 0, width: 76 });
  });
});

describe('planSurface', () => {
  it('plans nothing while every region is empty', () => {
    const plan = planSurface(
      [new PlanRegion('a', { empty: true }), new PlanRegion('b', { empty: true })],
      80,
      40,
    );
    expect(plan).toEqual({ boxes: [], units: [] });
  });

  it('gives a lone left column the whole band and no divider', () => {
    const region = new PlanRegion('stats', { want: 2 });
    const plan = planSurface([region], 80, 40);

    expect(plan.units).toHaveLength(1);
    expect(plan.units[0]?.divider).toBeUndefined();
    expect(plan.boxes).toHaveLength(1);
    expect(plan.boxes[0]).toMatchObject({
      id: 'stats',
      col: SURFACE_SIDE_PADDING + 1,
      width: 80 - SURFACE_INSET,
      from: 1,
      drawn: 2,
    });
    // Measured at the width it will be painted at, not at the surface's own.
    expect(region.measuredWidths).toEqual([80 - SURFACE_INSET]);
  });

  it('splits two columns, records the divider and measures each at its own width', () => {
    const left = new PlanRegion('stats', { want: 2, priority: 30 });
    const right = new PlanRegion('updates', { want: 3, placement: 'right', priority: 20 });
    const plan = planSurface([left, right], 80, 40);

    expect(plan.units).toHaveLength(1);
    // The band is as tall as its taller half.
    expect(plan.units[0]?.height).toBe(3);
    expect(plan.units[0]?.divider).toBe(SURFACE_SIDE_PADDING + 1 + 38);
    expect(left.measuredWidths).toEqual([38]);
    expect(right.measuredWidths).toEqual([37]);

    const leftBox = plan.boxes.find((box) => box.id === 'stats');
    const rightBox = plan.boxes.find((box) => box.id === 'updates');
    expect(leftBox).toMatchObject({ col: SURFACE_SIDE_PADDING + 1, width: 38, from: 1, drawn: 2 });
    expect(rightBox).toMatchObject({
      col: SURFACE_SIDE_PADDING + 1 + 39,
      width: 37,
      from: 1,
      drawn: 3,
    });
  });

  it('stacks every region into its own unit on a terminal too narrow to split', () => {
    const plan = planSurface(
      [
        new PlanRegion('stats', { want: 2 }),
        new PlanRegion('updates', { want: 2, placement: 'right' }),
      ],
      40,
      40,
    );

    expect(plan.units).toHaveLength(2);
    expect(plan.units.every((unit) => unit.divider === undefined)).toBe(true);
    // The rule between two units costs a row of its own.
    const first = plan.units[0]!;
    const second = plan.units[1]!;
    expect(second.from).toBe(first.from + first.height + 1);
  });

  it('gives a full-width region a band of its own', () => {
    const plan = planSurface(
      [
        new PlanRegion('approval', { placement: 'full', priority: 0, blocking: true, want: 2 }),
        new PlanRegion('stats', { want: 2, priority: 30 }),
        new PlanRegion('updates', { want: 2, placement: 'right', priority: 20 }),
      ],
      80,
      40,
    );

    expect(plan.units).toHaveLength(2);
    expect(plan.units[0]?.boxes.map((box) => box.id)).toEqual(['approval']);
    expect(plan.units[1]?.boxes.map((box) => box.id).toSorted()).toEqual(['stats', 'updates']);
    // A blocking region is served first, so the full-width band is not starved.
    expect(plan.boxes.find((box) => box.id === 'approval')?.drawn).toBe(2);
  });

  it('omits a region the budget could not serve', () => {
    // Four rows leave a total of two, and the frame plus the rule between the
    // two units already costs three: nothing is left to grant.
    const plan = planSurface(
      [new PlanRegion('a', { want: 5 }), new PlanRegion('b', { want: 5 })],
      80,
      4,
    );
    expect(plan).toEqual({ boxes: [], units: [] });
  });
});
