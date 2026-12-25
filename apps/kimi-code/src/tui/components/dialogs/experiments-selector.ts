import {
  Key,
  matchesKey,
  truncateToWidth,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import { Box, Span, TextBlock, themeColor } from '@moonshot-ai/pi-tui/dom';
import {
  BETA_MASTER_CONFIG_KEY,
  MASTER_ENV,
  type BetaMasterSwitchState,
  type ExperimentalFeatureState,
} from '@moonshot-ai/kimi-code-sdk/lite';

import { SELECT_POINTER } from '#/tui/constant/symbols';
import { t } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import { focusOnUnfocusedMouse } from '#/tui/utils/mouse-hit-test';
import { printableChar } from '#/tui/utils/printable-key';
import { renderSearchableListStatus, SearchableList } from '#/tui/utils/searchable-list';
import { wrapWords } from '#/tui/utils/text-width';

import {
  blankRow,
  choiceLine,
  ElementDialog,
  indented,
  listView,
  multiLine,
  ONE_ROW,
  PointerPressTracker,
  revealRow,
  RULED_FRAME_STYLE,
  showChoice,
  singleLine,
  span,
  wrapped,
} from './dialog-elements';
import { scrollingFrame } from './form-elements';
import { HintRow, inlineHint, KeyHints, lineWithHints } from './key-hints';
import { ElementButtons } from './element-button';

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
  private readonly buttons = new ElementButtons({
    active: () => this.focused,
    onAct: () => this.updateElements(),
  });
  private readonly press = new PointerPressTracker();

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
        const group = t({ en: item.group, zh: groupHeadings()[item.group][0] });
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
    const hintParts = [t({ en: '↑↓ navigate', zh: '↑↓ 移动' })];
    if (view.page.pageCount > 1) hintParts.push(t({ en: 'PgUp/PgDn page', zh: 'PgUp/PgDn 翻页' }));
    hintParts.push(
      t({ en: 'Space toggle', zh: 'Space 切换' }),
      t({ en: 'Enter apply', zh: 'Enter 应用' }),
      t({ en: 'Esc cancel', zh: 'Esc 取消' }),
    );
    if (view.query.length > 0) hintParts.push(t({ en: 'Backspace clear', zh: 'Backspace 清空' }));

    const lines: string[] = [
      currentTheme.fg('primary', '─'.repeat(width)),
      currentTheme.boldFg('primary', t({ en: ' Lab', zh: ' 实验室' })) + titleSuffix,
      currentTheme.fg('textMuted', ` ${hintParts.join(' · ')}`),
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
        currentTheme.fg(
          'textMuted',
          t({
            en: ` ▼ ${String(view.items.length - view.page.end)} more`,
            zh: ` ▼ 还有 ${String(view.items.length - view.page.end)} 项`,
          }),
        ),
      );
    }
    lines.push(this.renderApplyButton());
    lines.push(currentTheme.fg('primary', '─'.repeat(width)));
    return lines.map((line) => truncateToWidth(line, width, ELLIPSIS));
  }

  private apply(): void {
    const changes = this.draftChanges();
    if (changes.length > 0) this.opts.onApply(changes);
  }

  protected createElements(): LabElements {
    const searchHint = inlineHint(t({ en: '  (type to search)', zh: '  （输入即可搜索）' }), {
      color: themeColor('textMuted'),
    });
    const title = singleLine('');
    title.append(
      span(t({ en: 'Lab', zh: '实验室' }), { color: themeColor('primary'), bold: true }),
      searchHint,
    );
    const query = span('', { color: themeColor('text') });
    const search = singleLine('');
    search.append(
      span(t({ en: 'Search: ', zh: '搜索：' }), { color: themeColor('primary') }),
      query,
    );
    const applyButton = singleLine(
      t({ en: '[ Apply changes and reload ]', zh: '[ 应用更改并重新加载 ]' }),
      { flexShrink: 0, userSelect: 'none' },
    );
    const applyRow = new Box();
    Object.assign(applyRow.style, { flexDirection: 'row', paddingLeft: 1 });
    const summary = span('', {});
    const summaryLine = singleLine('');
    summaryLine.append(span('  ', { userSelect: 'none' }), summary);
    applyRow.append(applyButton, summaryLine);
    const elements: LabElements = {
      root: scrollingFrame(RULED_FRAME_STYLE),
      searchHint,
      hint: new KeyHints('textMuted', { paddingLeft: 1 }),
      search,
      query,
      noMatches: singleLine(t({ en: 'No matches', zh: '没有匹配项' }), {
        color: themeColor('textMuted'),
      }),
      rows: listView(),
      tally: new HintRow({ ...ONE_ROW, color: themeColor('textMuted') }, { paddingLeft: 1 }),
      applyButton,
      summary,
      items: [],
    };
    this.press.watch(elements.root);
    elements.root.addEventListener('wheel', (event) => {
      if (!this.focused) return;
      event.preventDefault();
      const view = this.list.view();
      if (view.page.pageCount > 1 && event.deltaY !== 0) {
        const before = view.selectedIndex;
        if (event.deltaY < 0) this.list.pageUp();
        else this.list.pageDown();
        if (this.list.view().selectedIndex !== before) this.updateElements();
      }
    });
    elements.root.append(
      lineWithHints(title, { paddingLeft: 1 }),
      elements.hint.element,
      blankRow(),
      indented(1, search),
      indented(3, elements.noMatches),
      elements.rows,
      blankRow(),
      elements.tally.element,
      applyRow,
    );
    this.buttons.set('apply', applyButton, () => {
      this.apply();
    });
    return elements;
  }

  protected syncElements(elements: LabElements): void {
    const view = this.list.view();
    const hintParts = [t({ en: '↑↓ navigate', zh: '↑↓ 移动' })];
    if (view.page.pageCount > 1) hintParts.push(t({ en: 'PgUp/PgDn page', zh: 'PgUp/PgDn 翻页' }));
    hintParts.push(
      t({ en: 'Space toggle', zh: 'Space 切换' }),
      t({ en: 'Enter apply', zh: 'Enter 应用' }),
      t({ en: 'Esc cancel', zh: 'Esc 取消' }),
    );
    if (view.query.length > 0) hintParts.push(t({ en: 'Backspace clear', zh: 'Backspace 清空' }));
    elements.hint.text = hintParts.join(' · ');
    elements.searchHint.hidden = view.query.length > 0;
    elements.search.hidden = view.query.length === 0;
    elements.query.textContent = view.query;
    elements.noMatches.hidden = view.items.length > 0;
    elements.rows.hidden = !elements.noMatches.hidden;
    const shown = view.items.slice(view.page.start, view.page.end);
    if (elements.items.length !== shown.length || elements.items.some((row, offset) => row.item !== shown[offset])) {
      elements.items = shown.map((item) => this.itemRow(item));
      elements.rows.replaceChildren(...groupedRows(elements.items));
    }
    elements.items.forEach((row, offset) => {
      row.index = view.page.start + offset;
      this.showItem(row, row.index === view.selectedIndex);
    });
    revealRow(elements.items[view.selectedIndex - view.page.start]?.element);
    const more = view.items.length - view.page.end;
    elements.tally.element.hidden = view.query.length === 0 && more <= 0;
    elements.tally.text =
      view.query.length > 0
        ? `${String(view.items.length)} / ${String(this.items.length)}`
        : t({ en: `▼ ${String(more)} more`, zh: `▼ 还有 ${String(more)} 项` });
    const count = this.draftChanges().length;
    Object.assign(elements.applyButton.style, {
      color: themeColor(count === 0 ? 'textDim' : 'primary'),
      bold: count > 0,
    });
    this.buttons.get('apply')!.disabled = count === 0;
    elements.summary.textContent = changeSummary(count);
    elements.summary.style.color = themeColor(count === 0 ? 'textMuted' : 'success');
  }

  private itemRow(item: SelectorItem): LabItemRow {
    const { line, pointer, label: title } = choiceLine(item.title);
    const status = new Span('');
    line.append('  ', status);
    const detail = singleLine('', { color: themeColor('textMuted') });
    const element = new Box();
    element.append(line, indented(4, detail));
    const description = wrapped(item.description, 'textMuted');
    if (description !== undefined) element.append(indented(4, description));
    const row: LabItemRow = { element, item, pointer, title, status, detail, index: 0 };
    this.press.bindListItem(element, this.list, {
      active: () => this.focused,
      shownAt: this.shownAt,
      index: () => row.index,
      onChange: () => this.updateElements(),
      activate: (chosen) => this.toggleDraft(chosen),
    });
    return row;
  }

  private showItem(row: LabItemRow, selected: boolean): void {
    showChoice(row.pointer, row.title, selected);
    const enabled = this.effectiveItemEnabled(row.item);
    row.status.textContent = enabledLabel(enabled);
    row.status.style.color = themeColor(enabled ? 'success' : 'textDim');
    const detail = this.itemDetail(row.item);
    row.detail.textContent = this.isDraftChanged(row.item)
      ? t({ en: `${detail} · modified`, zh: `${detail} · 已修改` })
      : detail;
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
          zh: `id ${item.id} · 环境变量锁定：${item.state.env}`,
        });
      }
      return `id ${item.id} · ${sourceLabel(item.state.source)} · ${item.state.env}`;
    }
    const { feature } = item;
    const timingSuffix = effectTimingLabel(feature.effectTiming);
    if (feature.source === 'env') {
      return t({
        en: `id ${feature.id} · locked by ${feature.env}${timingSuffix}`,
        zh: `id ${feature.id} · 环境变量锁定：${feature.env}${timingSuffix}`,
      });
    }
    if (feature.stage === 'beta' && this.betaState.source === 'env') {
      return t({
        en: `id ${feature.id} · locked by ${this.betaState.env}${timingSuffix}`,
        zh: `id ${feature.id} · 环境变量锁定：${this.betaState.env}${timingSuffix}`,
      });
    }
    const baseSource = feature.configValue !== undefined ? 'config' : 'default';
    return `id ${feature.id} · ${sourceLabel(baseSource)} · ${feature.env}${timingSuffix}`;
  }
}

interface LabElements {
  readonly root: Box;
  readonly searchHint: Span;
  readonly hint: KeyHints;
  readonly search: TextBlock;
  readonly query: Span;
  readonly noMatches: TextBlock;
  readonly rows: Box;
  readonly tally: HintRow;
  readonly applyButton: TextBlock;
  readonly summary: Span;
  items: LabItemRow[];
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

const groupHeadings = (): Readonly<Record<SelectorGroup, readonly [string, string]>> => ({
  beta: ['Beta', t({ en: '  Coming soon — try them early', zh: '  即将推出，抢先体验' })],
  experimental: [
    t({ en: 'Experimental', zh: '实验性' }),
    t({
      en: '  Agent explorations — still evolving, review and enable as needed',
      zh: '  探索中的 Agent 能力，还在变化，了解后按需开启',
    }),
  ],
});

function groupedRows(rows: readonly LabItemRow[]): Box[] {
  const out: Box[] = [];
  let group: SelectorGroup | undefined;
  for (const row of rows) {
    if (row.item.group !== group) {
      if (group !== undefined) out.push(blankRow());
      group = row.item.group;
      const [name, hint] = groupHeadings()[group];
      const heading = multiLine('');
      heading.append(
        span(name, { color: themeColor('textStrong'), bold: true }),
        span(hint, { color: themeColor('textMuted') }),
      );
      out.push(indented(1, heading));
    }
    out.push(row.element);
  }
  return out;
}

function enabledLabel(enabled: boolean): string {
  return enabled ? t({ en: 'enabled', zh: '已启用' }) : t({ en: 'disabled', zh: '已停用' });
}

function changeSummary(count: number): string {
  if (count === 0) return t({ en: 'no changes', zh: '没有更改' });
  return t({
    en: `${String(count)} ${count === 1 ? 'change' : 'changes'}`,
    zh: `${String(count)} 项更改`,
  });
}

function sourceLabel(source: 'config' | 'default'): string {
  return source === 'config' ? t({ en: 'config', zh: '配置' }) : t({ en: 'default', zh: '默认' });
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
