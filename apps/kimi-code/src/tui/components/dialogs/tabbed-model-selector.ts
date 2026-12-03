/**
 * TabbedModelSelectorComponent — a thin wrapper around ModelSelectorComponent
 * that splits the model list into per-provider tabs.
 *
 * Tabs are derived from the `models` passed at construction time:
 *   ['all', ...uniqueProviderIds]   (insertion order, deduplicated)
 *
 * Each tab owns its own inner ModelSelectorComponent built from the filtered
 * subset of models. ↑/↓/Enter/Esc/←/→ (thinking) and typing (filter) are
 * forwarded to the active inner selector; Tab / Shift-Tab cycle between tabs.
 *
 * The active tab is highlighted with a filled background (matching the
 * AskUserQuestion dialog's tab strip) — see .agents/skills/write-tui/DESIGN.md.
 *
 * Docked (fullscreen) it is a `DockSection`: the strip is the head, the active
 * tab's list scrolls as the body, and the strip answers the pointer — click a
 * tab, or turn the wheel over the strip to step it.
 */

import type { ModelAlias } from '@moonshot-ai/kimi-code-sdk';
import {
  Key,
  matchesKey,
  type Focusable,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';

import { t } from '#/i18n';
import { DockSection, type DockLayout, type DockPart } from '#/tui/components/chrome/dock-section';
import { currentTheme } from '#/tui/theme';
import { DialogMouse } from '#/tui/utils/mouse';
import { layoutTabStrip, type TabStripSpan } from '#/tui/utils/tab-strip';

import {
  ModelSelectorComponent,
  providerDisplayName,
  type ModelSelection,
  type ModelSelectorOptions,
  type ProviderNames,
} from './model-selector';

const ALL_TAB_ID = 'all';
function getAllTabLabel(): string {
  return t('tui.dialogs.tabbedModelSelector.allTab');
}

export interface TabbedModelSelectorOptions {
  readonly models: Record<string, ModelAlias>;
  readonly providers?: ProviderNames;
  readonly currentValue: string;
  readonly selectedValue?: string;
  readonly currentThinkingEffort: string;
  /** Forwarded to each inner selector; overrides the default ' Select a model'
   * title line. */
  readonly title?: string;
  /** When set, the tab for this provider id is initially active instead of the
   * tab derived from `currentValue`. */
  readonly initialTabId?: string;
  /** Docked layout, forwarded to the section (fullscreen only). */
  readonly layout?: DockLayout;
  /** When set, warning-colored lines are rendered directly below the key-hint
   * line, wrapping as needed (e.g. the mid-conversation switch cost notice). */
  readonly warning?: string;
  /** Forwarded to each inner selector; set to false to hide the Thinking
   * footer and disable ←/→ effort switching. */
  readonly thinkingControl?: boolean;
  readonly onSelect: (selection: ModelSelection) => void;
  /** Forwarded to each inner selector; when set, Alt+S applies the choice to
   * the current session only without persisting it as the default. */
  readonly onSessionOnlySelect?: (selection: ModelSelection) => void;
  readonly onCancel: () => void;
}

interface ModelTab {
  readonly id: string;
  readonly label: string;
  readonly selector: ModelSelectorComponent;
}

export class TabbedModelSelectorComponent extends DockSection implements Focusable {
  private hasFocus = false;
  private readonly tabs: readonly ModelTab[];
  private activeIndex: number;
  private readonly panelMouse = new DialogMouse(() => this.hasFocus);

  /** Where the last head render put the strip, and where its tabs sit. */
  private tabStripRow = -1;
  private tabSpans: readonly TabStripSpan[] = [];

  /** Focus belongs to the active tab, so it has to be handed down on every change. */
  get focused(): boolean {
    return this.hasFocus;
  }

  set focused(value: boolean) {
    this.hasFocus = value;
    this.syncFocusToActive();
  }

  constructor(readonly opts: TabbedModelSelectorOptions) {
    super(opts.layout);
    this.tabs = buildTabs(opts);

    // Default to the "All" tab. Only an explicit initialTabId (e.g. the
    // provider just added via /provider) opens on a specific provider tab —
    // the current model is still highlighted inside whichever tab is active.
    const initialTabIdx = opts.initialTabId
      ? this.tabs.findIndex((tab) => tab.id === opts.initialTabId)
      : -1;
    this.activeIndex = Math.max(initialTabIdx, 0);
    this.syncFocusToActive();
    this.ensureActiveSelectionVisible();
  }

  handleInput(data: string): void {
    if (this.tabs.length > 1) {
      if (matchesKey(data, Key.tab)) {
        this.switchToTab((this.activeIndex + 1) % this.tabs.length);
        return;
      }
      if (matchesKey(data, Key.shift('tab'))) {
        this.switchToTab((this.activeIndex - 1 + this.tabs.length) % this.tabs.length);
        return;
      }
    }
    const active = this.tabs[this.activeIndex];
    if (active === undefined) return;
    active.selector.handleInput(data);
    this.ensureActiveSelectionVisible();
  }

  protected override handlePartMouse(
    part: DockPart,
    event: TuiMouseEvent,
  ): TuiMouseEventResult | undefined {
    if (!this.hasFocus) return this.panelMouse.handoff(event);
    const active = this.tabs[this.activeIndex];
    if (active === undefined) return undefined;

    if (this.layout === undefined && event.type === 'wheel') {
      return active.selector.handleWheelPaging(event);
    }

    if (part === 'head') {
      if (this.tabs.length <= 1) return undefined;
      if (event.type === 'wheel' && event.y === this.tabStripRow && event.wheelDelta !== undefined) {
        if (event.wheelDelta === 0) return { handled: true };
        const next =
          (this.activeIndex + (event.wheelDelta > 0 ? 1 : -1) + this.tabs.length) %
          this.tabs.length;
        if (next === this.activeIndex) return { handled: true, render: false };
        this.switchToTab(next);
        return { handled: true, render: true };
      }
      if (event.type !== 'press' && event.type !== 'click') return undefined;
      if (event.y !== this.tabStripRow) return undefined;
      if (event.button !== 'left') return undefined;
      const span = this.tabSpans.find(
        (candidate) => event.x >= candidate.start && event.x < candidate.end,
      );
      if (span === undefined) return undefined;
      if (span.index !== this.activeIndex) this.switchToTab(span.index);
      return { handled: true, render: true };
    }

    if (part === 'body') {
      return active.selector.handleBodyMouse(event, this.hasFocus, 0);
    }

    if (part === 'foot') {
      return active.selector.handleFootMouse(event, this.hasFocus, 0);
    }

    return undefined;
  }

  protected renderPart(part: DockPart, width: number): string[] {
    const active = this.tabs[this.activeIndex];
    if (active === undefined) return [];
    const unpaged = this.layout !== undefined;

    switch (part) {
      case 'head': {
        if (this.tabs.length <= 1) {
          this.tabStripRow = -1;
          this.tabSpans = [];
          return active.selector.renderHeadLines(width);
        }
        // Layout: divider, title, hint, optional warning, blank, tab strip,
        // blank, then (with a query) the search line.
        const strip = layoutTabStrip({
          labels: this.tabs.map((tab) => tab.label),
          activeIndex: this.activeIndex,
          width,
          colors: currentTheme.palette,
        });
        const head = active.selector.renderHeadLines(width, [strip.text, '']);
        this.tabStripRow = head.length - (active.selector.hasSearchQuery() ? 3 : 2);
        this.tabSpans = strip.spans;
        return head;
      }
      case 'body':
        return active.selector.renderBodyLines(width, unpaged);
      case 'foot':
        return active.selector.renderFootLines(width, unpaged);
    }
  }

  override invalidate(): void {
    super.invalidate();
    for (const tab of this.tabs) {
      tab.selector.invalidate();
    }
  }

  private switchToTab(nextIndex: number): void {
    this.activeIndex = nextIndex;
    this.syncFocusToActive();
    this.scrollBodyToTop();
    this.ensureActiveSelectionVisible();
  }

  private ensureActiveSelectionVisible(): void {
    const active = this.tabs[this.activeIndex];
    if (active === undefined) return;
    const index = active.selector.selectedRowIndex();
    this.ensureBodyVisible(index, index + 1);
  }

  private syncFocusToActive(): void {
    for (let i = 0; i < this.tabs.length; i++) {
      const tab = this.tabs[i]!;
      tab.selector.focused = this.hasFocus && i === this.activeIndex;
    }
  }
}

function buildTabs(opts: TabbedModelSelectorOptions): readonly ModelTab[] {
  const entries = Object.entries(opts.models);
  const minBodyRows =
    opts.layout !== undefined ? Math.min(opts.layout.maxBodyRows, entries.length) : undefined;
  const providerIds: string[] = [];
  const seen = new Set<string>();
  for (const [, model] of entries) {
    const provider = model.provider;
    if (!seen.has(provider)) {
      seen.add(provider);
      providerIds.push(provider);
    }
  }

  const tabs: ModelTab[] = [
    {
      id: ALL_TAB_ID,
      label: getAllTabLabel(),
      selector: makeSelector(opts, opts.models, minBodyRows),
    },
  ];
  for (const providerId of providerIds) {
    const subset: Record<string, ModelAlias> = {};
    for (const [alias, model] of entries) {
      if (model.provider === providerId) subset[alias] = model;
    }
    tabs.push({
      id: providerId,
      label: providerDisplayName(providerId, opts.providers),
      selector: makeSelector(opts, subset, minBodyRows),
    });
  }
  return tabs;
}

function makeSelector(
  opts: TabbedModelSelectorOptions,
  subset: Record<string, ModelAlias>,
  minBodyRows: number | undefined,
): ModelSelectorComponent {
  const candidate = opts.selectedValue ?? opts.currentValue;
  const selectedValue = subset[candidate] !== undefined ? candidate : undefined;
  const inner: ModelSelectorOptions = {
    models: subset,
    providers: opts.providers,
    currentValue: opts.currentValue,
    selectedValue,
    currentThinkingEffort: opts.currentThinkingEffort,
    title: opts.title,
    searchable: true,
    minBodyRows,
    providerSwitchHint: true,
    warning: opts.warning,
    thinkingControl: opts.thinkingControl,
    onSelect: opts.onSelect,
    onSessionOnlySelect: opts.onSessionOnlySelect,
    onCancel: opts.onCancel,
  };
  return new ModelSelectorComponent(inner);
}
