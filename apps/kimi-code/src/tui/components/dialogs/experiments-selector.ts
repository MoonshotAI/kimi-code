import {
  Key,
  matchesKey,
  truncateToWidth,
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
import {
  BETA_MASTER_CONFIG_KEY,
  MASTER_ENV,
  type BetaMasterSwitchState,
  type ExperimentalFeatureState,
} from '@moonshot-ai/kimi-code-sdk/lite';

import { CONTROL_ACTIVE_BG, CONTROL_HOVER_BG } from '#/tui/components/ui/styles';
import { SELECT_POINTER } from '#/tui/constant/symbols';
import { searchWords, t } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import { focusOnUnfocusedMouse } from '#/tui/utils/mouse-hit-test';
import { printableChar } from '#/tui/utils/printable-key';
import {
  moreBelowLabel,
  renderSearchableListStatus,
  SearchableList,
  type SearchableListView,
} from '#/tui/utils/searchable-list';
import { wrapWords } from '#/tui/utils/text-width';

import { DialogTitleRow, RuledScrollDialogView, SearchQueryRow } from './choice-picker';
import {
  choiceLine,
  DECORATION,
  ElementDialog,
  listView,
  ONE_ROW,
  revealRow,
  showChoice,
} from './dialog-elements';
import { HintRow, KeyHints } from './key-hints';

const ELLIPSIS = '…';
const DEFAULT_BETA_STATE: BetaMasterSwitchState = {
  profile: 'cli',
  enabled: false,
  source: 'default',
  env: MASTER_ENV,
};

export interface ExperimentalFeatureDraftChange {
  readonly id: string;
  readonly enabled: boolean;
}

export interface ExperimentsSelectorOptions {
  readonly features: readonly ExperimentalFeatureState[];
  readonly betaState?: BetaMasterSwitchState;
  readonly onApply: (changes: readonly ExperimentalFeatureDraftChange[]) => void;
  readonly onCancel: () => void;
}

type SelectorGroup = 'beta' | 'experimental';

type SelectorItem =
  | {
      readonly kind: 'beta-master';
      readonly id: string;
      readonly title: string;
      readonly description: string;
      readonly group: 'beta';
      readonly state: BetaMasterSwitchState;
    }
  | {
      readonly kind: 'feature';
      readonly id: string;
      readonly title: string;
      readonly description: string;
      readonly group: SelectorGroup;
      readonly feature: ExperimentalFeatureState;
    };

export class ExperimentsSelectorComponent extends ElementDialog<LabElements> {
  private readonly opts: ExperimentsSelectorOptions;
  private readonly betaState: BetaMasterSwitchState;
  private readonly items: readonly SelectorItem[];
  private readonly list: SearchableList<SelectorItem>;
  private readonly draft = new Map<string, boolean>();
  private readonly shownAt = Date.now();

  constructor(opts: ExperimentsSelectorOptions) {
    super();
    this.opts = opts;
    this.betaState = opts.betaState ?? DEFAULT_BETA_STATE;
    const visibleFeatures = opts.features.filter((feature) => feature.stage !== 'ga');
    const betaItems: SelectorItem[] = [
      {
        kind: 'beta-master',
        id: BETA_MASTER_CONFIG_KEY,
        title: t({ en: 'Enable all Beta features', zh: '开启全部 Beta 功能' }),
        description: t({
          en: 'Turn on all Beta features at once without overwriting individual settings.',
          zh: '一次开启全部 Beta 功能，不改动各项单独的设置。',
        }),
        group: 'beta',
        state: this.betaState,
      },
      ...visibleFeatures
        .filter((feature) => feature.stage === 'beta')
        .map(
          (feature): SelectorItem => ({
            kind: 'feature',
            id: feature.id,
            title: feature.title,
            description: feature.description,
            group: 'beta',
            feature,
          }),
        ),
    ];
    const experimentalItems: SelectorItem[] = visibleFeatures
      .filter((feature) => feature.stage === 'experimental')
      .map(
        (feature): SelectorItem => ({
          kind: 'feature',
          id: feature.id,
          title: feature.title,
          description: feature.description,
          group: 'experimental',
          feature,
        }),
      );
    this.items = [...betaItems, ...experimentalItems];
    this.list = new SearchableList({
      items: this.items,
      toSearchText: (item) => {
        const group = searchWords({ en: item.group, zh: groupHeadings()[item.group][0] });
        return `${item.title} ${item.id} ${item.description} ${group}`;
      },
      searchable: true,
    });
  }

  protected applyInput(data: string): void {
    if (matchesKey(data, Key.escape)) {
      if (this.list.clearQuery()) return;
      this.opts.onCancel();
      return;
    }
    if (matchesKey(data, Key.enter)) {
      this.apply();
      return;
    }
    const decoded = printableChar(data);
    if (matchesKey(data, Key.space) || decoded === ' ') {
      const selected = this.list.selected();
      if (selected !== undefined) this.toggleDraft(selected);
      return;
    }
    this.list.handleKey(data);
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (this.elements?.root.isConnected !== true) return undefined;
    return this.focused ? undefined : focusOnUnfocusedMouse(event);
  }

  render(width: number): string[] {
    const view = this.list.view();
    const titleSuffix =
      view.query.length === 0
        ? currentTheme.fg('textMuted', t({ en: '  (type to search)', zh: '  （输入即可搜索）' }))
        : '';

    const lines: string[] = [
      currentTheme.fg('primary', '─'.repeat(width)),
      currentTheme.boldFg('primary', t({ en: ' Lab', zh: ' 实验室' })) + titleSuffix,
      currentTheme.fg('textMuted', ` ${this.hint(view)}`),
      '',
    ];

    lines.push(...renderSearchableListStatus(view));

    let currentGroup: SelectorGroup | undefined;
    for (let i = view.page.start; i < view.page.end; i++) {
      const item = view.items[i]!;
      if (item.group !== currentGroup) {
        if (currentGroup !== undefined) lines.push('');
        currentGroup = item.group;
        const [heading, groupHint] = groupHeadings()[item.group];
        lines.push(
          truncateToWidth(
            currentTheme.boldFg('textStrong', ` ${heading}`) +
              currentTheme.fg('textMuted', groupHint),
            Math.max(1, width),
          ),
        );
      }
      const selected = i === view.selectedIndex;
      lines.push(...this.renderItem(item, selected, width));
    }

    lines.push('');
    if (view.query.length > 0) {
      lines.push(
        currentTheme.fg(
          'textMuted',
          ` ${String(view.items.length)} / ${String(this.items.length)}`,
        ),
      );
    } else if (view.page.end < view.items.length) {
      lines.push(
        currentTheme.fg('textMuted', ` ${moreBelowLabel(view.items.length - view.page.end)}`),
      );
    }
    lines.push(this.renderApplyButton());
    lines.push(currentTheme.fg('primary', '─'.repeat(width)));
    return lines.map((line) => truncateToWidth(line, width, ELLIPSIS));
  }

  private hint(view: SearchableListView<SelectorItem>): string {
    const parts = [t({ en: '↑↓ navigate', zh: '↑↓ 移动' })];
    if (view.page.pageCount > 1) parts.push(t({ en: 'PgUp/PgDn page', zh: 'PgUp/PgDn 翻页' }));
    parts.push(
      t({ en: 'Space toggle', zh: 'Space 切换' }),
      t({ en: 'Enter apply', zh: 'Enter 应用' }),
      t({ en: 'Esc cancel', zh: 'Esc 取消' }),
    );
    if (view.query.length > 0) parts.push(t({ en: 'Backspace clear', zh: 'Backspace 清空' }));
    return parts.join(' · ');
  }

  private apply(): void {
    const changes = this.draftChanges();
    if (changes.length > 0) this.opts.onApply(changes);
  }

  protected createElements(): LabElements {
    const root = new ExperimentsSelectorView({
      shownAt: this.shownAt,
    });
    root.addEventListener('pagewheel', ({ detail }) => {
      const view = this.list.view();
      if (view.page.pageCount > 1 && detail.deltaY !== 0) {
        const before = view.selectedIndex;
        if (detail.deltaY < 0) this.list.pageUp();
        else this.list.pageDown();
        if (this.list.view().selectedIndex !== before) this.updateElements();
      }
    });
    root.addEventListener('itemselect', ({ detail }) => {
      if (this.list.view().selectedIndex !== detail.index) {
        this.list.moveTo(detail.index);
        this.updateElements();
      }
    });
    root.addEventListener('itemactivate', ({ detail }) => {
      const item = this.list.view().items[detail.index];
      if (item !== undefined) {
        this.toggleDraft(item);
        this.updateElements();
      }
    });
    root.addEventListener('apply', () => {
      this.apply();
      this.updateElements();
    });
    return { root };
  }

  protected syncElements({ root }: LabElements): void {
    const view = this.list.view();
    const shown = view.items.slice(view.page.start, view.page.end);
    const more = view.items.length - view.page.end;
    root.focused = this.focused;
    root.state = {
      hint: this.hint(view),
      query: view.query,
      pageStart: view.page.start,
      items: shown.map((item) => {
        const baseDetail = this.itemDetail(item);
        return {
          item,
          enabled: this.effectiveItemEnabled(item),
          detail: this.isDraftChanged(item)
            ? t({ en: `${baseDetail} · modified`, zh: `${baseDetail} · 已修改` })
            : baseDetail,
        };
      }),
      selectedIndex: view.selectedIndex,
      tallyText:
        view.query.length > 0
          ? `${String(view.items.length)} / ${String(this.items.length)}`
          : more > 0
            ? moreBelowLabel(more)
            : '',
      changeCount: this.draftChanges().length,
    };
  }

  private effectiveBetaMasterEnabled(): boolean {
    if (this.betaState.source === 'env') return true;
    return this.draft.get(BETA_MASTER_CONFIG_KEY) ?? this.betaState.enabled;
  }

  private baselineItemEnabled(item: SelectorItem): boolean {
    if (item.kind === 'beta-master') return item.state.enabled;
    const { feature } = item;
    if (feature.source === 'env') return feature.enabled;
    if (feature.stage === 'beta' && this.effectiveBetaMasterEnabled()) return true;
    if (feature.configValue !== undefined) return feature.configValue;
    if (feature.source === 'master-env' || feature.source === 'beta-config') return false;
    return feature.enabled;
  }

  private isItemLocked(item: SelectorItem): boolean {
    if (item.kind === 'beta-master') return item.state.source === 'env';
    if (item.feature.source === 'env') return true;
    if (item.feature.stage === 'beta' && this.effectiveBetaMasterEnabled()) return true;
    return false;
  }

  private toggleDraft(item: SelectorItem): void {
    if (this.isItemLocked(item)) return;
    const next = !this.effectiveItemEnabled(item);
    const initial =
      item.kind === 'beta-master'
        ? item.state.enabled
        : (item.feature.configValue ??
          (item.feature.source === 'master-env' || item.feature.source === 'beta-config'
            ? false
            : item.feature.enabled));
    if (next === initial) {
      this.draft.delete(item.id);
      return;
    }
    this.draft.set(item.id, next);
  }

  private effectiveItemEnabled(item: SelectorItem): boolean {
    if (item.kind === 'beta-master') return this.effectiveBetaMasterEnabled();
    if (item.feature.source === 'env') return item.feature.enabled;
    if (item.feature.stage === 'beta' && this.effectiveBetaMasterEnabled()) return true;
    if (this.draft.has(item.id)) return this.draft.get(item.id)!;
    return this.baselineItemEnabled(item);
  }

  private isDraftChanged(item: SelectorItem): boolean {
    if (this.isItemLocked(item)) return false;
    return this.draft.has(item.id);
  }

  private draftChanges(): ExperimentalFeatureDraftChange[] {
    const changes: ExperimentalFeatureDraftChange[] = [];
    for (const item of this.items) {
      if (this.isDraftChanged(item)) {
        changes.push({ id: item.id, enabled: this.draft.get(item.id)! });
      }
    }
    return changes;
  }

  private renderApplyButton(): string {
    const changes = this.draftChanges();
    const count = changes.length;
    const label = t({ en: '[ Apply changes and reload ]', zh: '[ 应用更改并重新加载 ]' });
    const summary = changeSummary(count);
    const button =
      count === 0
        ? currentTheme.fg('textDim', label)
        : currentTheme.boldFg('primary', label);
    const summaryText =
      count === 0 ? currentTheme.fg('textMuted', summary) : currentTheme.fg('success', summary);
    return ` ${button}  ${summaryText}`;
  }

  private renderItem(item: SelectorItem, selected: boolean, width: number): string[] {
    const pointer = selected ? SELECT_POINTER : ' ';
    const prefix = currentTheme.fg(selected ? 'primary' : 'textDim', `  ${pointer} `);
    const label = selected
      ? currentTheme.boldFg('primary', item.title)
      : currentTheme.fg('text', item.title);
    const enabled = this.effectiveItemEnabled(item);
    const status = enabledLabel(enabled);
    const statusText = enabled
      ? currentTheme.fg('success', status)
      : currentTheme.fg('textDim', status);
    const baseDetail = this.itemDetail(item);
    const detail = this.isDraftChanged(item)
      ? t({ en: `${baseDetail} · modified`, zh: `${baseDetail} · 已修改` })
      : baseDetail;
    const lines = [
      `${prefix}${label}  ${statusText}`,
      currentTheme.fg('textMuted', `    ${detail}`),
    ];
    const descriptionWidth = Math.max(1, width - 4);
    for (const line of wrapWords(item.description, descriptionWidth)) {
      lines.push(currentTheme.fg('textMuted', `    ${line}`));
    }
    return lines;
  }

  private itemDetail(item: SelectorItem): string {
    if (item.kind === 'beta-master') {
      if (item.state.source === 'env') {
        return t({
          en: `id ${item.id} · locked by ${item.state.env}`,
          zh: `id ${item.id} · 由环境变量 ${item.state.env} 锁定`,
        });
      }
      return `id ${item.id} · ${sourceLabel(item.state.source)} · ${item.state.env}`;
    }
    const { feature } = item;
    const timingSuffix = effectTimingLabel(feature.effectTiming);
    if (feature.source === 'env') {
      return t({
        en: `id ${feature.id} · locked by ${feature.env}${timingSuffix}`,
        zh: `id ${feature.id} · 由环境变量 ${feature.env} 锁定${timingSuffix}`,
      });
    }
    if (feature.stage === 'beta' && this.betaState.source === 'env') {
      return t({
        en: `id ${feature.id} · locked by ${this.betaState.env}${timingSuffix}`,
        zh: `id ${feature.id} · 由环境变量 ${this.betaState.env} 锁定${timingSuffix}`,
      });
    }
    const baseSource = feature.configValue !== undefined ? 'config' : 'default';
    return `id ${feature.id} · ${sourceLabel(baseSource)} · ${feature.env}${timingSuffix}`;
  }
}

interface LabRowData {
  readonly item: SelectorItem;
  readonly enabled: boolean;
  readonly detail: string;
}

interface LabItemRow {
  readonly element: Box;
  readonly item: SelectorItem;
  readonly pointer: Span;
  readonly title: Span;
  readonly status: Span;
  readonly detail: TextBlock;
  index: number;
}

export interface ExperimentsSelectorViewState {
  readonly hint: string;
  readonly query: string;
  readonly items: readonly LabRowData[];
  readonly pageStart: number;
  readonly selectedIndex: number;
  readonly tallyText: string;
  readonly changeCount: number;
}

export interface ExperimentsSelectorViewOptions {
  state?: ExperimentsSelectorViewState;
  focused?: boolean;
  shownAt?: number;
}

export interface ExperimentsSelectorViewEventMap extends ElementEventMap {
  itemselect: TuiCustomEvent<{ readonly index: number }>;
  itemactivate: TuiCustomEvent<{ readonly index: number }>;
  pagewheel: TuiCustomEvent<{ readonly deltaY: number }>;
  apply: TuiCustomEvent<null>;
}

const EMPTY_LAB_STATE: ExperimentsSelectorViewState = {
  hint: '',
  query: '',
  items: [],
  pageStart: 0,
  selectedIndex: 0,
  tallyText: '',
  changeCount: 0,
};

export class ExperimentsSelectorView extends RuledScrollDialogView {
  declare readonly [eventMap]: ExperimentsSelectorViewEventMap;

  readonly #titleRow = new DialogTitleRow({
    title: t({ en: 'Lab', zh: '实验室' }),
    searchable: true,
  });
  readonly #hint = new KeyHints('textMuted', { paddingLeft: 1 });
  readonly #searchRow = new SearchQueryRow();
  readonly #noMatches = new Box();
  readonly #rows = listView();
  readonly #tally = new HintRow(
    { ...ONE_ROW, color: themeColor('textMuted') },
    { paddingLeft: 1 },
  );
  readonly #applyButton = new TextBlock(
    t({ en: '[ Apply changes and reload ]', zh: '[ 应用更改并重新加载 ]' }),
  );
  readonly #summary = new Span('');
  #rowItems: LabItemRow[] = [];
  #state: ExperimentsSelectorViewState = EMPTY_LAB_STATE;
  #applyArmed = false;
  #applyLeft = false;

  constructor(options: ExperimentsSelectorViewOptions = {}) {
    super({ focused: options.focused, shownAt: options.shownAt, fadeOnBlur: false });

    const emptyText = new TextBlock(t({ en: 'No matches', zh: '没有匹配项' }));
    emptyText.style.textWrap = 'nowrap';
    emptyText.style.textOverflow = 'ellipsis';
    emptyText.style.color = themeColor('textMuted');
    this.#noMatches.style.paddingLeft = 3;
    this.#noMatches.append(emptyText);

    this.#applyButton.style.textWrap = 'nowrap';
    this.#applyButton.style.textOverflow = 'ellipsis';
    this.#applyButton.style.flexShrink = 0;
    this.#applyButton.style.userSelect = 'none';
    this.#applyButton.addEventListener('pointerenter', () => {
      this.#applyLeft = false;
      this.#syncApplyButton();
    });
    this.#applyButton.addEventListener('pointerleave', () => {
      this.#applyLeft = true;
      this.#syncApplyButton();
    });
    this.#applyButton.addEventListener('pointerdown', (event) => {
      if (!this.#canApply() || event.button !== 'left') {
        this.#applyArmed = false;
        return;
      }
      this.#applyArmed = true;
      this.#applyLeft = false;
      event.preventDefault();
    });
    this.#applyButton.addEventListener('click', (event) => {
      const armed = this.#applyArmed;
      this.#applyArmed = false;
      if (!armed || !this.#canApply() || event.button !== 'left') return;
      event.preventDefault();
      this.dispatchEvent(new TuiCustomEvent('apply', { detail: null }));
    });

    const summaryGap = new Span('  ');
    summaryGap.style.userSelect = DECORATION.userSelect;
    summaryGap.style.pointerEvents = DECORATION.pointerEvents;
    const summaryLine = new TextBlock('');
    summaryLine.style.textWrap = 'nowrap';
    summaryLine.style.textOverflow = 'ellipsis';
    summaryLine.append(summaryGap, this.#summary);
    const applyRow = new Box();
    applyRow.style.flexDirection = 'row';
    applyRow.style.paddingLeft = 1;
    applyRow.append(this.#applyButton, summaryLine);

    const topSpacer = new Box();
    topSpacer.style.height = 1;
    const bottomSpacer = new Box();
    bottomSpacer.style.height = 1;

    this.forwardFocusedWheel((deltaY) => {
      this.dispatchEvent(new TuiCustomEvent('pagewheel', { detail: { deltaY } }));
    });
    this.append(
      this.#titleRow,
      this.#hint.element,
      topSpacer,
      this.#searchRow,
      this.#noMatches,
      this.#rows,
      bottomSpacer,
      this.#tally.element,
      applyRow,
    );

    this.state = options.state ?? EMPTY_LAB_STATE;
  }

  get state(): ExperimentsSelectorViewState {
    return this.#state;
  }

  set state(next: ExperimentsSelectorViewState) {
    this.#state = next;
    this.#hint.text = next.hint;
    this.#titleRow.hasQuery = next.query.length > 0;
    this.#searchRow.query = next.query;
    this.#noMatches.hidden = next.items.length > 0;
    this.#rows.hidden = next.items.length === 0;
    if (
      this.#rowItems.length !== next.items.length ||
      this.#rowItems.some((row, offset) => row.item !== next.items[offset]!.item)
    ) {
      this.#rowItems = next.items.map(({ item }) => this.#buildItemRow(item));
      this.#rows.replaceChildren(...groupedRows(this.#rowItems));
    }
    this.#rowItems.forEach((row, offset) => {
      const data = next.items[offset];
      if (data === undefined) return;
      row.index = next.pageStart + offset;
      showChoice(row.pointer, row.title, row.index === next.selectedIndex);
      row.status.textContent = enabledLabel(data.enabled);
      row.status.style.color = themeColor(data.enabled ? 'success' : 'textDim');
      row.detail.textContent = data.detail;
    });
    revealRow(this.#rowItems[next.selectedIndex - next.pageStart]?.element);
    this.#tally.element.hidden = next.tallyText === '';
    this.#tally.text = next.tallyText;
    this.#syncApplyButton();
  }

  protected override onFocusChange(): void {
    this.#syncApplyButton();
  }

  #canApply(): boolean {
    return this.focused && this.#state.changeCount > 0;
  }

  #syncApplyButton(): void {
    const count = this.#state.changeCount;
    const interactive = this.#canApply();
    this.#applyButton.style.color = themeColor(count === 0 ? 'textDim' : 'primary');
    this.#applyButton.style.bold = count > 0;
    this.#applyButton.style['&:hover'] = interactive
      ? { backgroundColor: CONTROL_HOVER_BG }
      : undefined;
    this.#applyButton.style['&:active'] =
      interactive && !this.#applyLeft ? { backgroundColor: CONTROL_ACTIVE_BG } : undefined;
    if (!interactive) this.#applyArmed = false;
    this.#summary.textContent = changeSummary(count);
    this.#summary.style.color = themeColor(count === 0 ? 'textMuted' : 'success');
  }

  #buildItemRow(item: SelectorItem): LabItemRow {
    const { line, pointer, label: title } = choiceLine(item.title);
    const status = new Span('');
    line.append('  ', status);
    const detail = new TextBlock('');
    detail.style.textWrap = 'nowrap';
    detail.style.textOverflow = 'ellipsis';
    detail.style.color = themeColor('textMuted');
    const detailRow = new Box();
    detailRow.style.paddingLeft = 4;
    detailRow.append(detail);
    const element = new Box();
    element.append(line, detailRow);
    const words = item.description.trim().split(/\s+/).join(' ');
    if (words.length > 0) {
      const description = new TextBlock(words);
      description.style.color = themeColor('textMuted');
      const descRow = new Box();
      descRow.style.paddingLeft = 4;
      descRow.append(description);
      element.append(descRow);
    }
    const row: LabItemRow = { element, item, pointer, title, status, detail, index: 0 };
    this.bindRow(
      element,
      () => this.dispatchEvent(new TuiCustomEvent('itemselect', { detail: { index: row.index } })),
      () => this.dispatchEvent(new TuiCustomEvent('itemactivate', { detail: { index: row.index } })),
    );
    return row;
  }
}

interface LabElements {
  readonly root: ExperimentsSelectorView;
}

const groupHeadings = (): Readonly<Record<SelectorGroup, readonly [string, string]>> => ({
  beta: ['Beta', t({ en: '  Coming soon — try them early', zh: '  即将推出，抢先体验' })],
  experimental: [
    t({ en: 'Experimental', zh: '实验性' }),
    t({
      en: '  Agent explorations — still evolving, review and enable as needed',
      zh: '  探索中的智能体能力，还在变化，了解后按需开启',
    }),
  ],
});

function groupedRows(rows: readonly LabItemRow[]): Box[] {
  const out: Box[] = [];
  let group: SelectorGroup | undefined;
  for (const row of rows) {
    if (row.item.group !== group) {
      if (group !== undefined) {
        const spacer = new Box();
        spacer.style.height = 1;
        out.push(spacer);
      }
      group = row.item.group;
      const [name, hint] = groupHeadings()[group];
      const nameSpan = new Span(name);
      nameSpan.style.color = themeColor('textStrong');
      nameSpan.style.bold = true;
      const hintSpan = new Span(hint);
      hintSpan.style.color = themeColor('textMuted');
      const heading = new TextBlock('');
      heading.append(nameSpan, hintSpan);
      const headingRow = new Box();
      headingRow.style.paddingLeft = 1;
      headingRow.append(heading);
      out.push(headingRow);
    }
    out.push(row.element);
  }
  return out;
}

function enabledLabel(enabled: boolean): string {
  return enabled ? t({ en: 'enabled', zh: '已开启' }) : t({ en: 'disabled', zh: '未开启' });
}

function changeSummary(count: number): string {
  if (count === 0) return t({ en: 'no changes', zh: '没有更改' });
  return t({
    en: `${String(count)} ${count === 1 ? 'change' : 'changes'}`,
    zh: `${String(count)} 项更改`,
  });
}

function sourceLabel(source: 'config' | 'default'): string {
  return source === 'config'
    ? t({ en: 'config', zh: '来自配置文件' })
    : t({ en: 'default', zh: '默认值' });
}

function effectTimingLabel(timing: ExperimentalFeatureState['effectTiming']): string {
  switch (timing) {
    case 'immediate':
      return '';
    case 'next-session':
      return t({ en: ' · new sessions', zh: ' · 新会话生效' });
    case 'restart':
      return t({ en: ' · restart required', zh: ' · 重启后生效' });
  }
}
