import { truncateToWidth } from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, Span, TextBlock, themeColor, type DomComponent } from '@moonshot-ai/pi-tui/dom';
import type { GoalChange } from '@moonshot-ai/kimi-code-sdk';

import { inlineHint } from '#/tui/components/dialogs/key-hints';
import { STATUS_BULLET } from '#/tui/constant/symbols';
import { t } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import type { ColorToken } from '#/tui/theme';
import { wrapWords } from '#/tui/utils/text-width';

const HEAD_INDENT = '  ';
const DETAIL_INDENT = '    ';
const EXPAND_HINT = '(ctrl+o)';

type GoalMarkerActor = 'user' | 'model' | 'runtime' | 'system';

interface GoalMarkerOptions {
  readonly marker?: string;
  readonly textToken?: ColorToken;
  readonly expandable?: boolean;
  readonly indent?: string;
  readonly leadingBlank?: boolean;
}

export class GoalMarkerComponent extends Box implements DomComponent {
  private expanded = false;
  private readonly marker: string;
  private readonly textToken: ColorToken;
  private readonly expandable: boolean;
  private readonly indent: string;
  private readonly leadingBlank: boolean;
  private readonly hint: Span;
  private readonly detailRow: Box;

  constructor(
    private readonly headline: string,
    private readonly detail: string | undefined,
    private readonly accentToken: ColorToken,
    options: GoalMarkerOptions = {},
  ) {
    super();
    this.marker = options.marker ?? '◦';
    this.textToken = options.textToken ?? 'textDim';
    this.expandable = options.expandable ?? true;
    this.indent = options.indent ?? HEAD_INDENT;
    this.leadingBlank = options.leadingBlank ?? false;
    const hintText = new Span(EXPAND_HINT);
    hintText.style.color = themeColor('textMuted');
    this.hint = inlineHint(' ');
    this.hint.append(hintText);
    const head = new TextBlock();
    head.style.textWrap = 'nowrap';
    head.style.textOverflow = 'ellipsis';
    const markerSpan = new Span(this.marker);
    markerSpan.style.color = themeColor(accentToken);
    markerSpan.style.userSelect = 'none';
    markerSpan.style.pointerEvents = 'none';
    const spaceSpan = new Span(' ');
    spaceSpan.style.userSelect = 'none';
    spaceSpan.style.pointerEvents = 'none';
    const headlineSpan = new Span(headline);
    headlineSpan.style.color = themeColor(this.textToken);
    head.append(markerSpan, spaceSpan, headlineSpan, this.hint);
    const headRow = new Box();
    headRow.style.paddingLeft = this.indent.length;
    headRow.append(head);
    if (this.expandable) headRow.style.userSelect = 'none';
    const detailBlock = new TextBlock(collapseWhitespace(detail ?? ''));
    detailBlock.style.textWrap = 'wrap';
    detailBlock.style.color = themeColor('textDim');
    this.detailRow = new Box();
    this.detailRow.style.paddingLeft = DETAIL_INDENT.length;
    this.detailRow.append(detailBlock);
    this.style.paddingTop = this.leadingBlank ? 1 : 0;
    this.append(headRow, this.detailRow);
    this.showExpansion();
  }

  invalidate(): void {}

  setExpanded(expanded: boolean): void {
    this.expanded = expanded;
    this.showExpansion();
  }

  hasHiddenContent(): boolean {
    return this.expandable && this.detail !== undefined && this.detail.length > 0;
  }

  isExpanded(): boolean {
    return this.expanded;
  }

  omitsExpandHint(): boolean {
    return true;
  }

  render(width: number): string[] {
    const dot = currentTheme.fg(this.accentToken, this.marker);
    const head = currentTheme.fg(this.textToken, this.headline);
    if (!this.hasHiddenContent()) return this.clampToWidth([`${this.indent}${dot} ${head}`], width);
    if (!this.expanded) {
      return this.clampToWidth(
        [`${this.indent}${dot} ${head} ${currentTheme.fg('textMuted', EXPAND_HINT)}`],
        width,
      );
    }
    const out = [`${this.indent}${dot} ${head}`];
    const wrapWidth = Math.max(20, width - DETAIL_INDENT.length);
    for (const line of wrapWords(this.detail!, wrapWidth)) {
      out.push(DETAIL_INDENT + currentTheme.fg('textDim', line));
    }
    return this.clampToWidth(out, width);
  }

  [DOM_ELEMENT](): Box {
    return this;
  }

  private showExpansion(): void {
    const hidesDetail = this.hasHiddenContent();
    this.hint.hidden = !hidesDetail || this.expanded;
    this.detailRow.hidden = !hidesDetail || !this.expanded;
  }

  private clampToWidth(lines: string[], width: number): string[] {
    const withBlank = this.withLeadingBlank(lines);
    if (width <= 0) return withBlank.map(() => '');
    return withBlank.map((line) => truncateToWidth(line, width));
  }

  private withLeadingBlank(lines: string[]): string[] {
    return this.leadingBlank ? ['', ...lines] : lines;
  }
}

export function buildGoalMarker(
  change: GoalChange,
  expanded: boolean,
  actor?: GoalMarkerActor,
): GoalMarkerComponent | null {
  const spec = markerSpec(change, actor);
  if (spec === null) return null;
  const marker = new GoalMarkerComponent(
    spec.headline,
    spec.detail ?? change.reason,
    spec.accentToken,
    spec.options,
  );
  marker.setExpanded(expanded);
  return marker;
}

function markerSpec(
  change: GoalChange,
  actor?: GoalMarkerActor,
): {
  headline: string;
  accentToken: ColorToken;
  detail?: string | undefined;
  options?: GoalMarkerOptions | undefined;
} | null {
  if (change.kind === 'lifecycle') {
    switch (change.status) {
      case 'paused':
        return prominentMarker(pausedHeadline(change.reason, actor), 'warning');
      case 'active':
        return prominentMarker(resumedHeadline(actor), 'primary');
      case 'blocked':
        return { headline: t({ en: 'Goal blocked', zh: '目标已阻塞' }), accentToken: 'warning' };
      default:
        return null;
    }
  }
  return null;
}

function prominentMarker(headline: string, accentToken: ColorToken) {
  return {
    headline,
    accentToken,
    detail: undefined,
    options: {
      marker: STATUS_BULLET.trimEnd(),
      textToken: accentToken,
      expandable: false,
      indent: '',
      leadingBlank: true,
    },
  };
}

function pausedHeadline(reason: string | undefined, actor: GoalMarkerActor | undefined): string {
  if (reason === 'Paused after interruption')
    return t({ en: "Goal paused due to user's interruption", zh: '你中断了本轮，目标已暂停' });
  if (actor === 'user') return t({ en: 'Goal paused by the user.', zh: '你暂停了目标。' });
  if (reason?.startsWith('Paused ') === true) {
    return t({
      en: `Goal ${lowercaseFirst(reason)}`,
      zh: `目标已暂停：${reason.replace(/^Paused (?:after )?/, '')}`,
    });
  }
  if (reason !== undefined && reason.length > 0)
    return t({ en: `Goal paused: ${reason}`, zh: `目标已暂停：${reason}` });
  if (actor === 'model') return t({ en: 'Goal paused by the agent.', zh: '智能体暂停了目标。' });
  return t({ en: 'Goal paused', zh: '目标已暂停' });
}

function resumedHeadline(actor: GoalMarkerActor | undefined): string {
  if (actor === 'user') return t({ en: 'Goal resumed by the user.', zh: '你继续了目标。' });
  if (actor === 'model') return t({ en: 'Goal resumed by the agent.', zh: '智能体继续了目标。' });
  return t({ en: 'Goal resumed', zh: '目标已继续' });
}

function lowercaseFirst(text: string): string {
  return text.length === 0 ? text : `${text[0]!.toLowerCase()}${text.slice(1)}`;
}

function collapseWhitespace(text: string): string {
  return text.replaceAll(/\s+/g, ' ').trim();
}
