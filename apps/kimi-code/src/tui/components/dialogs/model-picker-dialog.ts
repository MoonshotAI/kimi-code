import {
  effectiveModelAlias,
  type ModelAlias,
  type ThinkingEffort,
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
  eventMap,
  Input,
  renderElementToAnsiLines,
  ResizeObserver,
  ScrollView,
  Span,
  TextBlock,
  themeColor,
  TuiCustomEvent,
  withAlpha,
  type DialogEventMap,
  type ElementEventMap,
  type StyleColor,
  type TuiDocument,
  type TuiKeyboardEvent,
} from '@moonshot-ai/pi-tui/dom';

import {
  CONTROL_ACTIVE_BG,
  CONTROL_HOVER_BG,
  styleControlLabel,
} from '#/tui/components/ui/styles';
import { t, type LocalizedText } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import { documentTheme } from '#/tui/theme/dom-color';
import type { TUIState } from '#/tui/tui-state';

import { openHostDialog } from './form-elements';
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
  type ProviderNames,
} from './model-selector';

const DEFAULT_TITLE: LocalizedText = { en: 'Select a model', zh: '选择模型' };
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
const DEFAULT_COLUMNS = 120;
const DEFAULT_ROWS = 36;
const DEFAULT_PAGE_STEP = 8;
const CURRENT_LABEL: LocalizedText = { en: '  ● current ', zh: '  ● 当前 ' };
const MIN_NAME_COLUMNS = 18;
const MIN_CURRENT_NAME_COLUMNS = 7;
const NO_ARROW = '   ';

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

export interface ModelPickerDialogOptions {
  models?: Readonly<Record<string, ModelAlias>>;
  providers?: ProviderNames;
  currentValue?: string;
  selectedValue?: string;
  currentThinkingEffort?: ThinkingEffort;
  title?: string;
  initialTabId?: string;
  warning?: string;
  thinkingControl?: boolean;
  effortDescriptions?: Readonly<Record<string, string>>;
  allowSessionOnly?: boolean;
}

export interface ModelSelectDetail {
  readonly alias: string;
  readonly thinking: ThinkingEffort;
  readonly scope: 'model' | 'session';
}

export interface ModelPickerDialogEventMap extends DialogEventMap {
  modelselect: TuiCustomEvent<ModelSelectDetail>;
}

interface ModelItem {
  readonly alias: string;
  readonly model: ModelAlias;
  readonly name: string;
  readonly providerId: string;
  readonly providerLabel: string;
  readonly searchText: string;
}

type TabKey = 'all' | `provider:${string}`;

interface ProviderTab {
  readonly key: TabKey;
  readonly label: string;
  readonly providerId: string | undefined;
}

type ListEntry =
  | { readonly kind: 'model'; readonly item: ModelItem }
  | { readonly kind: 'more'; readonly count: number }
  | { readonly kind: 'less' };

function entryKey(entry: ListEntry): string {
  if (entry.kind === 'model') return entry.item.alias;
  return entry.kind === 'more' ? '__more_models__' : '__less_models__';
}

interface ButtonLook {
  readonly color: StyleColor;
  readonly backgroundColor?: StyleColor;
  readonly bold?: boolean;
}

function showButton(button: TextBlock, idle: ButtonLook, hover?: ButtonLook, active?: ButtonLook): void {
  button.style.color = idle.color;
  button.style.backgroundColor = idle.backgroundColor;
  button.style.bold = idle.bold ?? false;
  button.style['&:hover'] = hover;
  button.style['&:active'] = active;
}

function showChromeButton(button: TextBlock, color: StyleColor, bold = false): void {
  showButton(
    button,
    { color },
    { color: themeColor('textStrong'), backgroundColor: CONTROL_HOVER_BG, bold },
    { color: themeColor('primary'), backgroundColor: CONTROL_ACTIVE_BG, bold },
  );
}

function showQuietChoice(button: TextBlock, color: StyleColor): void {
  showButton(
    button,
    { color },
    { color: themeColor('text'), backgroundColor: CONTROL_HOVER_BG },
    { color: themeColor('textStrong'), backgroundColor: CONTROL_ACTIVE_BG },
  );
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
  models: Readonly<Record<string, ModelAlias>>,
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

interface ProviderTabBarEventMap extends ElementEventMap {
  tabselect: TuiCustomEvent<{ readonly key: TabKey }>;
}

class ProviderTabBar extends Box {
  declare readonly [eventMap]: ProviderTabBarEventMap;

  readonly #left = new TextBlock(NO_ARROW);
  readonly #right = new TextBlock(NO_ARROW);
  readonly #strip = new ScrollView();
  #tabs: readonly ProviderTab[] = [];
  #activeKey: TabKey = 'all';
  #sizeObserver: ResizeObserver | null = null;

  constructor() {
    super();

    this.style.flexDirection = 'row';
    this.style.alignItems = 'center';
    this.style.height = 1;
    this.style.flexShrink = 0;

    for (const arrow of [this.#left, this.#right]) {
      styleControlLabel(arrow);
      arrow.style.width = NO_ARROW.length;
      arrow.style.flexShrink = 0;
    }

    const viewport = new Box();
    viewport.style.flexGrow = 1;
    viewport.style.flexShrink = 1;
    viewport.style.height = 1;
    this.#strip.style.flexDirection = 'row';
    this.#strip.style.gap = 1;
    this.#strip.style.flexShrink = 0;
    this.#strip.style.height = 2;
    this.#strip.style.minHeight = 2;
    this.#strip.style.overflowX = 'auto';
    this.#strip.style.overflowY = 'hidden';
    this.#strip.style.overscrollBehavior = 'contain';
    viewport.append(this.#strip);
    this.append(this.#left, viewport, this.#right);

    this.#left.addEventListener('click', () => {
      this.#page(-1);
    });
    this.#right.addEventListener('click', () => {
      this.#page(1);
    });
    this.#strip.addEventListener('scroll', () => {
      this.#syncArrows();
    });
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.#sizeObserver = new ResizeObserver(() => {
      this.revealActive();
    });
    this.#sizeObserver.observe(this.#strip);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#sizeObserver?.disconnect();
    this.#sizeObserver = null;
  }

  get tabs(): readonly ProviderTab[] {
    return this.#tabs;
  }

  set tabs(value: readonly ProviderTab[]) {
    if (value === this.#tabs) return;
    this.#tabs = value;
    this.#strip.replaceChildren(
      ...value.map((tab) => {
        const button = new TextBlock(` ${tab.label} `);
        styleControlLabel(button);
        button.style.flexShrink = 0;
        button.addEventListener('click', () => {
          this.dispatchEvent(new TuiCustomEvent('tabselect', { detail: { key: tab.key } }));
        });
        return button;
      }),
    );
    this.#styleTabs();
  }

  get activeKey(): TabKey {
    return this.#activeKey;
  }

  set activeKey(value: TabKey) {
    this.#activeKey = value;
    this.#styleTabs();
  }

  revealActive(): void {
    const active = this.#tabs.findIndex((tab) => tab.key === this.#activeKey);
    this.#strip.children[active]?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    this.#syncArrows();
  }

  #styleTabs(): void {
    for (const [index, button] of this.#strip.children.entries()) {
      if (!(button instanceof TextBlock)) continue;
      if (this.#tabs[index]?.key === this.#activeKey) {
        showButton(button, {
          color: themeColor('primaryForeground'),
          backgroundColor: themeColor('primary'),
          bold: true,
        });
      } else {
        showQuietChoice(button, TEXT_MUTED_UI);
      }
    }
  }

  #syncArrows(): void {
    const { clientWidth, scrollLeft, scrollWidth } = this.#strip;
    showArrow(this.#left, ' ‹ ', scrollLeft > 0);
    showArrow(this.#right, ' › ', scrollLeft + clientWidth < scrollWidth);
  }

  #page(direction: -1 | 1): void {
    this.#strip.scrollLeft += Math.max(12, Math.floor(this.#strip.clientWidth * 0.62)) * direction;
  }
}

function showArrow(arrow: TextBlock, mark: string, enabled: boolean): void {
  arrow.textContent = enabled ? mark : NO_ARROW;
  if (enabled) showChromeButton(arrow, TEXT_SECONDARY, true);
  else showButton(arrow, { color: TEXT_SUBTLE_UI });
}

interface ListContext {
  readonly selectedIndex: number;
  readonly currentAlias: string;
  readonly showProvider: boolean;
}

class ModelRow extends Box {
  readonly #marker = new Span(NO_ARROW);
  readonly #name = new Span('');
  readonly #label = new Box();
  readonly #current = new TextBlock();
  readonly #provider = new TextBlock();
  #entry: ListEntry = { kind: 'less' };

  constructor(options: { entry?: ListEntry } = {}) {
    super();

    this.style.flexDirection = 'row';
    this.style.alignItems = 'center';
    this.style.height = 1;
    this.style.flexShrink = 0;

    this.#marker.style.color = themeColor('primary');
    const nameLine = new TextBlock();
    nameLine.style.textWrap = 'nowrap';
    nameLine.style.textOverflow = 'ellipsis';
    nameLine.append(this.#marker, this.#name);

    this.#current.style.textWrap = 'nowrap';
    this.#current.style.color = themeColor('success');
    this.#current.style.height = 1;
    this.#current.style.flexGrow = 1;
    this.#current.style.flexShrink = 0;

    this.#label.style.flexDirection = 'row';
    this.#label.style.flexGrow = 1;
    this.#label.style.flexBasis = 0;
    this.#label.append(nameLine, this.#current);

    this.#provider.style.textWrap = 'nowrap';
    this.#provider.style.textOverflow = 'ellipsis';
    this.#provider.style.flexShrink = 1;
    this.#provider.style.minWidth = 0;

    const gutter = new Box();
    gutter.style.width = 2;
    gutter.style.flexShrink = 0;
    this.append(this.#label, this.#provider, gutter);
    this.entry = options.entry ?? { kind: 'less' };
  }

  get entry(): ListEntry {
    return this.#entry;
  }

  set entry(value: ListEntry) {
    this.#entry = value;
    this.#name.textContent =
      value.kind === 'model'
        ? value.item.name
        : value.kind === 'more'
          ? moreModelsLabel(value.count)
          : lessModelsLabel();
    this.#provider.textContent = value.kind === 'model' ? `  ${value.item.providerLabel}` : '';
  }

  show(selected: boolean, { currentAlias, showProvider }: ListContext): void {
    const entry = this.#entry;
    const current = entry.kind === 'model' && entry.item.alias === currentAlias;

    this.style.backgroundColor = selected ? SELECT_ROW_BG : undefined;
    this.style['&:hover'] = selected ? undefined : { backgroundColor: HOVER_ROW_BG };

    this.#marker.textContent = selected ? ' ▪ ' : NO_ARROW;
    this.#marker.style.bold = selected;
    this.#name.style.color =
      entry.kind !== 'model' && !selected
        ? TEXT_MUTED_UI
        : themeColor(selected ? 'textStrong' : 'text');
    this.#name.style.bold = selected;

    this.#current.textContent = current ? t(CURRENT_LABEL) : '';
    const nameWidth = visibleWidth(NO_ARROW) + visibleWidth(this.#name.textContent);
    this.#label.style.minWidth =
      Math.min(current ? MIN_CURRENT_NAME_COLUMNS : MIN_NAME_COLUMNS, nameWidth) +
      visibleWidth(this.#current.textContent);

    this.#provider.hidden = entry.kind !== 'model' || !showProvider;
    this.#provider.style.color = selected ? TEXT_SECONDARY : TEXT_MUTED_UI;
  }
}

interface ModelListEventMap extends ElementEventMap {
  rowselect: TuiCustomEvent<{ readonly index: number }>;
  rowcommit: TuiCustomEvent<{ readonly index: number; readonly altKey: boolean }>;
}

class ModelList extends ScrollView {
  declare readonly [eventMap]: ModelListEventMap;

  #rows: readonly ModelRow[] = [];
  #selectedIndex = 0;
  #sizeObserver: ResizeObserver | null = null;

  constructor() {
    super();

    this.style.flexGrow = 1;
    this.style.flexShrink = 1;
    this.style.minHeight = 3;
    this.style.borderLeftStyle = 'solid';
    this.style.borderRightStyle = 'solid';
    this.style.borderColor = themeColor('primary');
    this.style.scrollbarGutter = 'stable';
    this.style.overscrollBehavior = 'contain';

    this.addEventListener('scroll', () => {
      this.#keepSelectionInView();
    });
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.#sizeObserver = new ResizeObserver(() => {
      this.revealSelected();
    });
    this.#sizeObserver.observe(this);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#sizeObserver?.disconnect();
    this.#sizeObserver = null;
  }

  showEntries(entries: readonly ListEntry[], context: ListContext): void {
    this.#rows = entries.map((entry, index) => {
      const row = new ModelRow({ entry });
      row.addEventListener('click', (event) => {
        this.dispatchEvent(new TuiCustomEvent('rowselect', { detail: { index } }));
        if (event.detail >= 2) {
          this.dispatchEvent(
            new TuiCustomEvent('rowcommit', { detail: { index, altKey: event.altKey } }),
          );
        }
      });
      return row;
    });
    if (this.#rows.length > 0) {
      this.replaceChildren(...this.#rows);
    } else {
      const empty = new TextBlock(t({ en: '   No matching models', zh: '   没有匹配的模型' }));
      empty.style.textWrap = 'nowrap';
      empty.style.textOverflow = 'ellipsis';
      empty.style.color = TEXT_MUTED_UI;
      this.replaceChildren(empty);
    }
    this.showSelection(context);
  }

  showSelection(context: ListContext): void {
    this.#selectedIndex = context.selectedIndex;
    for (const [index, row] of this.#rows.entries()) {
      row.show(index === context.selectedIndex, context);
    }
  }

  revealSelected(): void {
    this.#rows[this.#selectedIndex]?.scrollIntoView({ block: 'nearest' });
  }

  #keepSelectionInView(): void {
    const { clientHeight, scrollTop } = this;
    const last = this.#rows.length - 1;
    if (clientHeight <= 0 || last < 0) return;
    const first = Math.min(last, scrollTop);
    const shown = Math.max(first, Math.min(this.#selectedIndex, Math.min(last, scrollTop + clientHeight - 1)));
    if (shown !== this.#selectedIndex) {
      this.dispatchEvent(new TuiCustomEvent('rowselect', { detail: { index: shown } }));
    }
  }
}

interface ThinkingWorkbenchEventMap extends ElementEventMap {
  effortselect: TuiCustomEvent<{ readonly effort: string }>;
}

class ThinkingWorkbench extends Box {
  declare readonly [eventMap]: ThinkingWorkbenchEventMap;

  readonly #pills = new Box();
  readonly #spacer = new Box();
  readonly #sideDescription = new TextBlock();
  readonly #descriptionRow = new Box();
  readonly #description = new TextBlock();
  #efforts: readonly string[] = [];
  #shownModel = '';

  constructor() {
    super();

    this.style.flexShrink = 0;

    const label = new TextBlock(t({ en: 'Thinking  ', zh: '思考  ' }));
    styleControlLabel(label);
    label.style.color = TEXT_SECONDARY;
    label.style.flexShrink = 0;

    this.#pills.style.flexDirection = 'row';
    this.#pills.style.flexWrap = 'wrap';
    this.#pills.style.columnGap = 1;

    this.#spacer.style.flexGrow = 1;
    this.#spacer.style.flexShrink = 1;
    this.#spacer.style.minWidth = 2;
    this.#spacer.style.height = 1;

    for (const text of [this.#sideDescription, this.#description]) {
      text.style.color = TEXT_MUTED_UI;
      text.style.textWrap = 'nowrap';
      text.style.textOverflow = 'ellipsis';
      text.style.flexShrink = 1;
      text.style.minWidth = 0;
    }
    this.#description.style.flexGrow = 1;

    const effortRow = new Box();
    effortRow.style.flexDirection = 'row';
    effortRow.style.alignItems = 'start';
    effortRow.style.paddingLeft = 3;
    effortRow.style.paddingRight = 3;
    effortRow.style.flexShrink = 0;
    effortRow.append(label, this.#pills, this.#spacer, this.#sideDescription);

    this.#descriptionRow.style.flexDirection = 'row';
    this.#descriptionRow.style.paddingLeft = 3;
    this.#descriptionRow.style.paddingRight = 3;
    this.#descriptionRow.style.height = 1;
    this.#descriptionRow.style.flexShrink = 0;
    this.#descriptionRow.append(this.#description);

    this.append(effortRow, this.#descriptionRow);
  }

  show(
    item: ModelItem | undefined,
    activeEffort: string,
    descriptions: Readonly<Record<string, string>> | undefined,
  ): void {
    const availability = item === undefined ? undefined : thinkingAvailability(item.model);
    const segments = item === undefined ? [] : segmentsFor(item.model);
    const model = `${item?.alias ?? ''}|${availability ?? ''}|${segments.join(',')}`;
    if (model !== this.#shownModel) {
      this.#shownModel = model;
      this.#efforts = segments.length > 1 ? segments : [];
      this.#pills.replaceChildren(
        ...(this.#efforts.length > 0
          ? this.#efforts.map((effort) => this.#createPill(effort))
          : [createFixedEffort(availability)]),
      );
    }
    for (const [index, effort] of this.#efforts.entries()) {
      const pill = this.#pills.children[index];
      if (pill instanceof TextBlock) showEffortPill(pill, effort === activeEffort);
    }
    const description = describeEffort(availability, activeEffort, descriptions);
    this.#sideDescription.textContent = description;
    this.#description.textContent = description;
  }

  arrange(dialogWidth: number, compact: boolean): void {
    const wide = dialogWidth >= WIDE_DIALOG_THRESHOLD;
    const described = this.#description.textContent !== '';
    this.#pills.style.flexShrink = wide ? 0 : 1;
    this.#spacer.hidden = !wide || !described;
    this.#sideDescription.hidden = !wide || !described;
    this.#descriptionRow.hidden = wide || compact || !described;
  }

  #createPill(effort: string): TextBlock {
    const pill = new TextBlock(` ${compactEffortLabel(effort)} `);
    styleControlLabel(pill);
    pill.addEventListener('click', () => {
      this.dispatchEvent(new TuiCustomEvent('effortselect', { detail: { effort } }));
    });
    return pill;
  }
}

function createFixedEffort(availability: ReturnType<typeof thinkingAvailability> | undefined): TextBlock {
  const label = new TextBlock();
  styleControlLabel(label);
  if (availability === 'always-on') {
    label.textContent = t({ en: ' Always On ', zh: ' 始终开启 ' });
    label.style.backgroundColor = PILL_ACTIVE_BG;
    label.style.color = themeColor('primary');
    label.style.bold = true;
    return label;
  }
  label.textContent =
    availability === undefined
      ? t({ en: 'No model selected', zh: '还没有选择模型' })
      : t({ en: 'Unsupported', zh: '不支持' });
  label.style.color = TEXT_MUTED_UI;
  return label;
}

function showEffortPill(pill: TextBlock, active: boolean): void {
  if (!active) {
    showQuietChoice(pill, TEXT_SECONDARY);
    return;
  }
  const color = themeColor('primary');
  showButton(
    pill,
    { color, backgroundColor: PILL_ACTIVE_BG, bold: true },
    { color, backgroundColor: PILL_ACTIVE_HOVER_BG, bold: true },
    { color, backgroundColor: PILL_ACTIVE_PRESS_BG, bold: true },
  );
}

function describeEffort(
  availability: ReturnType<typeof thinkingAvailability> | undefined,
  effort: string,
  descriptions: Readonly<Record<string, string>> | undefined,
): string {
  if (availability === undefined) return '';
  if (availability === 'unsupported') {
    return t({ en: 'Standard non-reasoning model', zh: '普通模型，不带思考能力' });
  }
  const custom = descriptions?.[effort]?.trim() ?? '';
  if (custom !== '') return custom;
  const standard = DEFAULT_EFFORT_DESCRIPTIONS[effort];
  return standard === undefined ? '' : t(standard);
}

interface DialogFooterEventMap extends ElementEventMap {
  applyrequest: TuiCustomEvent<{ readonly sessionOnly: boolean }>;
}

class DialogFooter extends Box {
  declare readonly [eventMap]: DialogFooterEventMap;

  readonly #hints = new Box();
  readonly #session = new TextBlock(t({ en: ' Session only ', zh: ' 仅本次会话 ' }));
  readonly #apply = new TextBlock(t({ en: ' Apply ↵ ', zh: ' 应用 ↵ ' }));

  constructor() {
    super();

    this.style.flexDirection = 'row';
    this.style.flexWrap = 'wrap';
    this.style.columnGap = 1;
    this.style.paddingLeft = 3;
    this.style.paddingRight = 3;
    this.style.flexShrink = 0;

    this.#hints.style.flexDirection = 'row';
    this.#hints.style.flexWrap = 'wrap';
    this.#hints.style.flexGrow = 1;

    const actions = new Box();
    actions.style.flexDirection = 'row';
    actions.style.justifyContent = 'end';
    actions.style.columnGap = 1;
    actions.style.flexGrow = 1;
    actions.style.flexShrink = 0;
    for (const button of [this.#session, this.#apply]) {
      styleControlLabel(button);
      button.style.flexShrink = 0;
    }
    actions.append(this.#session, this.#apply);
    this.append(this.#hints, actions);

    this.#session.addEventListener('click', () => {
      this.#request(true);
    });
    this.#apply.addEventListener('click', (event) => {
      this.#request(event.altKey);
    });
  }

  get hintsHidden(): boolean {
    return this.#hints.hidden;
  }

  set hintsHidden(value: boolean) {
    this.#hints.hidden = value;
  }

  show(state: {
    readonly allowSessionOnly: boolean;
    readonly effortHint: boolean;
    readonly providerHint: boolean;
    readonly canApply: boolean;
  }): void {
    this.#session.hidden = !state.allowSessionOnly;
    if (state.canApply) {
      showButton(
        this.#session,
        { color: themeColor('text'), backgroundColor: SUBTLE_BTN_BG },
        { color: themeColor('textStrong'), backgroundColor: SUBTLE_BTN_HOVER_BG },
        { color: themeColor('primary'), backgroundColor: SUBTLE_BTN_PRESS_BG },
      );
      const color = themeColor('primaryForeground');
      showButton(
        this.#apply,
        { color, backgroundColor: CTA_IDLE_BG, bold: true },
        { color, backgroundColor: CTA_HOVER_BG, bold: true },
        { color, backgroundColor: CTA_PRESS_BG, bold: true },
      );
    } else {
      showButton(this.#session, { color: TEXT_SUBTLE_UI });
      showButton(this.#apply, { color: TEXT_SUBTLE_UI, backgroundColor: SUBTLE_BTN_BG });
    }
    this.#showHints([
      { key: '↑↓', action: t({ en: 'select', zh: '选择' }) },
      ...(state.effortHint ? [{ key: '←→', action: t({ en: 'effort', zh: '思考强度' }) }] : []),
      ...(state.providerHint ? [{ key: 'tab', action: t({ en: 'provider', zh: '供应商' }) }] : []),
    ]);
  }

  #showHints(hints: readonly { readonly key: string; readonly action: string }[]): void {
    this.#hints.replaceChildren(
      ...hints.map(({ key, action }, index) => {
        const keyText = new Span(key);
        keyText.style.color = TEXT_SECONDARY;
        const actionText = new Span(` ${action}`);
        actionText.style.color = TEXT_MUTED_UI;
        const separator = new Span(index < hints.length - 1 ? ' · ' : '');
        separator.style.color = TEXT_SUBTLE_UI;
        const hint = new TextBlock();
        hint.style.textWrap = 'nowrap';
        hint.style.textOverflow = 'ellipsis';
        hint.append(keyText, actionText, separator);
        return hint;
      }),
    );
  }

  #request(sessionOnly: boolean): void {
    this.dispatchEvent(new TuiCustomEvent('applyrequest', { detail: { sessionOnly } }));
  }
}

interface SyncOptions {
  readonly revealTab?: boolean;
  readonly revealRow?: boolean;
  readonly resetScroll?: boolean;
  readonly selectionOnly?: boolean;
}

const SHOW_FROM_TOP: SyncOptions = { revealTab: true, revealRow: true, resetScroll: true };

const connectedPickers = new WeakMap<TuiDocument, ModelPickerDialog>();

export class ModelPickerDialog extends Dialog {
  declare readonly [eventMap]: ModelPickerDialogEventMap;

  readonly #header = new Box();
  readonly #titleText = new TextBlock();
  readonly #warningRow = new Box();
  readonly #warningText = new TextBlock();
  readonly #searchRow = new Box();
  readonly #search = new Input();
  readonly #searchCount = new TextBlock();
  readonly #clearButton = new TextBlock(t({ en: ' clear ', zh: ' 清空 ' }));
  readonly #tabBar = new ProviderTabBar();
  readonly #list = new ModelList();
  readonly #footer = new Box();
  readonly #workbench = new ThinkingWorkbench();
  readonly #footerBar = new DialogFooter();
  readonly #afterTitle = new Box();
  readonly #afterSearch = new Box();
  readonly #beforeList = new Box();
  readonly #afterList = new Box();
  readonly #beforeFooterBar = new Box();

  #models: Readonly<Record<string, ModelAlias>> = {};
  #providers: ProviderNames | undefined;
  #currentValue = '';
  #selectedValue: string | undefined;
  #currentThinkingEffort: ThinkingEffort = 'off';
  #title = '';
  #initialTabId: string | undefined;
  #warning = '';
  #thinkingControl = true;
  #effortDescriptions: Readonly<Record<string, string>> | undefined;
  #allowSessionOnly = false;

  #items: readonly ModelItem[] = [];
  #tabs: readonly ProviderTab[] = [];
  #activeTabKey: TabKey = 'all';
  #query = '';
  #foldExpanded = false;
  #selectedIndex = 0;
  #selectedKey = '';
  readonly #tabSelections = new Map<TabKey, string>();
  readonly #thinkingOverrides = new Map<string, string>();

  #columns = DEFAULT_COLUMNS;
  #rows = DEFAULT_ROWS;
  #fittedSize = '';
  #density: number = DENSITY.roomy;
  #viewportObserver: ResizeObserver | null = null;
  #document: TuiDocument | null = null;

  constructor(options: ModelPickerDialogOptions = {}) {
    super();

    this.closeOnOutsideClick = true;
    this.style.userSelect = 'none';
    for (const spacer of [
      this.#afterTitle,
      this.#afterSearch,
      this.#beforeList,
      this.#afterList,
      this.#beforeFooterBar,
    ]) {
      spacer.style.height = 1;
      spacer.style.flexShrink = 0;
    }
    this.#buildHeader();
    this.#buildFooter();
    this.append(this.#header, this.#list, this.#footer);
    this.#listen();

    this.models = options.models ?? {};
    this.providers = options.providers;
    this.currentValue = options.currentValue ?? '';
    this.selectedValue = options.selectedValue;
    this.currentThinkingEffort = options.currentThinkingEffort ?? 'off';
    this.title = options.title ?? '';
    this.initialTabId = options.initialTabId;
    this.warning = options.warning ?? '';
    this.thinkingControl = options.thinkingControl ?? true;
    this.effortDescriptions = options.effortDescriptions;
    this.allowSessionOnly = options.allowSessionOnly ?? false;
  }

  get models(): Readonly<Record<string, ModelAlias>> {
    return this.#models;
  }

  set models(value: Readonly<Record<string, ModelAlias>>) {
    this.#models = value;
    this.#rebuildCatalog();
  }

  get providers(): ProviderNames | undefined {
    return this.#providers;
  }

  set providers(value: ProviderNames | undefined) {
    this.#providers = value;
    this.#rebuildCatalog();
  }

  get currentValue(): string {
    return this.#currentValue;
  }

  set currentValue(value: string) {
    this.#currentValue = value;
    if (this.#selectedValue === undefined) this.#resetSelection();
    this.#sync(SHOW_FROM_TOP);
  }

  get selectedValue(): string | undefined {
    return this.#selectedValue;
  }

  set selectedValue(value: string | undefined) {
    this.#selectedValue = value;
    this.#resetSelection();
    this.#sync(SHOW_FROM_TOP);
  }

  get currentThinkingEffort(): ThinkingEffort {
    return this.#currentThinkingEffort;
  }

  set currentThinkingEffort(value: ThinkingEffort) {
    this.#currentThinkingEffort = value;
    this.#sync({ selectionOnly: true });
  }

  get title(): string {
    return this.#title;
  }

  set title(value: string) {
    this.#title = value;
    this.#titleText.textContent = value.trim() || t(DEFAULT_TITLE);
  }

  get initialTabId(): string | undefined {
    return this.#initialTabId;
  }

  set initialTabId(value: string | undefined) {
    this.#initialTabId = value;
    this.#activeTabKey = this.#initialTabKey();
    this.#resetSelection();
    this.#sync(SHOW_FROM_TOP);
  }

  get warning(): string {
    return this.#warning;
  }

  set warning(value: string) {
    this.#warning = value;
    this.#warningText.textContent = value.trim();
    this.#warningRow.hidden = value.trim() === '';
    this.#refit();
  }

  get thinkingControl(): boolean {
    return this.#thinkingControl;
  }

  set thinkingControl(value: boolean) {
    this.#thinkingControl = value;
    this.#workbench.hidden = !value;
    this.#refit();
  }

  get effortDescriptions(): Readonly<Record<string, string>> | undefined {
    return this.#effortDescriptions;
  }

  set effortDescriptions(value: Readonly<Record<string, string>> | undefined) {
    this.#effortDescriptions = value;
    this.#sync({ selectionOnly: true });
  }

  get allowSessionOnly(): boolean {
    return this.#allowSessionOnly;
  }

  set allowSessionOnly(value: boolean) {
    this.#allowSessionOnly = value;
    this.#refit();
  }

  override connectedCallback(): void {
    super.connectedCallback();
    const document = this.ownerDocument;
    if (document === null) return;
    connectedPickers.get(document)?.close();
    connectedPickers.set(document, this);
    this.#document = document;
    this.#viewportObserver = new ResizeObserver(([entry]) => {
      if (entry !== undefined) this.#fitViewport(entry.contentRect.width, entry.contentRect.height);
    });
    this.#viewportObserver.observe(document.root);
    this.#sync(SHOW_FROM_TOP);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#viewportObserver?.disconnect();
    this.#viewportObserver = null;
    if (this.#document !== null && connectedPickers.get(this.#document) === this) {
      connectedPickers.delete(this.#document);
    }
    this.#document = null;
  }

  #buildHeader(): void {
    this.#header.style.flexShrink = 0;
    this.#header.style.borderStyle = 'rounded';
    this.#header.style.borderBottomStyle = 'none';
    this.#header.style.borderColor = themeColor('primary');
    this.#header.style.paddingTop = 1;

    this.#titleText.style.color = themeColor('textStrong');
    this.#titleText.style.bold = true;
    this.#titleText.style.textWrap = 'nowrap';
    this.#titleText.style.textOverflow = 'ellipsis';
    this.#titleText.style.flexGrow = 1;
    this.#titleText.style.flexShrink = 1;
    this.#titleText.style.minWidth = 0;
    const closeButton = new TextBlock(' esc ');
    styleControlLabel(closeButton);
    closeButton.style.flexShrink = 0;
    showChromeButton(closeButton, TEXT_MUTED_UI);
    closeButton.addEventListener('click', () => {
      this.close();
    });
    const titleRow = new Box();
    titleRow.style.flexDirection = 'row';
    titleRow.style.alignItems = 'center';
    titleRow.style.paddingLeft = 3;
    titleRow.style.paddingRight = 2;
    titleRow.style.height = 1;
    titleRow.style.flexShrink = 0;
    titleRow.append(this.#titleText, closeButton);

    this.#warningText.style.color = themeColor('warning');
    this.#warningRow.style.paddingLeft = 3;
    this.#warningRow.style.paddingRight = 3;
    this.#warningRow.style.flexShrink = 0;
    this.#warningRow.append(this.#warningText);

    this.#search.autoFocus = true;
    this.#search.placeholder = t({ en: 'Search models', zh: '搜索模型' });
    this.#search.style.flexGrow = 1;
    this.#search.style.flexShrink = 1;
    this.#search.style.minWidth = 0;
    this.#search.style.color = themeColor('textStrong');
    this.#search.style.placeholderColor = TEXT_MUTED_UI;
    this.#searchCount.style.color = TEXT_MUTED_UI;
    this.#searchCount.style.textWrap = 'nowrap';
    this.#searchCount.style.flexShrink = 0;
    styleControlLabel(this.#clearButton);
    this.#clearButton.style.flexShrink = 0;
    showChromeButton(this.#clearButton, TEXT_SECONDARY);
    this.#searchRow.style.flexDirection = 'row';
    this.#searchRow.style.alignItems = 'center';
    this.#searchRow.style.paddingLeft = 3;
    this.#searchRow.style.height = 1;
    this.#searchRow.style.flexShrink = 0;
    this.#searchRow.append(this.#search, this.#searchCount, this.#clearButton);

    this.#header.append(
      titleRow,
      this.#warningRow,
      this.#afterTitle,
      this.#searchRow,
      this.#afterSearch,
      this.#tabBar,
      this.#beforeList,
    );
  }

  #buildFooter(): void {
    this.#footer.style.flexShrink = 0;
    this.#footer.style.borderStyle = 'rounded';
    this.#footer.style.borderTopStyle = 'none';
    this.#footer.style.borderColor = themeColor('primary');
    this.#footer.style.paddingBottom = 1;
    this.#footer.append(this.#afterList, this.#workbench, this.#beforeFooterBar, this.#footerBar);
  }

  #listen(): void {
    this.addEventListener('focus', () => {
      if (this.open) this.#search.focus();
    });
    this.addEventListener('keydown', (event) => {
      if (!event.defaultPrevented && this.#handleKey(event)) event.preventDefault();
    });
    this.addEventListener('cancel', (event) => {
      if (event.reason === 'escape' && this.#clearSearch()) event.preventDefault();
    });
    this.#search.addEventListener('paste', (event) => {
      const { selectionStart, selectionEnd } = this.#search;
      if (selectionStart !== 0) return;
      const pasted = event.text.replaceAll(/[\r\n]+/g, '');
      const trimmed = pasted.trimStart();
      if (trimmed === pasted) return;
      event.preventDefault();
      if (trimmed === '' && selectionEnd === 0) return;
      this.#search.setRangeText(trimmed, selectionStart, selectionEnd, 'end');
      this.#searchFor(this.#search.value.trimStart());
    });
    this.#search.addEventListener('input', () => {
      this.#searchFor(this.#search.value.trimStart());
    });
    this.#clearButton.addEventListener('click', () => {
      this.#clearSearch();
      this.#search.focus();
    });
    this.#tabBar.addEventListener('tabselect', ({ detail }) => {
      this.#switchTab(detail.key);
    });
    this.#list.addEventListener('rowselect', ({ detail }) => {
      this.#select(detail.index, false);
    });
    this.#list.addEventListener('rowcommit', ({ detail }) => {
      this.#select(detail.index, false);
      this.#commit(detail.altKey);
    });
    this.#workbench.addEventListener('effortselect', ({ detail }) => {
      const item = this.#thinkingItem();
      if (item === undefined) return;
      this.#thinkingOverrides.set(item.alias, detail.effort);
      this.#sync({ selectionOnly: true });
    });
    this.#footerBar.addEventListener('applyrequest', ({ detail }) => {
      this.#commit(detail.sessionOnly);
    });
  }

  #handleKey(event: TuiKeyboardEvent): boolean {
    const { sequence } = event;
    if (matchesKey(sequence, Key.ctrl('c'))) {
      if (this.#search.selectionStart < this.#search.selectionEnd) return false;
      this.close();
      return true;
    }
    if (matchesKey(sequence, Key.tab)) {
      this.#stepTab(1);
      return true;
    }
    if (matchesKey(sequence, Key.shift('tab'))) {
      this.#stepTab(-1);
      return true;
    }
    const target = this.#navigationTarget(sequence);
    if (target !== undefined) {
      this.#select(target, true);
      return true;
    }
    if (this.#thinkingControl && matchesKey(sequence, Key.left)) {
      this.#stepEffort(-1);
      return true;
    }
    if (this.#thinkingControl && matchesKey(sequence, Key.right)) {
      this.#stepEffort(1);
      return true;
    }
    if (matchesKey(sequence, Key.enter)) {
      this.#commit(false);
      return true;
    }
    if (this.#allowSessionOnly && matchesKey(sequence, Key.alt('s'))) {
      this.#commit(true);
      return true;
    }
    const modified = event.ctrlKey || event.altKey || event.metaKey;
    return event.key === ' ' && !modified && this.#search.value === '';
  }

  #navigationTarget(sequence: string): number | undefined {
    const count = this.#entries().length;
    const page = Math.max(1, (this.#list.clientHeight || DEFAULT_PAGE_STEP) - 1);
    if (matchesKey(sequence, Key.up)) return (this.#selectedIndex - 1 + count) % Math.max(1, count);
    if (matchesKey(sequence, Key.down)) return (this.#selectedIndex + 1) % Math.max(1, count);
    if (matchesKey(sequence, Key.pageUp)) return this.#selectedIndex - page;
    if (matchesKey(sequence, Key.pageDown)) return this.#selectedIndex + page;
    if (matchesKey(sequence, Key.home)) return 0;
    if (matchesKey(sequence, Key.end)) return count - 1;
    return undefined;
  }

  #searchFor(query: string): void {
    const changed = query !== this.#query;
    this.#query = query;
    if (changed && query !== '') {
      const [first] = this.#entries();
      this.#selectedIndex = 0;
      if (first !== undefined) this.#selectedKey = entryKey(first);
    }
    this.#sync({ revealRow: true, resetScroll: true });
  }

  #clearSearch(): boolean {
    if (this.#query === '' && this.#search.value === '') return false;
    this.#search.value = '';
    this.#query = '';
    this.#sync({ revealRow: true, resetScroll: true });
    return true;
  }

  #hasProviderTabs(): boolean {
    return this.#tabs.length > 2;
  }

  #rebuildCatalog(): void {
    this.#items = buildModelItems(this.#models, this.#providers);
    this.#tabs = buildProviderTabs(this.#items);
    const kept =
      this.#tabs.some((tab) => tab.key === this.#activeTabKey) &&
      this.#entries().some((entry) => entryKey(entry) === this.#selectedKey);
    if (!kept) {
      this.#activeTabKey = this.#initialTabKey();
      this.#resetSelection();
    }
    this.#seedTabSelections();
    this.#refit();
  }

  #initialTabKey(): TabKey {
    if (!this.#hasProviderTabs() || this.#initialTabId === undefined) return 'all';
    return this.#tabs.find((tab) => tab.providerId === this.#initialTabId)?.key ?? 'all';
  }

  #preferredAlias(): string {
    return this.#selectedValue ?? this.#currentValue;
  }

  #resetSelection(): void {
    const preferred = this.#preferredAlias();
    this.#foldExpanded = this.#items.some(
      (item) => item.alias === preferred && item.model.fold === true,
    );
    this.#tabSelections.clear();
    this.#seedTabSelections();
    this.#restoreTabSelection();
  }

  #seedTabSelections(): void {
    const preferred = this.#preferredAlias();
    for (const tab of this.#tabs) {
      if (
        !this.#tabSelections.has(tab.key) &&
        this.#itemsOf(tab.key).some((item) => item.alias === preferred)
      ) {
        this.#tabSelections.set(tab.key, preferred);
      }
    }
  }

  #restoreTabSelection(): void {
    const entries = this.#entries();
    const indexOf = (key: string | undefined): number =>
      entries.findIndex((entry) => entryKey(entry) === key);
    const remembered = indexOf(this.#tabSelections.get(this.#activeTabKey));
    this.#selectedIndex = Math.max(0, remembered >= 0 ? remembered : indexOf(this.#preferredAlias()));
    const selected = entries[this.#selectedIndex];
    this.#selectedKey = selected === undefined ? '' : entryKey(selected);
    if (this.#query === '' && selected?.kind === 'model') {
      this.#tabSelections.set(this.#activeTabKey, selected.item.alias);
    }
  }

  #itemsOf(key: TabKey): readonly ModelItem[] {
    const providerId = this.#tabs.find((tab) => tab.key === key)?.providerId;
    if (providerId === undefined) return this.#items;
    return this.#items.filter((item) => item.providerId === providerId);
  }

  #entries(): readonly ListEntry[] {
    const pool = this.#itemsOf(this.#activeTabKey);
    if (this.#query !== '') {
      return fuzzyFilter([...pool], this.#query, (item) => item.searchText).map((item) => ({
        kind: 'model',
        item,
      }));
    }
    const folded = pool.filter((item) => item.model.fold === true);
    const shown = pool.filter((item) => item.model.fold !== true);
    if (this.#foldExpanded) shown.push(...folded);
    const entries: ListEntry[] = shown.map((item) => ({ kind: 'model', item }));
    if (folded.length > 0) {
      entries.push(this.#foldExpanded ? { kind: 'less' } : { kind: 'more', count: folded.length });
    }
    return entries;
  }

  #toggleFold(): void {
    this.#foldExpanded = !this.#foldExpanded;
    const entries = this.#entries();
    this.#selectedIndex = this.#foldExpanded
      ? entries.findIndex((entry) => entry.kind === 'model' && entry.item.model.fold === true)
      : entries.length - 1;
    const selected = entries[this.#selectedIndex];
    if (selected !== undefined) this.#selectedKey = entryKey(selected);
    this.#sync({ revealRow: true });
  }

  #switchTab(key: TabKey): void {
    if (key === this.#activeTabKey) return;
    if (
      this.#query === '' &&
      this.#entries().some((entry) => entryKey(entry) === this.#selectedKey)
    ) {
      this.#tabSelections.set(this.#activeTabKey, this.#selectedKey);
    }
    this.#activeTabKey = key;
    if (this.#entries().length > 0) this.#restoreTabSelection();
    this.#sync(SHOW_FROM_TOP);
  }

  #stepTab(delta: -1 | 1): void {
    if (!this.#hasProviderTabs()) return;
    const { length } = this.#tabs;
    const active = Math.max(0, this.#tabs.findIndex((tab) => tab.key === this.#activeTabKey));
    this.#switchTab(this.#tabs[(active + delta + length) % length]!.key);
  }

  #select(index: number, reveal: boolean): void {
    const entries = this.#entries();
    const next = Math.max(0, Math.min(entries.length - 1, index));
    const selected = entries[next];
    if (selected === undefined) return;
    if (selected.kind === 'model') this.#tabSelections.set(this.#activeTabKey, selected.item.alias);
    const moved = next !== this.#selectedIndex || entryKey(selected) !== this.#selectedKey;
    if (!moved && !reveal) return;
    this.#selectedIndex = next;
    this.#selectedKey = entryKey(selected);
    this.#sync({ selectionOnly: true, revealRow: reveal });
  }

  #thinkingItem(): ModelItem | undefined {
    const selected = this.#entries()[this.#selectedIndex];
    if (selected === undefined) return undefined;
    if (selected.kind === 'model') return selected.item;
    return this.#items.find((item) => item.alias === this.#currentValue) ?? this.#items[0];
  }

  #effortOf(item: ModelItem): string {
    const segments = segmentsFor(item.model);
    const draft = this.#draftEffortOf(item);
    return segments.includes(draft) ? draft : segments[0]!;
  }

  #draftEffortOf(item: ModelItem): string {
    const override = this.#thinkingOverrides.get(item.alias);
    if (override !== undefined) return override;
    if (item.alias === this.#currentValue) return this.#currentThinkingEffort;
    const efforts = effortsOf(item.model);
    if (efforts.length === 0) return thinkingAvailability(item.model) === 'unsupported' ? 'off' : 'on';
    const standard = item.model.defaultEffort ?? efforts[Math.floor(efforts.length / 2)]!;
    return efforts.includes(standard) ? standard : efforts[0]!;
  }

  #stepEffort(delta: -1 | 1): void {
    const selected = this.#entries()[this.#selectedIndex];
    if (selected?.kind !== 'model') return;
    const segments = segmentsFor(selected.item.model);
    const index = Math.max(0, segments.indexOf(this.#effortOf(selected.item)));
    const next = segments.length === 2 ? segments[1 - index] : segments[index + delta];
    if (next === undefined) return;
    this.#thinkingOverrides.set(selected.item.alias, next);
    this.#sync({ selectionOnly: true });
  }

  #commit(sessionOnly: boolean): void {
    const selected = this.#entries()[this.#selectedIndex];
    if (!this.open || selected === undefined) return;
    const scope = sessionOnly && this.#allowSessionOnly ? 'session' : 'model';
    if (selected.kind !== 'model') {
      if (scope === 'model') this.#toggleFold();
      return;
    }
    const { alias, model } = selected.item;
    const effort = this.#effortOf(selected.item);
    const detail: ModelSelectDetail = {
      alias,
      thinking: effort === 'on' ? defaultThinkingEffortFor(model) : effort,
      scope,
    };
    this.close();
    this.dispatchEvent(new TuiCustomEvent('modelselect', { detail }));
  }

  #fitViewport(columns: number, rows: number): void {
    if (columns === 0 || rows === 0) return;
    if (columns === this.#columns && rows === this.#rows) return;
    this.#columns = columns;
    this.#rows = rows;
    this.#sync({ revealTab: true, revealRow: true });
  }

  #refit(): void {
    this.#fittedSize = '';
    this.#sync({ revealTab: true, revealRow: true });
  }

  #sync(options: SyncOptions): void {
    if (!this.isConnected) return;
    const entries = this.#entries();
    if (entries.length === 0) {
      this.#selectedIndex = 0;
    } else {
      const found = entries.findIndex((entry) => entryKey(entry) === this.#selectedKey);
      this.#selectedIndex = found >= 0 ? found : Math.min(this.#selectedIndex, entries.length - 1);
      this.#selectedKey = entryKey(entries[this.#selectedIndex]!);
    }

    this.#syncSearch(entries);
    this.#tabBar.hidden = !this.#hasProviderTabs();
    this.#tabBar.tabs = this.#tabs;
    this.#tabBar.activeKey = this.#activeTabKey;
    this.#syncList(entries, options);
    const thinkingItem = this.#thinkingItem();
    this.#workbench.show(
      thinkingItem,
      thinkingItem === undefined ? 'off' : this.#effortOf(thinkingItem),
      this.#effortDescriptions,
    );
    this.#footerBar.show({
      allowSessionOnly: this.#allowSessionOnly,
      effortHint: this.#thinkingControl,
      providerHint: this.#hasProviderTabs(),
      canApply: entries.length > 0,
    });
    this.#fit();
    if (options.revealTab === true) this.#tabBar.revealActive();
    if (options.revealRow === true) this.#list.revealSelected();
  }

  #syncSearch(entries: readonly ListEntry[]): void {
    const count = entries.filter((entry) => entry.kind === 'model').length;
    const searching = this.#search.value !== '';
    this.#searchRow.style.paddingRight = searching ? 2 : 3;
    this.#clearButton.hidden = !searching;
    this.#searchCount.textContent = searching
      ? `${String(count)} / ${String(this.#itemsOf(this.#activeTabKey).length)} `
      : t({
          en: `${String(count)} ${count === 1 ? 'model' : 'models'}`,
          zh: `${String(count)} 个模型`,
        });
  }

  #syncList(entries: readonly ListEntry[], options: SyncOptions): void {
    const context: ListContext = {
      selectedIndex: this.#selectedIndex,
      currentAlias: this.#currentValue,
      showProvider:
        this.#hasProviderTabs() && (this.#activeTabKey === 'all' || this.#query.trim() !== ''),
    };
    if (options.selectionOnly === true) {
      this.#list.showSelection(context);
      return;
    }
    this.#list.showEntries(entries, context);
    if (options.resetScroll === true) this.#list.scrollTop = 0;
  }

  #fit(): void {
    const width = computeDialogWidth(this.#columns);
    const height = computeDialogHeight(this.#rows);
    this.style.width = width;
    this.style.height = height;
    const size = `${String(width)}x${String(height)}`;
    if (size !== this.#fittedSize) {
      this.#fittedSize = size;
      this.#density =
        height < TIGHT_CHROME_HEIGHT_THRESHOLD
          ? DENSITY.tightChrome
          : height < COMPACT_HEIGHT_THRESHOLD
            ? DENSITY.compact
            : DENSITY.roomy;
    }
    const rowsOf = (box: Box): number => renderElementToAnsiLines(box, width).length;
    for (; ; this.#density++) {
      const listRows = this.#density >= DENSITY.compact ? 2 : 3;
      this.#arrange(listRows, width, height);
      if (this.#density === DENSITY.noHints) return;
      if (rowsOf(this.#header) + listRows + rowsOf(this.#footer) <= height) return;
    }
  }

  #arrange(listRows: number, width: number, height: number): void {
    const compact = this.#density >= DENSITY.compact;
    const tightChrome = this.#density >= DENSITY.tightChrome;
    const noSpacers = this.#density >= DENSITY.noSpacers;
    const cutWarning =
      this.#density >= DENSITY.singleLineWarning || height <= SINGLE_LINE_WARNING_HEIGHT_THRESHOLD;
    this.#header.style.paddingTop = tightChrome ? 0 : 1;
    this.#footer.style.paddingBottom = tightChrome ? 0 : 1;
    this.#warningText.style.textWrap = cutWarning ? 'nowrap' : 'wrap';
    this.#warningText.style.textOverflow = cutWarning ? 'ellipsis' : undefined;
    this.#afterTitle.hidden = compact;
    this.#afterSearch.hidden = compact || !this.#hasProviderTabs();
    this.#beforeList.hidden = noSpacers;
    this.#list.style.minHeight = listRows;
    this.#afterList.hidden = noSpacers;
    this.#beforeFooterBar.hidden = compact || !this.#thinkingControl;
    this.#workbench.arrange(width, compact);
    this.#footerBar.hintsHidden = this.#density >= DENSITY.noHints;
  }
}

export function openModelPickerDialog(
  host: TuiDomScreen,
  state: Pick<TUIState, 'activeDialog'>,
  options: ModelPickerDialogOptions = {},
): ModelPickerDialog {
  if (host.document.theme?.colors['primary'] === undefined) {
    host.document.theme = documentTheme(currentTheme.palette);
  }
  const dialog = new ModelPickerDialog(options);
  openHostDialog(host, state, 'model', dialog);
  return dialog;
}
