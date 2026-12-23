import { Container, Spacer, Text, visibleWidth, type TUI } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  Span,
  TextBlock,
  themeColor,
  type DomComponent,
  type Element,
  type SpanStyle,
} from '@moonshot-ai/pi-tui/dom';

import { DETACH_HINT_TEXT } from '#/tui/constant/rendering';
import { STATUS_BULLET } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';
import { formatTokenCount } from '#/utils/usage/usage-format';

import type { ToolCallComponent, ToolCallSubagentSnapshot } from './tool-call';
import { buildTreeBranchRow, createToolCardFrame } from './tool-renderers/types';

const THROTTLE_MS = 200;

interface AgentEntry {
  readonly toolCallId: string;
  readonly tc: ToolCallComponent;
}

interface PhaseCounts {
  readonly done: number;
  readonly failed: number;
  readonly backgrounded: number;
  readonly running: number;
  readonly waiting: number;
  readonly starting: number;
  readonly terminal: number;
}

function styledSpan(text: string, style: SpanStyle): Span {
  const node = new Span(text);
  Object.assign(node.style, style);
  return node;
}

export class AgentGroupComponent extends Container implements DomComponent {
  private readonly entries: AgentEntry[] = [];
  private readonly headerText: Text;
  private readonly bodyContainer: Container;
  private domElement: Box | undefined;
  private domBulletBlock: TextBlock | undefined;
  private domHeaderBlock: TextBlock | undefined;
  private domBodyBox: Box | undefined;
  private throttleTimer: ReturnType<typeof setTimeout> | null = null;
  private lastFlushPhases = new Map<string, ToolCallSubagentSnapshot['phase']>();
  private _invalidating = false;
  private projectionVersion = 0;

  constructor(private readonly ui: TUI | undefined) {
    super();
    this.addChild(new Spacer(1));
    this.headerText = new Text('', 0, 0);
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
    let changed = false;
    for (const e of this.entries) {
      const phase = e.tc.getSubagentSnapshot().phase;
      if (this.lastFlushPhases.get(e.toolCallId) !== phase) {
        changed = true;
        break;
      }
    }
    return changed;
  }

  private flushRender(): void {
    if (this.throttleTimer !== null) {
      clearTimeout(this.throttleTimer);
      this.throttleTimer = null;
    }

    const snapshots = this.entries.map((e) => e.tc.getSubagentSnapshot());
    this.headerText.setText(this.buildHeader(snapshots));
    this.bodyContainer.clear();
    snapshots.forEach((snap, idx) => {
      const isLast = idx === snapshots.length - 1;
      this.appendLines(snap, isLast);
    });
    if (this.shouldShowDetachHint(snapshots)) {
      this.bodyContainer.addChild(new Text(currentTheme.dim(DETACH_HINT_TEXT), 2, 0));
    }

    this.lastFlushPhases.clear();
    this.entries.forEach((entry, i) => {
      const snap = snapshots[i];
      if (snap !== undefined) this.lastFlushPhases.set(entry.toolCallId, snap.phase);
    });

    this.syncDomElements(snapshots);
    this.invalidate();
    this.ui?.requestRender();
  }

  [DOM_ELEMENT](): Box {
    if (this.domElement === undefined) {
      const bulletBlock = new TextBlock(STATUS_BULLET);
      Object.assign(bulletBlock.style, {
        width: visibleWidth(STATUS_BULLET),
        flexShrink: 0,
        userSelect: 'none',
      });
      const headerBlock = new TextBlock();
      Object.assign(headerBlock.style, { flexGrow: 1, flexBasis: 0 });
      const { root, headerRow, bodyBox } = createToolCardFrame(bulletBlock, headerBlock);
      headerRow.style.flexDirection = 'row';
      this.domElement = root;
      this.domBulletBlock = bulletBlock;
      this.domHeaderBlock = headerBlock;
      this.domBodyBox = bodyBox;
      this.syncDomElements(this.entries.map((e) => e.tc.getSubagentSnapshot()));
    }
    return this.domElement;
  }

  private syncDomElements(snapshots: readonly ToolCallSubagentSnapshot[]): void {
    if (this.domElement === undefined) return;
    const total = snapshots.length;
    const counts = countPhases(snapshots);
    const allDone = total > 0 && counts.terminal === total;
    const elapsedSeconds = maxElapsedSeconds(snapshots);

    this.domBulletBlock!.style.color = themeColor(allDone ? 'success' : 'text');
    const headerLabel = computeHeaderLabel(snapshots, counts, allDone);
    const headerTailPlain = formatHeaderTailPlain(
      allDone
        ? {
            toolCount: snapshots.reduce((acc, s) => acc + s.toolCount, 0),
            tokens: snapshots.reduce((acc, s) => acc + s.tokens, 0),
            elapsedSeconds,
          }
        : { toolCount: 0, tokens: 0, elapsedSeconds },
    );
    this.domHeaderBlock!.replaceChildren(
      styledSpan(headerLabel, { bold: true, color: themeColor('primary') }),
      ...(headerTailPlain.length > 0 ? [styledSpan(headerTailPlain, { dim: true })] : []),
    );

    const bodyChildren: Element[] = [];
    snapshots.forEach((snap, idx) => {
      const isLast = idx === snapshots.length - 1;
      bodyChildren.push(...buildAgentDomRows(snap, isLast));
    });
    if (this.shouldShowDetachHint(snapshots)) {
      const hintBox = new Box();
      Object.assign(hintBox.style, { paddingLeft: 2, paddingRight: 2, userSelect: 'none' });
      const hintBlock = new TextBlock(DETACH_HINT_TEXT);
      hintBlock.style.dim = true;
      hintBox.append(hintBlock);
      bodyChildren.push(hintBox);
    }
    this.domBodyBox!.replaceChildren(...bodyChildren);
  }

  private buildHeader(snapshots: readonly ToolCallSubagentSnapshot[]): string {
    const total = snapshots.length;
    const counts = countPhases(snapshots);
    const allDone = counts.terminal === total;
    const bullet = allDone
      ? currentTheme.fg('success', STATUS_BULLET)
      : currentTheme.fg('text', STATUS_BULLET);
    const elapsedSeconds = maxElapsedSeconds(snapshots);
    const headerLabel = computeHeaderLabel(snapshots, counts, allDone);

    if (allDone) {
      const totalTools = snapshots.reduce((acc, s) => acc + s.toolCount, 0);
      const totalTokens = snapshots.reduce((acc, s) => acc + s.tokens, 0);
      const tail = formatHeaderTail({ toolCount: totalTools, tokens: totalTokens, elapsedSeconds });
      return `${bullet}${currentTheme.boldFg('primary', headerLabel)}${tail}`;
    }

    const tail = formatHeaderTail({ toolCount: 0, tokens: 0, elapsedSeconds });
    return `${bullet}${currentTheme.boldFg('primary', headerLabel)}${tail}`;
  }

  private appendLines(snap: ToolCallSubagentSnapshot, isLast: boolean): void {
    const dim = (text: string) => currentTheme.dim(text);

    const branch1 = isLast ? '└─' : '├─';
    const agentType = snap.agentName ?? 'agent';
    const desc = snap.toolCallDescription || '(no description)';
    const tail = formatLineTail(snap);
    const namePart = currentTheme.fg('primary', agentType);
    const descPart = dim(`· ${desc}`);
    const stats = formatStats(snap);
    const line1 = `  ${branch1} ${namePart} ${descPart}${stats}${tail}`;
    this.bodyContainer.addChild(new Text(line1, 0, 0));

    const branch2 = isLast ? '   ' : '│  ';
    if (snap.phase === 'failed') {
      const errLine = (snap.errorText ?? 'Failed').split('\n').at(0) ?? 'Failed';
      const errStr = currentTheme.fg('error', `Error: ${errLine}`);
      this.bodyContainer.addChild(new Text(`  ${branch2}    ${errStr}`, 0, 0));
      return;
    }
    if (snap.phase === 'done' || snap.phase === 'backgrounded') {
      return;
    }
    const activity = snap.latestActivity ?? fallbackActivityForPhase(snap.phase);
    this.bodyContainer.addChild(new Text(`  ${branch2}    ${dim(activity)}`, 0, 0));
  }

  private shouldShowDetachHint(snapshots: readonly ToolCallSubagentSnapshot[]): boolean {
    return snapshots.some(
      (s) =>
        s.foregroundTaskRunning &&
        (s.phase === 'running' ||
          s.phase === 'queued' ||
          s.phase === 'spawning' ||
          s.phase === undefined),
    );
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

function computeHeaderLabel(
  snapshots: readonly ToolCallSubagentSnapshot[],
  counts: PhaseCounts,
  allDone: boolean,
): string {
  const total = snapshots.length;
  if (allDone) {
    const types = new Set(snapshots.map((s) => s.agentName).filter((n) => n !== undefined));
    return types.size === 1
      ? `${String(total)} ${[...types][0]} agents finished`
      : `${String(total)} agents finished`;
  }
  const parts = formatBreakdownParts(counts);
  return parts.length > 0
    ? `Running ${String(total)} agents (${parts.join(', ')})`
    : `Running ${String(total)} agents`;
}

function buildAgentDomRows(snap: ToolCallSubagentSnapshot, isLast: boolean): Box[] {
  const agentType = snap.agentName ?? 'agent';
  const desc = snap.toolCallDescription || '(no description)';
  const row1 = buildTreeBranchRow(isLast ? '└─ ' : '├─ ', 3, [
    styledSpan(agentType, { color: themeColor('primary') }),
    ' ',
    styledSpan(`· ${desc}${formatStatsPlain(snap)} · `, { dim: true }),
    ...formatLineTailSpans(snap),
  ]);
  if (snap.phase === 'done' || snap.phase === 'backgrounded') return [row1];

  const secondNodes =
    snap.phase === 'failed'
      ? [
          styledSpan(
            `Error: ${(snap.errorText ?? 'Failed').split('\n').at(0) ?? 'Failed'}`,
            { color: themeColor('error') },
          ),
        ]
      : [styledSpan(snap.latestActivity ?? fallbackActivityForPhase(snap.phase), { dim: true })];
  return [row1, buildTreeBranchRow(isLast ? '       ' : '│      ', 7, secondNodes)];
}

function formatLineTailSpans(snap: ToolCallSubagentSnapshot): Span[] {
  switch (snap.phase) {
    case 'done':
      return [
        styledSpan('✓ ', { color: themeColor('success'), userSelect: 'none' }),
        styledSpan('Completed', { color: themeColor('success') }),
      ];
    case 'failed':
      return [
        styledSpan('✗ ', { color: themeColor('error'), userSelect: 'none' }),
        styledSpan('Failed', { color: themeColor('error') }),
      ];
    case 'backgrounded':
      return [
        styledSpan('◐ ', { dim: true, userSelect: 'none' }),
        styledSpan('backgrounded', { dim: true }),
      ];
    case 'queued':
      return [styledSpan('Waiting', { color: themeColor('primary') })];
    case 'running':
      return [styledSpan('Running', { color: themeColor('primary') })];
    case 'spawning':
    case undefined:
      return [styledSpan('Starting', { color: themeColor('primary') })];
  }
}

function countPhases(snapshots: readonly ToolCallSubagentSnapshot[]): PhaseCounts {
  let done = 0;
  let failed = 0;
  let backgrounded = 0;
  let running = 0;
  let waiting = 0;
  let starting = 0;

  for (const snap of snapshots) {
    switch (snap.phase) {
      case 'done':
        done += 1;
        break;
      case 'failed':
        failed += 1;
        break;
      case 'backgrounded':
        backgrounded += 1;
        break;
      case 'queued':
        waiting += 1;
        break;
      case 'running':
        running += 1;
        break;
      case 'spawning':
      case undefined:
        starting += 1;
        break;
    }
  }

  return {
    done,
    failed,
    backgrounded,
    running,
    waiting,
    starting,
    terminal: done + failed + backgrounded,
  };
}

function formatBreakdownParts(counts: PhaseCounts): string[] {
  const parts: string[] = [];
  if (counts.done > 0) parts.push(`${String(counts.done)} done`);
  if (counts.failed > 0) parts.push(`${String(counts.failed)} failed`);
  if (counts.backgrounded > 0) parts.push(`${String(counts.backgrounded)} backgrounded`);
  if (counts.running > 0) parts.push(`${String(counts.running)} running`);
  if (counts.waiting > 0) parts.push(`${String(counts.waiting)} waiting`);
  if (counts.starting > 0) parts.push(`${String(counts.starting)} starting`);
  return parts;
}

function formatStatsPlain(snap: ToolCallSubagentSnapshot): string {
  const parts: string[] = [];
  if (snap.model !== undefined) parts.push(snap.model);
  if (snap.effort !== undefined) parts.push(snap.effort);
  parts.push(`${String(snap.toolCount)} tool${snap.toolCount === 1 ? '' : 's'}`);
  if (snap.elapsedSeconds !== undefined) parts.push(formatElapsed(snap.elapsedSeconds));
  if (snap.tokens > 0) parts.push(formatTokens(snap.tokens));
  return ` · ${parts.join(' · ')}`;
}

function formatStats(snap: ToolCallSubagentSnapshot): string {
  return currentTheme.dim(formatStatsPlain(snap));
}

function formatLineTail(snap: ToolCallSubagentSnapshot): string {
  const separator = currentTheme.dim(' · ');
  switch (snap.phase) {
    case 'done':
      return separator + currentTheme.fg('success', '✓ Completed');
    case 'failed':
      return separator + currentTheme.fg('error', '✗ Failed');
    case 'backgrounded':
      return separator + currentTheme.dim('◐ backgrounded');
    case 'queued':
      return separator + currentTheme.fg('primary', 'Waiting');
    case 'running':
      return separator + currentTheme.fg('primary', 'Running');
    case 'spawning':
    case undefined:
      return separator + currentTheme.fg('primary', 'Starting');
  }
}

function fallbackActivityForPhase(phase: ToolCallSubagentSnapshot['phase']): string {
  switch (phase) {
    case 'queued':
      return 'Waiting to start…';
    case 'running':
      return 'Still working…';
    case 'spawning':
    case undefined:
      return 'Starting…';
    case 'done':
    case 'failed':
    case 'backgrounded':
      return '';
  }
}

function formatHeaderTailPlain(args: {
  readonly toolCount: number;
  readonly tokens: number;
  readonly elapsedSeconds: number | undefined;
}): string {
  const parts: string[] = [];
  if (args.toolCount > 0) parts.push(`${String(args.toolCount)} tool${args.toolCount === 1 ? '' : 's'}`);
  if (args.tokens > 0) parts.push(formatTokens(args.tokens));
  if (args.elapsedSeconds !== undefined) parts.push(formatElapsed(args.elapsedSeconds));
  return parts.length > 0 ? ` · ${parts.join(' · ')}` : '';
}

function formatHeaderTail(args: {
  readonly toolCount: number;
  readonly tokens: number;
  readonly elapsedSeconds: number | undefined;
}): string {
  const plain = formatHeaderTailPlain(args);
  return plain.length > 0 ? currentTheme.dim(plain) : '';
}

function maxElapsedSeconds(snapshots: readonly ToolCallSubagentSnapshot[]): number | undefined {
  let max: number | undefined;
  for (const snap of snapshots) {
    const elapsed = snap.elapsedSeconds;
    if (elapsed === undefined) continue;
    max = max === undefined ? elapsed : Math.max(max, elapsed);
  }
  return max;
}

function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${String(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `${String(minutes)}m ${String(remainder)}s`;
}

function formatTokens(n: number): string {
  return `${formatTokenCount(n)} tok`;
}
