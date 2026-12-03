import {
  effectiveModelAlias,
  type ModelAlias,
  type ThinkingEffort,
} from '@moonshot-ai/kimi-code-sdk';
import {
  Key,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
  type Focusable,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';

import { DEFAULT_OAUTH_PROVIDER_NAME, PRODUCT_NAME } from '#/constant/app';
import { t } from '#/i18n';
import { DockSection, type DockLayout, type DockPart } from '#/tui/components/chrome/dock-section';
import { getCurrentMark, SELECT_POINTER } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';
import {
  DialogMouse,
  finishDialogLines,
  ListMouseRouter,
  regionAt,
  searchableListCursor,
  type ListRowRegion,
} from '#/tui/utils/mouse';
import { SearchableList } from '#/tui/utils/searchable-list';

import type { ChoiceOption } from './choice-picker';

type ThinkingAvailabilityKind = 'toggle' | 'always-on' | 'unsupported';

interface ModelChoice {
  readonly alias: string;
  readonly model: ModelAlias;
  /** Model display name (left column). */
  readonly name: string;
  /** Provider display name (right column). */
  readonly provider: string;
  /** Combined text the fuzzy filter matches against (name + provider). */
  readonly label: string;
}

export interface ModelSelection {
  readonly alias: string;
  /** Chosen thinking effort: 'off', or a concrete effort such as 'low' /
   * 'high' / 'max'. Boolean 'on' is normalized to the model's default effort
   * before the selection is committed (see commitEffort). */
  readonly thinking: ThinkingEffort;
}

export function modelDisplayName(alias: string, model: ModelAlias | undefined): string {
  const effective = model === undefined ? undefined : effectiveModelAlias(model);
  return effective?.displayName ?? effective?.model ?? alias;
}

export type ProviderNames = Readonly<Record<string, { readonly displayName?: string }>>;

export function providerDisplayName(provider: string, providers?: ProviderNames): string {
  const displayName = providers?.[provider]?.displayName;
  if (displayName !== undefined && displayName !== '') return displayName;
  if (provider === DEFAULT_OAUTH_PROVIDER_NAME) return PRODUCT_NAME;
  if (provider.startsWith('managed:')) return provider.slice('managed:'.length);
  return provider;
}

export function createModelChoiceOptions(
  models: Record<string, ModelAlias>,
  providers?: ProviderNames,
): readonly ChoiceOption[] {
  return Object.entries(models).map(([alias, cfg]) => {
    const effective = effectiveModelAlias(cfg);
    return {
      value: alias,
      label: `${modelDisplayName(alias, effective)} (${providerDisplayName(effective.provider, providers)})`,
    };
  });
}

export interface ModelSelectorOptions {
  readonly models: Record<string, ModelAlias>;
  readonly providers?: ProviderNames;
  readonly currentValue: string;
  readonly selectedValue?: string;
  /** Live thinking effort of the currently active model (e.g. 'off', 'on',
   * 'high'). Used to highlight the active segment for the current model. */
  readonly currentThinkingEffort: ThinkingEffort;
  /** Overrides the default ' Select a model' title line. */
  readonly title?: string;
  /** When true, typed characters filter the list (fuzzy) and a search line is shown. */
  readonly searchable?: boolean;
  /** Items per page. Lists longer than this paginate (PgUp/PgDn). */
  readonly pageSize?: number;
  /**
   * When set, the dialog is mounted as a docked section (fullscreen): its body
   * gets its own scroll view capped at `maxBodyRows`, and pages itself instead
   * of paginating. Absent in regular mode, where the dialog renders inline.
   */
  readonly layout?: DockLayout;
  /**
   * Minimum body rows while docked, so the dialog keeps one height as the
   * pointer crosses tabs whose filtered lists are shorter. Defaults to the
   * smaller of the body cap and the number of models.
   */
  readonly minBodyRows?: number;
  /** When true, the hint line mentions the Tab provider switch — set by
   * TabbedModelSelectorComponent so the inner list advertises the tab keys. */
  readonly providerSwitchHint?: boolean;
  /** When set, rendered as warning-colored lines directly below the key-hint
   * line; wraps instead of truncating when it exceeds the width (e.g. the
   * mid-conversation switch cost notice). */
  readonly warning?: string;
  /** Set to false to hide the Thinking footer and disable ←/→ effort
   * switching — for pickers whose selection carries no thinking level. */
  readonly thinkingControl?: boolean;
  readonly effortDescriptions?: Readonly<Record<string, string>>;
  readonly onSelect: (selection: ModelSelection) => void;
  /** When provided, Alt+S invokes this instead of onSelect — used to apply the
   * choice to the current session only, without persisting it as the default. */
  readonly onSessionOnlySelect?: (selection: ModelSelection) => void;
  readonly onCancel: () => void;
}

function createModelChoices(models: Record<string, ModelAlias>, providers?: ProviderNames): readonly ModelChoice[] {
  return Object.entries(models).map(([alias, cfg]) => {
    const effective = effectiveModelAlias(cfg);
    const name = modelDisplayName(alias, effective);
    const provider = providerDisplayName(effective.provider, providers);
    return { alias, model: effective, name, provider, label: `${name} (${provider})` };
  });
}

export function thinkingAvailabilityKind(model: ModelAlias): ThinkingAvailabilityKind {
  const caps = model.capabilities ?? [];
  if (caps.includes('always_thinking')) return 'always-on';
  if (caps.includes('thinking') || model.adaptiveThinking === true) return 'toggle';
  return 'unsupported';
}

export function effortsOf(model: ModelAlias): readonly string[] {
  return model.supportEfforts ?? [];
}

/**
 * Ordered list of selectable thinking efforts for a model. Effort-capable models
 * expose their declared efforts (with an 'off' entry when the model is not
 * always-on); legacy boolean models expose 'on'/'off'; single-segment lists
 * mean the control is effectively locked.
 */
export function segmentsFor(model: ModelAlias): readonly string[] {
  const efforts = effortsOf(model);
  const availability = thinkingAvailabilityKind(model);
  if (efforts.length > 0) {
    return availability === 'always-on' ? efforts : ['off', ...efforts];
  }
  if (availability === 'always-on') return ['on'];
  if (availability === 'unsupported') return ['off'];
  return ['on', 'off'];
}

export function effortLabel(effort: string): string {
  if (effort.length === 0) return effort;
  return effort.charAt(0).toUpperCase() + effort.slice(1);
}

/**
 * Default thinking effort for a model: declared `default_effort`, else the
 * middle `support_efforts` entry, else `'on'` for boolean models, `'off'` when
 * thinking is unsupported.
 */
export function defaultThinkingEffortFor(model: ModelAlias): ThinkingEffort {
  if (thinkingAvailabilityKind(model) === 'unsupported') return 'off';
  const efforts = effortsOf(model);
  if (efforts.length > 0) {
    const def = model.defaultEffort ?? efforts[Math.floor(efforts.length / 2)];
    return def ?? 'on';
  }
  return 'on';
}

/**
 * Normalize a draft effort before committing a selection. A boolean `'on'`
 * never leaks past the UI boundary — it becomes the model's default effort
 * (a concrete effort for effort-capable models, `'on'` only for genuine
 * boolean models).
 */
function commitEffort(choice: ModelChoice, draft: ThinkingEffort): ThinkingEffort {
  if (draft === 'on') return defaultThinkingEffortFor(choice.model);
  return draft;
}

interface ThinkingControl {
  readonly line: string;
  readonly description?: string;
  readonly regions: readonly ListRowRegion[];
}

/**
 * Flat, searchable single-list model picker.
 *
 * One navigation axis: ↑/↓ move the cursor (PgUp/PgDn page), typing fuzzy-filters
 * across every provider (provider name included), and ←/→ toggle the thinking
 * draft for models that support it. There are no provider tabs — filtering by
 * typing a provider name replaces them. See .agents/skills/write-tui/DESIGN.md.
 *
 * Docked (fullscreen) it is a `DockSection`: the head and foot stay put and the
 * list scrolls under the wheel, so a long model list can never push the
 * options or the key hints off the screen.
 */
export class ModelSelectorComponent extends DockSection implements Focusable {
  focused = false;
  private readonly opts: ModelSelectorOptions;
  private readonly list: SearchableList<ModelChoice>;
  private readonly mouse: ListMouseRouter<ModelChoice>;
  private readonly panelMouse = new DialogMouse(() => this.focused);
  private readonly minBodyRows: number;
  /** Per-model thinking-effort override set by ←/→; absent → the default. */
  private readonly thinkingOverrides = new Map<string, string>();
  private thinkingRegions: readonly ListRowRegion[] = [];

  constructor(opts: ModelSelectorOptions) {
    super(opts.layout);
    this.opts = opts;
    const choices = createModelChoices(opts.models, opts.providers);
    this.minBodyRows =
      opts.minBodyRows ??
      (opts.layout !== undefined ? Math.min(opts.layout.maxBodyRows, choices.length) : 0);
    const selectedValue = opts.selectedValue ?? opts.currentValue;
    const selectedIdx = choices.findIndex((choice) => choice.alias === selectedValue);
    const initialIndex = Math.max(selectedIdx, 0);
    this.list = new SearchableList({
      items: choices,
      toSearchText: (choice) => choice.label,
      pageSize: opts.pageSize,
      initialIndex,
      searchable: opts.searchable === true,
    });
    this.mouse = new ListMouseRouter(
      searchableListCursor(() => this.list),
      (choice) => this.commitChoice(choice),
      { isFocused: () => this.focused, selectOnHover: true },
    );
    this.ensureBodyVisible(initialIndex, initialIndex + 1);
  }

  /** The row the keyboard cursor is on, for a wrapper that keeps it visible. */
  selectedRowIndex(): number {
    return this.list.view().selectedIndex;
  }

  /** Whether a search query is narrowing the list (the head grows by a row). */
  hasSearchQuery(): boolean {
    return this.opts.searchable === true && this.list.view().query.length > 0;
  }

  private commitChoice(choice: ModelChoice): void {
    this.opts.onSelect({
      alias: choice.alias,
      thinking: commitEffort(choice, this.effectiveEffort(choice)),
    });
  }

  /**
   * Thinking effort for a model: an explicit ←/→ override when set, otherwise
   * the live effort for the active model, otherwise the model's default effort
   * (effort-capable) or 'on' (other thinking-capable models).
   */
  private draftFor(choice: ModelChoice): string {
    const override = this.thinkingOverrides.get(choice.alias);
    if (override !== undefined) return override;
    if (choice.alias === this.opts.currentValue) return this.opts.currentThinkingEffort;
    const efforts = effortsOf(choice.model);
    if (efforts.length > 0) {
      // A model with support_efforts but no default_effort defaults to the
      // middle entry of its supported efforts.
      const def = choice.model.defaultEffort ?? efforts[Math.floor(efforts.length / 2)];
      if (def !== undefined && efforts.includes(def)) return def;
      return efforts[0] ?? 'on';
    }
    return thinkingAvailabilityKind(choice.model) !== 'unsupported' ? 'on' : 'off';
  }

  /** Draft coerced onto the model's segment list so rendering/selection never
   * reference a effort the model cannot actually select. */
  private effectiveEffort(choice: ModelChoice): string {
    const draft = this.draftFor(choice);
    const segments = segmentsFor(choice.model);
    return segments.includes(draft) ? draft : (segments[0] ?? draft);
  }

  handleInput(data: string): void {
    if (matchesKey(data, Key.escape)) {
      if (this.list.clearQuery()) {
        this.ensureSelectedRowVisible();
        return;
      }
      this.opts.onCancel();
      return;
    }

    // ↑/↓, PgUp/PgDn, and — when searchable — typing + Backspace.
    if (this.list.handleKey(data)) {
      this.ensureSelectedRowVisible();
      return;
    }

    // Left/Right move the active thinking effort within the model's segments.
    if (
      this.opts.thinkingControl !== false &&
      (matchesKey(data, Key.left) || matchesKey(data, Key.right))
    ) {
      const selected = this.selectedChoice();
      if (selected !== undefined) {
        const segments = segmentsFor(selected.model);
        if (segments.length > 1) {
          const current = this.effectiveEffort(selected);
          const idx = segments.indexOf(current);
          // The two-segment case is the legacy boolean On/Off control: both
          // arrows flip it. With more segments (efforts), ←/→ step.
          let next: number;
          if (segments.length === 2) {
            next = idx === 0 ? 1 : 0;
          } else {
            const delta = matchesKey(data, Key.left) ? -1 : 1;
            next = Math.max(0, Math.min(segments.length - 1, idx + delta));
          }
          if (next !== idx) {
            const target = segments[next];
            if (target !== undefined) this.thinkingOverrides.set(selected.alias, target);
          }
        }
      }
      return;
    }

    if (matchesKey(data, Key.enter)) {
      const selected = this.selectedChoice();
      if (selected === undefined) return;
      this.commitChoice(selected);
      return;
    }

    if (matchesKey(data, Key.alt('s')) && this.opts.onSessionOnlySelect !== undefined) {
      const selected = this.selectedChoice();
      if (selected === undefined) return;
      this.opts.onSessionOnlySelect({
        alias: selected.alias,
        thinking: commitEffort(selected, this.effectiveEffort(selected)),
      });
    }
  }

  private ensureSelectedRowVisible(): void {
    const index = this.selectedRowIndex();
    this.ensureBodyVisible(index, index + 1);
  }

  // ── Mouse ─────────────────────────────────────────────────────────

  protected override handlePartMouse(
    part: DockPart,
    event: TuiMouseEvent,
  ): TuiMouseEventResult | undefined {
    if (!this.focused) return this.panelMouse.handoff(event);
    if (this.layout === undefined && event.type === 'wheel') {
      return this.handleWheelPaging(event);
    }
    if (part === 'body') return this.handleBodyMouse(event, this.focused, 0);
    if (part === 'foot') return this.handleFootMouse(event, this.focused, 0);
    return undefined;
  }

  /**
   * Wheel paging for the inline picker. Docked, the body's scroll view takes
   * the wheel before this dialog sees it, so paging is only the regular-mode
   * gesture.
   */
  handleWheelPaging(event: TuiMouseEvent): TuiMouseEventResult {
    const direction = this.panelMouse.wheel(event);
    if (direction === 0 || this.list.view().page.pageCount <= 1) return { handled: true };
    const before = this.selectedRowIndex();
    if (direction < 0) this.list.pageUp();
    else this.list.pageDown();
    return { handled: true, render: this.selectedRowIndex() !== before };
  }

  handleBodyMouse(
    event: TuiMouseEvent,
    _focused: boolean,
    _shownAt: number,
  ): TuiMouseEventResult | undefined {
    // Docked, the body's scroll view sits above this view and takes the wheel;
    // consuming it here would page a list that renders unpaged and swallow the
    // notch before the scroll view could see it.
    if (this.layout !== undefined && event.type === 'wheel') return undefined;
    return this.mouse.handleMouse(event);
  }

  handleFootMouse(
    event: TuiMouseEvent,
    _focused: boolean,
    _shownAt: number,
  ): TuiMouseEventResult | undefined {
    if (event.type === 'wheel') return undefined;
    if (this.opts.thinkingControl === false || this.thinkingRegions.length === 0) return undefined;
    if (this.selectedChoice() === undefined) return undefined;

    const handoff = this.panelMouse.handoff(event);
    if (handoff !== undefined) return handoff;

    if (event.type === 'move') {
      const segment = regionAt(this.thinkingRegions, event);
      if (segment === undefined) return undefined;
      return { handled: true, render: this.selectThinkingSegment(segment.index) };
    }
    if (event.button !== 'left') return undefined;
    const segment = regionAt(this.thinkingRegions, event);
    if (segment === undefined) return undefined;
    if (event.type === 'press') {
      return { handled: true, render: this.selectThinkingSegment(segment.index) };
    }
    if (event.type === 'click' && !this.panelMouse.settling(event)) {
      this.selectThinkingSegment(segment.index);
      return { handled: true, render: true };
    }
    return { handled: true };
  }

  /**
   * Highlight one effort segment without committing the model: the click
   * chooses the effort the Enter key would apply, not the selection itself.
   */
  private selectThinkingSegment(index: number): boolean {
    const selected = this.selectedChoice();
    if (selected === undefined) return false;
    const segments = segmentsFor(selected.model);
    const target = segments[index];
    if (target === undefined) return false;
    if (this.effectiveEffort(selected) === target) return false;
    this.thinkingOverrides.set(selected.alias, target);
    return true;
  }

  // ── Render ────────────────────────────────────────────────────────

  protected renderPart(part: DockPart, width: number): string[] {
    switch (part) {
      case 'head':
        return this.renderHeadLines(width);
      case 'body':
        return this.renderBodyLines(width, this.layout !== undefined);
      case 'foot':
        return this.renderFootLines(width, this.layout !== undefined);
    }
  }

  renderHeadLines(width: number, extraBelowHeader?: readonly string[]): string[] {
    const searchable = this.opts.searchable === true;
    const view = this.list.view();

    const titleSuffix =
      searchable && view.query.length === 0
        ? currentTheme.fg('textMuted', `  ${t('tui.dialogs.modelSelector.searchHint')}`)
        : '';

    // "type to search" already lives in the title suffix, so the hint only
    // surfaces the backspace shortcut once a query is active.
    const hintParts: string[] = [];
    if (this.opts.providerSwitchHint) hintParts.push(t('tui.dialogs.modelSelector.hintTab'));
    hintParts.push(t('tui.dialogs.modelSelector.hintNavigate'));
    if (searchable && view.query.length > 0)
      hintParts.push(t('tui.dialogs.modelSelector.hintBackspace'));
    hintParts.push(t('tui.dialogs.modelSelector.hintSelect'));
    if (this.opts.onSessionOnlySelect !== undefined)
      hintParts.push(t('tui.dialogs.modelSelector.hintSessionOnly'));
    hintParts.push(t('tui.dialogs.modelSelector.hintCancel'));

    const lines: string[] = [
      currentTheme.fg('primary', '─'.repeat(width)),
      currentTheme.boldFg(
        'primary',
        this.opts.title ?? ` ${t('tui.dialogs.modelSelector.title')}`,
      ) + titleSuffix,
      currentTheme.fg('textMuted', ' ' + hintParts.join(' · ')),
    ];
    if (this.opts.warning !== undefined) {
      for (const line of wrapTextWithAnsi(this.opts.warning, Math.max(1, width - 1))) {
        lines.push(currentTheme.fg('warning', ` ${line}`));
      }
    }
    lines.push('');
    if (extraBelowHeader !== undefined) {
      lines.push(...extraBelowHeader);
    }
    if (searchable && view.query.length > 0) {
      lines.push(
        currentTheme.fg('primary', ` ${t('tui.dialogs.modelSelector.searchLabel')}`) +
          currentTheme.fg('text', view.query),
      );
    }
    return finishDialogLines(lines, width, this.focused);
  }

  renderBodyLines(width: number, unpaged: boolean): string[] {
    const view = this.list.view();
    if (view.items.length === 0) {
      this.mouse.setRegions([]);
      const emptyLines = [currentTheme.fg('textMuted', '   ' + t('tui.dialogs.modelSelector.noMatches'))];
      if (unpaged) {
        while (emptyLines.length < this.minBodyRows) emptyLines.push('');
      }
      return finishDialogLines(emptyLines, width, this.focused);
    }

    const start = unpaged ? 0 : view.page.start;
    const end = unpaged ? view.items.length : view.page.end;

    // Column width for model names so the provider column lines up. Capped so
    // the provider + "← current" marker still fit on normal terminal widths.
    const nameCap = Math.max(8, Math.floor(width * 0.5));
    let nameWidth = 0;
    for (let i = start; i < end; i++) {
      const choice = view.items[i];
      if (choice !== undefined) nameWidth = Math.max(nameWidth, visibleWidth(choice.name));
    }
    nameWidth = Math.min(nameWidth, nameCap);

    const lines: string[] = [];
    const regions: ListRowRegion[] = [];
    for (let i = start; i < end; i++) {
      const choice = view.items[i];
      if (choice === undefined) continue;
      const isSelected = i === view.selectedIndex;
      const isCurrent = choice.alias === this.opts.currentValue;
      const pointer = isSelected ? SELECT_POINTER : ' ';
      const truncatedName = truncateToWidth(choice.name, nameWidth, '…');
      const namePad = ' '.repeat(Math.max(0, nameWidth - visibleWidth(truncatedName)));
      let line = currentTheme.fg(isSelected ? 'primary' : 'textDim', `  ${pointer} `);
      line +=
        (isSelected
          ? currentTheme.boldFg('primary', truncatedName)
          : currentTheme.fg('text', truncatedName)) + namePad;
      line += '  ' + currentTheme.fg('textMuted', choice.provider);
      if (isCurrent) {
        line += ' ' + currentTheme.fg('success', getCurrentMark());
      }
      const row = lines.length;
      lines.push(line);
      regions.push({ start: row, end: lines.length, index: i });
    }
    this.mouse.setRegions(regions);
    if (unpaged) {
      while (lines.length < this.minBodyRows) lines.push('');
    }
    return finishDialogLines(lines, width, this.focused);
  }

  renderFootLines(width: number, unpaged: boolean): string[] {
    const view = this.list.view();
    const totalCount = Object.keys(this.opts.models).length;
    const lines: string[] = [];

    if (view.query.length > 0) {
      lines.push('');
      lines.push(
        currentTheme.fg(
          'textMuted',
          ` ${t('tui.dialogs.modelSelector.count', { matches: view.items.length, total: totalCount })}`,
        ),
      );
    } else if (!unpaged) {
      const below = view.items.length - view.page.end;
      if (below > 0) {
        lines.push('');
        lines.push(
          currentTheme.fg('textMuted', ` ${t('tui.dialogs.modelSelector.more', { count: below })}`),
        );
      }
    }

    lines.push('');
    const selected = this.selectedChoice();
    if (selected !== undefined && this.opts.thinkingControl !== false) {
      const canSwitch = segmentsFor(selected.model).length > 1;
      const thinkingHeader = canSwitch
        ? t('tui.dialogs.modelSelector.thinkingSwitchable')
        : t('tui.dialogs.modelSelector.thinking');
      lines.push(currentTheme.fg('textMuted', thinkingHeader));
      const control = this.renderThinkingControl(selected, lines.length);
      this.thinkingRegions = canSwitch ? control.regions : [];
      lines.push(control.line);
      // The description row is reserved even when this model has none, so the
      // dialog height does not jump as the pointer crosses models.
      if (this.hasEffortDescriptions()) {
        lines.push(
          control.description !== undefined && control.description.length > 0
            ? currentTheme.fg('textMuted', ` ${control.description}`)
            : '',
        );
      }
      lines.push('');
    } else {
      this.thinkingRegions = [];
    }
    lines.push(currentTheme.fg('primary', '─'.repeat(width)));
    return finishDialogLines(lines, width, this.focused);
  }

  private hasEffortDescriptions(): boolean {
    return (
      this.opts.effortDescriptions !== undefined &&
      Object.keys(this.opts.effortDescriptions).length > 0
    );
  }

  private selectedChoice(): ModelChoice | undefined {
    return this.list.selected();
  }

  private renderThinkingControl(choice: ModelChoice, row: number): ThinkingControl {
    const segment = (label: string, active: boolean): string =>
      active
        ? currentTheme.boldFg('primary', `[ ${label} ]`)
        : currentTheme.fg('text', `  ${label}  `);
    // The whole segment is muted, suffix included, so the disabled side reads
    // as a single greyed-out control rather than a selectable option.
    const unavailable = (label: string): string =>
      currentTheme.fg('textMuted', `  ${label} (${t('tui.dialogs.modelSelector.unsupported')})  `);

    // Non-effort always-on / unsupported models keep the original On/Off layout
    // so the control never shifts while moving across legacy models.
    const efforts = effortsOf(choice.model);
    const availability = thinkingAvailabilityKind(choice.model);
    if (efforts.length === 0 && availability === 'always-on') {
      return {
        line: `  ${segment(t('tui.dialogs.modelSelector.on'), true)} ${unavailable(t('tui.dialogs.modelSelector.off'))}`,
        regions: [],
      };
    }
    if (efforts.length === 0 && availability === 'unsupported') {
      return {
        line: `  ${unavailable(t('tui.dialogs.modelSelector.on'))} ${segment(t('tui.dialogs.modelSelector.off'), true)}`,
        regions: [],
      };
    }

    const segments = segmentsFor(choice.model);
    const active = this.effectiveEffort(choice);
    const rendered = segments.map((effort) => segment(effortLabel(effort), effort === active));
    const regions: ListRowRegion[] = [];
    let column = 2;
    for (let index = 0; index < rendered.length; index++) {
      const segment = rendered[index];
      if (segment === undefined) continue;
      const width = visibleWidth(segment);
      regions.push({ start: row, end: row + 1, columnStart: column, columnEnd: column + width, index });
      column += width + 2;
    }
    // The descriptions belong to the model the session currently uses; showing
    // them while another provider is highlighted would describe efforts the
    // highlighted model does not have.
    const description =
      choice.alias === this.opts.currentValue ? this.opts.effortDescriptions?.[active] : undefined;
    return { line: `  ${rendered.join('  ')}`, description, regions };
  }
}
