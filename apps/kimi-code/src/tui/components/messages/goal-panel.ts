import { Text, truncateToWidth, visibleWidth, wrapTextWithAnsi } from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, type DomComponent, type TextBlock, themeColor } from '@moonshot-ai/pi-tui/dom';
import type { GoalSnapshot, GoalStatus } from '@moonshot-ai/kimi-code-sdk';

import { multiLine } from '#/tui/components/dialogs/dialog-elements';
import { MESSAGE_INDENT, WIDTH_BEFORE_LAYOUT } from '#/tui/constant/rendering';
import { STATUS_BULLET } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';
import type { ColorToken } from '#/tui/theme';
import { formatTokenCount } from '#/utils/usage/usage-format';
import { formatGoalElapsed } from './goal-format';
import { renderUsagePanel, styledPanelLine, UsagePanelComponent, type PanelPart } from './usage-panel';

const WRAP_WIDTH = 72;
const MAX_OBJECTIVE_LINES = 6;
const MAX_CRITERION_LINES = 3;
const LABEL_WIDTH = 11;
const PANEL_CHROME_WIDTH = 6;

function renderLifecycleLine(label: string, width: number): string[] {
  if (width <= 0) return [''];

  const marker = currentTheme.boldFg('primary', STATUS_BULLET);
  const text = new Text(currentTheme.boldFg('primary', label), 0, 0);
  const contentWidth = Math.max(1, width - visibleWidth(STATUS_BULLET));
  return [
    '',
    ...text
      .render(contentWidth)
      .map((line, index) => (index === 0 ? marker : MESSAGE_INDENT) + line.trimEnd()),
  ];
}

function bulletColumn(tone: ColorToken): TextBlock {
  return multiLine(STATUS_BULLET, {
    width: MESSAGE_INDENT.length,
    flexShrink: 0,
    userSelect: 'none',
    bold: true,
    color: themeColor(tone),
  });
}

class GoalLifecycleMessage extends Box implements DomComponent {
  constructor(private readonly label: string) {
    super();
    Object.assign(this.style, { flexDirection: 'row', paddingTop: 1 });
    this.append(
      bulletColumn('primary'),
      multiLine(label, { flexGrow: 1, flexBasis: 0, bold: true, color: themeColor('primary') }),
    );
  }

  invalidate(): void {}

  render(width: number): string[] {
    return renderLifecycleLine(this.label, width);
  }

  [DOM_ELEMENT](): Box {
    return this;
  }
}

export class GoalSetMessageComponent extends GoalLifecycleMessage {
  constructor() {
    super('Goal set');
  }
}

export class UpcomingGoalAddedMessageComponent extends GoalLifecycleMessage {
  constructor() {
    super('Upcoming goal added. It will start after the current goal is complete.');
  }
}

export class GoalCompletionMessageComponent extends Box implements DomComponent {
  private readonly headline: string;
  private readonly details: string;

  constructor(message: string) {
    super();
    const [headline = '', ...details] = message.trim().split(/\r?\n/);
    this.headline = headline;
    this.details = details.join('\n').trim();
    const body = new Box();
    Object.assign(body.style, { flexGrow: 1, flexBasis: 0 });
    body.append(multiLine(this.headline, { bold: true, color: themeColor('success') }));
    if (this.details.length > 0) body.append(multiLine(this.details, { color: themeColor('textDim') }));
    Object.assign(this.style, { flexDirection: 'row', paddingTop: 1 });
    this.append(bulletColumn('success'), body);
    this.hidden = this.headline.length === 0;
  }

  invalidate(): void {}

  render(width: number): string[] {
    if (this.headline.length === 0) return [];

    const bullet = currentTheme.boldFg('success', STATUS_BULLET);
    const bulletWidth = visibleWidth(STATUS_BULLET);
    const contentWidth = Math.max(1, width - bulletWidth);
    const lines: string[] = [''];

    const headlineText = new Text(currentTheme.boldFg('success', this.headline), 0, 0);
    const headlineLines = headlineText.render(contentWidth);
    for (let i = 0; i < headlineLines.length; i += 1) {
      lines.push((i === 0 ? bullet : MESSAGE_INDENT) + headlineLines[i]);
    }

    if (this.details.length > 0) {
      const detailLines = new Text(currentTheme.fg('textDim', this.details), 0, 0).render(
        contentWidth,
      );
      for (const line of detailLines) {
        lines.push(MESSAGE_INDENT + line);
      }
    }

    return lines;
  }

  [DOM_ELEMENT](): Box {
    return this;
  }
}

export class GoalStatusMessageComponent extends Box implements DomComponent {
  private readonly panel: UsagePanelComponent;
  private wrapWidth = goalPanelWrapWidth(WIDTH_BEFORE_LAYOUT);

  constructor(private readonly goal: GoalSnapshot) {
    super();
    this.panel = new UsagePanelComponent(
      () => goalReportParts(this.goal, this.wrapWidth),
      'primary',
      goalPanelTitle(goal),
    );
    this.style.paddingTop = 1;
    this.append(this.panel);
  }

  invalidate(): void {}

  setLayoutWidth(width: number): void {
    const wrapWidth = goalPanelWrapWidth(width);
    if (wrapWidth === this.wrapWidth) return;
    this.wrapWidth = wrapWidth;
    this.panel.invalidate();
  }

  render(width: number): string[] {
    const lines = buildGoalReportLines(this.goal, goalPanelWrapWidth(width));
    return ['', ...renderUsagePanel(lines, width, 'primary', goalPanelTitle(this.goal))];
  }

  [DOM_ELEMENT](): Box {
    return this;
  }
}

function goalPanelWrapWidth(width: number): number {
  return Math.max(1, width - PANEL_CHROME_WIDTH);
}

export function goalPanelTitle(goal: GoalSnapshot): string {
  return ` Goal · ${goal.status} `;
}

export function buildGoalReportLines(goal: GoalSnapshot, wrapWidth: number = WRAP_WIDTH): string[] {
  return goalReportParts(goal, wrapWidth).map(styledPanelLine);
}

function goalReportParts(goal: GoalSnapshot, wrapWidth: number): PanelPart[][] {
  const statusColor = statusToken(goal.status);
  const bar: PanelPart[] = [
    { text: '▌', tone: statusColor, userSelect: 'none' },
    { text: ' ', userSelect: 'none' },
  ];
  const value = (text: string): PanelPart => ({ text, tone: 'text' });
  const muted = (text: string): PanelPart => ({ text, tone: 'textDim' });
  const isComplete = goal.status === 'complete';
  const reason = goal.terminalReason;
  const showReason =
    (goal.status === 'paused' && reason !== undefined) || goal.status === 'blocked' || isComplete;
  const lines: PanelPart[][] = [];

  const blockquoteWrapWidth = Math.max(1, wrapWidth - visibleWidth('▌ '));
  for (const line of wrap(goal.objective, blockquoteWrapWidth, MAX_OBJECTIVE_LINES)) {
    lines.push([...bar, value(line)]);
  }
  if (goal.completionCriterion !== undefined) {
    for (const line of wrap(`✓ ${goal.completionCriterion}`, blockquoteWrapWidth, MAX_CRITERION_LINES)) {
      lines.push([...bar, muted(line)]);
    }
  }
  lines.push([]);

  const row = (label: string, ...parts: PanelPart[]): PanelPart[] => [
    muted(label.padEnd(LABEL_WIDTH)),
    ...parts,
  ];

  if (showReason) {
    const status: PanelPart = { text: goal.status, tone: statusColor };
    lines.push(reason === undefined ? row('Status', status) : row('Status', status, muted(` — ${reason}`)));
  }
  lines.push(row('Running', value(formatGoalElapsed(goal.wallClockMs))));
  lines.push(row('Turns', value(`${goal.turnsUsed}`)));
  lines.push(row('Tokens', value(formatTokenCount(goal.tokensUsed))));
  if (!isComplete) {
    const stop = formatStopRow(goal);
    lines.push(
      stop !== null
        ? row('Stop', value(stop))
        : [muted('No stop condition — runs until evaluated complete.')],
    );
  }
  return lines;
}

function formatStopRow(goal: GoalSnapshot): string | null {
  const { budget } = goal;
  const parts: string[] = [];
  if (budget.turnBudget !== null) {
    parts.push(`after ${budget.turnBudget} turns (${goal.turnsUsed}/${budget.turnBudget})`);
  }
  if (budget.tokenBudget !== null) {
    parts.push(`at ${formatTokenCount(budget.tokenBudget)} tokens`);
  }
  if (budget.wallClockBudgetMs !== null) {
    parts.push(`after ${formatGoalElapsed(budget.wallClockBudgetMs)}`);
  }
  return parts.length > 0 ? parts.join(', ') : null;
}

function statusToken(status: GoalStatus): ColorToken {
  switch (status) {
    case 'active':
      return 'primary';
    case 'complete':
      return 'success';
    case 'blocked':
      return 'warning';
    case 'paused':
      return 'textDim';
  }
}

function wrap(text: string, width: number, maxLines: number): string[] {
  const safeWidth = Math.max(1, width);
  const lines = wrapTextWithAnsi(text.replaceAll(/\s+/g, ' ').trim(), safeWidth);
  if (lines.length === 0) return [''];
  if (lines.length <= maxLines) return lines;
  const clipped = lines.slice(0, maxLines);
  const lastLine = clipped[maxLines - 1] ?? '';
  clipped[maxLines - 1] = truncateToWidth(`${lastLine}…`, safeWidth, '…');
  return clipped;
}
