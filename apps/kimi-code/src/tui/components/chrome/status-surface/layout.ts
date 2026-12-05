/**
 * The status surface's layout pass: where every region goes at this width, and
 * how tall each stacked unit is.
 *
 * Pure on purpose. `render` and `handleMouse` both read one plan, so the
 * drawing and the hit testing cannot disagree — they previously were two
 * independent computations kept in step by hand, which is how an approval could
 * be on screen and still unclickable: the fold the paint knew about was not the
 * one the click reached. Keeping the pass free of component state is also what
 * lets a plan be asserted without painting a frame.
 *
 * A *unit* is one horizontal band. A full-width region takes a unit of its own;
 * every other region shares one: the strip's right half is the updates panel's
 * slot, and the left half stacks whatever else is present (the stats readout, a
 * pending approval). On a terminal too narrow for two columns the halves
 * collapse and each region becomes its own unit. Units stack vertically and a
 * rule separates each pair of neighbours. The frame and those rules are paid
 * for out of the same row budget the regions divide, so the whole strip can
 * never ask the terminal for more rows than `surfaceTotalRows` allows.
 */

import { computeBudget } from './budget';
import { sortRegions, type RegionId, type StatusRegion } from './region';

/** Gap between the two columns, in cells. */
export const COLUMN_GAP = 1;

/**
 * Narrowest a single column may get before the two columns stop being worth
 * it. The updates panel wraps its body into the width it is handed minus its
 * own indent, and the stats readout falls back to one reading per row once a
 * cell no longer fits beside another; below this both read as a word per line.
 */
export const MIN_COLUMN_WIDTH = 30;

/** Below this the surface stacks instead of splitting. */
export const MIN_SPLIT_WIDTH = MIN_COLUMN_WIDTH * 2 + COLUMN_GAP;

/**
 * Rows the surface spends on its own frame: the top and bottom borders. Every
 * pair of stacked units adds one more for the rule between them.
 */
export const SURFACE_FRAME_ROWS = 2;

/** One cell of padding between the frame and a region's content. */
export const SURFACE_SIDE_PADDING = 1;

/**
 * Cells the frame and its padding take off every row: the two border columns
 * plus one padding cell on each side. Regions are measured and drawn inside
 * what is left, so nothing a region renders can land on the frame.
 */
export const SURFACE_INSET = 2 + SURFACE_SIDE_PADDING * 2;

/**
 * The rectangle a region occupied in the last layout, for mouse hit testing.
 *
 * Two-dimensional because two regions can share a row: the left and right
 * columns are drawn side by side, so a row alone does not identify a region.
 */
export interface RegionBox {
  readonly id: RegionId;
  /** Column offset from the left edge of the surface, inclusive. */
  readonly col: number;
  /** Width of the region's box. */
  readonly width: number;
  /** Row offset from the top of the surface's output, inclusive. */
  readonly from: number;
  /**
   * Row offset one past the *band's* last row, which is not the region's last
   * row when it shares the band with a taller neighbour. The band is the unit
   * of height; the region's own rows are {@link drawn}.
   */
  readonly bandTo: number;
  /**
   * Rows the region actually painted, which can be fewer than the band's
   * height when it shares a row with a taller neighbour.
   *
   * Hit testing stops here: the box is the band's, but the rows below this are
   * blank space the region never drew, and a click there is not a click on it.
   */
  readonly drawn: number;
}

/** One stacked band: the regions sharing a row, and the rows they take. */
interface PlannedUnit {
  /** Row offset from the top of the surface's output, inclusive. */
  readonly from: number;
  /** Rows the unit occupies, the separating rule excluded. */
  readonly height: number;
  readonly boxes: readonly RegionBox[];
  /**
   * Column of the vertical divider when the unit is the strip's two halves,
   * `undefined` for every other unit. The divider is drawn only while both
   * columns have content; a lone left column takes the whole band instead.
   */
  readonly divider?: number;
}

/** A unit as planned before the budget decides what actually gets rows. */
interface UnitSpec {
  readonly members: readonly {
    readonly region: StatusRegion;
    readonly column: 'left' | 'right' | 'full';
  }[];
  readonly priority: number;
  /**
   * True when this unit is the strip's two-column layout. Only set when both
   * halves have content: the divider is drawn from this flag, so a unit with
   * nothing on one side must not carry it.
   */
  readonly columns?: boolean;
}

/**
 * The last layout: the units to paint, and every region's rectangle for hit
 * testing. Both come out of one pass so they cannot disagree.
 */
export interface SurfacePlan {
  readonly boxes: readonly RegionBox[];
  readonly units: readonly PlannedUnit[];
}

/**
 * A region that reports the row cost it has at `width`.
 *
 * The surface measures a region at the width it is about to be painted at,
 * which is not the surface's own width once the strip is split into columns.
 * Wrapping is the only change needed — the region keeps its id, its declared
 * placement, and every other answer, so the budget pass still sorts and serves
 * the region it was handed.
 *
 * For measurement only: the proxy answers `measure` at one width and forwards
 * everything else. It must never be stored, and nothing may write through it —
 * the surface keeps the original objects in `regions`.
 */
function measureAt(region: StatusRegion, width: number): StatusRegion {
  // A proxy, not a spread: spreading a class instance copies own fields and
  // drops the prototype, so every method would come back undefined.
  return new Proxy(region, {
    get(target, property) {
      if (property === 'measure') return () => target.measure(width);
      const value = Reflect.get(target, property) as unknown;
      if (typeof value !== 'function') return value;
      return (value as (this: StatusRegion, ...args: never[]) => unknown).bind(target);
    },
  });
}

/**
 * Split the surface's width into a left and a right column.
 *
 * Fixed at half each rather than sized to content: `allocateStackSizes` with
 * `basis: 'auto'` distributes by intrinsic width, and the updates box's
 * intrinsic width changes with every entry, so a column that grew with its
 * content would re-flow its neighbour on every update. Half-and-half keeps the
 * split still while content moves under it.
 *
 * Returns a single full-width column when there is no room for two.
 */
export function splitColumns(
  width: number,
): readonly [
  { readonly col: number; readonly width: number },
  { readonly col: number; readonly width: number },
  { readonly col: number; readonly width: number },
] {
  const full = { col: 0, width };
  if (width < MIN_SPLIT_WIDTH) {
    return [full, full, full];
  }
  const right = Math.floor((width - COLUMN_GAP) / 2);
  const left = width - COLUMN_GAP - right;
  return [{ col: 0, width: left }, { col: left + COLUMN_GAP, width: right }, full];
}

/**
 * Plan one frame: the units to paint, and every region's rectangle.
 *
 * `regions` is every registered region; the ones with nothing to show are
 * dropped here, so "what is present" has one definition for the plan and for
 * the focus and cycle passes that read the same list.
 */
export function planSurface(
  regions: readonly StatusRegion[],
  width: number,
  terminalRows: number,
): SurfacePlan {
  const ordered = sortRegions(regions.filter((region) => !region.isEmpty()));
  if (ordered.length === 0) return { boxes: [], units: [] };
  const innerWidth = Math.max(1, width - SURFACE_INSET);
  const cols = splitColumns(innerWidth);
  const split = innerWidth >= MIN_SPLIT_WIDTH;

  /** Geometry for a declared column, which is not always the region's own. */
  const columnBox = (column: 'left' | 'right' | 'full'): { col: number; width: number } => {
    if (!split || column === 'full') return cols[2];
    return cols[column === 'right' ? 1 : 0];
  };

  const specs: UnitSpec[] = [];
  if (split) {
    // A full-width region keeps a band of its own. An expanded approval
    // declares `full`; folded, it shares the band like any column region.
    for (const region of ordered) {
      if (region.placement() === 'full') {
        specs.push({ members: [{ region, column: 'full' }], priority: region.priority });
      }
    }
    const halves = ordered.filter((region) => region.placement() !== 'full');
    if (halves.length > 0) {
      // Split into columns only when both halves have something in them. A
      // lone left column would otherwise pair with an empty right half and
      // still draw the divider, which reads as a prompt sitting beside an
      // empty box rather than as one full-width row.
      const needsSplit =
        halves.some((region) => region.placement() !== 'right') &&
        halves.some((region) => region.placement() === 'right');
      specs.push({
        members: halves.map((region) => ({
          region,
          column: !needsSplit
            ? ('full' as const)
            : region.placement() === 'right'
              ? ('right' as const)
              : ('left' as const),
        })),
        priority: Math.min(...halves.map((region) => region.priority)),
        columns: needsSplit,
      });
    }
  } else {
    // Too narrow for two columns: every region takes its own unit so the
    // collapsed halves stack instead of painting over each other.
    for (const region of ordered) {
      specs.push({ members: [{ region, column: 'full' }], priority: region.priority });
    }
  }
  // Priority decides what a short budget serves first; the on-screen order of
  // the units follows it.
  specs.sort((a, b) => a.priority - b.priority);

  // Measure at the width each region is actually going to be drawn at. A
  // region measured at the full width but painted into a column reports the
  // wrong height: the updates panel wraps more at 39 columns than at 80, and
  // the budget that came from the wider measurement then leaves too few rows
  // for the box to close. The width is read back from the unit the region
  // landed in, because a column the surface declined to split is drawn at
  // full width even though the region still declares `left`.
  const columnMembers = new Map<RegionId, 'left' | 'right' | 'full'>();
  for (const spec of specs) {
    for (const member of spec.members) columnMembers.set(member.region.id, member.column);
  }
  const budget = computeBudget(
    terminalRows,
    ordered.map((region) =>
      measureAt(region, columnBox(columnMembers.get(region.id) ?? 'full').width),
    ),
    width,
    SURFACE_FRAME_ROWS + Math.max(0, specs.length - 1),
  );
  const grants = new Map([...budget.perRegion].map(([id, rows]) => [id, rows] as const));

  const boxes: RegionBox[] = [];
  const planned: PlannedUnit[] = [];
  // Row 0 is the frame's top border; units and their separating rules follow.
  let row = 1;
  for (const spec of specs) {
    const members = spec.members
      .map((member) => ({ ...member, granted: grants.get(member.region.id) ?? 0 }))
      .filter((member) => member.granted > 0);
    if (members.length === 0) continue;
    // The rule between two drawn units costs a row of its own.
    if (planned.length > 0) row += 1;

    // Each half stacks its own members. The unit is as tall as the taller
    // half, and the shorter one simply ends earlier — which is why the hit
    // test below looks at what each region painted, not at the unit.
    const stacked = new Map<'left' | 'right' | 'full', number>();
    for (const member of members) {
      stacked.set(member.column, (stacked.get(member.column) ?? 0) + member.granted);
    }
    const height = Math.max(0, ...stacked.values());

    const offsets = new Map<'left' | 'right' | 'full', number>();
    const unitBoxes: RegionBox[] = [];
    for (const member of members) {
      const offset = offsets.get(member.column) ?? 0;
      const box = columnBox(member.column);
      unitBoxes.push({
        id: member.region.id,
        col: SURFACE_SIDE_PADDING + 1 + box.col,
        width: box.width,
        from: row + offset,
        bandTo: row + offset + member.granted,
        drawn: member.granted,
      });
      offsets.set(member.column, offset + member.granted);
    }
    boxes.push(...unitBoxes);
    planned.push({
      from: row,
      height,
      boxes: unitBoxes,
      // The divider belongs to a band with content on both sides; a unit that
      // fell back to one column has no divider to draw.
      divider: spec.columns === true ? SURFACE_SIDE_PADDING + 1 + cols[0].width : undefined,
    });
    row += height;
  }
  return { boxes, units: planned };
}
