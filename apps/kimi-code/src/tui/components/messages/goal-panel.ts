import { Text, truncateToWidth, visibleWidth, wrapTextWithAnsi } from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, type DomComponent, TextBlock, themeColor } from '@moonshot-ai/pi-tui/dom';
import type { GoalSnapshot, GoalStatus } from '@moonshot-ai/kimi-code-sdk';

import { MESSAGE_INDENT, WIDTH_BEFORE_LAYOUT } from '#/tui/constant/rendering';
import { STATUS_BULLET } from '#/tui/constant/symbols';
import { t } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import type { ColorToken } from '#/tui/theme';
import { padEndToWidth } from '#/tui/utils/text-width';
import { formatTokenCount } from '#/utils/usage/usage-format';
import { formatGoalElapsed, goalStatusName } from './goal-format';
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
  const block = new TextBlock(STATUS_BULLET);
  block.style.textWrap = 'wrap';
  block.style.width = MESSAGE_INDENT.length;
  block.style.flexShrink = 0;
  block.style.userSelect = 'none';
  block.style.pointerEvents = 'none';
  block.style.bold = true;
  block.style.color = themeColor(tone);
  return block;
}

class GoalLifecycleMessage extends Box implements DomComponent {
  constructor(private readonly label: string) {
    super();
    Object.assign(this.style, { flexDirection: 'row', paddingTop: 1 });
    const labelBlock = new TextBlock(label);
    labelBlock.style.textWrap = 'wrap';
    labelBlock.style.flexGrow = 1;
    labelBlock.style.flexBasis = 0;
    labelBlock.style.bold = true;
    labelBlock.style.color = themeColor('primary');
    this.append(bulletColumn('primary'), labelBlock);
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
    super(t({ en: 'Goal set', zh: '目标已设定' }));
  }
}

export class UpcomingGoalAddedMessageComponent extends GoalLifecycleMessage {
  constructor() {
    super(
      t({
        en: 'Upcoming goal added. It will start after the current goal is complete.',
        zh: '已添加后续目标，当前目标完成后自动开始。',
      }),
    );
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
    const headlineBlock = new TextBlock(this.headline);
    headlineBlock.style.textWrap = 'wrap';
    headlineBlock.style.bold = true;
    headlineBlock.style.color = themeColor('success');
    body.append(headlineBlock);
    if (this.details.length > 0) {
      const detailsBlock = new TextBlock(this.details);
      detailsBlock.style.textWrap = 'wrap';
      detailsBlock.style.color = themeColor('textDim');
      body.append(detailsBlock);
    }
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
  const status = goalStatusName(goal.status);
  return t({ en: ` Goal · ${status} `, zh: ` 目标 · ${status} ` });
}

export function buildGoalReportLines(goal: GoalSnapshot, wrapWidth: number = WRAP_WIDTH): string[] {
  return goalReportParts(goal, wrapWidth).map(styledPanelLine);
}

function goalReportParts(goal: GoalSnapshot, wrapWidth: number): PanelPart[][] {
  const statusColor = statusToken(goal.status);
  const bar: PanelPart[] = [
    { text: '▌', tone: statusColor, userSelect: 'none', pointerEvents: 'none' },
    { text: ' ', userSelect: 'none', pointerEvents: 'none' },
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
    muted(padEndToWidth(label, LABEL_WIDTH)),
    ...parts,
  ];

  if (showReason) {
    const label = t({ en: 'Status', zh: '状态' });
    const status: PanelPart = { text: goalStatusName(goal.status), tone: statusColor };
    lines.push(
      reason === undefined
        ? row(label, status)
        : row(label, status, muted(t({ en: ` — ${reason}`, zh: `：${reason}` }))),
    );
  }
  lines.push(row(t({ en: 'Running', zh: '用时' }), value(formatGoalElapsed(goal.wallClockMs))));
  lines.push(row(t({ en: 'Turns', zh: '轮数' }), value(`${goal.turnsUsed}`)));
  lines.push(row(t({ en: 'Tokens', zh: 'Token' }), value(formatTokenCount(goal.tokensUsed))));
  if (!isComplete) {
    const stop = formatStopRow(goal);
    lines.push(
      stop !== null
        ? row(t({ en: 'Stop', zh: '停止条件' }), value(stop))
        : [
            muted(
              t({
                en: 'No stop condition — runs until evaluated complete.',
                zh: '没有停止条件，会一直运行到判定完成。',
              }),
            ),
          ],
    );
  }
  return lines;
}

function formatStopRow(goal: GoalSnapshot): string | null {
  const { budget } = goal;
  const parts: string[] = [];
  if (budget.turnBudget !== null) {
    parts.push(
      t({
        en: `after ${budget.turnBudget} turns (${goal.turnsUsed}/${budget.turnBudget})`,
        zh: `满 ${budget.turnBudget} 轮（${goal.turnsUsed}/${budget.turnBudget}）`,
      }),
    );
  }
  if (budget.tokenBudget !== null) {
    parts.push(
      t({
        en: `at ${formatTokenCount(budget.tokenBudget)} tokens`,
        zh: `满 ${formatTokenCount(budget.tokenBudget)} token`,
      }),
    );
  }
  if (budget.wallClockBudgetMs !== null) {
    parts.push(
      t({
        en: `after ${formatGoalElapsed(budget.wallClockBudgetMs)}`,
        zh: `满 ${formatGoalElapsed(budget.wallClockBudgetMs)}`,
      }),
    );
  }
  return parts.length > 0 ? parts.join(t({ en: ', ', zh: '，或' })) : null;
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
