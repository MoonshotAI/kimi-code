import {
  Key,
  matchesKey,
  visibleWidth,
  wrapTextWithAnsi,
  type Focusable,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, Span, TextBlock, themeColor, type DomComponent } from '@moonshot-ai/pi-tui/dom';

import type { ThinkingEffort } from '@moonshot-ai/kimi-code-sdk';

import { finishDialogLines } from '#/tui/components/chrome/dock-section';
import { currentTheme } from '#/tui/theme';
import { handleSegmentedMouse, type MouseColRegion } from '#/tui/utils/mouse-hit-test';

import {
  blankRow,
  fadeUnlessFocused,
  indented,
  ruledFrame,
  showText,
  singleLine,
  span,
  wrappedText,
} from './dialog-elements';
import { effortLabel } from './model-selector';

export interface EffortSelectorOptions {
  readonly title?: string;
  readonly efforts: readonly ThinkingEffort[];
  readonly currentValue: ThinkingEffort;
  readonly onSelect: (effort: ThinkingEffort) => void;
  readonly onSessionOnlySelect?: (effort: ThinkingEffort) => void;
  readonly onCancel: () => void;
  readonly warning?: string;
  readonly descriptions?: Readonly<Record<string, string>>;
}

interface Segment {
  readonly whole: Span;
  readonly open: Span;
  readonly close: Span;
}

interface EffortElements {
  readonly root: Box;
  readonly row: TextBlock;
  readonly segments: readonly Segment[];
  readonly description: TextBlock | undefined;
}

export class EffortSelectorComponent implements DomComponent, Focusable {
  private readonly opts: EffortSelectorOptions;
  private activeIndex: number;
  private readonly shownAt = Date.now();
  private segmentRow = -1;
  private segmentRegions: readonly MouseColRegion[] = [];
  private isFocused = false;
  private elements: EffortElements | undefined;

  constructor(opts: EffortSelectorOptions) {
    this.opts = opts;
    const idx = opts.efforts.indexOf(opts.currentValue);
    this.activeIndex = Math.max(idx, 0);
  }

  get focused(): boolean {
    return this.isFocused;
  }

  set focused(focused: boolean) {
    this.isFocused = focused;
    this.updateElements();
  }

  invalidate(): void {}

  handleInput(data: string): void {
    this.applyInput(data);
    this.updateElements();
  }

  private applyInput(data: string): void {
    if (matchesKey(data, Key.escape)) {
      this.opts.onCancel();
      return;
    }
    if (matchesKey(data, Key.left)) {
      this.activeIndex = Math.max(0, this.activeIndex - 1);
      return;
    }
    if (matchesKey(data, Key.right)) {
      this.activeIndex = Math.min(this.opts.efforts.length - 1, this.activeIndex + 1);
      return;
    }
    if (matchesKey(data, Key.alt('s')) && this.opts.onSessionOnlySelect !== undefined) {
      this.opts.onSessionOnlySelect(this.opts.efforts[this.activeIndex]!);
      return;
    }
    if (matchesKey(data, Key.enter)) {
      this.opts.onSelect(this.opts.efforts[this.activeIndex]!);
      return;
    }
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const elements = this.elements?.root.isConnected === true ? this.elements : undefined;
    const result = handleSegmentedMouse({
      event,
      focused: this.focused,
      shownAt: this.shownAt,
      row: elements === undefined ? this.segmentRow : laidOutRow(elements),
      regions: elements === undefined ? this.segmentRegions : laidOutRegions(elements),
      selectOnHover: true,
      select: (index) => {
        const changed = this.activeIndex !== index;
        this.activeIndex = index;
        return changed;
      },
      activate: (index, clickEvent) => {
        const effort = this.opts.efforts[index];
        if (effort === undefined) return;
        if (clickEvent.alt && this.opts.onSessionOnlySelect !== undefined) {
          this.opts.onSessionOnlySelect(effort);
          return;
        }
        this.opts.onSelect(effort);
      },
    });
    this.updateElements();
    return result;
  }

  render(width: number): string[] {
    const lines: string[] = [
      currentTheme.fg('primary', '─'.repeat(width)),
      currentTheme.boldFg('primary', ` ${this.title()}`),
      currentTheme.fg('textMuted', ` ${this.hint()}`),
    ];
    if (this.opts.warning !== undefined) {
      for (const line of wrapTextWithAnsi(this.opts.warning, Math.max(1, width - 1))) {
        lines.push(currentTheme.fg('warning', ` ${line}`));
      }
    }
    lines.push('');

    const regions: MouseColRegion[] = [];
    let col = 2;
    const segments = this.opts.efforts.map((effort, index) => {
      const label = effortLabel(effort);
      const rawText = index === this.activeIndex ? `[ ${label} ]` : `  ${label}  `;
      const segWidth = visibleWidth(rawText);
      regions.push({ start: col, end: col + segWidth, index });
      col += segWidth + 2;
      return index === this.activeIndex
        ? currentTheme.boldFg('primary', rawText)
        : currentTheme.fg('text', rawText);
    });
    this.segmentRow = lines.length;
    this.segmentRegions = regions;
    lines.push(`  ${segments.join('  ')}`);
    if (this.hasDescriptions()) {
      const description = this.description();
      lines.push(description.length > 0 ? currentTheme.fg('textMuted', ` ${description}`) : '');
    }

    lines.push('');
    lines.push(currentTheme.fg('primary', '─'.repeat(width)));
    return finishDialogLines(lines, width, this.focused);
  }

  [DOM_ELEMENT](): Box {
    this.elements ??= this.createElements();
    return this.elements.root;
  }

  private title(): string {
    return this.opts.title ?? 'Select thinking effort';
  }

  private hint(): string {
    const hintParts = ['←→ switch', 'Enter select'];
    if (this.opts.onSessionOnlySelect !== undefined) hintParts.push('Alt+S session-only');
    hintParts.push('Esc cancel');
    return hintParts.join(' · ');
  }

  private hasDescriptions(): boolean {
    return this.opts.descriptions !== undefined && Object.keys(this.opts.descriptions).length > 0;
  }

  private description(): string {
    return this.opts.descriptions?.[this.opts.efforts[this.activeIndex]!] ?? '';
  }

  private createElements(): EffortElements {
    const segments = this.opts.efforts.map((effort) => {
      const open = span('', { userSelect: 'none' });
      const close = span('', { userSelect: 'none' });
      const whole = new Span();
      whole.append(open, effortLabel(effort), close);
      return { whole, open, close };
    });
    const row = singleLine('');
    segments.forEach((segment, index) => {
      if (index > 0) row.append('  ');
      row.append(segment.whole);
    });
    const description = this.hasDescriptions()
      ? singleLine('', { color: themeColor('textMuted'), height: 1 })
      : undefined;
    const root = ruledFrame();
    root.append(
      indented(1, singleLine(this.title(), { color: themeColor('primary'), bold: true })),
      indented(1, singleLine(this.hint(), { color: themeColor('textMuted') })),
      ...wrappedText(1, this.opts.warning ?? '', 'warning'),
      blankRow(),
      indented(2, row),
      ...(description === undefined ? [] : [indented(1, description)]),
      blankRow(),
    );
    const elements = { root, row, segments, description };
    this.elements = elements;
    this.updateElements();
    return elements;
  }

  private updateElements(): void {
    const elements = this.elements;
    if (elements === undefined) return;
    elements.segments.forEach((segment, index) => {
      const active = index === this.activeIndex;
      showText(segment.open, active ? '[ ' : '  ');
      showText(segment.close, active ? ' ]' : '  ');
      Object.assign(segment.whole.style, { color: themeColor(active ? 'primary' : 'text'), bold: active });
    });
    if (elements.description !== undefined) showText(elements.description, this.description());
    fadeUnlessFocused(elements.root, this.isFocused);
  }
}

function laidOutRow({ root, row }: EffortElements): number {
  return row.getBoundingClientRect().y - root.getBoundingClientRect().y;
}

function laidOutRegions({ root, segments }: EffortElements): MouseColRegion[] {
  const left = root.getBoundingClientRect().x;
  return segments.map(({ whole }, index) => {
    const rect = whole.getBoundingClientRect();
    return { start: rect.x - left, end: rect.x + rect.width - left, index };
  });
}
