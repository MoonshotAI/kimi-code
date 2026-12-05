/**
 * StatusSurface — the single strip between the activity pane and the editor.
 *
 * It replaces the pair of side-by-side panels (`panelsRow`) that used to sit
 * there, plus the approval panel that used to replace the editor entirely.
 * Everything the user needs to see about *the work in progress* now lives in
 * one container, so the things that were previously decided several times are
 * decided once here:
 *
 * - **Frame**: the surface draws the one box the strip lives in — a border, a
 *   rule between stacked units, and one padding cell on each side. Regions
 *   render content, never their own box, which is what keeps a two-region
 *   strip from reading as two stacked boxes. The frame's rows come out of the
 *   same budget the regions divide.
 * - **Height**: {@link computeBudget} divides one budget by region priority.
 *   A region no longer reads `terminal.rows`.
 * - **Focus**: the surface owns `focusedRegionId` and routes keys to it. The
 *   editor has one callback into this component instead of one per panel, and
 *   the focused unit's chrome is the single focus highlight.
 * - **Mouse**: the surface records each region's row rect during `render` and
 *   translates incoming events before handing them over. Clicking a region's
 *   blank space folds it — the same gesture for every region.
 *
 * Regions stack as units; two column regions may share a unit when there is
 * room for both, and anything that needs the full width — an expanded
 * approval, or either column on a narrow terminal — takes a unit of its own.
 */

import {
  type Component,
  compositeTuiLine,
  truncateToWidth,
  type TuiMouseDispatchResult,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import chalk from 'chalk';

import {
  PANEL_BOTTOM_LEFT,
  PANEL_BOTTOM_RIGHT,
  PANEL_HORIZONTAL,
  PANEL_TEE_LEFT,
  PANEL_TEE_RIGHT,
  PANEL_TOP_LEFT,
  PANEL_TOP_RIGHT,
  PANEL_VERTICAL,
} from '#/tui/constant/panel';
import { currentTheme } from '#/tui/theme';
import { DialogMouse, mouseDispatch, translateMouse } from '#/tui/utils/mouse';

import { isSurfaceEmpty } from './budget';
import { planSurface, type RegionBox, type SurfacePlan } from './layout';
import {
  defaultFocusRegion,
  defaultKeyRegion,
  sortRegions,
  type RegionId,
  type RegionKey,
  type RegionPlacement,
  type StatusRegion,
  type StatusSurfaceKey,
} from './region';

export interface StatusSurfaceOptions {
  /** Terminal rows; the surface is the only reader of this. */
  readonly terminalRows?: () => number;
  /** Called after any state change that should repaint. */
  readonly onRequestRender?: () => void;
}

export class StatusSurfaceComponent implements Component {
  private readonly regions = new Map<RegionId, StatusRegion>();
  private readonly terminalRows: () => number;
  private readonly onRequestRender: () => void;
  private focusedRegionId: RegionId | null = null;
  /** Boxes from the last layout; empty until the first `render`. */
  private rects: readonly RegionBox[] = [];
  /** Pointer rules, owned per region and reset when a prompt appears. */
  private readonly regionMice = new Map<RegionId, DialogMouse>();
  private readonly appearedRegions = new Set<RegionId>();

  constructor(options: StatusSurfaceOptions = {}) {
    this.terminalRows = options.terminalRows ?? (() => 0);
    this.onRequestRender = options.onRequestRender ?? (() => {});
  }

  /**
   * Register or replace a region.
   *
   * `autoFocus` is honoured on every registration, not just the first: the
   * approval region declares it and arrives long after startup (when a request
   * comes in), so gating this on "the region was already there" would leave an
   * approval on screen without the keyboard.
   *
   * Replacing keeps the previous region's fold state out of the picture on
   * purpose: a new region instance is a new piece of content, and carrying a
   * stale expansion over is how the Updates box used to open pre-scrolled into
   * an unrelated entry.
   */
  setRegion(region: StatusRegion): void {
    // The surface supplies the change signal, so a region never holds its own
    // callback and cannot report a change without also getting the repaint and
    // the focus re-evaluation that must accompany it.
    region.onChange = () => this.handleRegionChange(region.id);
    this.regions.set(region.id, region);
    this.resetRegionMouse(region.id);
    if (!region.isEmpty()) this.appearedRegions.add(region.id);
    if (region.autoFocus === true && !region.isEmpty()) {
      this.focusRegion(region.id);
      return;
    }
    if (
      this.focusedRegionId !== null &&
      this.regions.get(this.focusedRegionId)?.isEmpty() === true
    ) {
      this.focusRegion(null);
    }
  }

  /** One rule set per region; `shownAt` starts when the region gets content. */
  private resetRegionMouse(id: RegionId): void {
    this.regionMice.set(id, new DialogMouse(() => this.focusedRegionId === id));
  }

  private mouseFor(id: RegionId): DialogMouse {
    let mouse = this.regionMice.get(id);
    if (mouse === undefined) {
      mouse = new DialogMouse(() => this.focusedRegionId === id);
      this.regionMice.set(id, mouse);
    }
    return mouse;
  }

  /** Regions in render order (highest priority first). */
  private orderedRegions(): readonly StatusRegion[] {
    return sortRegions([...this.regions.values()].filter((region) => !region.isEmpty()));
  }

  isEmpty(): boolean {
    return isSurfaceEmpty([...this.regions.values()]);
  }

  /**
   * Whether a region is waiting on the user and the editor should not accept
   * a submission. The host consults this instead of the editor-replacement
   * flag, which used to be the only signal an approval was up.
   *
   * Asked of the regions rather than of one region's id: "blocking" is a
   * behaviour a region declares, so a future region that asks the user
   * something is covered without the container learning a new name.
   */
  hasBlockingRegion(): boolean {
    for (const region of this.regions.values()) {
      if (region.blocking === true && !region.isEmpty()) return true;
    }
    return false;
  }

  focusedRegion(): RegionId | null {
    return this.focusedRegionId;
  }

  /**
   * One region's content changed: repaint, and move the keyboard if the region
   * asks for it.
   *
   * A region is registered once (at startup) and becomes non-empty later, which
   * the surface cannot observe on its own. This is the single place that reacts
   * to that, so a region reports "I changed" and the surface decides both what
   * to redraw and whether the keyboard belongs here — an approval that appeared
   * without taking focus would be visible but not answerable.
   */
  private handleRegionChange(id: RegionId): void {
    const region = this.regions.get(id);
    if (region !== undefined) {
      const hasContent = !region.isEmpty();
      // A region is registered once at startup and gets content later. Its
      // settling window starts when the prompt appears, not at registration;
      // content updates while it stays visible must not restart it.
      if (hasContent && !this.appearedRegions.has(id)) {
        this.resetRegionMouse(id);
        this.appearedRegions.add(id);
      } else if (!hasContent) {
        this.appearedRegions.delete(id);
      }
      if (region.autoFocus === true && hasContent) this.focusRegion(id);
    }
    this.onRequestRender();
  }

  /** Move focus to a region (or clear it). Returns whether anything changed. */
  focusRegion(id: RegionId | null): boolean {
    if (id !== null) {
      const region = this.regions.get(id);
      if (region === undefined || region.isEmpty()) return false;
    }
    if (this.focusedRegionId === id) return false;
    const previous =
      this.focusedRegionId === null ? undefined : this.regions.get(this.focusedRegionId);
    this.focusedRegionId = id;
    previous?.onBlur?.();
    if (id !== null) this.regions.get(id)?.onFocus?.();
    return true;
  }

  /**
   * Handle a key the editor passed up. Returns true when a region consumed it;
   * false means the caller should fall through to the editor's own binding,
   * which is what keeps an idle Ctrl+T harmless.
   *
   * Escape reaches the focused region before it releases the keyboard: an
   * approval answers it by rejecting, and a region that declines it — every
   * region that only mirrors focus — hands the keyboard back instead.
   */
  handleKey(key: RegionKey): boolean {
    const focused =
      this.focusedRegionId === null ? undefined : this.regions.get(this.focusedRegionId);
    if (key === 'escape') {
      if (this.focusedRegionId === null) return false;
      if (focused?.handleKey?.('escape') === true) {
        this.onRequestRender();
        return true;
      }
      this.focusRegion(null);
      this.onRequestRender();
      return true;
    }
    if (focused !== undefined && focused.handleKey?.(key) === true) {
      this.onRequestRender();
      return true;
    }
    if (key === 'toggle') return this.toggleFoldOf(this.defaultKeyRegion());
    if (key === 'up' || key === 'down') return this.scrollFocused(key === 'up' ? -1 : 1);
    // ←/→ are already answered above by the focused region, which is the only
    // thing that knows its own horizontal vocabulary — the left column steps
    // through an approval's options, the right one walks the updates channels.
    // Asking again here would be a second step for one keypress.
    return false;
  }

  /**
   * The region strip-level gestures act on when nothing is focused.
   *
   * `Ctrl+T` and the arrow-key scroll fallback both used to name the same
   * region's id; both are answering "with no focus, what does the user mean?",
   * so they ask the same question and get the region that declared itself the
   * answer.
   */
  private defaultKeyRegion(): StatusRegion | undefined {
    return defaultKeyRegion([...this.regions.values()]);
  }

  /**
   * Entry point for the editor. `focus` is the strip-level request (`Ctrl+N`):
   * it moves the keyboard to the updates region, or releases it back to the
   * editor. Everything else is delegated to whichever region owns focus.
   *
   * Returns `false` when nothing changed, which is how the editor knows to run
   * its own binding for the key instead of silently swallowing it.
   */
  handleStatusSurfaceKey(key: StatusSurfaceKey): boolean {
    if (key === 'focus') return this.toggleFocus();
    if (key === 'cycleColumn') return this.cycleColumnFocus();
    return this.handleKey(key);
  }

  /**
   * Hand a raw key to the focused region before the editor's own mapping.
   *
   * Returns true when the focused region consumed it; false — no focus, or the
   * region has no use for this key — means the caller should continue with its
   * own binding. This is the only route by which a panel receives printable
   * text and its own Ctrl shortcuts.
   */
  handleRawInput(data: string): boolean {
    const focused =
      this.focusedRegionId === null ? undefined : this.regions.get(this.focusedRegionId);
    if (focused === undefined) return false;
    if (focused.handleRawInput?.(data) !== true) return false;
    this.onRequestRender();
    return true;
  }

  /**
   * Move the keyboard to the other column of the strip (`Tab`).
   *
   * Only a strip-level gesture: it needs the geometry, which is the one thing
   * a region cannot see. Which region in the target column gets the keyboard is
   * decided by the surface's own ordering, not by name.
   *
   * Returns false when the strip has no focus to move or there is nowhere to
   * move it to, so the editor keeps its own Tab binding in the common case.
   */
  cycleColumnFocus(): boolean {
    if (this.focusedRegionId === null) return false;
    const current = this.regions.get(this.focusedRegionId);
    if (current === undefined) return false;
    const from = current.placement();
    const ordered = this.orderedRegions();
    // From a full-width region the target is the first column with something in
    // it — not "nowhere". An approval is both full-width and auto-focused, so
    // answering "no neighbour" here would trap the keyboard in the approval for
    // as long as it was up: Escape rejects, and Tab would do nothing at all.
    const wanted: readonly RegionPlacement[] =
      from === 'full' ? ['left', 'right'] : [from === 'left' ? 'right' : 'left'];
    const target = ordered.find(
      (region) =>
        !region.isEmpty() &&
        region.id !== this.focusedRegionId &&
        wanted.includes(region.placement()),
    );
    if (target === undefined) return false;
    if (!this.focusRegion(target.id)) return false;
    this.onRequestRender();
    return true;
  }

  /**
   * Move focus into the strip's declared focus target, or release it back to
   * the editor.
   *
   * Both directions go through {@link focusRegion} so the region's own focus
   * mirror stays in step: an earlier version set only one of the two flags and
   * the panel highlighted its border while the keys went nowhere.
   */
  toggleFocus(): boolean {
    if (this.focusedRegionId !== null) {
      if (!this.focusRegion(null)) return false;
      this.onRequestRender();
      return true;
    }
    const target = defaultFocusRegion([...this.regions.values()]);
    if (target === undefined) return false;
    if (!this.focusRegion(target.id)) return false;
    this.onRequestRender();
    return true;
  }

  /**
   * Fold or unfold a region, but only when doing so reveals or hides
   * something. The predicate is the region's own `hasHiddenContent`, not a
   * count of items: an earlier panel gated this on `items > 5`, which is
   * unrelated to how many rows folding actually adds, so a five-item tree
   * advertised "ctrl+t to expand" and then swallowed the key.
   */
  toggleFold(id: RegionId): boolean {
    return this.toggleFoldOf(this.regions.get(id));
  }

  private toggleFoldOf(region: StatusRegion | undefined): boolean {
    if (region === undefined || region.isEmpty()) return false;
    if (!region.isExpanded()) {
      region.setExpanded(true);
      this.onRequestRender();
      return true;
    }
    if (!region.hasHiddenContent()) return false;
    region.setExpanded(false);
    this.onRequestRender();
    return true;
  }

  /** Scroll the focused region, falling back to the declared default. */
  private scrollFocused(delta: number): boolean {
    const key: RegionKey = delta < 0 ? 'up' : 'down';
    const focused =
      this.focusedRegionId === null ? undefined : this.regions.get(this.focusedRegionId);
    if (focused?.handleKey?.(key) === true) {
      this.onRequestRender();
      return true;
    }
    const fallback = this.defaultKeyRegion();
    // The declared default is also the focused region whenever the user just
    // grabbed the strip with Ctrl+N, and asking it the same key twice would
    // scroll two steps for one keypress.
    if (fallback === undefined || fallback === focused) return false;
    if (fallback.handleKey?.(key) === true) {
      this.onRequestRender();
      return true;
    }
    return false;
  }

  handleMouse(event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
    if (this.rects.length === 0) return undefined;
    // Two regions can share a row, so the row alone does not identify one: the
    // column has to match too. When the split collapsed to a single column both
    // boxes span the full width and the first match wins, which is the stacked
    // behaviour.
    // `from + drawn`, not `to`: a region sharing a row with a taller neighbour
    // owns only the rows it painted. The rest of the band is blank space, and
    // a click there must fall through — otherwise the shorter column grows a
    // dead strip below itself that folds it when clicked.
    const rect = this.rects.find(
      (entry) =>
        entry.drawn > 0 &&
        event.y >= entry.from &&
        event.y < entry.from + entry.drawn &&
        event.x >= entry.col &&
        event.x < entry.col + entry.width,
    );
    if (rect === undefined) {
      return undefined;
    }
    const region = this.regions.get(rect.id);
    if (region === undefined) return undefined;

    // One translation for every layer below this one, and one rule set owned
    // here. Every answer leaves with dispatch metadata so press/drag/release
    // capture and focus targets survive the trip back through pi-tui.
    const local = translateMouse(event, -rect.col, -rect.from);
    const mouse = this.mouseFor(rect.id);
    const answer = (result: TuiMouseEventResult): TuiMouseDispatchResult | undefined =>
      mouseDispatch(this, event, result);

    const handled = region.handleMouse?.(local, mouse);
    if (handled !== undefined && handled.handled !== false) return answer(handled);

    if (event.type === 'click' && event.button === 'left') {
      // Focus is only a reason to consume the click when it actually moved.
      // A region that already owns the keyboard (an approval, `autoFocus`)
      // must fall through to the fold instead of eating every click.
      if (
        region.wantsFocus?.(local) === true &&
        mouse.handoff(local)?.focus === true &&
        this.focusRegion(rect.id)
      ) {
        this.onRequestRender();
        return answer({ handled: true, focus: true, render: true });
      }
      if (this.toggleFold(rect.id)) {
        this.onRequestRender();
        return answer({ handled: true, render: true });
      }
    }

    // A wheel notch the region did not consume steps through its rows. Regions
    // with a scrollable body answer the wheel themselves and never reach here.
    if (event.type === 'wheel' && (local.wheelDelta ?? 0) !== 0) {
      const key: RegionKey = (local.wheelDelta ?? 0) < 0 ? 'up' : 'down';
      const steps = Math.max(1, Math.abs(local.wheelDelta ?? 0));
      let moved = false;
      for (let step = 0; step < steps; step += 1) {
        if (region.handleKey?.(key) === true) moved = true;
      }
      if (moved) {
        this.onRequestRender();
        return answer({ handled: true, render: true });
      }
    }

    return undefined;
  }

  invalidate(): void {
    for (const region of this.regions.values()) {
      (region as StatusRegion & { invalidate?: () => void }).invalidate?.();
    }
  }

  render(width: number): string[] {
    return this.paint(this.layout(width), width);
  }

  /**
   * The frame's plan, produced once and read by both `render` and
   * `handleMouse` so the drawing and the hit testing cannot disagree. The pass
   * itself lives in `layout.ts`, free of component state.
   */
  private layout(width: number): SurfacePlan {
    return planSurface([...this.regions.values()], width, this.terminalRows());
  }

  private paint(plan: SurfacePlan, width: number): string[] {
    if (plan.units.length === 0) {
      this.rects = [];
      return [];
    }
    // The frame needs its two border columns; a host that hands over even less
    // than that gets a strip it cannot read rather than one wider than itself.
    const safeWidth = Math.max(2, width);
    const palette = currentTheme.palette;
    const painted = new Map<RegionId, number>();
    const lines: string[] = [];
    /** The last unit's painter, so the strip's bottom edge closes its box. */
    let paintBottom = (text: string): string => chalk.hex(palette.border)(text);

    for (const [index, unit] of plan.units.entries()) {
      // The unit that owns the keyboard paints its chrome in the focus colour:
      // a per-region highlight would be a second voice for one fact, and this
      // frame is the only chrome the strip still draws.
      const focused = unit.boxes.some((box) => box.id === this.focusedRegionId);
      const paint = (text: string): string =>
        chalk.hex(focused ? palette.borderFocus : palette.border)(text);
      paintBottom = paint;
      lines.push(
        index === 0
          ? this.rule(PANEL_TOP_LEFT, PANEL_TOP_RIGHT, safeWidth, paint)
          : this.rule(PANEL_TEE_LEFT, PANEL_TEE_RIGHT, safeWidth, paint),
      );
      for (let offset = 0; offset < unit.height; offset += 1) {
        lines.push(this.contentRow(safeWidth, unit.divider, paint));
      }
      for (const box of unit.boxes) {
        const region = this.regions.get(box.id);
        if (region === undefined) continue;
        const granted = box.bandTo - box.from;
        // Regions draw content, not boxes: the frame, the padding and the rule
        // between units all belong to the surface, which is what keeps the
        // strip to one frame no matter how many regions are present.
        const body = region
          .render({
            width: box.width,
            budget: granted,
            focused: this.focusedRegionId === box.id,
            palette,
          })
          .slice(0, granted);
        for (let offset = 0; offset < body.length; offset += 1) {
          const target = box.from + offset;
          const line = truncateToWidth(body[offset]!, box.width);
          // Composited rather than written outright: the frame's side bars and
          // the column divider live in the same row, and overwriting the row
          // would take them with it.
          lines[target] = truncateToWidth(
            compositeTuiLine(lines[target]!, line, box.col, box.width, safeWidth),
            safeWidth,
          );
        }
        // Remember what this region drew, not what the unit reserved for it: a
        // shorter half's blank tail belongs to the unit, not to the region.
        painted.set(box.id, body.length);
      }
    }
    // The bottom edge closes the last unit's box, so it follows that unit's
    // chrome — including its focus colour. Painting it with the resting border
    // unconditionally is what left the strip's bottom row as the one line that
    // did not follow the rest when a focused region (an approval) was up.
    lines.push(this.rule(PANEL_BOTTOM_LEFT, PANEL_BOTTOM_RIGHT, safeWidth, paintBottom));
    // The boxes come back with what was painted, so a later hit test reads the
    // region's own rows rather than the unit's.
    this.rects = plan.boxes.map((box) => ({ ...box, drawn: painted.get(box.id) ?? 0 }));
    return lines;
  }

  /** One horizontal rule of the frame, corners included. */
  private rule(
    left: string,
    right: string,
    width: number,
    paint: (text: string) => string,
  ): string {
    return paint(left + PANEL_HORIZONTAL.repeat(Math.max(0, width - 2)) + right);
  }

  /** A content row: the frame's side bars, its padding, and an optional divider. */
  private contentRow(
    width: number,
    dividerCol: number | undefined,
    paint: (text: string) => string,
  ): string {
    const body = Math.max(0, width - 2);
    if (dividerCol === undefined) {
      return paint(PANEL_VERTICAL) + ' '.repeat(body) + paint(PANEL_VERTICAL);
    }
    // Keep the divider inside the interior when a caller hands a width too
    // small for the two columns it asked for.
    const offset = Math.max(0, Math.min(body - 1, dividerCol - 1));
    return (
      paint(PANEL_VERTICAL) +
      ' '.repeat(offset) +
      paint(PANEL_VERTICAL) +
      ' '.repeat(Math.max(0, body - offset - 1)) +
      paint(PANEL_VERTICAL)
    );
  }

  /** Boxes from the last layout; read by tests to place mouse events. */
  regionRects(): readonly RegionBox[] {
    return this.rects;
  }
}
