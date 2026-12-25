import { Text, visibleWidth, type TUI } from '@moonshot-ai/pi-tui';
import { Box, TextBlock, themeColor } from '@moonshot-ai/pi-tui/dom';

import { DECORATION } from '#/tui/components/dialogs/dialog-elements';
import { HintRow } from '#/tui/components/dialogs/key-hints';
import { DETACH_HINT_TEXT } from '#/tui/constant/rendering';
import { STATUS_BULLET } from '#/tui/constant/symbols';
import { t } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import { formatTokenCount } from '#/utils/usage/usage-format';

import { CardBranchRow, showCardTexts, type CardText } from './card-header';
import type { ToolCallComponent, ToolCallSubagentSnapshot } from './tool-call';
import { ToolCallGroupComponent, type GroupedCall } from './tool-call-group';

interface PhaseCounts {
  readonly done: number;
  readonly failed: number;
  readonly backgrounded: number;
  readonly running: number;
  readonly waiting: number;
  readonly starting: number;
  readonly terminal: number;
}

type Agent = GroupedCall<ToolCallSubagentSnapshot>;

interface AgentRows {
  readonly main: CardBranchRow;
  readonly detail: CardBranchRow;
}

interface AgentGroupElements {
  readonly bullet: TextBlock;
  readonly title: TextBlock;
  readonly body: Box;
  readonly rows: Map<string, AgentRows>;
  readonly detachHint: HintRow;
}

export class AgentGroupComponent extends ToolCallGroupComponent<
  ToolCallSubagentSnapshot,
  AgentGroupElements,
  Text
> {
  constructor(ui: TUI | undefined) {
    super(ui, new Text('', 0, 0));
  }

  protected snapshotOf(tc: ToolCallComponent): ToolCallSubagentSnapshot {
    return tc.getSubagentSnapshot();
  }

  protected showLines(agents: readonly Agent[]): void {
    const snapshots = agents.map(({ snap }) => snap);
    this.headerLine.setText(this.buildHeader(snapshots));
    this.bodyLines.clear();
    snapshots.forEach((snap, idx) => {
      const isLast = idx === snapshots.length - 1;
      this.appendLines(snap, isLast);
    });
    if (shouldShowDetachHint(snapshots)) {
      this.bodyLines.addChild(new Text(currentTheme.dim(t(DETACH_HINT_TEXT)), 2, 0));
    }
  }

  protected buildElement(): AgentGroupElements {
    const bullet = new TextBlock(STATUS_BULLET);
    Object.assign(bullet.style, {
      width: visibleWidth(STATUS_BULLET),
      flexShrink: 0,
      ...DECORATION,
    });
    const title = new TextBlock();
    Object.assign(title.style, { flexGrow: 1, flexBasis: 0 });
    const header = new Box();
    header.style.flexDirection = 'row';
    header.append(bullet, title);
    const detachHint = new HintRow({ dim: true }, { paddingLeft: 2, paddingRight: 2 });
    const body = new Box();
    body.append(detachHint.element);
    this.append(header, body);
    return { bullet, title, body, rows: new Map(), detachHint };
  }

  protected showElement(dom: AgentGroupElements, agents: readonly Agent[]): void {
    const snapshots = agents.map(({ snap }) => snap);
    const counts = countPhases(snapshots);
    const allDone = snapshots.length > 0 && counts.terminal === snapshots.length;
    dom.bullet.style.color = themeColor(allDone ? 'success' : 'text');
    showCardTexts(dom.title, [
      { text: computeHeaderLabel(snapshots, counts, allDone), style: { bold: true, color: themeColor('primary') } },
      { text: formatHeaderTailPlain(headerTotals(snapshots, allDone)), style: { dim: true } },
    ]);
    agents.forEach(({ toolCallId, snap }, index) => {
      const isLast = index === agents.length - 1;
      const { main, detail } = this.rowsOf(dom, toolCallId);
      main.setBranch(isLast ? '└─' : '├─');
      main.setContent(mainRowTexts(snap));
      const detailText = detailRowText(snap);
      detail.hidden = detailText === undefined;
      if (detailText === undefined) return;
      detail.setBranch(isLast ? '' : '│');
      detail.setContent([detailText]);
    });
    dom.detachHint.text = t(DETACH_HINT_TEXT);
    dom.detachHint.element.hidden = !shouldShowDetachHint(snapshots);
  }

  private rowsOf(dom: AgentGroupElements, toolCallId: string): AgentRows {
    let rows = dom.rows.get(toolCallId);
    if (rows === undefined) {
      rows = { main: new CardBranchRow(3), detail: new CardBranchRow(7) };
      dom.rows.set(toolCallId, rows);
      dom.body.insertBefore(rows.main, dom.detachHint.element);
      dom.body.insertBefore(rows.detail, dom.detachHint.element);
    }
    return rows;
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
    const desc = snap.toolCallDescription || t({ en: '(no description)', zh: '（无描述）' });
    const tail = formatLineTail(snap);
    const namePart = currentTheme.fg('primary', agentType);
    const descPart = dim(`· ${desc}`);
    const stats = formatStats(snap);
    const line1 = `  ${branch1} ${namePart} ${descPart}${stats}${tail}`;
    this.bodyLines.addChild(new Text(line1, 0, 0));

    const branch2 = isLast ? '   ' : '│  ';
    if (snap.phase === 'failed') {
      const errStr = currentTheme.fg('error', errorLine(snap));
      this.bodyLines.addChild(new Text(`  ${branch2}    ${errStr}`, 0, 0));
      return;
    }
    if (snap.phase === 'done' || snap.phase === 'backgrounded') {
      return;
    }
    const activity = snap.latestActivity ?? fallbackActivityForPhase(snap.phase);
    this.bodyLines.addChild(new Text(`  ${branch2}    ${dim(activity)}`, 0, 0));
  }
}

function shouldShowDetachHint(snapshots: readonly ToolCallSubagentSnapshot[]): boolean {
  return snapshots.some(
    (s) =>
      s.foregroundTaskRunning &&
      (s.phase === 'running' ||
        s.phase === 'queued' ||
        s.phase === 'spawning' ||
        s.phase === undefined),
  );
}

function headerTotals(snapshots: readonly ToolCallSubagentSnapshot[], allDone: boolean) {
  const elapsedSeconds = maxElapsedSeconds(snapshots);
  if (!allDone) return { toolCount: 0, tokens: 0, elapsedSeconds };
  return {
    toolCount: snapshots.reduce((acc, s) => acc + s.toolCount, 0),
    tokens: snapshots.reduce((acc, s) => acc + s.tokens, 0),
    elapsedSeconds,
  };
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
      ? t({
          en: `${String(total)} ${[...types][0]} agents finished`,
          zh: `${String(total)} 个 ${[...types][0]} Agent 已结束`,
        })
      : t({ en: `${String(total)} agents finished`, zh: `${String(total)} 个 Agent 已结束` });
  }
  const parts = formatBreakdownParts(counts);
  return parts.length > 0
    ? t({
        en: `Running ${String(total)} agents (${parts.join(', ')})`,
        zh: `正在运行 ${String(total)} 个 Agent（${parts.join('，')}）`,
      })
    : t({ en: `Running ${String(total)} agents`, zh: `正在运行 ${String(total)} 个 Agent` });
}

function mainRowTexts(snap: ToolCallSubagentSnapshot): CardText[] {
  const desc = snap.toolCallDescription || t({ en: '(no description)', zh: '（无描述）' });
  return [
    { text: snap.agentName ?? 'agent', style: { color: themeColor('primary') } },
    { text: ' ' },
    { text: `· ${desc}${formatStatsPlain(snap)} · `, style: { dim: true } },
    ...lineTailTexts(snap),
  ];
}

function errorLine(snap: ToolCallSubagentSnapshot): string {
  const failed = t({ en: 'Failed', zh: '运行失败' });
  const error = (snap.errorText ?? failed).split('\n').at(0) ?? failed;
  return t({ en: `Error: ${error}`, zh: `错误：${error}` });
}

function detailRowText(snap: ToolCallSubagentSnapshot): CardText | undefined {
  if (snap.phase === 'done' || snap.phase === 'backgrounded') return undefined;
  if (snap.phase === 'failed') {
    return { text: errorLine(snap), style: { color: themeColor('error') } };
  }
  return { text: snap.latestActivity ?? fallbackActivityForPhase(snap.phase), style: { dim: true } };
}

function lineTailTexts(snap: ToolCallSubagentSnapshot): CardText[] {
  switch (snap.phase) {
    case 'done':
      return [
        { text: '✓ ', style: { color: themeColor('success'), ...DECORATION } },
        { text: t({ en: 'Completed', zh: '已完成' }), style: { color: themeColor('success') } },
      ];
    case 'failed':
      return [
        { text: '✗ ', style: { color: themeColor('error'), ...DECORATION } },
        { text: t({ en: 'Failed', zh: '失败' }), style: { color: themeColor('error') } },
      ];
    case 'backgrounded':
      return [
        { text: '◐ ', style: { dim: true, ...DECORATION } },
        { text: t({ en: 'backgrounded', zh: '后台运行中' }), style: { dim: true } },
      ];
    case 'queued':
      return [
        { text: '' },
        { text: t({ en: 'Waiting', zh: '等待中' }), style: { color: themeColor('primary') } },
      ];
    case 'running':
      return [
        { text: '' },
        { text: t({ en: 'Running', zh: '运行中' }), style: { color: themeColor('primary') } },
      ];
    case 'spawning':
    case undefined:
      return [
        { text: '' },
        { text: t({ en: 'Starting', zh: '启动中' }), style: { color: themeColor('primary') } },
      ];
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
  if (counts.done > 0) {
    parts.push(t({ en: `${String(counts.done)} done`, zh: `${String(counts.done)} 个已完成` }));
  }
  if (counts.failed > 0) {
    parts.push(t({ en: `${String(counts.failed)} failed`, zh: `${String(counts.failed)} 个失败` }));
  }
  if (counts.backgrounded > 0) {
    parts.push(
      t({
        en: `${String(counts.backgrounded)} backgrounded`,
        zh: `${String(counts.backgrounded)} 个在后台`,
      }),
    );
  }
  if (counts.running > 0) {
    parts.push(
      t({ en: `${String(counts.running)} running`, zh: `${String(counts.running)} 个运行中` }),
    );
  }
  if (counts.waiting > 0) {
    parts.push(
      t({ en: `${String(counts.waiting)} waiting`, zh: `${String(counts.waiting)} 个等待中` }),
    );
  }
  if (counts.starting > 0) {
    parts.push(
      t({ en: `${String(counts.starting)} starting`, zh: `${String(counts.starting)} 个启动中` }),
    );
  }
  return parts;
}

function toolCountText(count: number): string {
  return t({
    en: `${String(count)} tool${count === 1 ? '' : 's'}`,
    zh: `${String(count)} 次工具调用`,
  });
}

function formatStatsPlain(snap: ToolCallSubagentSnapshot): string {
  const parts: string[] = [];
  if (snap.model !== undefined) parts.push(snap.model);
  if (snap.effort !== undefined) parts.push(snap.effort);
  parts.push(toolCountText(snap.toolCount));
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
      return separator + currentTheme.fg('success', t({ en: '✓ Completed', zh: '✓ 已完成' }));
    case 'failed':
      return separator + currentTheme.fg('error', t({ en: '✗ Failed', zh: '✗ 失败' }));
    case 'backgrounded':
      return separator + currentTheme.dim(t({ en: '◐ backgrounded', zh: '◐ 后台运行中' }));
    case 'queued':
      return separator + currentTheme.fg('primary', t({ en: 'Waiting', zh: '等待中' }));
    case 'running':
      return separator + currentTheme.fg('primary', t({ en: 'Running', zh: '运行中' }));
    case 'spawning':
    case undefined:
      return separator + currentTheme.fg('primary', t({ en: 'Starting', zh: '启动中' }));
  }
}

function fallbackActivityForPhase(phase: ToolCallSubagentSnapshot['phase']): string {
  switch (phase) {
    case 'queued':
      return t({ en: 'Waiting to start…', zh: '等待启动…' });
    case 'running':
      return t({ en: 'Still working…', zh: '仍在运行…' });
    case 'spawning':
    case undefined:
      return t({ en: 'Starting…', zh: '正在启动…' });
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
  if (args.toolCount > 0) parts.push(toolCountText(args.toolCount));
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
