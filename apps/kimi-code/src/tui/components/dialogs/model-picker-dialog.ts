import {
  effectiveModelAlias,
  type ModelAlias,
} from '@moonshot-ai/kimi-code-sdk/lite';
import {
  colorToHex,
  CURSOR_MARKER,
  fuzzyFilter,
  Key,
  matchesKey,
  parseColor,
  visibleWidth,
  type Component,
  type Focusable,
  type TuiDomScreen,
} from '@moonshot-ai/pi-tui';
import {
  AnsiComponentElement,
  Box,
  Dialog,
  renderElementToAnsiLines,
  ScrollView,
  TextBlock,
  themeColor,
  withAlpha,
  type Element,
  type Span,
  type StyleColor,
  type Theme as DocumentTheme,
  type TuiPointerEvent,
} from '@moonshot-ai/pi-tui/dom';

import { renderHeaderContent } from '#/tui/components/messages/truncated-header-line';
import { currentTheme, type ColorPalette } from '#/tui/theme';
import { contrastingTextColor } from '#/tui/theme/color-mix';
import { documentTheme } from '#/tui/theme/dom-color';
import { POINTER_TEXT_ALPHA } from '#/tui/theme/theme';
import type { TUIState } from '#/tui/tui-state';
import { printableChar } from '#/tui/utils/printable-key';
import { cleanPastedText, isPrintableText, removeLastGrapheme } from '#/tui/utils/searchable-list';

import { singleLine, span } from './dialog-elements';
import {
  defaultThinkingEffortFor,
  effortLabel,
  effortsOf,
  modelDisplayName,
  providerDisplayName,
  segmentsFor,
  thinkingAvailability,
  type ModelSelection,
  type ProviderNames,
} from './model-selector';
import type { TabbedModelSelectorOptions } from './tabbed-model-selector';

const DEFAULT_TITLE = 'Select a model';
const BRACKET_PASTE_START = '\u001B[200~';
const BRACKET_PASTE_END = '\u001B[201~';
const DOUBLE_CLICK_WINDOW_MS = 480;
const WIDE_DIALOG_THRESHOLD = 80;
const COMPACT_HEIGHT_THRESHOLD = 22;
const TIGHT_CHROME_HEIGHT_THRESHOLD = 20;
const SINGLE_LINE_WARNING_HEIGHT_THRESHOLD = 13;
const DENSITY = {
  roomy: 0,
  compact: 1,
  tightChrome: 2,
  noSpacers: 3,
  singleLineWarning: 4,
  noHints: 5,
} as const;
const DEFAULT_FALLBACK_COLS = 120;
const DEFAULT_FALLBACK_ROWS = 36;
const DEFAULT_PAGE_STEP = 8;
const ROW_MARGINS = 6;
const CURRENT_LABEL = '  ● current ';
const MIN_CURRENT_NAME_WIDTH = 8;

const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

const HOVER_BG = withAlpha(themeColor('text'), POINTER_TEXT_ALPHA.hovered);
const PRESS_BG = withAlpha(themeColor('text'), POINTER_TEXT_ALPHA.pressed);

const TEXT_SECONDARY = withAlpha(themeColor('text'), 0.76);
const TEXT_MUTED_UI = withAlpha(themeColor('text'), 0.62);
const TEXT_SUBTLE_UI = withAlpha(themeColor('text'), 0.55);

const SELECT_ROW_BG = withAlpha(themeColor('primary'), 0.16);
const HOVER_ROW_BG = withAlpha(themeColor('text'), 0.08);

const PILL_ACTIVE_BG = withAlpha(themeColor('primary'), 0.28);
const PILL_ACTIVE_HOVER_BG = withAlpha(themeColor('primary'), 0.38);
const PILL_ACTIVE_PRESS_BG = withAlpha(themeColor('primary'), 0.48);

const SUBTLE_BTN_BG = withAlpha(themeColor('text'), 0.1);
const SUBTLE_BTN_HOVER_BG = withAlpha(themeColor('text'), 0.17);
const SUBTLE_BTN_PRESS_BG = withAlpha(themeColor('text'), 0.24);

const CTA_IDLE_BG = themeColor('primary');
const CTA_HOVER_BG = withAlpha(themeColor('primary'), 0.82);
const CTA_PRESS_BG = withAlpha(themeColor('primary'), 0.68);

const DEFAULT_EFFORT_DESCRIPTIONS: Readonly<Record<string, string>> = Object.freeze({
  off: 'Direct responses, lowest latency',
  low: 'Fast responses for simple tasks',
  medium: 'Balanced depth for everyday code',
  high: 'Deep reasoning for complex tasks',
  xhigh: 'Extended reasoning for hard tasks',
  max: 'Max compute for hard problems',
  on: 'Always-on extended reasoning',
});

export type ModelPickerDialogOptions = Omit<TabbedModelSelectorOptions, 'layout'>;

interface ModelItem {
  readonly alias: string;
  readonly model: ModelAlias;
  readonly name: string;
  readonly providerId: string;
  readonly providerLabel: string;
  readonly searchText: string;
}

type ProviderTab =
  | { readonly key: 'all'; readonly label: 'All'; readonly providerId: undefined }
  | { readonly key: `provider:${string}`; readonly label: string; readonly providerId: string };

type ButtonLook = 'idle' | 'hovered' | 'pressed';

interface ButtonControl {
  readonly refresh: () => void;
}

interface BindButtonOptions {
  readonly isDisabled?: () => boolean;
  readonly onClick: (event: TuiPointerEvent) => void;
  readonly onPaint: (look: ButtonLook, disabled: boolean) => void;
}

function bindButton(element: Element, options: BindButtonOptions): ButtonControl {
  let hovered = false;
  let pressed = false;
  let armed = false;
  const isDisabled = options.isDisabled ?? (() => false);

  const paint = (): void => {
    const disabled = isDisabled();
    const look: ButtonLook = disabled ? 'idle' : pressed ? 'pressed' : hovered ? 'hovered' : 'idle';
    options.onPaint(look, disabled);
  };

  element.addEventListener('pointerenter', () => {
    hovered = true;
    paint();
  });
  element.addEventListener('pointerleave', () => {
    hovered = false;
    pressed = false;
    paint();
  });
  element.addEventListener('pointerdown', (event) => {
    if (event.button !== 'left' || isDisabled()) {
      armed = false;
      return;
    }
    event.preventDefault();
    armed = true;
    pressed = true;
    paint();
  });
  element.addEventListener('pointerup', () => {
    pressed = false;
    paint();
  });
  element.addEventListener('click', (event) => {
    const wasArmed = armed;
    armed = false;
    pressed = false;
    paint();
    if (!wasArmed || event.button !== 'left' || isDisabled()) return;
    event.preventDefault();
    options.onClick(event);
  });

  paint();
  return { refresh: paint };
}

function spacerRow(height = 1): Box {
  const row = new Box();
  Object.assign(row.style, { height, flexShrink: 0, userSelect: 'none' });
  return row;
}

function tailFittingWidth(text: string, maxCols: number): string {
  if (maxCols <= 0) return '';
  if (visibleWidth(text) <= maxCols) return text;
  const segments = Array.from(GRAPHEME_SEGMENTER.segment(text), (entry) => entry.segment);
  let width = 0;
  let start = segments.length;
  while (start > 0) {
    const segWidth = visibleWidth(segments[start - 1]!);
    if (width + segWidth > maxCols) break;
    width += segWidth;
    start--;
  }
  return segments.slice(start).join('');
}

function primaryForeground(host: TuiDomScreen): StyleColor {
  const colors = host.document.theme?.colors;
  if (colors?.['onPrimary'] !== undefined) return themeColor('onPrimary');
  const primary = colors?.['primary'];
  const hex = primary !== undefined ? colorToHex(primary) : currentTheme.palette.primary;
  return parseColor(contrastingTextColor(hex));
}

function computeDialogWidth(cols: number): number {
  const available = Math.max(20, cols - 4);
  if (cols >= 92) return Math.min(84, available);
  if (cols >= 88) return Math.min(82, available);
  return Math.min(available, Math.max(44, Math.min(76, available)));
}

function computeDialogHeight(rows: number): number {
  const available = Math.max(8, rows - 2);
  if (rows >= 30) return Math.min(27, available);
  if (rows >= 28) return Math.min(26, available);
  return Math.min(available, Math.max(14, Math.min(22, available)));
}

function compactEffortLabel(effort: string): string {
  return effort === 'medium' ? 'Med' : effortLabel(effort);
}

function buildModelItems(
  models: Record<string, ModelAlias>,
  providers: ProviderNames | undefined,
): readonly ModelItem[] {
  return Object.entries(models).map(([alias, raw]) => {
    const effective = effectiveModelAlias(raw);
    const name = modelDisplayName(alias, effective);
    const providerLabel = providerDisplayName(effective.provider, providers);
    return {
      alias,
      model: effective,
      name,
      providerId: effective.provider,
      providerLabel,
      searchText: `${name} (${providerLabel}) ${alias}`,
    };
  });
}

function providerText(item: ModelItem): string {
  return `  ${item.providerLabel}`;
}

function buildProviderTabs(items: readonly ModelItem[]): readonly ProviderTab[] {
  const seen = new Set<string>();
  const tabs: ProviderTab[] = [{ key: 'all', label: 'All', providerId: undefined }];
  for (const item of items) {
    if (!seen.has(item.providerId)) {
      seen.add(item.providerId);
      tabs.push({
        key: `provider:${item.providerId}`,
        label: item.providerLabel,
        providerId: item.providerId,
      });
    }
  }
  return tabs;
}

class ProviderTabBar extends Box {
  private readonly host: TuiDomScreen;
  private readonly onSelectTab: (key: ProviderTab['key']) => void;
  private readonly leftBtn: TextBlock;
  private readonly rightBtn: TextBlock;
  private readonly leftCtrl: ButtonControl;
  private readonly rightCtrl: ButtonControl;
  private readonly scroll = new ScrollView();
  private tabs: readonly ProviderTab[] = [];
  private tabNodes: readonly { readonly tab: ProviderTab; readonly el: TextBlock; readonly ctrl: ButtonControl }[] = [];
  private activeKey: ProviderTab['key'] = 'all';
  private canLeft = false;
  private canRight = false;
  private pendingReveal = false;

  constructor(host: TuiDomScreen, onSelectTab: (key: ProviderTab['key']) => void) {
    super();
    this.host = host;
    this.onSelectTab = onSelectTab;
    Object.assign(this.style, {
      flexDirection: 'row',
      alignItems: 'center',
      height: 1,
      flexShrink: 0,
      userSelect: 'none',
    });

    this.leftBtn = singleLine('   ', {
      width: 3,
      flexShrink: 0,
      userSelect: 'none',
      color: TEXT_SECONDARY,
    });
    this.rightBtn = singleLine('   ', {
      width: 3,
      flexShrink: 0,
      userSelect: 'none',
      color: TEXT_SECONDARY,
    });

    Object.assign(this.scroll.style, {
      flexDirection: 'row',
      gap: 1,
      flexGrow: 1,
      flexShrink: 1,
      height: 1,
      overflowX: 'auto',
      overflowY: 'hidden',
      scrollbarWidth: 'none',
      overscrollBehavior: 'contain',
      userSelect: 'none',
    });

    this.leftCtrl = this.bindArrow(this.leftBtn, () => this.canLeft, -1);
    this.rightCtrl = this.bindArrow(this.rightBtn, () => this.canRight, 1);

    this.append(this.leftBtn, this.scroll, this.rightBtn);
  }

  setTabs(tabs: readonly ProviderTab[], activeKey: ProviderTab['key'], reveal: boolean): void {
    const sameTabs =
      tabs.length === this.tabs.length &&
      tabs.every((tab, idx) => tab.key === this.tabs[idx]?.key && tab.label === this.tabs[idx]?.label);
    this.activeKey = activeKey;

    if (!sameTabs) {
      this.tabs = tabs;
      this.tabNodes = tabs.map((tab) => {
        const el = singleLine(` ${tab.label} `, { flexShrink: 0, userSelect: 'none' });
        const ctrl = bindButton(el, {
          onClick: () => this.onSelectTab(tab.key),
          onPaint: (look) => {
            if (tab.key === this.activeKey) {
              el.style.backgroundColor = themeColor('primary');
              el.style.color = primaryForeground(this.host);
              el.style.bold = true;
              return;
            }
            el.style.backgroundColor =
              look === 'pressed' ? PRESS_BG : look === 'hovered' ? HOVER_BG : undefined;
            el.style.color =
              look === 'pressed'
                ? themeColor('textStrong')
                : look === 'hovered'
                  ? themeColor('text')
                  : TEXT_MUTED_UI;
            el.style.bold = false;
          },
        });
        return { tab, el, ctrl };
      });
      this.scroll.replaceChildren(...this.tabNodes.map((node) => node.el));
      if (reveal) this.pendingReveal = true;
    }

    this.refreshStyles();
    if (reveal) this.revealActive();
  }

  refreshStyles(): void {
    for (const node of this.tabNodes) node.ctrl.refresh();
    this.leftCtrl.refresh();
    this.rightCtrl.refresh();
  }

  markRevealPending(): void {
    this.pendingReveal = true;
  }

  revealActive(): void {
    if (this.hidden) return;
    const target = this.tabNodes.find((node) => node.tab.key === this.activeKey);
    if (target === undefined) return;
    if (this.scroll.clientWidth <= 0) {
      this.pendingReveal = true;
      return;
    }
    this.pendingReveal = false;
    target.el.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }

  syncAfterLayout(): void {
    if (this.hidden) return;
    const cw = this.scroll.clientWidth;
    if (cw <= 0) return;
    if (this.pendingReveal) {
      this.pendingReveal = false;
      const target = this.tabNodes.find((node) => node.tab.key === this.activeKey);
      target?.el.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    }
    const sw = this.scroll.scrollWidth;
    const nextLeft = this.scroll.scrollLeft > 0;
    const nextRight = this.scroll.scrollLeft + cw < sw;
    const leftText = nextLeft ? ' ‹ ' : '   ';
    const rightText = nextRight ? ' › ' : '   ';
    if (nextLeft !== this.canLeft || this.leftBtn.textContent !== leftText) {
      this.canLeft = nextLeft;
      this.leftBtn.textContent = leftText;
      this.leftCtrl.refresh();
    }
    if (nextRight !== this.canRight || this.rightBtn.textContent !== rightText) {
      this.canRight = nextRight;
      this.rightBtn.textContent = rightText;
      this.rightCtrl.refresh();
    }
  }

  private bindArrow(button: TextBlock, isEnabled: () => boolean, direction: -1 | 1): ButtonControl {
    return bindButton(button, {
      isDisabled: () => !isEnabled(),
      onClick: () => this.pageBy(direction),
      onPaint: (look, disabled) => {
        button.style.backgroundColor =
          disabled || look === 'idle' ? undefined : look === 'pressed' ? PRESS_BG : HOVER_BG;
        button.style.color = disabled
          ? TEXT_SUBTLE_UI
          : look === 'pressed'
            ? themeColor('primary')
            : look === 'hovered'
              ? themeColor('textStrong')
              : TEXT_SECONDARY;
        button.style.bold = !disabled && look !== 'idle';
      },
    });
  }

  private pageBy(direction: -1 | 1): void {
    const shown = this.scroll.clientWidth;
    if (shown <= 0) return;
    const step = Math.max(12, Math.floor(shown * 0.62)) * direction;
    const maxLeft = Math.max(0, this.scroll.scrollWidth - shown);
    this.scroll.scrollLeft = Math.max(0, Math.min(maxLeft, this.scroll.scrollLeft + step));
    this.host.requestRender();
  }
}

interface ModelRowNode {
  readonly item: ModelItem;
  readonly index: number;
  readonly element: Box;
  readonly leftBlock: TextBlock;
  readonly markerSpan: Span;
  readonly nameSpan: Span;
  readonly currentSpan: Span;
  readonly metaText: TextBlock;
  readonly rightGutter: TextBlock;
}

interface ListRenderContext {
  readonly selectedIndex: number;
  readonly currentAlias: string;
  readonly showProvider: boolean;
}

class ModelListView extends ScrollView {
  private readonly onLockIndex: (index: number) => void;
  private readonly onScrollClampIndex: (index: number) => void;
  private readonly onCommitIndex: (index: number, altKey: boolean) => void;
  private items: readonly ModelItem[] = [];
  private rowNodes: readonly ModelRowNode[] = [];
  private paintedWidth = 0;
  private revealedHeight = 0;
  private selectedIndex = 0;
  private currentAlias = '';
  private showProvider = false;
  private hoveredIndex = -1;
  private armedIndex = -1;
  private lastClickAlias = '';
  private lastClickTime = 0;
  private lastObservedScrollTop = 0;
  private pendingReveal = false;

  constructor(callbacks: {
    readonly onLockIndex: (index: number) => void;
    readonly onScrollClampIndex: (index: number) => void;
    readonly onCommitIndex: (index: number, altKey: boolean) => void;
  }) {
    super();
    this.onLockIndex = callbacks.onLockIndex;
    this.onScrollClampIndex = callbacks.onScrollClampIndex;
    this.onCommitIndex = callbacks.onCommitIndex;

    Object.assign(this.style, {
      flexGrow: 1,
      flexShrink: 1,
      minHeight: 3,
      borderLeftStyle: 'solid',
      borderRightStyle: 'solid',
      borderColor: themeColor('primary'),
      paddingLeft: 0,
      paddingRight: 0,
      scrollbarWidth: 'thin',
      overscrollBehavior: 'contain',
      userSelect: 'none',
    });
  }

  setItems(
    items: readonly ModelItem[],
    ctx: ListRenderContext,
    options: { readonly reveal: boolean; readonly resetScroll: boolean },
  ): void {
    this.items = items;
    this.applyContext(ctx);
    this.hoveredIndex = -1;
    this.armedIndex = -1;
    this.lastClickAlias = '';
    this.lastClickTime = 0;

    if (items.length === 0) {
      this.rowNodes = [];
      this.replaceChildren(
        singleLine('   No matching models', {
          color: TEXT_MUTED_UI,
          userSelect: 'none',
        }),
      );
      return;
    }

    this.rowNodes = items.map((item, index) => this.createRowNode(item, index));
    this.replaceChildren(...this.rowNodes.map((node) => node.element));
    if (options.resetScroll) {
      this.scrollTop = 0;
      this.lastObservedScrollTop = 0;
    }
    if (options.reveal) {
      this.pendingReveal = true;
      this.revealSelected();
    }
  }

  updateInPlace(ctx: ListRenderContext, reveal: boolean): void {
    this.applyContext(ctx);
    for (const node of this.rowNodes) this.paintRowNode(node);
    if (reveal) this.revealSelected();
  }

  markRevealPending(): void {
    this.pendingReveal = true;
  }

  syncAfterLayout(): void {
    if (this.clientWidth <= 0 || this.rowNodes.length === 0) return;
    if (this.clientWidth !== this.paintedWidth) {
      this.paintedWidth = this.clientWidth;
      for (const node of this.rowNodes) this.paintRowNode(node);
    }
    if (this.clientHeight !== this.revealedHeight) {
      this.revealedHeight = this.clientHeight;
      this.pendingReveal = true;
    }
    if (this.pendingReveal) {
      this.pendingReveal = false;
      this.revealSelectedNow();
      this.lastObservedScrollTop = this.scrollTop;
      return;
    }
    if (this.scrollTop !== this.lastObservedScrollTop) {
      this.lastObservedScrollTop = this.scrollTop;
      if (this.clientHeight > 0 && this.items.length > 0) {
        const firstVisible = Math.max(0, Math.min(this.items.length - 1, this.scrollTop));
        const lastVisible = Math.max(
          firstVisible,
          Math.min(this.items.length - 1, this.scrollTop + this.clientHeight - 1),
        );
        if (this.selectedIndex < firstVisible) {
          this.onScrollClampIndex(firstVisible);
        } else if (this.selectedIndex > lastVisible) {
          this.onScrollClampIndex(lastVisible);
        }
      }
    }
  }

  private applyContext(ctx: ListRenderContext): void {
    this.selectedIndex = ctx.selectedIndex;
    this.currentAlias = ctx.currentAlias;
    this.showProvider = ctx.showProvider;
  }

  private createRowNode(item: ModelItem, index: number): ModelRowNode {
    const rowBox = new Box();
    Object.assign(rowBox.style, {
      flexDirection: 'row',
      alignItems: 'center',
      height: 1,
      flexShrink: 0,
      userSelect: 'none',
    });

    const markerSpan = span('   ', { userSelect: 'none' });
    const nameSpan = span(item.name, { userSelect: 'none' });
    const currentSpan = span(' ', { color: themeColor('success'), userSelect: 'none' });
    const leftBlock = singleLine('', {
      flexGrow: 1,
      flexBasis: 0,
      minWidth: 18,
      userSelect: 'none',
    });
    leftBlock.append(markerSpan, nameSpan, currentSpan);

    const metaText = singleLine('', {
      flexShrink: 1,
      minWidth: 0,
      userSelect: 'none',
    });
    const rightGutter = singleLine('   ', {
      flexShrink: 0,
      userSelect: 'none',
    });

    rowBox.append(leftBlock, metaText, rightGutter);

    const node: ModelRowNode = {
      item,
      index,
      element: rowBox,
      leftBlock,
      markerSpan,
      nameSpan,
      currentSpan,
      metaText,
      rightGutter,
    };

    const setHovered = (): void => {
      if (this.hoveredIndex === index) return;
      const previous = this.hoveredIndex;
      this.hoveredIndex = index;
      if (previous >= 0 && this.rowNodes[previous] !== undefined) {
        this.paintRowNode(this.rowNodes[previous]!);
      }
      this.paintRowNode(node);
    };

    rowBox.addEventListener('pointerenter', setHovered);
    rowBox.addEventListener('pointermove', setHovered);
    rowBox.addEventListener('pointerleave', () => {
      if (this.hoveredIndex === index) {
        this.hoveredIndex = -1;
        this.paintRowNode(node);
      }
    });
    rowBox.addEventListener('pointerdown', (event) => {
      if (event.button !== 'left') {
        this.armedIndex = -1;
        return;
      }
      event.preventDefault();
      this.armedIndex = index;
    });
    rowBox.addEventListener('click', (event) => {
      const armed = this.armedIndex === index;
      this.armedIndex = -1;
      if (!armed || event.button !== 'left') return;
      event.preventDefault();
      const now = Date.now();
      const isDouble =
        event.detail >= 2 ||
        (this.lastClickAlias === item.alias && now - this.lastClickTime <= DOUBLE_CLICK_WINDOW_MS);
      this.lastClickAlias = item.alias;
      this.lastClickTime = now;
      this.onLockIndex(index);
      if (isDouble) {
        this.lastClickAlias = '';
        this.onCommitIndex(index, event.altKey);
      }
    });

    this.paintRowNode(node);
    return node;
  }

  private paintRowNode(node: ModelRowNode): void {
    const isSelected = node.index === this.selectedIndex;
    const isHovered = node.index === this.hoveredIndex;
    const isCurrent = node.item.alias === this.currentAlias;
    const rowBg = isSelected ? SELECT_ROW_BG : isHovered ? HOVER_ROW_BG : undefined;

    node.markerSpan.textContent = isSelected ? ' ▪ ' : '   ';
    node.markerSpan.style.color = themeColor('primary');
    node.markerSpan.style.bold = isSelected;

    node.nameSpan.textContent = isCurrent ? this.currentName(node.item) : node.item.name;
    node.nameSpan.style.color = themeColor(isSelected ? 'textStrong' : 'text');
    node.nameSpan.style.bold = isSelected;

    node.currentSpan.textContent = isCurrent ? CURRENT_LABEL : ' ';
    node.leftBlock.style.backgroundColor = rowBg;

    if (this.showProvider) {
      node.metaText.hidden = false;
      node.metaText.textContent = providerText(node.item);
      node.metaText.style.color = isSelected ? TEXT_SECONDARY : TEXT_MUTED_UI;
      node.metaText.style.backgroundColor = rowBg;
    } else {
      node.metaText.hidden = true;
    }

    node.rightGutter.textContent = '   ';
    node.rightGutter.style.backgroundColor = rowBg;
  }

  private currentName(item: ModelItem): string {
    const provider = this.showProvider ? providerText(item) : '';
    const width = this.clientWidth - ROW_MARGINS - visibleWidth(`${CURRENT_LABEL}${provider}`);
    if (width < MIN_CURRENT_NAME_WIDTH) return item.name;
    return renderHeaderContent({ head: '', flex: { text: item.name, keep: 'head' }, tail: '' }, width);
  }

  private revealSelected(): void {
    if (this.clientWidth <= 0) {
      this.pendingReveal = true;
      return;
    }
    this.revealSelectedNow();
    this.lastObservedScrollTop = this.scrollTop;
  }

  private revealSelectedNow(): void {
    this.rowNodes[this.selectedIndex]?.element.scrollIntoView({ block: 'nearest' });
  }
}

class ThinkingWorkbench extends Box {
  private readonly onSelectEffort: (item: ModelItem, effort: string) => void;
  private readonly topRow = new Box();
  private readonly labelBlock: TextBlock;
  private readonly pillsBox = new Box();
  private readonly topSpacer = new Box();
  private readonly rightDescText: TextBlock;
  private readonly descRow = new Box();
  private readonly descLine: TextBlock;
  private currentItem: ModelItem | undefined;
  private activeEffort = 'off';
  private description = '';
  private segmentKey = '';
  private pillCtrls: readonly ButtonControl[] = [];

  constructor(onSelectEffort: (item: ModelItem, effort: string) => void) {
    super();
    this.onSelectEffort = onSelectEffort;

    Object.assign(this.style, {
      flexDirection: 'column',
      flexShrink: 0,
      userSelect: 'none',
    });

    Object.assign(this.topRow.style, {
      flexDirection: 'row',
      alignItems: 'start',
      paddingLeft: 3,
      paddingRight: 3,
      flexShrink: 0,
      userSelect: 'none',
    });

    this.labelBlock = singleLine('Thinking  ', {
      color: TEXT_SECONDARY,
      flexShrink: 0,
      userSelect: 'none',
    });

    Object.assign(this.pillsBox.style, {
      flexDirection: 'row',
      flexWrap: 'wrap',
      columnGap: 1,
      userSelect: 'none',
    });

    Object.assign(this.topSpacer.style, {
      flexGrow: 1,
      flexShrink: 1,
      minWidth: 2,
      height: 1,
      userSelect: 'none',
    });

    this.rightDescText = singleLine('', {
      color: TEXT_MUTED_UI,
      flexGrow: 0,
      flexShrink: 1,
      minWidth: 0,
      userSelect: 'none',
    });

    this.topRow.append(this.labelBlock, this.pillsBox, this.topSpacer, this.rightDescText);

    Object.assign(this.descRow.style, {
      flexDirection: 'row',
      paddingLeft: 3,
      paddingRight: 3,
      height: 1,
      flexShrink: 0,
      userSelect: 'none',
    });
    this.descLine = singleLine('', {
      color: TEXT_MUTED_UI,
      flexGrow: 1,
      flexShrink: 1,
      minWidth: 0,
      userSelect: 'none',
    });
    this.descRow.append(this.descLine);

    this.append(this.topRow, this.descRow);
  }

  update(params: {
    readonly item: ModelItem | undefined;
    readonly activeEffort: string;
    readonly effortDescriptions: Readonly<Record<string, string>> | undefined;
  }): void {
    const { item, activeEffort, effortDescriptions } = params;
    this.currentItem = item;
    this.activeEffort = activeEffort;

    if (item === undefined) {
      this.segmentKey = '__empty__';
      this.pillCtrls = [];
      this.pillsBox.replaceChildren(
        singleLine('No model selected', { color: TEXT_MUTED_UI, userSelect: 'none' }),
      );
      this.description = '';
      return;
    }

    const availability = thinkingAvailability(item.model);
    const segments = segmentsFor(item.model);
    const nextKey = `${item.alias}|${availability}|${segments.join(',')}`;

    if (nextKey !== this.segmentKey) {
      this.segmentKey = nextKey;
      const ctrls: ButtonControl[] = [];
      this.pillsBox.replaceChildren();

      if (segments.length <= 1) {
        if (availability === 'always-on') {
          this.pillsBox.append(
            singleLine(' Always On ', {
              backgroundColor: PILL_ACTIVE_BG,
              color: themeColor('primary'),
              bold: true,
              userSelect: 'none',
            }),
          );
        } else {
          this.pillsBox.append(
            singleLine('Unsupported', {
              color: TEXT_MUTED_UI,
              userSelect: 'none',
            }),
          );
        }
      } else {
        for (const effort of segments) {
          const btn = singleLine(` ${compactEffortLabel(effort)} `, { userSelect: 'none' });
          const ctrl = bindButton(btn, {
            onClick: () => {
              if (this.currentItem !== undefined) this.onSelectEffort(this.currentItem, effort);
            },
            onPaint: (look) => {
              if (this.activeEffort === effort) {
                btn.style.backgroundColor =
                  look === 'pressed'
                    ? PILL_ACTIVE_PRESS_BG
                    : look === 'hovered'
                      ? PILL_ACTIVE_HOVER_BG
                      : PILL_ACTIVE_BG;
                btn.style.color = themeColor('primary');
                btn.style.bold = true;
                return;
              }
              btn.style.backgroundColor =
                look === 'pressed' ? PRESS_BG : look === 'hovered' ? HOVER_BG : undefined;
              btn.style.color =
                look === 'pressed'
                  ? themeColor('textStrong')
                  : look === 'hovered'
                    ? themeColor('text')
                    : TEXT_SECONDARY;
              btn.style.bold = false;
            },
          });
          ctrls.push(ctrl);
          this.pillsBox.append(btn);
        }
      }
      this.pillCtrls = ctrls;
    }

    for (const ctrl of this.pillCtrls) ctrl.refresh();

    const customDesc = effortDescriptions?.[activeEffort]?.trim();
    this.description =
      availability === 'unsupported'
        ? 'Standard non-reasoning model'
        : customDesc && customDesc.length > 0
          ? customDesc
          : (DEFAULT_EFFORT_DESCRIPTIONS[activeEffort] ?? '');
    this.rightDescText.textContent = this.description;
    this.descLine.textContent = this.description;
  }

  arrange(dialogWidth: number, compact: boolean): void {
    const wide = dialogWidth >= WIDE_DIALOG_THRESHOLD;
    const described = this.description.length > 0;
    this.pillsBox.style.flexShrink = wide ? 0 : 1;
    this.topSpacer.hidden = !wide || !described;
    this.rightDescText.hidden = !wide || !described;
    this.descRow.hidden = wide || compact || !described;
  }
}

class DialogFooterBar extends Box {
  private readonly host: TuiDomScreen;
  private readonly hints = new Box();
  private readonly sessionBtn: TextBlock;
  private readonly applyBtn: TextBlock;
  private readonly sessionCtrl: ButtonControl;
  private readonly applyCtrl: ButtonControl;
  private hasModel = true;

  constructor(host: TuiDomScreen, onCommitSelected: (sessionOnly: boolean) => void) {
    super();
    this.host = host;

    Object.assign(this.style, {
      flexDirection: 'row',
      flexWrap: 'wrap',
      columnGap: 1,
      paddingLeft: 3,
      paddingRight: 3,
      flexShrink: 0,
      userSelect: 'none',
    });

    Object.assign(this.hints.style, { flexDirection: 'row', flexWrap: 'wrap', flexGrow: 1 });

    const actionsBox = new Box();
    Object.assign(actionsBox.style, { flexDirection: 'row', flexGrow: 1, flexShrink: 0 });
    const pushRight = new Box();
    pushRight.style.flexGrow = 1;
    const buttons = new Box();
    Object.assign(buttons.style, { flexDirection: 'row', columnGap: 1, flexShrink: 0 });

    this.sessionBtn = singleLine(' Session only ', {
      flexShrink: 0,
      userSelect: 'none',
    });
    this.sessionCtrl = bindButton(this.sessionBtn, {
      isDisabled: () => !this.hasModel,
      onClick: () => onCommitSelected(true),
      onPaint: (look, disabled) => {
        this.sessionBtn.style.backgroundColor = disabled
          ? undefined
          : look === 'pressed'
            ? SUBTLE_BTN_PRESS_BG
            : look === 'hovered'
              ? SUBTLE_BTN_HOVER_BG
              : SUBTLE_BTN_BG;
        this.sessionBtn.style.color = disabled
          ? TEXT_SUBTLE_UI
          : look === 'pressed'
            ? themeColor('primary')
            : look === 'hovered'
              ? themeColor('textStrong')
              : themeColor('text');
      },
    });

    this.applyBtn = singleLine(' Apply ↵ ', {
      flexShrink: 0,
      userSelect: 'none',
    });
    this.applyCtrl = bindButton(this.applyBtn, {
      isDisabled: () => !this.hasModel,
      onClick: (event) => onCommitSelected(event.altKey),
      onPaint: (look, disabled) => {
        if (disabled) {
          this.applyBtn.style.backgroundColor = SUBTLE_BTN_BG;
          this.applyBtn.style.color = TEXT_SUBTLE_UI;
          this.applyBtn.style.bold = false;
          return;
        }
        this.applyBtn.style.backgroundColor =
          look === 'pressed' ? CTA_PRESS_BG : look === 'hovered' ? CTA_HOVER_BG : CTA_IDLE_BG;
        this.applyBtn.style.color = primaryForeground(this.host);
        this.applyBtn.style.bold = true;
      },
    });

    buttons.append(this.sessionBtn, this.applyBtn);
    actionsBox.append(pushRight, buttons);
    this.append(this.hints, actionsBox);
  }

  update(params: {
    readonly allowSessionOnly: boolean;
    readonly showThinkingHint: boolean;
    readonly showProviderHint: boolean;
    readonly hasModel: boolean;
  }): void {
    this.hasModel = params.hasModel;
    this.sessionBtn.hidden = !params.allowSessionOnly;
    this.refreshStyles();

    const parts: (readonly [string, string])[] = [
      ['↑↓', 'select'],
      ...(params.showThinkingHint ? ([['←→', 'effort']] as const) : []),
      ...(params.showProviderHint ? ([['tab', 'provider']] as const) : []),
    ];
    this.hints.replaceChildren(
      ...parts.map(([keyText, labelText], idx) => {
        const hint = singleLine('');
        hint.append(
          span(keyText, { color: TEXT_SECONDARY }),
          span(` ${labelText}`, { color: TEXT_MUTED_UI }),
        );
        if (idx < parts.length - 1) hint.append(span(' · ', { color: TEXT_SUBTLE_UI }));
        return hint;
      }),
    );
  }

  showHints(shown: boolean): void {
    this.hints.hidden = !shown;
  }

  refreshStyles(): void {
    this.sessionCtrl.refresh();
    this.applyCtrl.refresh();
  }
}

const shownModelPickers = new WeakMap<TuiDomScreen, ModelPickerDialog>();

export class ModelPickerDialog implements Component, Focusable {
  focused = false;
  readonly capturesViewportInput = true;
  private readonly host: TuiDomScreen;
  private readonly state: Pick<TUIState, 'activeDialog'>;
  private readonly opts: ModelPickerDialogOptions;
  private readonly allItems: readonly ModelItem[];
  private readonly tabs: readonly ProviderTab[];
  private readonly providerCount: number;
  private readonly thinkingOverrides = new Map<string, string>();
  private readonly dialog = new Dialog();
  private readonly headerBox = new Box();
  private readonly titleText: TextBlock;
  private readonly warningRow = new Box();
  private readonly warningText: TextBlock;
  private readonly afterTitleSpacer = spacerRow(1);
  private readonly searchRow = new Box();
  private readonly searchInputWrap = new Box();
  private readonly searchInputLine: TextBlock;
  private readonly searchCursorAnchor: AnsiComponentElement;
  private readonly searchCountText: TextBlock;
  private readonly clearBtn: TextBlock;
  private readonly searchTabSpacer = spacerRow(1);
  private readonly beforeListSpacer = spacerRow(1);
  private readonly tabBar: ProviderTabBar;
  private readonly list: ModelListView;
  private readonly footerBox = new Box();
  private readonly afterListSpacer = spacerRow(1);
  private readonly workbench: ThinkingWorkbench;
  private readonly beforeFooterSpacer = spacerRow(1);
  private readonly footerBar: DialogFooterBar;
  private fittedSize = '';
  private density: number = DENSITY.roomy;

  private activeTabKey: ProviderTab['key'];
  private query = '';
  private selectedIndex = 0;
  private selectedAlias: string;
  private inPaste = false;
  private pasteBuffer = '';
  private previousFocus: Component | null = null;
  private disposeEffect: (() => void) | undefined;
  private autoAssignedTheme: DocumentTheme | undefined;
  private lastDocTheme: DocumentTheme | null = null;
  private lastPalette: ColorPalette | undefined;
  private lastCols = 0;
  private lastRows = 0;
  private closed = false;
  private settled = false;

  constructor(
    host: TuiDomScreen,
    state: Pick<TUIState, 'activeDialog'>,
    opts: ModelPickerDialogOptions,
  ) {
    this.host = host;
    this.state = state;
    this.opts = opts;
    this.allItems = buildModelItems(opts.models, opts.providers);
    this.tabs = buildProviderTabs(this.allItems);
    this.providerCount = Math.max(0, this.tabs.length - 1);

    const requestedTab =
      this.providerCount > 1 && opts.initialTabId !== undefined
        ? this.tabs.find((tab) => tab.providerId === opts.initialTabId)
        : undefined;
    this.activeTabKey = requestedTab?.key ?? 'all';

    const initialPool = this.itemsForTab(this.activeTabKey);
    const candidate = opts.selectedValue ?? opts.currentValue;
    const foundIdx = initialPool.findIndex((item) => item.alias === candidate);
    this.selectedIndex = Math.max(0, foundIdx);
    this.selectedAlias = initialPool[this.selectedIndex]?.alias ?? '';

    this.dialog.closeOnOutsideClick = true;
    this.dialog.style.flexDirection = 'column';

    Object.assign(this.headerBox.style, {
      flexDirection: 'column',
      flexShrink: 0,
      borderStyle: 'rounded',
      borderBottomStyle: 'none',
      borderColor: themeColor('primary'),
      paddingTop: 1,
      paddingLeft: 0,
      paddingRight: 0,
    });

    const titleRow = new Box();
    Object.assign(titleRow.style, {
      flexDirection: 'row',
      alignItems: 'center',
      paddingLeft: 3,
      paddingRight: 2,
      height: 1,
      flexShrink: 0,
      userSelect: 'none',
    });
    this.titleText = singleLine(opts.title?.trim() || DEFAULT_TITLE, {
      color: themeColor('textStrong'),
      bold: true,
      flexGrow: 1,
      flexShrink: 1,
      minWidth: 0,
      userSelect: 'none',
    });
    const escBtn = singleLine(' esc ', {
      color: TEXT_MUTED_UI,
      flexShrink: 0,
      userSelect: 'none',
    });
    bindButton(escBtn, {
      onClick: () => this.close(),
      onPaint: (look) => {
        escBtn.style.backgroundColor =
          look === 'pressed' ? PRESS_BG : look === 'hovered' ? HOVER_BG : undefined;
        escBtn.style.color =
          look === 'pressed'
            ? themeColor('primary')
            : look === 'hovered'
              ? themeColor('textStrong')
              : TEXT_MUTED_UI;
      },
    });
    titleRow.append(this.titleText, escBtn);

    Object.assign(this.warningRow.style, {
      flexDirection: 'column',
      paddingLeft: 3,
      paddingRight: 3,
      flexShrink: 0,
      userSelect: 'none',
    });
    this.warningText = new TextBlock('');
    Object.assign(this.warningText.style, {
      color: themeColor('warning'),
      userSelect: 'none',
    });
    this.warningRow.append(this.warningText);
    const trimmedWarning = opts.warning?.trim() ?? '';
    if (trimmedWarning.length > 0) {
      this.warningText.textContent = trimmedWarning;
      this.warningRow.hidden = false;
    } else {
      this.warningRow.hidden = true;
    }

    Object.assign(this.searchRow.style, {
      flexDirection: 'row',
      alignItems: 'center',
      paddingLeft: 3,
      paddingRight: 3,
      height: 1,
      flexShrink: 0,
      userSelect: 'none',
    });
    Object.assign(this.searchInputWrap.style, {
      flexDirection: 'row',
      flexGrow: 1,
      flexShrink: 1,
      minWidth: 0,
      height: 1,
      position: 'relative',
      userSelect: 'none',
    });
    this.searchInputLine = singleLine('', {
      flexGrow: 1,
      flexShrink: 1,
      minWidth: 0,
      userSelect: 'none',
    });
    this.searchCursorAnchor = new AnsiComponentElement({
      render: () => [this.focused ? CURSOR_MARKER : ''],
      invalidate: () => {},
    });
    Object.assign(this.searchCursorAnchor.style, {
      position: 'absolute',
      top: 0,
      left: 0,
      width: 1,
      height: 1,
      userSelect: 'none',
    });
    this.searchInputWrap.append(this.searchInputLine, this.searchCursorAnchor);
    this.searchCountText = singleLine('', {
      color: TEXT_MUTED_UI,
      flexShrink: 0,
      userSelect: 'none',
    });
    this.clearBtn = singleLine(' clear ', {
      color: TEXT_SECONDARY,
      flexShrink: 0,
      userSelect: 'none',
    });
    bindButton(this.clearBtn, {
      onClick: () => this.clearSearchQuery(),
      onPaint: (look) => {
        this.clearBtn.style.backgroundColor =
          look === 'pressed' ? PRESS_BG : look === 'hovered' ? HOVER_BG : undefined;
        this.clearBtn.style.color =
          look === 'pressed'
            ? themeColor('primary')
            : look === 'hovered'
              ? themeColor('textStrong')
              : TEXT_SECONDARY;
      },
    });
    this.searchRow.append(this.searchInputWrap, this.searchCountText, this.clearBtn);

    this.tabBar = new ProviderTabBar(host, (tabKey) => this.switchTab(tabKey));
    const showTabs = this.providerCount > 1;
    this.tabBar.hidden = !showTabs;

    this.headerBox.append(
      titleRow,
      this.warningRow,
      this.afterTitleSpacer,
      this.searchRow,
      this.searchTabSpacer,
      this.tabBar,
      this.beforeListSpacer,
    );

    this.list = new ModelListView({
      onLockIndex: (index) => this.moveSelectionTo(index, false),
      onScrollClampIndex: (index) => this.moveSelectionTo(index, false),
      onCommitIndex: (index, altKey) => {
        this.moveSelectionTo(index, false);
        this.commitSelected(altKey && this.opts.onSessionOnlySelect !== undefined);
      },
    });

    Object.assign(this.footerBox.style, {
      flexDirection: 'column',
      flexShrink: 0,
      borderStyle: 'rounded',
      borderTopStyle: 'none',
      borderColor: themeColor('primary'),
      paddingBottom: 1,
      paddingLeft: 0,
      paddingRight: 0,
    });

    this.workbench = new ThinkingWorkbench((item, effort) => {
      this.thinkingOverrides.set(item.alias, effort);
      this.syncUI({ selectionOnly: true });
    });
    const showThinking = opts.thinkingControl !== false;
    this.workbench.hidden = !showThinking;

    this.footerBar = new DialogFooterBar(host, (sessionOnly) =>
      this.commitSelected(sessionOnly && this.opts.onSessionOnlySelect !== undefined),
    );

    this.footerBox.append(this.afterListSpacer, this.workbench, this.beforeFooterSpacer, this.footerBar);

    this.dialog.append(this.headerBox, this.list, this.footerBox);
    this.dialog.addEventListener('close', () => this.handleDialogClosed());
  }

  get isOpen(): boolean {
    return !this.closed && this.dialog.open;
  }

  open(): void {
    const { host, state } = this;
    shownModelPickers.get(host)?.close();
    shownModelPickers.set(host, this);
    if (host.document.theme?.colors['primary'] === undefined) {
      this.autoAssignedTheme = documentTheme(currentTheme.palette);
      host.document.theme = this.autoAssignedTheme;
    }
    this.lastDocTheme = host.document.theme;
    this.lastPalette = currentTheme.palette;
    this.lastCols = host.terminal.columns || DEFAULT_FALLBACK_COLS;
    this.lastRows = host.terminal.rows || DEFAULT_FALLBACK_ROWS;

    host.resetTextSelection();
    if (state.activeDialog === null) state.activeDialog = 'model';
    this.previousFocus = host.getFocusedComponent();
    host.document.root.append(this.dialog);
    this.syncUI({ revealTab: true, revealRow: true, resetScroll: true });
    this.dialog.showModal();
    host.setFocus(this);
    this.disposeEffect = host.addLayoutEffect(() => this.syncLayout());
    host.requestRender();
  }

  close(): void {
    this.dialog.close();
  }

  render(): string[] {
    return [];
  }

  invalidate(): void {}

  handleInput(data: string): void {
    if (this.inPaste || data.includes(BRACKET_PASTE_START)) {
      this.handleBracketedPaste(data);
      return;
    }
    if (!data.startsWith('\u001B') && data.length > 1 && !isPrintableText(data)) {
      for (const { segment } of GRAPHEME_SEGMENTER.segment(data)) {
        if (this.closed) break;
        this.handleSingleInput(segment);
      }
      return;
    }
    this.handleSingleInput(data);
  }

  private handleSingleInput(data: string): void {
    if (matchesKey(data, Key.ctrl('c'))) {
      this.close();
      return;
    }
    if (matchesKey(data, Key.escape)) {
      if (this.host.hasActiveSelection()) {
        this.host.resetTextSelection();
        this.host.requestRender();
        return;
      }
      if (this.clearSearchQuery()) return;
      this.close();
      return;
    }
    if (this.providerCount > 1) {
      if (matchesKey(data, Key.tab)) {
        this.stepTab(1);
        return;
      }
      if (matchesKey(data, Key.shift('tab'))) {
        this.stepTab(-1);
        return;
      }
    }

    const choices = this.filteredChoices();
    const count = choices.length;
    if (matchesKey(data, Key.up)) {
      if (count > 0) this.moveSelectionTo((this.selectedIndex - 1 + count) % count, true);
      return;
    }
    if (matchesKey(data, Key.down)) {
      if (count > 0) this.moveSelectionTo((this.selectedIndex + 1) % count, true);
      return;
    }
    if (matchesKey(data, Key.pageUp)) {
      if (count > 0) {
        const step = Math.max(1, (this.list.clientHeight || DEFAULT_PAGE_STEP) - 1);
        this.moveSelectionTo(Math.max(0, this.selectedIndex - step), true);
      }
      return;
    }
    if (matchesKey(data, Key.pageDown)) {
      if (count > 0) {
        const step = Math.max(1, (this.list.clientHeight || DEFAULT_PAGE_STEP) - 1);
        this.moveSelectionTo(Math.min(count - 1, this.selectedIndex + step), true);
      }
      return;
    }
    if (matchesKey(data, Key.home)) {
      if (count > 0) this.moveSelectionTo(0, true);
      return;
    }
    if (matchesKey(data, Key.end)) {
      if (count > 0) this.moveSelectionTo(count - 1, true);
      return;
    }
    if (this.opts.thinkingControl !== false) {
      if (matchesKey(data, Key.left)) {
        this.stepEffort(-1);
        return;
      }
      if (matchesKey(data, Key.right)) {
        this.stepEffort(1);
        return;
      }
    }
    if (matchesKey(data, Key.enter)) {
      this.commitSelected(false);
      return;
    }
    if (matchesKey(data, Key.alt('s')) && this.opts.onSessionOnlySelect !== undefined) {
      this.commitSelected(true);
      return;
    }
    if (matchesKey(data, Key.backspace)) {
      if (this.query.length > 0) {
        this.setSearchQuery(removeLastGrapheme(this.query));
      }
      return;
    }
    if (matchesKey(data, Key.ctrl('u'))) {
      this.clearSearchQuery();
      return;
    }
    if (matchesKey(data, Key.ctrl('w'))) {
      if (this.query.length > 0) {
        this.setSearchQuery(this.query.replace(/\S+\s*$/, ''));
      }
      return;
    }

    const printable = printableChar(data);
    if (isPrintableText(printable)) {
      if (printable === ' ' && this.query.length === 0) return;
      this.setSearchQuery(this.query + printable);
    }
  }

  private handleBracketedPaste(data: string): void {
    let chunk = data;
    if (!this.inPaste) {
      const startIndex = chunk.indexOf(BRACKET_PASTE_START);
      const prefix = chunk.slice(0, startIndex);
      if (prefix.length > 0) this.handleInput(prefix);
      this.inPaste = true;
      this.pasteBuffer = '';
      chunk = chunk.slice(startIndex + BRACKET_PASTE_START.length);
    }
    this.pasteBuffer += chunk;
    const endIndex = this.pasteBuffer.indexOf(BRACKET_PASTE_END);
    if (endIndex === -1) return;
    const pasted = cleanPastedText(this.pasteBuffer.slice(0, endIndex));
    const remaining = this.pasteBuffer.slice(endIndex + BRACKET_PASTE_END.length);
    this.inPaste = false;
    this.pasteBuffer = '';
    if (pasted.length > 0) {
      const next = (this.query + pasted).replace(/^\s+/, '');
      if (next !== this.query) this.setSearchQuery(next);
    }
    if (remaining.length > 0) this.handleInput(remaining);
  }

  private setSearchQuery(nextQuery: string): void {
    this.query = nextQuery;
    if (nextQuery.length > 0) {
      const matches = this.filteredChoices();
      this.selectedIndex = 0;
      if (matches[0] !== undefined) this.selectedAlias = matches[0].alias;
    }
    this.syncUI({ revealRow: true, resetScroll: true });
  }

  private clearSearchQuery(): boolean {
    if (this.query.length === 0) return false;
    this.query = '';
    this.syncUI({ revealRow: true, resetScroll: true });
    return true;
  }

  private itemsForTab(tabKey: ProviderTab['key']): readonly ModelItem[] {
    const tab = this.tabs.find((entry) => entry.key === tabKey);
    if (tab?.providerId === undefined) return this.allItems;
    return this.allItems.filter((item) => item.providerId === tab.providerId);
  }

  private filteredChoices(): readonly ModelItem[] {
    const pool = this.itemsForTab(this.activeTabKey);
    if (this.query.length === 0) return pool;
    return fuzzyFilter([...pool], this.query, (item) => item.searchText);
  }

  private draftFor(item: ModelItem): string {
    const override = this.thinkingOverrides.get(item.alias);
    if (override !== undefined) return override;
    if (item.alias === this.opts.currentValue) return this.opts.currentThinkingEffort;
    const efforts = effortsOf(item.model);
    if (efforts.length > 0) {
      const def = item.model.defaultEffort ?? efforts[Math.floor(efforts.length / 2)];
      if (def !== undefined && efforts.includes(def)) return def;
      return efforts[0]!;
    }
    return thinkingAvailability(item.model) !== 'unsupported' ? 'on' : 'off';
  }

  private effectiveEffort(item: ModelItem): string {
    const draft = this.draftFor(item);
    const segments = segmentsFor(item.model);
    return segments.includes(draft) ? draft : segments[0]!;
  }

  private switchTab(tabKey: ProviderTab['key']): void {
    if (tabKey === this.activeTabKey) return;
    this.activeTabKey = tabKey;
    const choices = this.filteredChoices();
    if (choices.length > 0 && !choices.some((item) => item.alias === this.selectedAlias)) {
      this.selectedIndex = 0;
      this.selectedAlias = choices[0]!.alias;
    }
    this.syncUI({ revealTab: true, revealRow: true, resetScroll: true });
  }

  private stepTab(delta: -1 | 1): void {
    if (this.tabs.length <= 1) return;
    const curIdx = Math.max(0, this.tabs.findIndex((tab) => tab.key === this.activeTabKey));
    const nextTab = this.tabs[(curIdx + delta + this.tabs.length) % this.tabs.length]!;
    this.switchTab(nextTab.key);
  }

  private moveSelectionTo(nextIndex: number, reveal: boolean): void {
    const choices = this.filteredChoices();
    if (choices.length === 0) return;
    const clamped = Math.max(0, Math.min(choices.length - 1, nextIndex));
    const chosen = choices[clamped]!;
    if (clamped === this.selectedIndex && chosen.alias === this.selectedAlias) {
      if (reveal) this.syncUI({ selectionOnly: true, revealRow: true });
      return;
    }
    this.selectedIndex = clamped;
    this.selectedAlias = chosen.alias;
    this.syncUI({ selectionOnly: true, revealRow: reveal });
  }

  private stepEffort(delta: -1 | 1): void {
    const choices = this.filteredChoices();
    const selected = choices[this.selectedIndex];
    if (selected === undefined) return;
    const segments = segmentsFor(selected.model);
    if (segments.length <= 1) return;
    const current = this.effectiveEffort(selected);
    const idx = Math.max(0, segments.indexOf(current));
    const next =
      segments.length === 2 ? (idx === 0 ? 1 : 0) : Math.max(0, Math.min(segments.length - 1, idx + delta));
    if (next === idx) return;
    this.thinkingOverrides.set(selected.alias, segments[next]!);
    this.syncUI({ selectionOnly: true });
  }

  private commitSelected(sessionOnly: boolean): void {
    if (this.settled) return;
    const choices = this.filteredChoices();
    const selected = choices[this.selectedIndex];
    if (selected === undefined) return;
    const activeEffort = this.effectiveEffort(selected);
    const payload: ModelSelection = {
      alias: selected.alias,
      thinking: activeEffort === 'on' ? defaultThinkingEffortFor(selected.model) : activeEffort,
    };
    this.settled = true;
    this.dialog.close();
    this.teardownAndRestoreFocus();
    if (sessionOnly && this.opts.onSessionOnlySelect !== undefined) {
      this.opts.onSessionOnlySelect(payload);
      return;
    }
    this.opts.onSelect(payload);
  }

  private syncUI(options: {
    readonly revealTab?: boolean;
    readonly revealRow?: boolean;
    readonly resetScroll?: boolean;
    readonly selectionOnly?: boolean;
  } = {}): void {
    const cols = this.host.terminal.columns || DEFAULT_FALLBACK_COLS;
    const rows = this.host.terminal.rows || DEFAULT_FALLBACK_ROWS;
    const dialogWidth = computeDialogWidth(cols);
    const dialogHeight = computeDialogHeight(rows);
    this.dialog.style.width = dialogWidth;
    this.dialog.style.height = dialogHeight;

    const scopeTotal = this.itemsForTab(this.activeTabKey).length;
    const choices = this.filteredChoices();

    if (choices.length === 0) {
      this.selectedIndex = 0;
    } else if (choices[this.selectedIndex]?.alias !== this.selectedAlias) {
      const found = choices.findIndex((item) => item.alias === this.selectedAlias);
      this.selectedIndex = found >= 0 ? found : Math.max(0, Math.min(this.selectedIndex, choices.length - 1));
      this.selectedAlias = choices[this.selectedIndex]!.alias;
    }

    const selectedItem = choices[this.selectedIndex];
    const activeEffort = selectedItem !== undefined ? this.effectiveEffort(selectedItem) : 'off';

    const showHwCursor = this.host.getShowHardwareCursor();
    if (this.query.length > 0) {
      this.searchRow.style.paddingRight = 2;
      const countLabel = `${String(choices.length)} / ${String(scopeTotal)} `;
      this.searchCountText.textContent = countLabel;
      this.clearBtn.hidden = false;
      const inputBudget = Math.max(1, dialogWidth - 2 - 3 - 2 - visibleWidth(countLabel) - 7);
      const shownQuery = tailFittingWidth(this.query, Math.max(0, inputBudget - 1));
      this.searchCursorAnchor.style.left = visibleWidth(shownQuery);
      if (showHwCursor) {
        this.searchInputLine.replaceChildren(
          span(shownQuery, { color: themeColor('textStrong'), userSelect: 'none' }),
        );
      } else {
        this.searchInputLine.replaceChildren(
          span(shownQuery, { color: themeColor('textStrong'), userSelect: 'none' }),
          span(' ', { inverse: true, color: themeColor('text'), userSelect: 'none' }),
        );
      }
    } else {
      this.searchRow.style.paddingRight = 3;
      this.searchCursorAnchor.style.left = 0;
      if (showHwCursor) {
        this.searchInputLine.replaceChildren(
          span('Search models', { color: TEXT_MUTED_UI, userSelect: 'none' }),
        );
      } else {
        this.searchInputLine.replaceChildren(
          span('S', { inverse: true, color: themeColor('text'), userSelect: 'none' }),
          span('earch models', { color: TEXT_MUTED_UI, userSelect: 'none' }),
        );
      }
      this.searchCountText.textContent = `${String(choices.length)} ${choices.length === 1 ? 'model' : 'models'}`;
      this.clearBtn.hidden = true;
    }

    if (this.providerCount > 1) {
      this.tabBar.setTabs(this.tabs, this.activeTabKey, options.revealTab === true);
    }

    const activeTab = this.tabs.find((entry) => entry.key === this.activeTabKey);
    const showProvider =
      this.providerCount > 1 && (activeTab?.providerId === undefined || this.query.trim().length > 0);
    const listCtx: ListRenderContext = {
      selectedIndex: this.selectedIndex,
      currentAlias: this.opts.currentValue,
      showProvider,
    };

    if (options.selectionOnly === true) {
      this.list.updateInPlace(listCtx, options.revealRow === true);
    } else {
      this.list.setItems(choices, listCtx, {
        reveal: options.revealRow === true,
        resetScroll: options.resetScroll === true,
      });
    }

    if (this.opts.thinkingControl !== false) {
      this.workbench.update({
        item: selectedItem,
        activeEffort,
        effortDescriptions: this.opts.effortDescriptions,
      });
    }

    this.footerBar.update({
      allowSessionOnly: this.opts.onSessionOnlySelect !== undefined,
      showThinkingHint: this.opts.thinkingControl !== false,
      showProviderHint: this.providerCount > 1,
      hasModel: selectedItem !== undefined,
    });
    this.fitHeight(dialogWidth, dialogHeight);
    this.host.requestRender();
  }

  private fitHeight(dialogWidth: number, dialogHeight: number): void {
    const size = `${String(dialogWidth)}x${String(dialogHeight)}`;
    if (size !== this.fittedSize) {
      this.fittedSize = size;
      this.density =
        dialogHeight < TIGHT_CHROME_HEIGHT_THRESHOLD
          ? DENSITY.tightChrome
          : dialogHeight < COMPACT_HEIGHT_THRESHOLD
            ? DENSITY.compact
            : DENSITY.roomy;
    }
    const rowsOf = (box: Box): number => renderElementToAnsiLines(box, dialogWidth).length;
    for (; ; this.density++) {
      const listRows = this.density >= DENSITY.compact ? 2 : 3;
      this.arrange(this.density, listRows, dialogWidth, dialogHeight);
      if (this.density === DENSITY.noHints) return;
      if (rowsOf(this.headerBox) + listRows + rowsOf(this.footerBox) <= dialogHeight) return;
    }
  }

  private arrange(density: number, listRows: number, dialogWidth: number, dialogHeight: number): void {
    const compact = density >= DENSITY.compact;
    const tightChrome = density >= DENSITY.tightChrome;
    const singleLineWarning =
      density >= DENSITY.singleLineWarning || dialogHeight <= SINGLE_LINE_WARNING_HEIGHT_THRESHOLD;
    this.headerBox.style.paddingTop = tightChrome ? 0 : 1;
    this.footerBox.style.paddingBottom = tightChrome ? 0 : 1;
    this.warningText.style.textWrap = singleLineWarning ? 'nowrap' : 'wrap';
    this.warningText.style.textOverflow = singleLineWarning ? 'ellipsis' : undefined;
    this.afterTitleSpacer.hidden = compact;
    this.searchTabSpacer.hidden = this.providerCount <= 1 || compact;
    this.beforeListSpacer.hidden = density >= DENSITY.noSpacers;
    this.list.style.minHeight = listRows;
    this.afterListSpacer.hidden = density >= DENSITY.noSpacers;
    this.beforeFooterSpacer.hidden = this.opts.thinkingControl === false || compact;
    this.workbench.arrange(dialogWidth, compact);
    this.footerBar.showHints(density < DENSITY.noHints);
  }

  private syncLayout(): void {
    if (this.closed) return;
    if (this.host.getFocusedComponent() !== this) {
      this.dialog.close();
      return;
    }
    const cols = this.host.terminal.columns || DEFAULT_FALLBACK_COLS;
    const rows = this.host.terminal.rows || DEFAULT_FALLBACK_ROWS;
    if (cols !== this.lastCols || rows !== this.lastRows) {
      this.lastCols = cols;
      this.lastRows = rows;
      this.syncUI({ revealTab: true, revealRow: true });
    }
    if (
      this.autoAssignedTheme !== undefined &&
      this.host.document.theme === this.autoAssignedTheme &&
      currentTheme.palette !== this.lastPalette
    ) {
      this.autoAssignedTheme = documentTheme(currentTheme.palette);
      this.host.document.theme = this.autoAssignedTheme;
    }
    if (this.host.document.theme !== this.lastDocTheme || currentTheme.palette !== this.lastPalette) {
      this.lastDocTheme = this.host.document.theme;
      this.lastPalette = currentTheme.palette;
      this.tabBar.refreshStyles();
      this.footerBar.refreshStyles();
    }
    this.tabBar.syncAfterLayout();
    this.list.syncAfterLayout();
  }

  private handleDialogClosed(): void {
    this.teardownAndRestoreFocus();
    if (!this.settled) {
      this.settled = true;
      this.opts.onCancel();
    }
  }

  private teardownAndRestoreFocus(): void {
    if (this.closed) return;
    this.closed = true;
    this.disposeEffect?.();
    this.disposeEffect = undefined;
    if (shownModelPickers.get(this.host) === this) {
      shownModelPickers.delete(this.host);
    }
    if (this.state.activeDialog === 'model') {
      this.state.activeDialog = null;
    }
    this.dialog.remove();
    if (this.host.getFocusedComponent() === this) {
      this.host.setFocus(this.previousFocus);
    }
    this.host.requestRender();
  }
}
