import {
  Key,
  matchesKey,
  visibleWidth,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import {
  Box,
  eventMap,
  Span,
  TextBlock,
  themeColor,
  TuiCustomEvent,
  type ElementEventMap,
} from '@moonshot-ai/pi-tui/dom';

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

import { DialogTitleRow } from './choice-picker';
import {
  ElementDialog,
  fadeUnlessFocused,
  PointerPressTracker,
  showText,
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

export interface EffortSelectorViewOptions {
  title?: string;
  hint?: string;
  warning?: string;
  efforts?: readonly ThinkingEffort[];
  activeIndex?: number;
  description?: string;
  hasDescriptions?: boolean;
  focused?: boolean;
  shownAt?: number;
}

export interface EffortSelectorViewEventMap extends ElementEventMap {
  effortchange: TuiCustomEvent<{ readonly index: number }>;
  effortactivate: TuiCustomEvent<{ readonly index: number; readonly altKey: boolean }>;
}

export class EffortSelectorView extends Box {
  declare readonly [eventMap]: EffortSelectorViewEventMap;

  readonly #titleRow = new DialogTitleRow();
  readonly #hint = new KeyHints('textMuted', { paddingLeft: 1 });
  readonly #warningBox = new Box();
  readonly #segmentsRow = new Box();
  readonly #description = new TextBlock('');
  readonly #descriptionRow = new Box();
  readonly #press = new PointerPressTracker();
  #segments: Segment[] = [];
  #efforts: readonly ThinkingEffort[] = [];
  #activeIndex = 0;
  #warning: string | undefined;
  #hasDescriptions = false;
  #focused = false;
  #shownAt = 0;

  constructor(options: EffortSelectorViewOptions = {}) {
    super();

    this.style.borderTopStyle = 'solid';
    this.style.borderBottomStyle = 'solid';
    this.style.borderColor = themeColor('primary');
    this.style.flexShrink = 0;

    this.#segmentsRow.style.flexDirection = 'row';
    this.#segmentsRow.style.flexWrap = 'wrap';
    this.#segmentsRow.style.paddingLeft = 2;

    this.#description.style.textWrap = 'nowrap';
    this.#description.style.textOverflow = 'ellipsis';
    this.#description.style.color = themeColor('textMuted');
    this.#description.style.height = 1;
    this.#descriptionRow.style.paddingLeft = 1;
    this.#descriptionRow.append(this.#description);

    const topSpacer = new Box();
    topSpacer.style.height = 1;
    const bottomSpacer = new Box();
    bottomSpacer.style.height = 1;

    this.#press.watch(this);
    this.#segmentsRow.addEventListener('pointermove', (event) => {
      if (event.buttons !== 0 || !this.#focused) return;
      const index = segmentAt(this.#segments, event);
      if (index !== undefined && this.#activeIndex !== index) {
        this.dispatchEvent(new TuiCustomEvent('effortchange', { detail: { index } }));
      }
    });
    this.#segmentsRow.addEventListener('click', (event) => {
      if (!this.#focused || !this.#press.isPlainClick(event)) return;
      const index = segmentAt(this.#segments, { x: this.#press.pressedX() ?? event.x, y: event.y });
      if (index === undefined) return;
      event.preventDefault();
      if (isSettlingClick(this.#shownAt)) return;
      this.dispatchEvent(
        new TuiCustomEvent('effortactivate', { detail: { index, altKey: event.altKey } }),
      );
    });

    this.append(
      this.#titleRow,
      this.#hint.element,
      this.#warningBox,
      topSpacer,
      this.#segmentsRow,
      this.#descriptionRow,
      bottomSpacer,
    );

    this.#shownAt = options.shownAt ?? Date.now();
    this.#titleRow.title = options.title ?? '';
    this.#hint.text = options.hint ?? '';
    this.warning = options.warning;
    this.hasDescriptions = options.hasDescriptions ?? false;
    this.description = options.description ?? '';
    this.efforts = options.efforts ?? [];
    this.activeIndex = options.activeIndex ?? 0;
    this.focused = options.focused ?? false;
  }

  get warning(): string | undefined {
    return this.#warning;
  }

  set warning(value: string | undefined) {
    this.#warning = value;
    const words = (value ?? '').trim().split(/\s+/).join(' ');
    if (words.length === 0) {
      this.#warningBox.replaceChildren();
      this.#warningBox.hidden = true;
      return;
    }
    const block = new TextBlock(words);
    block.style.color = themeColor('warning');
    const row = new Box();
    row.style.paddingLeft = 1;
    row.append(block);
    this.#warningBox.replaceChildren(row);
    this.#warningBox.hidden = false;
  }

  get efforts(): readonly ThinkingEffort[] {
    return this.#efforts;
  }

  set efforts(value: readonly ThinkingEffort[]) {
    this.#efforts = value;
    this.#segments = value.map((effort) => {
      const open = new Span('');
      open.style.userSelect = 'none';
      open.style.pointerEvents = 'none';
      const close = new Span('');
      close.style.userSelect = 'none';
      close.style.pointerEvents = 'none';
      const whole = new Span();
      whole.append(open, effortLabel(effort), close);
      return { whole, open, close };
    });
    this.#segmentsRow.replaceChildren(
      ...this.#segments.map(({ whole }, index) => {
        const block = new TextBlock('');
        block.style.textWrap = 'nowrap';
        block.style.textOverflow = 'ellipsis';
        block.append(whole, index < this.#segments.length - 1 ? '  ' : '');
        return block;
      }),
    );
    this.#syncSegments();
  }

  get activeIndex(): number {
    return this.#activeIndex;
  }

  set activeIndex(value: number) {
    this.#activeIndex = value;
    this.#syncSegments();
  }

  get hasDescriptions(): boolean {
    return this.#hasDescriptions;
  }

  set hasDescriptions(value: boolean) {
    this.#hasDescriptions = value;
    this.#descriptionRow.hidden = !value;
  }

  get description(): string {
    return this.#description.textContent;
  }

  set description(value: string) {
    showText(this.#description, value);
  }

  get focused(): boolean {
    return this.#focused;
  }

  set focused(value: boolean) {
    this.#focused = value;
    fadeUnlessFocused(this, value);
  }

  #syncSegments(): void {
    this.#segments.forEach((segment, index) => {
      const active = index === this.#activeIndex;
      showText(segment.open, active ? '[ ' : '  ');
      showText(segment.close, active ? ' ]' : '  ');
      segment.whole.style.color = themeColor(active ? 'primary' : 'text');
      segment.whole.style.bold = active;
    });
  }
}

interface EffortElements {
  readonly root: EffortSelectorView;
}

export class EffortSelectorComponent extends ElementDialog<EffortElements> {
  private readonly opts: EffortSelectorOptions;
  private activeIndex: number;
  private readonly shownAt = Date.now();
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
    const root = new EffortSelectorView({
      title: this.title(),
      hint: this.hint(),
      warning: this.opts.warning,
      efforts: this.opts.efforts,
      activeIndex: this.activeIndex,
      hasDescriptions: this.hasDescriptions(),
      description: this.description(),
      focused: this.focused,
      shownAt: this.shownAt,
    });
    root.addEventListener('effortchange', ({ detail }) => {
      if (this.activeIndex !== detail.index) {
        this.activeIndex = detail.index;
        this.updateElements();
      }
    });
    root.addEventListener('effortactivate', ({ detail }) => {
      this.activeIndex = detail.index;
      this.activateEffort(detail.index, detail.altKey);
      this.updateElements();
    });
    return { root };
  }

  protected syncElements({ root }: EffortElements): void {
    root.activeIndex = this.activeIndex;
    if (this.hasDescriptions()) root.description = this.description();
    root.focused = this.focused;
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
