import type { Event } from '@moonshot-ai/kimi-code-sdk';
import type { Container } from '@moonshot-ai/pi-tui';

import { MoonLoader } from '../components/chrome/moon-loader';
import {
  HelperActivityLine,
  type HelperActivityCopy,
  type HelperActivityPhase,
} from '../components/chrome/prompt-optimizer-activity-line';
import type { TUIState } from '../state';
import { currentTheme } from '../theme';

export interface HelperActivityHost {
  readonly state: TUIState;
}

const TOOL_DETAIL_MAX_CHARS = 60;

/**
 * Owns the one-row live status shown above the input box while a helper run is
 * in flight.
 *
 * The row is mounted as its own child of `state.activityContainer` — the same
 * docked slot the main agent's spinner uses — but it never reads or writes the
 * fields that slot's normal occupant is derived from (`livePane.mode`,
 * `appState.streamingPhase`, `state.activitySpinner`). The controller that
 * rebuilds that occupant therefore cannot clear this row, and this row cannot
 * make the main flow look busy.
 *
 * The activity container is a `VStack`-managed dock slot with a ceiling; it
 * holds the main agent's pane plus, when present, this line. Putting the line in
 * the same container is what "above the input box, in the activity area" means
 * visually, while a separate component keeps the two lifecycles independent.
 */
export class HelperActivityController {
  private readonly host: HelperActivityHost;
  private readonly copy: HelperActivityCopy;
  private line: HelperActivityLine | undefined;
  private spinner: MoonLoader | undefined;
  /** Container the row was last appended to, so a re-mount is not repeated. */
  private attachedTo: Container | undefined;

  constructor(host: HelperActivityHost, copy: HelperActivityCopy) {
    this.host = host;
    this.copy = copy;
  }

  get active(): boolean {
    return this.line !== undefined;
  }

  /**
   * Show the row, starting at the generic "starting" phase.
   *
   * Called before the first event of a helper run so the row exists on the first
   * frame; waiting for the engine's first event would leave a blank slot.
   */
  begin(): void {
    if (this.line !== undefined) return;
    const spinner = new MoonLoader(
      this.host.state.ui,
      'braille',
      (s) => currentTheme.fg('primary', s),
      '',
    );
    spinner.start();
    const line = new HelperActivityLine(spinner, this.copy, () => {
      this.toggleExpanded();
    });
    line.setPhase({ kind: 'starting' });
    this.spinner = spinner;
    this.line = line;
    this.mountLine();
    this.host.state.ui.requestRender();
  }

  /**
   * Keep the row attached to the activity container.
   *
   * `ActivityPaneController` owns that container and rebuilds it with
   * `clear()` whenever the main agent's pane mode changes, which removes every
   * child — this row included, since the two are siblings there rather than
   * one being the other's child. Re-adding is idempotent, so the controller
   * calls this after each phase update and the row comes back on the next
   * frame instead of silently disappearing mid-run.
   */
  private mountLine(): void {
    const line = this.line;
    if (line === undefined) return;
    const container = this.host.state.activityContainer;
    if (this.attachedTo === container && container.children.includes(line)) return;
    // `Container` exposes no membership test beyond its children array, and
    // `addChild` does not dedupe: appending twice would paint the row twice.
    if (container.children.includes(line)) {
      this.attachedTo = container;
      return;
    }
    container.addChild(line);
    this.attachedTo = container;
  }

  /** Whether the row is showing its expanded step list. */
  get expanded(): boolean {
    return this.line?.isExpanded ?? false;
  }

  /** Fold or unfold the step list. Returns whether a row was showing. */
  toggleExpanded(): boolean {
    const line = this.line;
    if (line === undefined) return false;
    const changed = line.toggleExpanded();
    if (changed) this.host.state.ui.requestRender();
    return true;
  }

  setPhase(phase: HelperActivityPhase): void {
    if (this.line === undefined) return;
    this.line.setPhase(phase);
    // The pane controller may have cleared the container since the last event.
    this.mountLine();
    this.host.state.ui.requestRender();
  }

  /**
   * Feed one helper-agent event into the row.
   *
   * Only the three shapes that say what the run is *doing* are consumed: a step
   * start (the model is thinking), a tool call (which tool, and on what), and
   * the return to thinking once that call resolves. Result and delta events are
   * deliberately ignored for the phase, except that assistant text marks the
   * writing phase.
   */
  applyEvent(event: Event): void {
    if (this.line === undefined) return;
    if (event.type === 'turn.step.started' || event.type === 'tool.result') {
      this.setPhase({ kind: 'thinking' });
      return;
    }
    if (event.type === 'tool.call.started') {
      this.setPhase({
        kind: 'tool',
        toolName: event.name,
        detail: toolDetail(event.args),
      });
      return;
    }
    if (event.type === 'assistant.delta') {
      this.setPhase({ kind: 'writing' });
    }
  }

  /** Remove the row and stop its spinner. Idempotent. */
  clear(): void {
    const line = this.line;
    if (line === undefined) return;
    this.line = undefined;
    this.attachedTo = undefined;
    // pi-tui's `Component` has no `remove()`; `Container.removeChild` is the
    // only removal API, so the DOM-flavoured rule does not apply here.
    const removeChild = this.host.state.activityContainer.removeChild.bind(
      this.host.state.activityContainer,
    );
    removeChild(line);
    this.spinner?.stop();
    this.spinner = undefined;
    this.host.state.ui.requestRender();
  }
}

/**
 * The part of a tool call worth showing next to its name: the path for a read,
 * the pattern for a search. Anything longer is cut at the row's own width later,
 * so this only has to stop a whole file body from reaching the label.
 */
function toolDetail(args: unknown): string | undefined {
  if (typeof args !== 'object' || args === null) return undefined;
  const record = args as Record<string, unknown>;
  for (const key of ['path', 'file_path', 'pattern', 'query']) {
    const value = record[key];
    if (typeof value !== 'string' || value.length === 0) continue;
    return value.length <= TOOL_DETAIL_MAX_CHARS
      ? value
      : `${value.slice(0, TOOL_DETAIL_MAX_CHARS)}…`;
  }
  return undefined;
}
