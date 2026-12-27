import { truncateToWidth } from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, type DomComponent, type Span, themeColor } from '@moonshot-ai/pi-tui/dom';
import type { GoalChange } from '@moonshot-ai/kimi-code-sdk';

import {
  DECORATION,
  indented,
  multiLine,
  singleLine,
  span,
} from '#/tui/components/dialogs/dialog-elements';
import { inlineHint } from '#/tui/components/dialogs/key-hints';
import { STATUS_BULLET } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';
import type { ColorToken } from '#/tui/theme';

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
    this.hint = inlineHint(' ');
    this.hint.append(span(EXPAND_HINT, { color: themeColor('textMuted') }));
    const head = singleLine('');
    head.append(
      span(this.marker, { color: themeColor(accentToken), ...DECORATION }),
      span(' ', DECORATION),
      span(headline, { color: themeColor(this.textToken) }),
      this.hint,
    );
    const headRow = indented(this.indent.length, head);
    if (this.expandable) headRow.style.userSelect = 'none';
    this.detailRow = indented(
      DETAIL_INDENT.length,
      multiLine(collapseWhitespace(detail ?? ''), { color: themeColor('textDim') }),
    );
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
    for (const line of wrap(this.detail!, wrapWidth)) {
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
        return { headline: 'Goal blocked', accentToken: 'warning' };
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
  if (reason === 'Paused after interruption') return "Goal paused due to user's interruption";
  if (actor === 'user') return 'Goal paused by the user.';
  if (reason?.startsWith('Paused ') === true) return `Goal ${lowercaseFirst(reason)}`;
  if (reason !== undefined && reason.length > 0) return `Goal paused: ${reason}`;
  if (actor === 'model') return 'Goal paused by the agent.';
  return 'Goal paused';
}

function resumedHeadline(actor: GoalMarkerActor | undefined): string {
  if (actor === 'user') return 'Goal resumed by the user.';
  if (actor === 'model') return 'Goal resumed by the agent.';
  return 'Goal resumed';
}

function lowercaseFirst(text: string): string {
  return text.length === 0 ? text : `${text[0]!.toLowerCase()}${text.slice(1)}`;
}

function collapseWhitespace(text: string): string {
  return text.replaceAll(/\s+/g, ' ').trim();
}

function wrap(text: string, width: number): string[] {
  const words = collapseWhitespace(text).split(' ');
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current.length === 0 ? word : `${current} ${word}`;
    if (candidate.length > width && current.length > 0) {
      lines.push(current);
      current = word;
    } else {
      current = candidate;
    }
  }
  if (current.length > 0) lines.push(current);
  return lines.length > 0 ? lines : [''];
}
