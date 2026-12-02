import type { ThinkingEffort } from '@moonshot-ai/kimi-code-sdk';
import {
  Container,
  Key,
  matchesKey,
  visibleWidth,
  wrapTextWithAnsi,
  type Focusable,
  type TuiMouseDispatchResult,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';

import { t } from '#/i18n';
import { currentTheme } from '#/tui/theme';
import {
  DialogMouse,
  finishDialogLines,
  handleSegmentedMouse,
  mouseDispatch,
  type ListRowRegion,
} from '#/tui/utils/mouse';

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

export class EffortSelectorComponent extends Container implements Focusable {
  focused = false;
  private readonly opts: EffortSelectorOptions;
  private activeIndex: number;
  /** Columns each segment occupied in the last render, for pointer hits. */
  private readonly segmentRegions: ListRowRegion[] = [];
  private readonly mouse = new DialogMouse(() => this.focused);

  constructor(opts: EffortSelectorOptions) {
    super();
    this.opts = opts;
    const idx = opts.efforts.indexOf(opts.currentValue);
    this.activeIndex = Math.max(idx, 0);
  }

  handleInput(data: string): void {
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

  override handleMouse(event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
    return mouseDispatch(this, event, this.mouseEvent(event));
  }

  private mouseEvent(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type === 'wheel') {
      const handoff = this.mouse.handoff(event);
      if (handoff !== undefined) return handoff;
      const direction = this.mouse.wheel(event);
      if (direction === 0) return { handled: true };
      const next = Math.max(
        0,
        Math.min(this.opts.efforts.length - 1, this.activeIndex + direction),
      );
      if (next === this.activeIndex) return { handled: true };
      this.activeIndex = next;
      return { handled: true, render: true };
    }

    return handleSegmentedMouse({
      event,
      mouse: this.mouse,
      regions: this.segmentRegions,
      selectOnHover: true,
      select: (index) => {
        const changed = this.activeIndex !== index;
        this.activeIndex = index;
        return changed;
      },
      activate: (index, clickEvent) => {
        const effort = this.opts.efforts[index]!;
        if (clickEvent.alt && this.opts.onSessionOnlySelect !== undefined) {
          this.opts.onSessionOnlySelect(effort);
          return;
        }
        this.opts.onSelect(effort);
      },
    });
  }

  override render(width: number): string[] {
    const hintParts = [
      t('tui.dialogs.effortSelector.hintSwitch'),
      t('tui.dialogs.effortSelector.hintSelect'),
    ];
    if (this.opts.onSessionOnlySelect !== undefined)
      hintParts.push(t('tui.dialogs.effortSelector.hintSessionOnly'));
    hintParts.push(t('tui.dialogs.effortSelector.hintCancel'));

    const lines: string[] = [
      currentTheme.fg('primary', '─'.repeat(width)),
      currentTheme.boldFg(
        'primary',
        ` ${this.opts.title ?? t('tui.dialogs.effortSelector.title')}`,
      ),
      currentTheme.fg('textMuted', ` ${hintParts.join(' · ')}`),
    ];
    if (this.opts.warning !== undefined) {
      for (const line of wrapTextWithAnsi(this.opts.warning, Math.max(1, width - 1))) {
        lines.push(currentTheme.fg('warning', ` ${line}`));
      }
    }
    lines.push('');

    const segments = this.opts.efforts.map((effort, index) => {
      const label = effortLabel(effort);
      return index === this.activeIndex
        ? currentTheme.boldFg('primary', `[ ${label} ]`)
        : currentTheme.fg('text', `  ${label}  `);
    });
    const row = lines.length;
    this.segmentRegions.length = 0;
    let column = 2;
    for (let i = 0; i < segments.length; i++) {
      const segmentWidth = visibleWidth(segments[i]!);
      this.segmentRegions.push({
        start: row,
        end: row + 1,
        columnStart: column,
        columnEnd: column + segmentWidth,
        index: i,
      });
      column += segmentWidth + 2;
    }
    lines.push(`  ${segments.join('  ')}`);
    if (this.opts.descriptions !== undefined && Object.keys(this.opts.descriptions).length > 0) {
      const description = this.opts.descriptions[this.opts.efforts[this.activeIndex]!];
      // The row is reserved even without a description so the dialog height
      // does not jump as the pointer crosses segments.
      lines.push(
        description !== undefined && description.length > 0
          ? currentTheme.fg('textMuted', ` ${description}`)
          : '',
      );
    }

    lines.push('');
    lines.push(currentTheme.fg('primary', '─'.repeat(width)));
    return finishDialogLines(lines, width, this.focused);
  }
}
