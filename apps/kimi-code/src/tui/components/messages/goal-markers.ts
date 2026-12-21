import { truncateToWidth, type Component } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  Span,
  TextBlock,
  themeColor,
  type DomComponent,
} from '@moonshot-ai/pi-tui/dom';
import type { GoalChange } from '@moonshot-ai/kimi-code-sdk';

import { STATUS_BULLET } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';
import type { ColorToken } from '#/tui/theme';
import { bindInteractiveRow } from './marker-row-dom';

const HEAD_INDENT = '  ';
const DETAIL_INDENT = '    ';

type GoalMarkerActor = 'user' | 'model' | 'runtime' | 'system';

export interface GoalMarkerOptions {
  readonly marker?: string;
  readonly textToken?: ColorToken;
  readonly expandable?: boolean;
  readonly indent?: string;
  readonly leadingBlank?: boolean;
  readonly onToggle?: (expanded: boolean) => void;
}

interface GoalMarkerDom {
  readonly root: Box;
  readonly hintSpan: Span;
  readonly detailBox: Box;
  readonly syncLook: () => void;
}

export class GoalMarkerComponent implements Component, DomComponent {
  private expanded = false;
  private readonly marker: string;
  private readonly textToken: ColorToken;
  private readonly expandable: boolean;
  private readonly indent: string;
  private readonly leadingBlank: boolean;
  private readonly onToggle: ((expanded: boolean) => void) | undefined;
  private dom: GoalMarkerDom | undefined;

  constructor(
    private readonly headline: string,
    private readonly detail: string | undefined,
    private readonly accentToken: ColorToken,
    options: GoalMarkerOptions = {},
  ) {
    this.marker = options.marker ?? '◦';
    this.textToken = options.textToken ?? 'textDim';
    this.expandable = options.expandable ?? true;
    this.indent = options.indent ?? HEAD_INDENT;
    this.leadingBlank = options.leadingBlank ?? false;
    this.onToggle = options.onToggle;
  }

  invalidate(): void {}

  setExpanded(expanded: boolean): void {
    if (this.expanded === expanded) return;
    this.expanded = expanded;
    this.syncDomState();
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

  [DOM_ELEMENT](): Box {
    if (this.dom !== undefined) return this.dom.root;
    const root = new Box();
    if (this.leadingBlank) root.style.paddingTop = 1;

    const headerRow = new Box();
    Object.assign(headerRow.style, {
      flexDirection: 'row',
      paddingLeft: this.indent.length,
    });

    const headBlock = new TextBlock();
    Object.assign(headBlock.style, {
      textWrap: 'nowrap',
      textOverflow: 'ellipsis',
      flexShrink: 1,
    });
    const markerSpan = new Span(`${this.marker} `);
    Object.assign(markerSpan.style, {
      color: themeColor(this.accentToken),
      userSelect: 'none',
    });
    const headlineSpan = new Span(this.headline);
    headlineSpan.style.color = themeColor(this.textToken);
    const hintSpan = new Span(' (ctrl+o)');
    Object.assign(hintSpan.style, {
      color: themeColor('textMuted'),
      userSelect: 'none',
    });
    headBlock.append(markerSpan, headlineSpan, hintSpan);

    const padBlock = new TextBlock();
    Object.assign(padBlock.style, {
      flexGrow: 1,
      flexBasis: 0,
      textWrap: 'nowrap',
      userSelect: 'none',
    });
    headerRow.append(headBlock, padBlock);

    const detailBox = new Box();
    detailBox.style.paddingLeft = DETAIL_INDENT.length;
    const detailBlock = new TextBlock(
      this.detail !== undefined ? this.detail.replaceAll(/\s+/g, ' ').trim() : '',
    );
    detailBlock.style.color = themeColor('textDim');
    detailBox.append(detailBlock);

    const syncLook = bindInteractiveRow(headerRow, {
      isEnabled: () => this.hasHiddenContent(),
      onActivate: () => {
        this.setExpanded(!this.expanded);
        this.onToggle?.(this.expanded);
      },
      onLook: (background) => {
        headBlock.style.backgroundColor = background;
        padBlock.style.backgroundColor = background;
      },
    });

    root.append(headerRow, detailBox);
    this.dom = { root, hintSpan, detailBox, syncLook };
    this.syncDomState();
    return root;
  }

  private syncDomState(): void {
    const dom = this.dom;
    if (dom === undefined) return;
    const canToggle = this.hasHiddenContent();
    dom.hintSpan.hidden = !(canToggle && !this.expanded);
    dom.detailBox.hidden = !(canToggle && this.expanded);
    dom.syncLook();
  }

  render(width: number): string[] {
    const dot = currentTheme.fg(this.accentToken, this.marker);
    const head = currentTheme.fg(this.textToken, this.headline);
    const hasDetail = this.detail !== undefined && this.detail.length > 0;
    if (!hasDetail) return this.clampToWidth([`${this.indent}${dot} ${head}`], width);

    if (!this.expandable) {
      return this.clampToWidth([`${this.indent}${dot} ${head}`], width);
    }
    if (!this.expanded) {
      return this.clampToWidth(
        [`${this.indent}${dot} ${head} ${currentTheme.fg('textMuted', '(ctrl+o)')}`],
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

function wrap(text: string, width: number): string[] {
  const words = text.replaceAll(/\s+/g, ' ').trim().split(' ');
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
