/**
 * ApprovalRegion — an inline approval prompt inside the status surface.
 *
 * Approvals used to replace the editor outright (`mountEditorReplacement`).
 * That made the one blocking interaction in the app the one thing the user
 * could not type around: the draft disappeared while the prompt was up, and
 * the panel could grow to any height it liked because nothing above it was
 * competing for rows. Here the prompt is a region like the others, so it takes
 * the rows the shared budget grants it and leaves the editor mounted.
 *
 * Folded, the region lives in the strip's left half — stacked above the stats
 * readout, beside the updates box when there is one — so the summary wraps to
 * whatever width that half has instead of assuming a whole row. Expanded, it
 * claims the full width because the body is the diff, and a half-width diff
 * wraps into noise.
 *
 * The two shapes exist because an approval can be enormous (a diff of a whole
 * file) or trivial (one line of shell):
 *
 * - **Folded** — the question and the numbered options, one per row, so the
 *   keyboard answers (`1`/`2`/`3`) and `Enter` remain usable without ever
 *   expanding. An approval the user can see but not answer would be worse than
 *   no fold at all.
 * - **Expanded** — the panel's own body, clipped to the granted budget below
 *   the summary; the full-screen preview (`Ctrl+E`) stays the place for
 *   reading a long diff.
 *
 * The region is `autoFocus` and `blocking`: the keyboard belongs to it while
 * it is up, and the editor refuses submissions until it resolves.
 */

import type { TuiMouseEvent, TuiMouseEventResult } from '@moonshot-ai/pi-tui';
import { visibleWidth } from '@moonshot-ai/pi-tui';
import chalk from 'chalk';

import { t } from '#/i18n';
import type { ApprovalPanelComponent } from '#/tui/components/dialogs/approval-panel';
import type { ApprovalPanelChoice, ApprovalPanelData } from '#/tui/reverse-rpc/types';
import type { DialogMouse } from '#/tui/utils/mouse';
import { translateMouse } from '#/tui/utils/mouse';

import type {
  RegionId,
  RegionKey,
  RegionPlacement,
  RegionRenderContext,
  StatusRegion,
} from '../region';

/** A clickable span of one printed option, on the summary row that shows it. */
interface ApprovalOptionRange {
  /** Row within the region that carries the option. */
  readonly row: number;
  /** Column the option's number starts at, relative to the region's left edge. */
  readonly start: number;
  readonly end: number;
  /** Index into `data.choices`. */
  readonly choice: number;
}

/**
 * Rows the folded summary costs at any width: the question, one row per option,
 * and the key hint.
 *
 * One option per row rather than packed into as few rows as the width allows.
 * Packing made the answer depend on the terminal width — a wide column showed
 * `1.Allow  2.Allow for session` on one line and the wrap moved options around
 * under the user — and it read as one run-on sentence instead of a list of
 * things to choose between. The budget in rows is the cost of that clarity, and
 * an approval is the one blocking prompt in the strip, so it is served first.
 */
function summaryRowCost(choiceCount: number): number {
  return 2 + choiceCount;
}

export class ApprovalRegion implements StatusRegion {
  readonly id: RegionId = 'approval';
  /** The keyboard belongs to a pending approval the moment it appears. */
  readonly autoFocus = true;

  /** Served before the informational regions, so it is never starved of rows. */
  readonly priority = 0;
  /** An approval is an unanswered question: the editor holds submissions. */
  readonly blocking = true;

  private payload: ApprovalPanelData | undefined;
  private panel: ApprovalPanelComponent | undefined;
  private expanded = false;
  private selectedIndex = 0;
  /** Installed by the surface when the region is registered. */
  onChange: (() => void) | undefined;

  /** Clickable spans of the last paint, per summary row. */
  private optionRanges: readonly ApprovalOptionRange[] = [];
  /** Summary rows the last paint drew; the panel starts below them. */
  private summaryRowCount = 0;
  /** Rows the panel wants (head + body + foot); 0 until it has been measured. */
  private panelRows = 0;
  /** Rows the surface granted the panel in the last paint. */
  private grantedPanelRows = 0;
  /** Body rows the panel has, and how many of them the last paint could show. */
  private bodyTotal = 0;
  private bodyRoom = 0;
  /** First body row on screen while the body is clipped. */
  private bodyOffset = 0;

  /**
   * The left column while folded, the whole width while expanded.
   *
   * The right column belongs to the updates box. With no updates box there is
   * no right column to split against, so the surface widens the left one to
   * the whole band and the prompt stacks above the stats readout in the same
   * band — same frame, no rule between them, no second bar. Unfolding reveals
   * the panel's body — a diff of a whole file — which needs the whole width;
   * the surface re-plans on every render, so the band follows the fold state.
   */
  placement(): RegionPlacement {
    if (this.expanded) return 'full';
    return 'left';
  }

  /** Show a new request, creating the panel that renders its body. */
  show(payload: ApprovalPanelData, panel: ApprovalPanelComponent): void {
    this.payload = payload;
    this.panel = panel;
    this.expanded = false;
    this.selectedIndex = 0;
    this.optionRanges = [];
    this.summaryRowCount = 0;
    this.resetPanelGeometry();
    // The region is `autoFocus`, so it owns the keyboard from here; a request
    // that replaces one already on screen keeps that focus and the surface
    // does not call `onFocus` again.
    panel.focused = true;
    // One signal: the surface repaints and, because this region is
    // `autoFocus`, takes the keyboard — which is what makes the prompt
    // answerable the moment it appears.
    this.onChange?.();
  }

  clear(): void {
    this.payload = undefined;
    this.panel = undefined;
    this.expanded = false;
    this.selectedIndex = 0;
    this.optionRanges = [];
    this.summaryRowCount = 0;
    this.resetPanelGeometry();
    this.onChange?.();
  }

  private resetPanelGeometry(): void {
    this.panelRows = 0;
    this.grantedPanelRows = 0;
    this.bodyTotal = 0;
    this.bodyRoom = 0;
    this.bodyOffset = 0;
  }

  data(): ApprovalPanelData | undefined {
    return this.payload;
  }

  panelComponent(): ApprovalPanelComponent | undefined {
    return this.panel;
  }

  isEmpty(): boolean {
    return this.payload === undefined;
  }

  /**
   * Rows wanted: the folded summary, or the summary plus the panel's own body
   * when expanded. Measured rather than estimated — a diff's height is the
   * whole point of the expanded form, and the summary's own row count is the
   * wrap it would paint at this width.
   */
  measure(width: number): number {
    if (this.payload === undefined) return 0;
    const summaryRows = summaryRowCost(this.payload.choices.length);
    if (!this.expanded) return summaryRows;
    // The last paint already measured the panel. Rendering it again here would
    // draw every display block twice per frame, which is what made a large
    // approval freeze the whole window. The first expanded frame has no paint
    // to read from, so measure once and keep the count for `hasHiddenContent`.
    if (this.panelRows === 0 && this.panel !== undefined) {
      const measured = this.panel.renderClipped(
        width,
        Number.MAX_SAFE_INTEGER,
        0,
        this.panel.isTextEntryActive(),
      );
      this.panelRows = measured.headRows + measured.bodyRows + measured.footRows;
      this.bodyTotal = measured.bodyRows;
    }
    return summaryRows + this.panelRows;
  }

  render(ctx: RegionRenderContext): string[] {
    const data = this.payload;
    if (data === undefined) {
      this.summaryRowCount = 0;
      this.resetPanelGeometry();
      return [];
    }
    const summary = this.renderSummary(data, ctx);
    // What the summary costs the *click* map, not what it produced: under a
    // budget too small for the whole summary the surface clips the tail, and a
    // row that is not on screen must not answer a click.
    this.summaryRowCount = Math.min(summary.length, Math.max(0, ctx.budget));
    const panelBudget = Math.max(0, ctx.budget - summary.length);
    this.grantedPanelRows = panelBudget;
    // Folded, the summary is the entire region: the panel is off screen and
    // must not be drawn.
    if (!this.expanded) {
      this.bodyOffset = 0;
      this.bodyRoom = 0;
      return summary;
    }
    // The panel keeps its foot only while an inline input is up: that field is
    // the answer surface for a choice that owes a reason, and a body long
    // enough to push it off the strip would leave the prompt unanswerable.
    // Otherwise the region already lists the same choices in its own summary,
    // so the body gets the rows. The body is what gets clipped, and
    // `bodyOffset` is where the reader scrolled to.
    const clipped = this.panel?.renderClipped(
      ctx.width,
      panelBudget,
      this.bodyOffset,
      this.panel.isTextEntryActive(),
    );
    if (clipped === undefined) return summary;
    this.panelRows = clipped.headRows + clipped.bodyRows + clipped.footRows;
    this.bodyTotal = clipped.bodyRows;
    this.bodyRoom = clipped.shownBodyRows;
    this.bodyOffset = clipped.bodyStart;
    // The summary stays on screen while reading the panel; the panel then takes
    // whatever the budget has left.
    return [...summary, ...clipped.lines.slice(0, panelBudget)];
  }

  isExpanded(): boolean {
    return this.expanded;
  }

  setExpanded(expanded: boolean): void {
    this.expanded = expanded;
    if (!expanded) this.bodyOffset = 0;
  }

  /**
   * Whether unfolding would reveal rows that are not on screen.
   *
   * Folded, that is always true — the panel is entirely hidden. Expanded, it
   * stays true while the granted budget still clips the panel, so an approval
   * opened into a short strip can be closed again. The old answer was
   * `!expanded`, which made every expanded approval unfoldable-in-reverse:
   * the summary could be opened but never folded back.
   */
  hasHiddenContent(): boolean {
    if (this.payload === undefined) return false;
    if (!this.expanded) return true;
    // Expanded but not painted yet (the fold was toggled between frames): a
    // painted summary means the panel is still hidden, so the fold must be able
    // to close again. With no paint at all there is nothing to report on yet.
    if (this.panelRows === 0) return this.summaryRowCount > 0;
    return this.panelRows > this.grantedPanelRows;
  }

  handleKey(key: RegionKey): boolean {
    const data = this.payload;
    if (data === undefined) return false;
    switch (key) {
      case 'toggle':
        // While the inline input owns the keyboard, folding would hide the
        // field the user is typing a reason into; the key is consumed instead.
        if (this.panel?.isTextEntryActive() === true) return true;
        this.expanded = !this.expanded;
        return true;
      case 'up':
        this.selectedIndex = wrapIndex(this.selectedIndex - 1, data.choices.length);
        return true;
      case 'down':
        this.selectedIndex = wrapIndex(this.selectedIndex + 1, data.choices.length);
        return true;
      case 'enter': {
        const choice = data.choices[this.selectedIndex];
        if (choice === undefined) return false;
        this.respond(choice);
        return true;
      }
      case 'digit1':
      case 'digit2':
      case 'digit3':
      case 'digit4':
      case 'digit5':
      case 'digit6':
      case 'digit7':
      case 'digit8':
      case 'digit9':
        return this.handleNumber(Number(key.slice('digit'.length)));
      // ←/→ step through the options too: the region owns the left column and
      // these are its own horizontal vocabulary, so they mean "pick", not
      // "switch column" — that move is `Tab`, a strip-level gesture.
      case 'left':
        this.selectedIndex = wrapIndex(this.selectedIndex - 1, data.choices.length);
        return true;
      case 'right':
        this.selectedIndex = wrapIndex(this.selectedIndex + 1, data.choices.length);
        return true;
      case 'escape': {
        this.panel?.reject();
        return true;
      }
      case 'pageUp':
      case 'pageDown': {
        // Paging reads the expanded body; it must never answer the prompt. A
        // scroll key that submits turns "let me look at the diff" into an
        // irreversible decision. Folded there is nothing to page, so the key
        // falls through to the editor.
        if (!this.expanded) return false;
        const step = Math.max(1, this.bodyRoom);
        return this.scrollBodyBy(key === 'pageUp' ? -step : step);
      }
      default:
        return false;
    }
  }

  /**
   * Raw keys the editor passed up, before the surface normalizes them.
   *
   * `handleKey` speaks `RegionKey`, which carries no printable text and no Ctrl
   * shortcuts: enough to answer an approval, not enough to type a rejection
   * reason or to open the full-screen preview. The panel decides what it wants
   * and a `false` sends the key back to the editor.
   */
  handleRawInput(data: string): boolean {
    return this.panel?.handleSurfaceInput(data) ?? false;
  }

  /**
   * Numeric quick-pick, keyed by the number **shown on screen** (1-based).
   *
   * The folded form shows the numbers, so they have to work without expanding —
   * this is the whole reason the fold is safe. Taking the printed digit rather
   * than an array index keeps the caller from having to remember which
   * convention applies at each call site.
   */
  handleNumber(digit: number): boolean {
    const data = this.payload;
    if (data === undefined) return false;
    if (!Number.isInteger(digit) || digit < 1) return false;
    const choice = data.choices[digit - 1];
    if (choice === undefined) return false;
    this.respond(choice);
    return true;
  }

  /**
   * Click handling: the summary rows are the control surface.
   *
   * Folded, the summary is the whole region, so it has to be answerable
   * without unfolding — a prompt the user can see but not answer is worse
   * than no fold at all. The option numbers are printed on those rows, so
   * clicking one answers with it; clicking anywhere else on them unfolds.
   *
   * Expanded, the region is the panel's body and the panel knows its own row
   * geometry, so the click is handed down with the summary rows' offset
   * removed.
   */
  handleMouse(event: TuiMouseEvent, mouse: DialogMouse): TuiMouseEventResult | undefined {
    if (this.payload === undefined) return undefined;

    // Expanded, the wheel scrolls the clipped body. Folded, the surface's
    // fallback still steps through the numbered options.
    if (event.type === 'wheel' && this.expanded) {
      const delta = event.wheelDelta ?? 0;
      return { handled: true, render: delta !== 0 && this.scrollBodyBy(delta) };
    }

    if (event.type !== 'click' || event.button !== 'left') return undefined;

    if (event.y < this.summaryRowCount) {
      const range = this.optionRanges.find(
        (entry) => entry.row === event.y && event.x >= entry.start && event.x < entry.end,
      );
      if (range !== undefined) {
        const choice = this.payload.choices[range.choice];
        if (choice === undefined) return undefined;
        // Answering is irreversible; the surface-owned rule set owns the window.
        if (mouse.settling(event)) return { handled: true };
        this.respond(choice);
        return { handled: true, render: true };
      }
      // While the inline input owns the keyboard, folding would hide the field
      // the user is typing a reason into; the click is consumed instead.
      if (this.panel?.isTextEntryActive() === true) return { handled: true };
      this.expanded = !this.expanded;
      return { handled: true, render: true };
    }

    if (!this.expanded) return undefined;
    const handled = this.panel?.handleMouse?.(translateMouse(event, 0, -this.summaryRowCount));
    if (handled !== undefined) return handled;
    // An unhandled click inside the panel reaches the surface's fold fallback,
    // which would hide the field a reason is being typed into.
    if (this.panel?.isTextEntryActive() === true) return { handled: true };
    return undefined;
  }

  /**
   * Scroll the clipped body by `delta` rows; false when it did not move.
   *
   * The region owns the scroll because it owns the clipping: the panel is
   * rendered inline here, so its own docked scroll view never gets a viewport
   * and cannot page.
   */
  private scrollBodyBy(delta: number): boolean {
    const max = Math.max(0, this.bodyTotal - this.bodyRoom);
    const next = Math.max(0, Math.min(this.bodyOffset + delta, max));
    if (next === this.bodyOffset) return false;
    this.bodyOffset = next;
    return true;
  }

  /** The approval owns the keyboard while it is up. */
  wantsFocus(): boolean {
    return true;
  }

  /**
   * Mirror the surface's focus into the panel.
   *
   * The panel's pointer rules and its inline input both key off `focused`.
   * Without this the panel reads as unfocused for as long as it lives in the
   * strip, so every click inside the expanded panel is answered as a focus
   * hand-off and never commits, and the feedback field shows no cursor.
   */
  onFocus(): void {
    if (this.panel !== undefined) this.panel.focused = true;
  }

  onBlur(): void {
    if (this.panel !== undefined) this.panel.focused = false;
  }

  /**
   * Answer the request through the panel.
   *
   * The panel owns the response callback (the dialog host wires it to the
   * approval controller), so routing the surface's shortcuts through it keeps
   * one path for both the folded and expanded forms — including the
   * `requires_feedback` choices, which only the panel knows how to prompt for,
   * and the guard that drops the keystroke the user aimed at their draft.
   *
   * A choice that owes a reason opens the panel's inline input. Folded, that
   * input is not on screen — the region draws only its own summary — so the
   * region unfolds to show it rather than collecting text into nothing.
   */
  private respond(choice: ApprovalPanelChoice): void {
    const index = this.payload?.choices.indexOf(choice) ?? -1;
    if (index >= 0) this.selectedIndex = index;
    this.panel?.selectChoice(choice);
    if (this.panel?.isTextEntryActive() === true) this.expanded = true;
  }

  /** The key hint for the current fold state. */
  private summaryHint(): string {
    return this.expanded
      ? t('tui.chrome.statusSurface.approval.collapseHint')
      : t('tui.chrome.statusSurface.approval.expandHint');
  }

  /**
   * The always-visible rows: what is being asked, then one row per numbered
   * option, then the key hint.
   *
   * One option per row, so the answer reads as a list and the numbers keep
   * their places no matter how wide the column is. The ranges are recorded
   * while the rows are built rather than recomputed by the click handler: two
   * copies of the layout arithmetic is exactly how a hit test drifts from what
   * the user can see.
   */
  private renderSummary(data: ApprovalPanelData, ctx: RegionRenderContext): string[] {
    const palette = ctx.palette;
    const marker = ctx.focused
      ? chalk.hex(palette.accent).bold('▶')
      : chalk.hex(palette.primary).bold('▶');
    // Prefer the panel's own tool-specific prompt: it is what the expanded
    // form shows, and a generic fallback here would be a second phrasing that
    // drifts from it (and drops the wording the tool provided).
    const label = this.panel?.headerText() ?? data.tool_name;
    const question = `${marker} ${chalk.hex(palette.primary).bold(label)}`;
    const hint = chalk.hex(palette.textDim)(`· ${this.summaryHint()}`);
    const ranges: ApprovalOptionRange[] = [];
    const lines: string[] = [question];
    for (const [index, choice] of data.choices.entries()) {
      const number = `${index + 1}`;
      const numberText = chalk.hex(palette.textDim)(`${number}. `);
      const text =
        index === this.selectedIndex
          ? chalk.hex(palette.accent).bold(choice.label)
          : chalk.hex(palette.textStrong)(choice.label);
      // The printed number is part of the option: a reader who clicks the digit
      // they would have typed means the same thing as clicking its label.
      const end = visibleWidth(numberText) + visibleWidth(text);
      ranges.push({ row: index + 1, start: 0, end, choice: index });
      lines.push(`${numberText}${text}`);
    }
    lines.push(hint);
    this.optionRanges = ranges;
    return lines;
  }
}

function wrapIndex(index: number, count: number): number {
  if (count <= 0) return 0;
  return ((index % count) + count) % count;
}
