import {
  stripTerminalSequences,
  Text,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from '@moonshot-ai/pi-tui';
import { type Box, type Element, spansFromAnsi } from '@moonshot-ai/pi-tui/dom';
import type { GoalSnapshot, GoalStatus } from '@moonshot-ai/kimi-code-sdk';

import { blankRow, indented } from '#/tui/components/dialogs/dialog-elements';
import { MESSAGE_INDENT } from '#/tui/constant/rendering';
import { STATUS_BULLET } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';
import type { ColorToken } from '#/tui/theme';
import { formatTokenCount } from '#/utils/usage/usage-format';
import { formatGoalElapsed, singleSpaced } from './goal-format';
import {
  borderTitle,
  ElementMessageComponent,
  framedBox,
  hangingRow,
  markerBlock,
  textBlock,
  textBlocks,
  truncatedLine,
  WidthAwareMessageComponent,
} from './message-elements';
import { UsagePanelComponent } from './usage-panel';

const WRAP_WIDTH = 72;
const MAX_OBJECTIVE_LINES = 6;
const MAX_CRITERION_LINES = 3;
const LABEL_WIDTH = 11;
const QUOTE_BAR = '▌';
const QUOTE_BAR_WIDTH = visibleWidth(QUOTE_BAR) + 1;
const PANEL_MARGIN = 2;
const PANEL_OVERHEAD = PANEL_MARGIN + 4;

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

class LifecycleMessageComponent extends ElementMessageComponent {
  constructor(private readonly label: string) {
    super({ paddingTop: 1 });
  }

  protected buildElements(): Element[] {
    return [
      hangingRow(
        markerBlock(currentTheme.boldFg('primary', STATUS_BULLET)),
        ...textBlocks(currentTheme.boldFg('primary', this.label)),
      ),
    ];
  }

  render(width: number): string[] {
    return renderLifecycleLine(this.label, width);
  }
}

export class GoalSetMessageComponent extends LifecycleMessageComponent {
  constructor() {
    super('Goal set');
  }
}

export class UpcomingGoalAddedMessageComponent extends LifecycleMessageComponent {
  constructor() {
    super('Upcoming goal added. It will start after the current goal is complete.');
  }
}

export class GoalCompletionMessageComponent extends ElementMessageComponent {
  private readonly headline: string;
  private readonly detail: string;

  constructor(message: string) {
    super({ paddingTop: message.trim() === '' ? 0 : 1 });
    const [headline = '', ...details] = message.trim().split(/\r?\n/);
    this.headline = headline;
    this.detail = details.join('\n').trim();
  }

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

    if (this.detail.length > 0) {
      const detailLines = new Text(currentTheme.fg('textDim', this.detail), 0, 0).render(
        contentWidth,
      );
      for (const line of detailLines) {
        lines.push(MESSAGE_INDENT + line);
      }
    }

    return lines;
  }

  protected buildElements(): Element[] {
    if (this.headline.length === 0) return [];
    return [
      hangingRow(
        markerBlock(currentTheme.boldFg('success', STATUS_BULLET)),
        ...textBlocks(
          currentTheme.boldFg('success', this.headline),
          currentTheme.fg('textDim', this.detail),
        ),
      ),
    ];
  }
}

export class GoalStatusMessageComponent extends WidthAwareMessageComponent {
  constructor(private readonly goal: GoalSnapshot) {
    super({ paddingTop: 1 });
  }

  render(width: number): string[] {
    const panelContentWidth = Math.max(1, width - PANEL_OVERHEAD);
    const panel = new UsagePanelComponent(
      () => buildGoalReportLines(this.goal, panelContentWidth),
      'primary',
      goalPanelTitle(this.goal),
    );
    return ['', ...panel.render(width)];
  }

  protected buildElements(width: number): Element[] {
    const title = goalPanelTitle(this.goal);
    const available = width - PANEL_OVERHEAD;
    const lines = buildGoalReportLines(this.goal, Math.max(1, available));
    if (available < 1) return [title.trim(), ...lines].map((line) => truncatedLine(line, width));

    const contentWidth = Math.min(available, Math.max(...[title, ...lines].map(visibleWidth)));
    const panel = framedBox(
      { paddingLeft: 1, paddingRight: 1, width: contentWidth + PANEL_OVERHEAD - PANEL_MARGIN },
      borderTitle(truncateToWidth(title, contentWidth + 2, '…'), (text) =>
        currentTheme.fg('primary', text),
      ),
      ...goalQuotes(this.goal).map((quote) => quoteRow(quote, available - QUOTE_BAR_WIDTH)),
      blankRow(),
      ...goalRows(this.goal).map((row) => truncatedLine(row, contentWidth, '...')),
    );
    return [indented(PANEL_MARGIN, panel)];
  }
}

export function goalPanelTitle(goal: GoalSnapshot): string {
  return ` Goal · ${goal.status} `;
}

export function buildGoalReportLines(goal: GoalSnapshot, wrapWidth: number = WRAP_WIDTH): string[] {
  const quoted = goalQuotes(goal).flatMap(({ barToken, token, text, maxLines }) =>
    wrap(text, wrapWidth - QUOTE_BAR_WIDTH, maxLines).map(
      (line) => `${currentTheme.fg(barToken, QUOTE_BAR)} ${currentTheme.fg(token, line)}`,
    ),
  );
  return [...quoted, '', ...goalRows(goal)];
}

interface GoalQuote {
  readonly barToken: ColorToken;
  readonly token: ColorToken;
  readonly text: string;
  readonly maxLines: number;
}

function goalQuotes(goal: GoalSnapshot): GoalQuote[] {
  const barToken = statusToken(goal.status);
  const objective: GoalQuote = {
    barToken,
    token: 'text',
    text: singleSpaced(goal.objective),
    maxLines: MAX_OBJECTIVE_LINES,
  };
  if (goal.completionCriterion === undefined) return [objective];
  const text = singleSpaced(`✓ ${goal.completionCriterion}`);
  return [objective, { barToken, token: 'textDim', text, maxLines: MAX_CRITERION_LINES }];
}

function quoteRow({ barToken, token, text, maxLines }: GoalQuote, width: number): Box {
  const lines = wrap(text, width, maxLines);
  const bar = markerBlock(currentTheme.fg(barToken, lines.map(() => QUOTE_BAR).join('\n')));
  bar.style.width = QUOTE_BAR_WIDTH;
  let rest = stripTerminalSequences(text);
  const nodes = lines.flatMap((line, index) => {
    const gap = index === 0 ? '' : rest.slice(0, rest.length - rest.trimStart().length);
    rest = rest.slice(gap.length + stripTerminalSequences(line).length);
    return [gap, ...spansFromAnsi(currentTheme.fg(token, line))];
  });
  return hangingRow(bar, textBlock(...nodes));
}

function goalRows(goal: GoalSnapshot): string[] {
  const value = (s: string) => currentTheme.fg('text', s);
  const muted = (s: string) => currentTheme.fg('textDim', s);
  const row = (label: string, val: string): string => `${muted(label.padEnd(LABEL_WIDTH))}${val}`;
  const isComplete = goal.status === 'complete';
  const reason = goal.terminalReason;
  const showReason =
    (goal.status === 'paused' && reason !== undefined) || goal.status === 'blocked' || isComplete;
  const lines: string[] = [];

  if (showReason) {
    lines.push(
      row(
        'Status',
        currentTheme.fg(statusToken(goal.status), goal.status) +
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
  const lines = wrapTextWithAnsi(text, safeWidth);
  if (lines.length === 0) return [''];
  if (lines.length <= maxLines) return lines;
  const clipped = lines.slice(0, maxLines);
  const lastLine = clipped[maxLines - 1] ?? '';
  clipped[maxLines - 1] = truncateToWidth(`${lastLine}…`, safeWidth, '…');
  return clipped;
}
