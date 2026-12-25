import {
  Key,
  matchesKey,
  visibleWidth,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import { Span, themeColor, type Box, type TextBlock } from '@moonshot-ai/pi-tui/dom';

import type { ThinkingEffort } from '@moonshot-ai/kimi-code-sdk';

import { finishDialogLines, warningLines } from '#/tui/components/chrome/dock-section';
import { t } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import {
  focusOnUnfocusedMouse,
  handleSegmentedMouse,
  type MouseColRegion,
} from '#/tui/utils/mouse-hit-test';

import { isSettlingClick } from '#/tui/utils/terminal-focus';

import {
  blankRow,
  ElementDialog,
  fadeUnlessFocused,
  indented,
  PointerPressTracker,
  ruledFrame,
  showText,
  singleLine,
  span,
  wrappedText,
  wrappingRow,
} from './dialog-elements';
import { KeyHints } from './key-hints';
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
  readonly segments: readonly Segment[];
  readonly description: TextBlock | undefined;
}

export class EffortSelectorComponent extends ElementDialog<EffortElements> {
  private readonly opts: EffortSelectorOptions;
  private activeIndex: number;
  private readonly shownAt = Date.now();
  private readonly press = new PointerPressTracker();
  private segmentRow = -1;
  private segmentRegions: readonly MouseColRegion[] = [];

  constructor(opts: EffortSelectorOptions) {
    super();
    this.opts = opts;
    const idx = opts.efforts.indexOf(opts.currentValue);
    this.activeIndex = Math.max(idx, 0);
  }

  protected applyInput(data: string): void {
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
    if (this.elements?.root.isConnected === true) {
      return this.focused ? undefined : focusOnUnfocusedMouse(event);
    }
    const result = handleSegmentedMouse({
      event,
      focused: this.focused,
      shownAt: this.shownAt,
      row: this.segmentRow,
      regions: this.segmentRegions,
      selectOnHover: true,
      select: (index) => {
        const changed = this.activeIndex !== index;
        this.activeIndex = index;
        return changed;
      },
      activate: (index, clickEvent) => {
        this.activateEffort(index, clickEvent.alt);
      },
    });
    this.updateElements();
    return result;
  }

  private activateEffort(index: number, altKey: boolean): void {
    const effort = this.opts.efforts[index];
    if (effort === undefined) return;
    if (altKey && this.opts.onSessionOnlySelect !== undefined) {
      this.opts.onSessionOnlySelect(effort);
      return;
    }
    this.opts.onSelect(effort);
  }

  render(width: number): string[] {
    const lines: string[] = [
      currentTheme.fg('primary', '─'.repeat(width)),
      currentTheme.boldFg('primary', ` ${this.title()}`),
      currentTheme.fg('textMuted', ` ${this.hint()}`),
      ...warningLines(this.opts.warning, width),
      '',
    ];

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

  private title(): string {
    return this.opts.title ?? t({ en: 'Select thinking effort', zh: '选择思考强度' });
  }

  private hint(): string {
    const hintParts = [
      t({ en: '←→ switch', zh: '←→ 切换' }),
      t({ en: 'Enter select', zh: 'Enter 确认' }),
    ];
    if (this.opts.onSessionOnlySelect !== undefined)
      hintParts.push(t({ en: 'Alt+S session-only', zh: 'Alt+S 仅本次会话' }));
    hintParts.push(t({ en: 'Esc cancel', zh: 'Esc 取消' }));
    return hintParts.join(' · ');
  }

  private hasDescriptions(): boolean {
    return this.opts.descriptions !== undefined && Object.keys(this.opts.descriptions).length > 0;
  }

  private description(): string {
    return this.opts.descriptions?.[this.opts.efforts[this.activeIndex]!] ?? '';
  }

  protected createElements(): EffortElements {
    const segments = this.opts.efforts.map((effort) => {
      const open = span('', { userSelect: 'none' });
      const close = span('', { userSelect: 'none' });
      const whole = new Span();
      whole.append(open, effortLabel(effort), close);
      return { whole, open, close };
    });
    const row = wrappingRow(
      { paddingLeft: 2 },
      ...segments.map(({ whole }, index) => {
        const block = singleLine('');
        block.append(whole, index < segments.length - 1 ? '  ' : '');
        return block;
      }),
    );
    const description = this.hasDescriptions()
      ? singleLine('', { color: themeColor('textMuted'), height: 1 })
      : undefined;
    const root = ruledFrame();
    this.press.watch(root);
    row.addEventListener('pointermove', (event) => {
      if (event.buttons !== 0 || !this.focused) return;
      const index = segmentAt(segments, event);
      if (index !== undefined && this.activeIndex !== index) {
        this.activeIndex = index;
        this.updateElements();
      }
    });
    row.addEventListener('click', (event) => {
      if (!this.focused || !this.press.isPlainClick(event)) return;
      const index = segmentAt(segments, { x: this.press.pressedX() ?? event.x, y: event.y });
      if (index === undefined) return;
      event.preventDefault();
      if (isSettlingClick(this.shownAt)) return;
      this.activeIndex = index;
      this.activateEffort(index, event.altKey);
      this.updateElements();
    });
    root.append(
      indented(1, singleLine(this.title(), { color: themeColor('primary'), bold: true })),
      new KeyHints('textMuted', { paddingLeft: 1 }, this.hint()).element,
      ...wrappedText(1, this.opts.warning ?? '', 'warning'),
      blankRow(),
      row,
      ...(description === undefined ? [] : [indented(1, description)]),
      blankRow(),
    );
    return { root, segments, description };
  }

  protected syncElements(elements: EffortElements): void {
    elements.segments.forEach((segment, index) => {
      const active = index === this.activeIndex;
      showText(segment.open, active ? '[ ' : '  ');
      showText(segment.close, active ? ' ]' : '  ');
      Object.assign(segment.whole.style, { color: themeColor(active ? 'primary' : 'text'), bold: active });
    });
    if (elements.description !== undefined) showText(elements.description, this.description());
    fadeUnlessFocused(elements.root, this.focused);
  }
}

function segmentAt(
  segments: readonly Segment[],
  { x, y }: { readonly x: number; readonly y: number },
): number | undefined {
  const index = segments.findIndex(({ whole }) => {
    const rect = whole.getBoundingClientRect();
    return x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
  });
  return index >= 0 ? index : undefined;
}
