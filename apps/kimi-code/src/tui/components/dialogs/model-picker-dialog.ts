import {
  effectiveModelAlias,
  type ModelAlias,
} from '@moonshot-ai/kimi-code-sdk/lite';
import {
  fuzzyFilter,
  Key,
  matchesKey,
  visibleWidth,
  type TuiDomScreen,
} from '@moonshot-ai/pi-tui';
import {
  Box,
  Dialog,
  Input,
  renderElementToAnsiLines,
  ScrollView,
  TextBlock,
  themeColor,
  withAlpha,
  type Element,
  type Span,
  type Theme as DocumentTheme,
  type TuiKeyboardEvent,
  type TuiPointerEvent,
} from '@moonshot-ai/pi-tui/dom';

import { t, type LocalizedText } from '#/tui/i18n';
import { currentTheme, type ColorPalette } from '#/tui/theme';
import { documentTheme } from '#/tui/theme/dom-color';
import { POINTER_TEXT_ALPHA } from '#/tui/theme/theme';
import type { TUIState } from '#/tui/tui-state';

import { singleLine, span } from './dialog-elements';
import {
  defaultThinkingEffortFor,
  effortLabel,
  effortsOf,
  modelDisplayName,
  lessModelsLabel,
  moreModelsLabel,
  providerDisplayName,
  segmentsFor,
  thinkingAvailability,
  type ModelSelection,
  type ProviderNames,
} from './model-selector';
import type { TabbedModelSelectorOptions } from './tabbed-model-selector';

const DEFAULT_TITLE: LocalizedText = { en: 'Select a model', zh: '选择模型' };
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
const CURRENT_LABEL: LocalizedText = { en: '  ● current ', zh: '  ● 当前 ' };
const MIN_NAME_COLUMNS = 18;
const MIN_CURRENT_NAME_COLUMNS = 7;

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

const DEFAULT_EFFORT_DESCRIPTIONS: Readonly<Record<string, LocalizedText>> = Object.freeze({
  off: { en: 'Direct responses, lowest latency', zh: '直接回答，延迟最低' },
  low: { en: 'Fast responses for simple tasks', zh: '简单任务，快速回答' },
  medium: { en: 'Balanced depth for everyday code', zh: '日常编码，深度均衡' },
  high: { en: 'Deep reasoning for complex tasks', zh: '复杂任务，深入思考' },
  xhigh: { en: 'Extended reasoning for hard tasks', zh: '高难任务，思考更久' },
  max: { en: 'Max compute for hard problems', zh: '最难的问题，全力思考' },
  on: { en: 'Always-on extended reasoning', zh: '每次回答都深入思考' },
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
  | { readonly key: 'all'; readonly label: string; readonly providerId: undefined }
  | { readonly key: `provider:${string}`; readonly label: string; readonly providerId: string };

type ListEntry =
  | { readonly kind: 'model'; readonly item: ModelItem }
  | { readonly kind: 'more'; readonly count: number }
  | { readonly kind: 'less' };

function entryKey(entry: ListEntry): string {
  if (entry.kind === 'model') return entry.item.alias;
  return entry.kind === 'more' ? '__more_models__' : '__less_models__';
}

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

function buildProviderTabs(items: readonly ModelItem[]): readonly ProviderTab[] {
  const seen = new Set<string>();
  const tabs: ProviderTab[] = [
    { key: 'all', label: t({ en: 'All', zh: '全部' }), providerId: undefined },
  ];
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

    const scrollViewport = new Box();
    Object.assign(scrollViewport.style, {
      flexGrow: 1,
      flexShrink: 1,
      height: 1,
      userSelect: 'none',
    });

    Object.assign(this.scroll.style, {
      flexDirection: 'row',
      gap: 1,
      flexShrink: 0,
      height: 2,
      minHeight: 2,
      overflowX: 'auto',
      overflowY: 'hidden',
      overscrollBehavior: 'contain',
      userSelect: 'none',
    });
    scrollViewport.append(this.scroll);

    this.leftCtrl = this.bindArrow(this.leftBtn, () => this.canLeft, -1);
    this.rightCtrl = this.bindArrow(this.rightBtn, () => this.canRight, 1);

    this.append(this.leftBtn, scrollViewport, this.rightBtn);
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
              el.style.color = themeColor('primaryForeground');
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
  readonly entry: ListEntry;
  readonly index: number;
  readonly element: Box;
  readonly leftBlock: Box;
  readonly nameBlock: TextBlock;
  readonly markerSpan: Span;
  readonly nameSpan: Span;
  readonly currentBlock: TextBlock;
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
  private items: readonly ListEntry[] = [];
  private rowNodes: readonly ModelRowNode[] = [];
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
      scrollbarGutter: 'stable',
      overscrollBehavior: 'contain',
      userSelect: 'none',
    });
  }

  setItems(
    items: readonly ListEntry[],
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
        singleLine(t({ en: '   No matching models', zh: '   没有匹配的模型' }), {
          color: TEXT_MUTED_UI,
          userSelect: 'none',
        }),
      );
      return;
    }

    this.rowNodes = items.map((entry, index) => this.createRowNode(entry, index));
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

  private createRowNode(entry: ListEntry, index: number): ModelRowNode {
    const rowBox = new Box();
    Object.assign(rowBox.style, {
      flexDirection: 'row',
      alignItems: 'center',
      height: 1,
      flexShrink: 0,
      userSelect: 'none',
    });

    const markerSpan = span('   ', { userSelect: 'none' });
    const nameSpan = span('', { userSelect: 'none' });
    const nameBlock = singleLine('', { userSelect: 'none' });
    nameBlock.append(markerSpan, nameSpan);
    const currentBlock = singleLine('', {
      color: themeColor('success'),
      height: 1,
      flexGrow: 1,
      flexShrink: 0,
      userSelect: 'none',
    });
    const leftBlock = new Box();
    Object.assign(leftBlock.style, { flexDirection: 'row', flexGrow: 1, flexBasis: 0 });
    leftBlock.append(nameBlock, currentBlock);

    const metaText = singleLine('', {
      flexShrink: 1,
      minWidth: 0,
      userSelect: 'none',
    });
    const rightGutter = singleLine('  ', {
      flexShrink: 0,
      userSelect: 'none',
    });

    rowBox.append(leftBlock, metaText, rightGutter);

    const node: ModelRowNode = {
      entry,
      index,
      element: rowBox,
      leftBlock,
      nameBlock,
      markerSpan,
      nameSpan,
      currentBlock,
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
      const key = entryKey(entry);
      const isDouble =
        event.detail >= 2 ||
        (this.lastClickAlias === key && now - this.lastClickTime <= DOUBLE_CLICK_WINDOW_MS);
      this.lastClickAlias = key;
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
    const isControl = node.entry.kind !== 'model';
    const isCurrent = node.entry.kind === 'model' && node.entry.item.alias === this.currentAlias;
    const rowBg = isSelected ? SELECT_ROW_BG : isHovered ? HOVER_ROW_BG : undefined;

    node.markerSpan.textContent = isSelected ? ' ▪ ' : '   ';
    node.markerSpan.style.color = themeColor('primary');
    node.markerSpan.style.bold = isSelected;

    node.nameSpan.textContent =
      node.entry.kind === 'model'
        ? node.entry.item.name
        : node.entry.kind === 'more'
          ? moreModelsLabel(node.entry.count)
          : lessModelsLabel();
    node.nameSpan.style.color = isControl && !isSelected
      ? TEXT_MUTED_UI
      : themeColor(isSelected ? 'textStrong' : 'text');
    node.nameSpan.style.bold = isSelected;

    const currentLabel = !isControl && isCurrent ? t(CURRENT_LABEL) : '';
    node.currentBlock.textContent = currentLabel;
    const minNameColumns = isCurrent ? MIN_CURRENT_NAME_COLUMNS : MIN_NAME_COLUMNS;
    node.leftBlock.style.minWidth =
      Math.min(minNameColumns, visibleWidth(node.nameBlock.textContent)) +
      visibleWidth(currentLabel);
    node.nameBlock.style.backgroundColor = rowBg;
    node.currentBlock.style.backgroundColor = rowBg;

    if (!isControl && this.showProvider) {
      node.metaText.hidden = false;
      node.metaText.textContent = `  ${node.entry.item.providerLabel}`;
      node.metaText.style.color = isSelected ? TEXT_SECONDARY : TEXT_MUTED_UI;
      node.metaText.style.backgroundColor = rowBg;
    } else {
      node.metaText.hidden = true;
    }

    node.rightGutter.textContent = '  ';
    node.rightGutter.style.backgroundColor = rowBg;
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

    this.labelBlock = singleLine(t({ en: 'Thinking  ', zh: '思考  ' }), {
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
        singleLine(t({ en: 'No model selected', zh: '还没有选择模型' }), {
          color: TEXT_MUTED_UI,
          userSelect: 'none',
        }),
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
            singleLine(t({ en: ' Always On ', zh: ' 始终开启 ' }), {
              backgroundColor: PILL_ACTIVE_BG,
              color: themeColor('primary'),
              bold: true,
              userSelect: 'none',
            }),
          );
        } else {
          this.pillsBox.append(
            singleLine(t({ en: 'Unsupported', zh: '不支持' }), {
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
    const defaultDesc = DEFAULT_EFFORT_DESCRIPTIONS[activeEffort];
    this.description =
      availability === 'unsupported'
        ? t({ en: 'Standard non-reasoning model', zh: '普通模型，不带思考能力' })
        : customDesc && customDesc.length > 0
          ? customDesc
          : defaultDesc === undefined
            ? ''
            : t(defaultDesc);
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
  private readonly hints = new Box();
  private readonly sessionBtn: TextBlock;
  private readonly applyBtn: TextBlock;
  private readonly sessionCtrl: ButtonControl;
  private readonly applyCtrl: ButtonControl;
  private hasModel = true;

  constructor(onCommitSelected: (sessionOnly: boolean) => void) {
    super();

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

    this.sessionBtn = singleLine(t({ en: ' Session only ', zh: ' 仅本次会话 ' }), {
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

    this.applyBtn = singleLine(t({ en: ' Apply ↵ ', zh: ' 应用 ↵ ' }), {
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
        this.applyBtn.style.color = themeColor('primaryForeground');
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
      ['↑↓', t({ en: 'select', zh: '选择' })],
      ...(params.showThinkingHint ? ([['←→', t({ en: 'effort', zh: '思考强度' })]] as const) : []),
      ...(params.showProviderHint ? ([['tab', t({ en: 'provider', zh: '供应商' })]] as const) : []),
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

export class ModelPickerDialog {
  private readonly host: TuiDomScreen;
  private readonly state: Pick<TUIState, 'activeDialog'>;
  private readonly opts: ModelPickerDialogOptions;
  private readonly allItems: readonly ModelItem[];
  private readonly tabs: readonly ProviderTab[];
  private readonly providerCount: number;
  private readonly thinkingOverrides = new Map<string, string>();
  private readonly tabSelections = new Map<ProviderTab['key'], string>();
  private readonly dialog = new Dialog();
  private readonly headerBox = new Box();
  private readonly titleText: TextBlock;
  private readonly warningRow = new Box();
  private readonly warningText: TextBlock;
  private readonly afterTitleSpacer = spacerRow(1);
  private readonly searchRow = new Box();
  private readonly searchInput = new Input();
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
  private foldExpanded = false;
  private selectedIndex = 0;
  private selectedAlias: string;
  private disposeEffect: (() => void) | undefined;
  private autoAssignedTheme: DocumentTheme | undefined;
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

    const candidateValue = opts.selectedValue ?? opts.currentValue;
    this.foldExpanded = this.allItems.some(
      (item) => item.alias === candidateValue && item.model.fold === true,
    );
    this.seedTabSelections();
    const initialPool = this.filteredChoices();
    this.selectedIndex = this.resolveTabSelection(this.activeTabKey, initialPool);
    const initialEntry = initialPool[this.selectedIndex];
    this.selectedAlias = initialEntry === undefined ? '' : entryKey(initialEntry);
    if (this.selectedAlias.length > 0) {
      this.tabSelections.set(this.activeTabKey, this.selectedAlias);
    }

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
    this.titleText = singleLine(opts.title?.trim() || t(DEFAULT_TITLE), {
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
    this.searchInput.autoFocus = true;
    this.searchInput.placeholder = t({ en: 'Search models', zh: '搜索模型' });
    Object.assign(this.searchInput.style, {
      flexGrow: 1,
      flexShrink: 1,
      minWidth: 0,
      color: themeColor('textStrong'),
      placeholderColor: TEXT_MUTED_UI,
    });
    this.searchInput.addEventListener('paste', (event) => {
      if (this.searchInput.selectionStart !== 0) return;
      const singleLineText = event.text.replace(/[\r\n]+/g, '');
      const trimmed = singleLineText.replace(/^\s+/, '');
      if (trimmed === singleLineText) return;
      event.preventDefault();
      if (trimmed.length === 0 && this.searchInput.selectionEnd === 0) return;
      this.searchInput.setRangeText(
        trimmed,
        this.searchInput.selectionStart,
        this.searchInput.selectionEnd,
        'end',
      );
      this.setSearchQuery(this.searchInput.value.trimStart());
    });
    this.searchInput.addEventListener('input', () => {
      this.setSearchQuery(this.searchInput.value.trimStart());
    });
    this.searchCountText = singleLine('', {
      color: TEXT_MUTED_UI,
      flexShrink: 0,
      userSelect: 'none',
    });
    this.clearBtn = singleLine(t({ en: ' clear ', zh: ' 清空 ' }), {
      color: TEXT_SECONDARY,
      flexShrink: 0,
      userSelect: 'none',
    });
    bindButton(this.clearBtn, {
      onClick: () => {
        this.clearSearchQuery();
        this.searchInput.focus();
      },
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
    this.searchRow.append(this.searchInput, this.searchCountText, this.clearBtn);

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

    this.footerBar = new DialogFooterBar((sessionOnly) =>
      this.commitSelected(sessionOnly && this.opts.onSessionOnlySelect !== undefined),
    );

    this.footerBox.append(this.afterListSpacer, this.workbench, this.beforeFooterSpacer, this.footerBar);

    this.dialog.append(this.headerBox, this.list, this.footerBox);
    this.dialog.addEventListener('focus', () => {
      if (this.isOpen) this.searchInput.focus();
    });
    this.dialog.addEventListener('keydown', (event) => this.handleKeyDown(event));
    this.dialog.addEventListener('cancel', (event) => {
      if (event.reason === 'escape' && this.clearSearchQuery()) {
        event.preventDefault();
      }
    });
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
    this.lastPalette = currentTheme.palette;
    this.lastCols = host.terminal.columns || DEFAULT_FALLBACK_COLS;
    this.lastRows = host.terminal.rows || DEFAULT_FALLBACK_ROWS;

    host.resetTextSelection();
    if (state.activeDialog === null) state.activeDialog = 'model';
    this.seedTabSelections();
    host.document.root.append(this.dialog);
    this.syncUI({ revealTab: true, revealRow: true, resetScroll: true });
    this.dialog.showModal();
    this.disposeEffect = host.addLayoutEffect(() => this.syncLayout());
    host.requestRender();
  }

  close(): void {
    this.dialog.close();
  }

  private handleKeyDown(event: TuiKeyboardEvent): void {
    const { sequence } = event;
    if (matchesKey(sequence, Key.ctrl('c'))) {
      if (this.searchInput.selectionStart < this.searchInput.selectionEnd) {
        return;
      }
      event.preventDefault();
      if (this.host.hasActiveSelection()) {
        void this.host.copyActiveSelectionToClipboard();
        this.host.resetTextSelection();
        this.host.requestRender();
        return;
      }
      this.close();
      return;
    }
    if (matchesKey(sequence, Key.tab)) {
      event.preventDefault();
      if (this.providerCount > 1) this.stepTab(1);
      return;
    }
    if (matchesKey(sequence, Key.shift('tab'))) {
      event.preventDefault();
      if (this.providerCount > 1) this.stepTab(-1);
      return;
    }

    const choices = this.filteredChoices();
    const count = choices.length;
    if (matchesKey(sequence, Key.up)) {
      event.preventDefault();
      if (count > 0) this.moveSelectionTo((this.selectedIndex - 1 + count) % count, true);
      return;
    }
    if (matchesKey(sequence, Key.down)) {
      event.preventDefault();
      if (count > 0) this.moveSelectionTo((this.selectedIndex + 1) % count, true);
      return;
    }
    if (matchesKey(sequence, Key.pageUp)) {
      event.preventDefault();
      if (count > 0) {
        const step = Math.max(1, (this.list.clientHeight || DEFAULT_PAGE_STEP) - 1);
        this.moveSelectionTo(Math.max(0, this.selectedIndex - step), true);
      }
      return;
    }
    if (matchesKey(sequence, Key.pageDown)) {
      event.preventDefault();
      if (count > 0) {
        const step = Math.max(1, (this.list.clientHeight || DEFAULT_PAGE_STEP) - 1);
        this.moveSelectionTo(Math.min(count - 1, this.selectedIndex + step), true);
      }
      return;
    }
    if (matchesKey(sequence, Key.home)) {
      event.preventDefault();
      if (count > 0) this.moveSelectionTo(0, true);
      return;
    }
    if (matchesKey(sequence, Key.end)) {
      event.preventDefault();
      if (count > 0) this.moveSelectionTo(count - 1, true);
      return;
    }
    if (this.opts.thinkingControl !== false) {
      if (matchesKey(sequence, Key.left)) {
        event.preventDefault();
        this.stepEffort(-1);
        return;
      }
      if (matchesKey(sequence, Key.right)) {
        event.preventDefault();
        this.stepEffort(1);
        return;
      }
    }
    if (matchesKey(sequence, Key.enter)) {
      event.preventDefault();
      this.commitSelected(false);
      return;
    }
    if (matchesKey(sequence, Key.alt('s')) && this.opts.onSessionOnlySelect !== undefined) {
      event.preventDefault();
      this.commitSelected(true);
      return;
    }
    if (
      this.searchInput.value.length === 0 &&
      event.key === ' ' &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.metaKey
    ) {
      event.preventDefault();
    }
  }

  private setSearchQuery(nextQuery: string): void {
    const changed = nextQuery !== this.query;
    this.query = nextQuery;
    if (changed && nextQuery.length > 0) {
      const matches = this.filteredChoices();
      this.selectedIndex = 0;
      if (matches[0] !== undefined) this.selectedAlias = entryKey(matches[0]);
    }
    this.syncUI({ revealRow: true, resetScroll: true });
  }

  private clearSearchQuery(): boolean {
    if (this.query.length === 0 && this.searchInput.value.length === 0) return false;
    this.searchInput.value = '';
    this.query = '';
    this.syncUI({ revealRow: true, resetScroll: true });
    return true;
  }

  private itemsForTab(tabKey: ProviderTab['key']): readonly ModelItem[] {
    const tab = this.tabs.find((entry) => entry.key === tabKey);
    if (tab?.providerId === undefined) return this.allItems;
    return this.allItems.filter((item) => item.providerId === tab.providerId);
  }

  private filteredChoices(): readonly ListEntry[] {
    const pool = this.itemsForTab(this.activeTabKey);
    if (this.query.length > 0) {
      return fuzzyFilter([...pool], this.query, (item) => item.searchText).map((item) => ({
        kind: 'model' as const,
        item,
      }));
    }
    const visible: ModelItem[] = [];
    const folded: ModelItem[] = [];
    for (const item of pool) (item.model.fold === true ? folded : visible).push(item);
    const entries: ListEntry[] = visible.map((item) => ({ kind: 'model', item }));
    if (this.foldExpanded) {
      entries.push(...folded.map((item) => ({ kind: 'model' as const, item })));
      if (folded.length > 0) entries.push({ kind: 'less' });
    } else if (folded.length > 0) {
      entries.push({ kind: 'more', count: folded.length });
    }
    return entries;
  }

  private expandFolded(): void {
    if (this.foldExpanded) return;
    const hasFolded = this.itemsForTab(this.activeTabKey).some((item) => item.model.fold === true);
    if (!hasFolded) return;
    this.foldExpanded = true;
    const choices = this.filteredChoices();
    const targetIndex = choices.findIndex(
      (entry) => entry.kind === 'model' && entry.item.model.fold === true,
    );
    if (targetIndex >= 0 && choices[targetIndex] !== undefined) {
      this.selectedIndex = targetIndex;
      this.selectedAlias = entryKey(choices[targetIndex]!);
    }
    this.syncUI({ revealRow: true });
  }

  private collapseFolded(): void {
    if (!this.foldExpanded) return;
    this.foldExpanded = false;
    const choices = this.filteredChoices();
    const targetIndex = choices.length - 1;
    if (targetIndex >= 0 && choices[targetIndex] !== undefined) {
      this.selectedIndex = targetIndex;
      this.selectedAlias = entryKey(choices[targetIndex]!);
    }
    this.syncUI({ revealRow: true });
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

  private seedTabSelections(): void {
    const candidate = this.opts.selectedValue ?? this.opts.currentValue;
    if (candidate.length === 0) return;
    for (const tab of this.tabs) {
      if (
        !this.tabSelections.has(tab.key) &&
        this.itemsForTab(tab.key).some((item) => item.alias === candidate)
      ) {
        this.tabSelections.set(tab.key, candidate);
      }
    }
  }

  private resolveTabSelection(tabKey: ProviderTab['key'], choices: readonly ListEntry[]): number {
    if (choices.length === 0) return 0;
    const remembered = this.tabSelections.get(tabKey);
    if (remembered !== undefined) {
      const rememberedIdx = choices.findIndex((item) => entryKey(item) === remembered);
      if (rememberedIdx >= 0) return rememberedIdx;
    }
    const candidate = this.opts.selectedValue ?? this.opts.currentValue;
    if (candidate.length > 0) {
      const candidateIdx = choices.findIndex((item) => item.kind === 'model' && item.item.alias === candidate);
      if (candidateIdx >= 0) return candidateIdx;
    }
    return 0;
  }

  private switchTab(tabKey: ProviderTab['key']): void {
    if (tabKey === this.activeTabKey) return;
    if (
      this.query.length === 0 &&
      this.selectedAlias.length > 0 &&
      this.filteredChoices().some((item) => entryKey(item) === this.selectedAlias)
    ) {
      this.tabSelections.set(this.activeTabKey, this.selectedAlias);
    }
    this.activeTabKey = tabKey;
    const choices = this.filteredChoices();
    if (choices.length > 0) {
      this.selectedIndex = this.resolveTabSelection(tabKey, choices);
      const chosen = choices[this.selectedIndex]!;
      this.selectedAlias = entryKey(chosen);
      if (this.query.length === 0 && chosen.kind === 'model') {
        this.tabSelections.set(tabKey, chosen.item.alias);
      }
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
    if (chosen.kind === 'model') this.tabSelections.set(this.activeTabKey, chosen.item.alias);
    if (clamped === this.selectedIndex && entryKey(chosen) === this.selectedAlias) {
      if (reveal) this.syncUI({ selectionOnly: true, revealRow: true });
      return;
    }
    this.selectedIndex = clamped;
    this.selectedAlias = entryKey(chosen);
    this.syncUI({ selectionOnly: true, revealRow: reveal });
  }

  private stepEffort(delta: -1 | 1): void {
    const choices = this.filteredChoices();
    const selected = choices[this.selectedIndex];
    if (selected?.kind !== 'model') return;
    const segments = segmentsFor(selected.item.model);
    if (segments.length <= 1) return;
    const current = this.effectiveEffort(selected.item);
    const idx = Math.max(0, segments.indexOf(current));
    const next =
      segments.length === 2 ? (idx === 0 ? 1 : 0) : Math.max(0, Math.min(segments.length - 1, idx + delta));
    if (next === idx) return;
    this.thinkingOverrides.set(selected.item.alias, segments[next]!);
    this.syncUI({ selectionOnly: true });
  }

  private commitSelected(sessionOnly: boolean): void {
    if (this.settled) return;
    const choices = this.filteredChoices();
    const selected = choices[this.selectedIndex];
    if (selected === undefined) return;
    if (selected.kind === 'more' || selected.kind === 'less') {
      if (!sessionOnly) {
        if (selected.kind === 'more') this.expandFolded();
        else this.collapseFolded();
      }
      return;
    }
    const activeEffort = this.effectiveEffort(selected.item);
    const payload: ModelSelection = {
      alias: selected.item.alias,
      thinking: activeEffort === 'on' ? defaultThinkingEffortFor(selected.item.model) : activeEffort,
    };
    this.settled = true;
    this.dialog.close();
    this.teardown();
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

    const currentEntry = choices[this.selectedIndex];
    if (choices.length === 0) {
      this.selectedIndex = 0;
    } else if (currentEntry === undefined || entryKey(currentEntry) !== this.selectedAlias) {
      const found = choices.findIndex((item) => entryKey(item) === this.selectedAlias);
      this.selectedIndex = found >= 0 ? found : Math.max(0, Math.min(this.selectedIndex, choices.length - 1));
      const entry = choices[this.selectedIndex];
      if (entry !== undefined) this.selectedAlias = entryKey(entry);
    }

    const selectedEntry = choices[this.selectedIndex];
    const selectedModelItem = selectedEntry?.kind === 'model' ? selectedEntry.item : undefined;
    const workbenchItem =
      selectedModelItem ??
      (selectedEntry !== undefined && selectedEntry.kind !== 'model'
        ? (this.allItems.find((item) => item.alias === this.opts.currentValue) ?? this.allItems[0])
        : undefined);
    const workbenchEffort = workbenchItem !== undefined ? this.effectiveEffort(workbenchItem) : 'off';
    const modelCount = choices.reduce((total, entry) => total + (entry.kind === 'model' ? 1 : 0), 0);

    if (this.searchInput.value.length > 0) {
      this.searchRow.style.paddingRight = 2;
      this.searchCountText.textContent = `${String(modelCount)} / ${String(scopeTotal)} `;
      this.clearBtn.hidden = false;
    } else {
      this.searchRow.style.paddingRight = 3;
      this.searchCountText.textContent = t({
        en: `${String(modelCount)} ${modelCount === 1 ? 'model' : 'models'}`,
        zh: `${String(modelCount)} 个模型`,
      });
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
        item: workbenchItem,
        activeEffort: workbenchEffort,
        effortDescriptions: this.opts.effortDescriptions,
      });
    }

    this.footerBar.update({
      allowSessionOnly: this.opts.onSessionOnlySelect !== undefined,
      showThinkingHint: this.opts.thinkingControl !== false,
      showProviderHint: this.providerCount > 1,
      hasModel: selectedEntry !== undefined,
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
      this.lastPalette = currentTheme.palette;
    }
    this.tabBar.syncAfterLayout();
    this.list.syncAfterLayout();
  }

  private handleDialogClosed(): void {
    this.teardown();
    if (!this.settled) {
      this.settled = true;
      this.opts.onCancel();
    }
  }

  private teardown(): void {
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
    this.host.requestRender();
  }
}
