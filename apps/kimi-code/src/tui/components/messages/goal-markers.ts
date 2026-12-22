import { truncateToWidth, visibleWidth } from '@moonshot-ai/pi-tui';
import { type Element, spansFromAnsi } from '@moonshot-ai/pi-tui/dom';
import type { GoalChange } from '@moonshot-ai/kimi-code-sdk';

import { indented } from '#/tui/components/dialogs/dialog-elements';
import { STATUS_BULLET } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';
import type { ColorToken } from '#/tui/theme';

import { singleSpaced } from './goal-format';
import {
  textBlock,
  truncatedNodes,
  unwrapped,
  WidthAwareMessageComponent,
} from './message-elements';
import { unselectableAnsiNodes } from './truncated-header-line';

const HEAD_INDENT = '  ';
const DETAIL_INDENT = '    ';
const EXPAND_HINT = '(ctrl+o)';
const CUT_MARK = '...';

type GoalMarkerActor = 'user' | 'model' | 'runtime' | 'system';

interface GoalMarkerOptions {
  readonly marker?: string;
  readonly textToken?: ColorToken;
  readonly expandable?: boolean;
  readonly indent?: string;
  readonly leadingBlank?: boolean;
}

export class GoalMarkerComponent extends WidthAwareMessageComponent {
  private expanded = false;
  private readonly marker: string;
  private readonly textToken: ColorToken;
  private readonly expandable: boolean;
  private readonly indent: string;
  private readonly leadingBlank: boolean;

  constructor(
    private readonly headline: string,
    private readonly detail: string | undefined,
    private readonly accentToken: ColorToken,
    options: GoalMarkerOptions = {},
  ) {
    super({ paddingTop: options.leadingBlank === true ? 1 : 0 });
    this.marker = options.marker ?? '◦';
    this.textToken = options.textToken ?? 'textDim';
    this.expandable = options.expandable ?? true;
    this.indent = options.indent ?? HEAD_INDENT;
    this.leadingBlank = options.leadingBlank ?? false;
  }

  setExpanded(expanded: boolean): void {
    if (this.expanded === expanded) return;
    this.expanded = expanded;
    this.element.rebuild();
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
    const head = `${this.coloredLead()}${this.coloredHeadline()}`;
    if (!this.hasHiddenContent()) return this.clampToWidth([head], width);
    if (!this.expanded) return this.clampToWidth([`${head}${coloredHint()}`], width);
    const details = this.detailLines(width).map((line) => DETAIL_INDENT + currentTheme.fg('textDim', line));
    return this.clampToWidth([head, ...details], width);
  }

  protected buildElements(width: number): Element[] {
    const lead = this.coloredLead();
    const headWidth = width - visibleWidth(lead);
    const headline = this.coloredHeadline();
    const hint = this.hasHiddenContent() && !this.expanded ? coloredHint() : '';
    const hintWidth = headWidth - visibleWidth(headline);
    const showsHeadline = hintWidth >= Math.min(visibleWidth(hint), CUT_MARK.length);
    const head = unwrapped(
      ...unselectableAnsiNodes(lead),
      ...(showsHeadline
        ? [
            ...spansFromAnsi(headline),
            ...unselectableAnsiNodes(truncateToWidth(hint, hintWidth, CUT_MARK)),
          ]
        : truncatedNodes(headline + hint, headWidth, CUT_MARK)),
    );
    if (!this.hasHiddenContent() || !this.expanded) return [head];
    const detail = currentTheme.fg('textDim', singleSpaced(this.detail ?? ''));
    return [head, indented(DETAIL_INDENT.length, textBlock(...spansFromAnsi(detail)))];
  }

  private detailLines(width: number): string[] {
    return wrap(this.detail ?? '', Math.max(20, width - DETAIL_INDENT.length));
  }

  private coloredLead(): string {
    return `${this.indent}${currentTheme.fg(this.accentToken, this.marker)} `;
  }

  private coloredHeadline(): string {
    return currentTheme.fg(this.textToken, this.headline);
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

function coloredHint(): string {
  return ` ${currentTheme.fg('textMuted', EXPAND_HINT)}`;
}

function wrap(text: string, width: number): string[] {
  const words = singleSpaced(text).split(' ');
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
