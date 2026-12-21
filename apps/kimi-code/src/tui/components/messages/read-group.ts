import type { TUI } from '@moonshot-ai/pi-tui';
import { Container, Spacer, Text } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  Span,
  themeColor,
  type DomComponent,
} from '@moonshot-ai/pi-tui/dom';

import { STATUS_BULLET } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';
import type { PointerLook } from '#/tui/theme/theme';

import type { ToolCallComponent, ToolCallReadSnapshot } from './tool-call';
import { buildTreeBranchRow, createToolCardFrame } from './tool-renderers/types';
import {
  bindPointerLook,
  TruncatedHeaderLine,
  type HeaderContent,
} from './truncated-header-line';

const THROTTLE_MS = 200;
const dimHeaderStyle = (text: string): string => currentTheme.dim(text);

interface ReadEntry {
  readonly toolCallId: string;
  readonly tc: ToolCallComponent;
}

export class ReadGroupComponent extends Container implements DomComponent {
  private readonly entries: ReadEntry[] = [];
  private readonly headerText: TruncatedHeaderLine;
  private readonly bodyContainer: Container;
  private domElement: Box | undefined;
  private domHeaderRow: Box | undefined;
  private domBodyBox: Box | undefined;
  private layoutWidth = 76;
  private headerLook: PointerLook | undefined;
  private throttleTimer: ReturnType<typeof setTimeout> | null = null;
  private lastFlushPhases = new Map<string, ToolCallReadSnapshot['phase']>();
  private _invalidating = false;
  private expanded = false;
  private projectionVersion = 0;

  constructor(private readonly ui: TUI | undefined) {
    super();
    this.addChild(new Spacer(1));
    this.headerText = new TruncatedHeaderLine('');
    this.addChild(this.headerText);
    this.bodyContainer = new Container();
    this.addChild(this.bodyContainer);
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

  setExpanded(expanded: boolean): void {
    if (this.expanded === expanded) return;
    this.expanded = expanded;
    this.flushRender();
  }

  hasHiddenContent(): boolean {
    return this.entries.length > 0;
  }

  isExpanded(): boolean {
    return this.expanded;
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

  private scheduleRender(): void {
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
    for (const e of this.entries) {
      const phase = e.tc.getReadSnapshot().phase;
      if (this.lastFlushPhases.get(e.toolCallId) !== phase) return true;
    }
    return false;
  }

  private flushRender(): void {
    if (this.throttleTimer !== null) {
      clearTimeout(this.throttleTimer);
      this.throttleTimer = null;
    }

    const snapshots = this.entries.map((e) => e.tc.getReadSnapshot());
    let pending = 0;
    let failed = 0;
    let totalLines = 0;
    for (const snap of snapshots) {
      if (snap.phase === 'pending') pending += 1;
      else if (snap.phase === 'failed') failed += 1;
      else totalLines += snap.lines;
    }
    this.headerText.setText(this.buildHeader(snapshots.length, pending, failed, totalLines));
    const expandable = this.hasHiddenContent();
    this.headerText.setPointerLook(expandable ? this.headerLook : undefined);
    if (this.domHeaderRow !== undefined) {
      this.domHeaderRow.style.cursor = expandable ? 'pointer' : undefined;
    }

    this.bodyContainer.clear();
    if (this.expanded) {
      const visibleSnapshots = snapshots.filter(
        (snap) => snap.filePath !== undefined && snap.filePath.length > 0,
      );
      visibleSnapshots.forEach((snap, idx) => {
        const isLast = idx === visibleSnapshots.length - 1;
        this.bodyContainer.addChild(new Text(this.buildBodyLine(snap, isLast), 0, 0));
      });
    }
    this.lastFlushPhases.clear();
    this.entries.forEach((entry, i) => {
      const snap = snapshots[i];
      if (snap !== undefined) this.lastFlushPhases.set(entry.toolCallId, snap.phase);
    });

    this.syncDomBody(snapshots);
    this.invalidate();
    this.ui?.requestRender();
  }

  setLayoutWidth(width: number): void {
    const next = Math.max(1, width);
    if (next === this.layoutWidth) return;
    this.layoutWidth = next;
    this.headerText.setLayoutWidth(next);
  }

  [DOM_ELEMENT](): Box {
    if (this.domElement === undefined) {
      const { root, headerRow, bodyBox } = createToolCardFrame(this.headerText[DOM_ELEMENT]());
      this.domHeaderRow = headerRow;
      headerRow.style.cursor = this.hasHiddenContent() ? 'pointer' : undefined;
      bindPointerLook(headerRow, (look) => {
        this.headerLook = look;
        this.headerText.setPointerLook(this.hasHiddenContent() ? look : undefined);
      });
      this.domElement = root;
      this.domBodyBox = bodyBox;
      this.syncDomBody(this.entries.map((e) => e.tc.getReadSnapshot()));
    }
    return this.domElement;
  }

  private syncDomBody(snapshots: readonly ToolCallReadSnapshot[]): void {
    const bodyBox = this.domBodyBox;
    if (bodyBox === undefined) return;
    if (!this.expanded) {
      bodyBox.hidden = true;
      bodyBox.replaceChildren();
      return;
    }
    bodyBox.hidden = false;
    const visibleSnapshots = snapshots.filter(
      (snap) => snap.filePath !== undefined && snap.filePath.length > 0,
    );
    bodyBox.replaceChildren(
      ...visibleSnapshots.map((snap, idx) =>
        this.buildBodyRowElement(snap, idx === visibleSnapshots.length - 1),
      ),
    );
  }

  private buildBodyRowElement(snap: ToolCallReadSnapshot, isLast: boolean): Box {
    const pathSpan = new Span(snap.filePath ?? '');
    pathSpan.style.color = themeColor('text');
    const tailSpan = new Span();
    if (snap.phase === 'pending') {
      tailSpan.textContent = ' · reading…';
      tailSpan.style.dim = true;
    } else if (snap.phase === 'failed') {
      tailSpan.textContent = ' · failed';
      tailSpan.style.color = themeColor('error');
    } else {
      tailSpan.textContent = ` · ${String(snap.lines)} ${snap.lines === 1 ? 'line' : 'lines'}`;
      tailSpan.style.dim = true;
    }
    return buildTreeBranchRow(isLast ? '└─ ' : '├─ ', 3, [pathSpan, tailSpan]);
  }

  private buildHeader(
    total: number,
    pending: number,
    failed: number,
    totalLines: number,
  ): HeaderContent {
    if (pending > 0) {
      const bullet = currentTheme.fg('text', STATUS_BULLET);
      const label = currentTheme.boldFg('primary', `Reading ${String(total)} files…`);
      return {
        marker: bullet,
        head: label,
        flex: { text: '', keep: 'head' },
        tail: '',
      };
    }

    if (failed === total) {
      const bullet = currentTheme.fg('error', '✗ ');
      const label = currentTheme.boldFg('error', `Read ${String(total)} files`);
      return {
        marker: bullet,
        head: `${label}${currentTheme.fg('error', ' · failed')}`,
        flex: { text: '', keep: 'head' },
        tail: '',
      };
    }

    const bullet = currentTheme.fg('success', STATUS_BULLET);
    const label = currentTheme.boldFg('primary', `Read ${String(total)} files`);
    return {
      marker: bullet,
      head: label,
      flex: {
        text: ` · ${String(totalLines)} ${totalLines === 1 ? 'line' : 'lines'}`,
        style: dimHeaderStyle,
        keep: 'head',
      },
      tail: failed > 0 ? currentTheme.fg('error', ` · ${String(failed)} failed`) : '',
    };
  }

  private buildBodyLine(snap: ToolCallReadSnapshot, isLast: boolean): string {
    const dim = (text: string): string => currentTheme.dim(text);
    const branch = isLast ? '└─' : '├─';
    const path = snap.filePath ?? '';
    const pathPart = currentTheme.fg('text', path);

    let tail: string;
    if (snap.phase === 'pending') {
      tail = dim(' · reading…');
    } else if (snap.phase === 'failed') {
      tail = currentTheme.fg('error', ' · failed');
    } else {
      tail = dim(` · ${String(snap.lines)} ${snap.lines === 1 ? 'line' : 'lines'}`);
    }
    return `  ${branch} ${pathPart}${tail}`;
  }

  override invalidate(): void {
    if (this._invalidating) {
      super.invalidate();
      return;
    }
    this._invalidating = true;
    this.flushRender();
    this._invalidating = false;
  }

  dispose(): void {
    if (this.throttleTimer !== null) {
      clearTimeout(this.throttleTimer);
      this.throttleTimer = null;
    }
    for (const e of this.entries) {
      e.tc.setSnapshotListener(undefined);
    }
  }
}
