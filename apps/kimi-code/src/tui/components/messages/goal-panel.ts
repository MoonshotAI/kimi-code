import {
  Text,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
  type Component,
} from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  TextBlock,
  themeColor,
  type DomComponent,
} from '@moonshot-ai/pi-tui/dom';
import type { GoalSnapshot, GoalStatus } from '@moonshot-ai/kimi-code-sdk';

import { MESSAGE_INDENT } from '#/tui/constant/rendering';
import { STATUS_BULLET } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';
import type { ColorToken } from '#/tui/theme';
import type { HasLayoutWidth } from '#/tui/utils/component-capabilities';
import { formatTokenCount } from '#/utils/usage/usage-format';
import { formatGoalElapsed } from './goal-format';
import { createMarkerContentDom, createSimpleMarkerLineDom } from './marker-row-dom';
import { UsagePanelComponent } from './usage-panel';

const WRAP_WIDTH = 72;
const MAX_OBJECTIVE_LINES = 6;
const MAX_CRITERION_LINES = 3;
const LABEL_WIDTH = 11;

const UPCOMING_GOAL_LABEL =
  'Upcoming goal added. It will start after the current goal is complete.';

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

export class GoalSetMessageComponent implements Component, DomComponent {
  private element: Box | undefined;

  invalidate(): void {}

  [DOM_ELEMENT](): Box {
    this.element ??= createSimpleMarkerLineDom(STATUS_BULLET, 'Goal set', 'primary', {
      bold: true,
    });
    return this.element;
  }

  render(width: number): string[] {
    return renderLifecycleLine('Goal set', width);
  }
}

export class UpcomingGoalAddedMessageComponent implements Component, DomComponent {
  private element: Box | undefined;

  invalidate(): void {}

  [DOM_ELEMENT](): Box {
    this.element ??= createSimpleMarkerLineDom(STATUS_BULLET, UPCOMING_GOAL_LABEL, 'primary', {
      bold: true,
    });
    return this.element;
  }

  render(width: number): string[] {
    return renderLifecycleLine(UPCOMING_GOAL_LABEL, width);
  }
}

export class GoalCompletionMessageComponent implements Component, DomComponent {
  private element: Box | undefined;

  constructor(private readonly message: string) {}

  invalidate(): void {}

  [DOM_ELEMENT](): Box {
    if (this.element !== undefined) return this.element;
    const [headline = '', ...details] = this.message.trim().split(/\r?\n/);
    if (headline.length === 0) {
      const empty = new Box();
      empty.hidden = true;
      this.element = empty;
      return empty;
    }

    const { root, markerBlock, content } = createMarkerContentDom();
    Object.assign(markerBlock.style, { color: themeColor('success'), bold: true });
    markerBlock.textContent = STATUS_BULLET;

    const headlineBlock = new TextBlock(headline);
    Object.assign(headlineBlock.style, { color: themeColor('success'), bold: true });
    content.append(headlineBlock);

    const detailText = details.join('\n').trim();
    if (detailText.length > 0) {
      const detailBlock = new TextBlock(detailText);
      detailBlock.style.color = themeColor('textDim');
      content.append(detailBlock);
    }

    this.element = root;
    return root;
  }

  render(width: number): string[] {
    const [headline = '', ...details] = this.message.trim().split(/\r?\n/);
    if (headline.length === 0) return [];

    const bullet = currentTheme.boldFg('success', STATUS_BULLET);
    const bulletWidth = visibleWidth(STATUS_BULLET);
    const contentWidth = Math.max(1, width - bulletWidth);
    const lines: string[] = [''];

    const headlineText = new Text(currentTheme.boldFg('success', headline), 0, 0);
    const headlineLines = headlineText.render(contentWidth);
    for (let i = 0; i < headlineLines.length; i += 1) {
      lines.push((i === 0 ? bullet : MESSAGE_INDENT) + headlineLines[i]);
    }

    const detailText = details.join('\n').trim();
    if (detailText.length > 0) {
      const detailLines = new Text(currentTheme.fg('textDim', detailText), 0, 0).render(
        contentWidth,
      );
      for (const line of detailLines) {
        lines.push(MESSAGE_INDENT + line);
      }
    }

    return lines;
  }
}

export class GoalStatusMessageComponent implements Component, DomComponent, HasLayoutWidth {
  private layoutWidth = 80;
  private readonly panel: UsagePanelComponent;
  private element: Box | undefined;

  constructor(private readonly goal: GoalSnapshot) {
    this.panel = new UsagePanelComponent(
      () => buildGoalReportLines(this.goal, Math.max(1, this.layoutWidth - 6)),
      'primary',
      goalPanelTitle(this.goal),
    );
  }

  invalidate(): void {
    this.panel.invalidate();
  }

  setLayoutWidth(width: number): void {
    const next = Math.max(1, width);
    if (next === this.layoutWidth) return;
    this.layoutWidth = next;
    this.panel.invalidate();
    this.panel.setLayoutWidth(next);
  }

  [DOM_ELEMENT](): Box {
    if (this.element === undefined) {
      const root = new Box();
      root.style.paddingTop = 1;
      this.panel.setLayoutWidth(this.layoutWidth);
      root.append(this.panel[DOM_ELEMENT]());
      this.element = root;
    }
    return this.element;
  }

  render(width: number): string[] {
    const panelContentWidth = Math.max(1, width - 6);
    const panel = new UsagePanelComponent(
      () => buildGoalReportLines(this.goal, panelContentWidth),
      'primary',
      goalPanelTitle(this.goal),
    );
    return ['', ...panel.render(width)];
  }
}

export function goalPanelTitle(goal: GoalSnapshot): string {
  return ` Goal · ${goal.status} `;
}

export function buildGoalReportLines(goal: GoalSnapshot, wrapWidth: number = WRAP_WIDTH): string[] {
  const statusColor = statusToken(goal.status);
  const bar = (s: string) => currentTheme.fg(statusColor, s);
  const value = (s: string) => currentTheme.fg('text', s);
  const muted = (s: string) => currentTheme.fg('textDim', s);
  const isComplete = goal.status === 'complete';
  const reason = goal.terminalReason;
  const showReason =
    (goal.status === 'paused' && reason !== undefined) || goal.status === 'blocked' || isComplete;
  const lines: string[] = [];

  const blockquoteWrapWidth = Math.max(1, wrapWidth - visibleWidth('▌ '));
  for (const line of wrap(goal.objective, blockquoteWrapWidth, MAX_OBJECTIVE_LINES)) {
    lines.push(`${bar('▌')} ${value(line)}`);
  }
  if (goal.completionCriterion !== undefined) {
    for (const line of wrap(`✓ ${goal.completionCriterion}`, blockquoteWrapWidth, MAX_CRITERION_LINES)) {
      lines.push(`${bar('▌')} ${muted(line)}`);
    }
  }
  lines.push('');

  const row = (label: string, val: string): string => `${muted(label.padEnd(LABEL_WIDTH))}${val}`;

  if (showReason) {
    lines.push(
      row(
        'Status',
        currentTheme.fg(statusColor, goal.status) +
          (reason !== undefined ? muted(` — ${reason}`) : ''),
      ),
    );
  }
  lines.push(row('Running', value(formatGoalElapsed(goal.wallClockMs))));
  lines.push(row('Turns', value(`${goal.turnsUsed}`)));
  lines.push(row('Tokens', value(formatTokenCount(goal.tokensUsed))));
  if (!isComplete) {
    const stop = formatStopRow(goal);
    lines.push(
      stop !== null
        ? row('Stop', value(stop))
        : muted('No stop condition — runs until evaluated complete.'),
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
