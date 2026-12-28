import { Container, Spacer, type Component, type TUI } from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, type DomComponent } from '@moonshot-ai/pi-tui/dom';

import type { ToolCallComponent } from './tool-call';

const THROTTLE_MS = 200;

interface GroupEntry {
  readonly toolCallId: string;
  readonly tc: ToolCallComponent;
}

export interface GroupedCall<TSnapshot> {
  readonly toolCallId: string;
  readonly snap: TSnapshot;
}

export abstract class ToolCallGroupComponent<
  TSnapshot extends { readonly phase: unknown },
  TElements,
  THeader extends Component,
>
  extends Box
  implements DomComponent
{
  protected readonly bodyLines = new Container();
  private readonly entries: GroupEntry[] = [];
  private readonly lines = new Container();
  private dom: TElements | undefined;
  private throttleTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingFlush = false;
  private lastFlushPhases = new Map<string, TSnapshot['phase']>();
  private projectionVersion = 0;

  constructor(
    private readonly ui: TUI | undefined,
    protected readonly headerLine: THeader,
  ) {
    super();
    this.lines.addChild(new Spacer(1));
    this.lines.addChild(headerLine);
    this.lines.addChild(this.bodyLines);
  }

  size(): number {
    return this.entries.length;
  }

  getToolComponents(): readonly ToolCallComponent[] {
    return this.entries.map((entry) => entry.tc);
  }

  get transcriptProjectionVersion(): number {
    return this.projectionVersion + this.entries.reduce(
      (version, entry) => version + entry.tc.transcriptProjectionVersion,
      0,
    );
  }

  attach(toolCallId: string, tc: ToolCallComponent): void {
    if (this.entries.some((e) => e.toolCallId === toolCallId)) return;
    this.entries.push({ toolCallId, tc });
    this.projectionVersion += 1;
    tc.setSnapshotListener(() => {
      this.scheduleRender();
    });
    this.flushRender();
  }

  render(width: number): readonly string[] {
    return this.lines.render(width);
  }

  invalidate(): void {
    const calls = this.calls();
    this.showLines(calls);
    if (this.dom !== undefined) this.showElement(this.dom, calls);
    this.lines.invalidate();
  }

  [DOM_ELEMENT](): Box {
    if (this.dom === undefined) {
      this.style.paddingTop = 1;
      this.dom = this.buildElement();
      this.showElement(this.dom, this.calls());
    }
    return this;
  }

  override connectedCallback(): void {
    if (this.pendingFlush) {
      this.flushRender();
    }
  }

  override disconnectedCallback(): void {
    if (this.throttleTimer !== null) {
      clearTimeout(this.throttleTimer);
      this.throttleTimer = null;
      this.pendingFlush = true;
    }
  }

  dispose(): void {
    if (this.throttleTimer !== null) {
      clearTimeout(this.throttleTimer);
      this.throttleTimer = null;
    }
    this.pendingFlush = false;
    for (const e of this.entries) {
      e.tc.setSnapshotListener(undefined);
    }
  }

  protected abstract snapshotOf(tc: ToolCallComponent): TSnapshot;

  protected abstract showLines(calls: readonly GroupedCall<TSnapshot>[]): void;

  protected abstract buildElement(): TElements;

  protected abstract showElement(dom: TElements, calls: readonly GroupedCall<TSnapshot>[]): void;

  protected flushRender(): void {
    if (this.throttleTimer !== null) {
      clearTimeout(this.throttleTimer);
      this.throttleTimer = null;
    }
    this.pendingFlush = false;
    const calls = this.calls();
    this.showLines(calls);
    if (this.dom !== undefined) this.showElement(this.dom, calls);
    this.lastFlushPhases = new Map(calls.map(({ toolCallId, snap }) => [toolCallId, snap.phase]));
    this.ui?.requestRender();
  }

  private scheduleRender(): void {
    if (this.dom !== undefined && !this.isConnected) {
      this.pendingFlush = true;
      return;
    }
    if (this.detectPhaseTransition()) {
      this.flushRender();
      return;
    }
    if (this.throttleTimer !== null) return;
    this.throttleTimer = setTimeout(() => {
      this.throttleTimer = null;
      this.flushRender();
    }, THROTTLE_MS);
  }

  private detectPhaseTransition(): boolean {
    return this.entries.some(
      ({ toolCallId, tc }) => this.lastFlushPhases.get(toolCallId) !== this.snapshotOf(tc).phase,
    );
  }

  private calls(): GroupedCall<TSnapshot>[] {
    return this.entries.map(({ toolCallId, tc }) => ({ toolCallId, snap: this.snapshotOf(tc) }));
  }
}
