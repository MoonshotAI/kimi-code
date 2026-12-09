import type {
  CapabilityStatus,
  PluginInfo,
  PluginMcpServerInfo,
  PluginSummary,
} from '@moonshot-ai/kimi-code-sdk';
import {
  Container,
  Input,
  Key,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  type Focusable,
  type TuiMouseDispatchResult,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import chalk from 'chalk';

import { t } from '#/i18n';
import { SELECT_POINTER } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';
import type { ColorPalette } from '#/tui/theme/colors';
import { DialogMouse, mouseDispatch, regionAt, type ListRowRegion } from '#/tui/utils/mouse';
import { centeredWindow, centeredWindowByLines } from '#/tui/utils/paging';
import { formatPluginSourceLabel, pluginTrustLabel } from '#/tui/utils/plugin-source-label';
import { printableChar } from '#/tui/utils/printable-key';
import { layoutTabStrip, type TabStripSpan } from '#/tui/utils/tab-strip';
import { wrapText as wrapOverviewDescription } from '#/tui/utils/wrap-text';
import {
  computeUpdateStatus,
  marketplaceEntryVisibleOnHost,
  type PluginMarketplaceEntry,
} from '#/utils/plugin-marketplace';

import { ChoicePickerComponent } from './choice-picker';

const MCP_SERVER_PREFIX = 'mcp:';

const REMOVE_CONFIRM_CANCEL = 'cancel';
const REMOVE_CONFIRM_REMOVE = 'remove';
const INSTALL_TRUST_EXIT = 'exit';
const INSTALL_TRUST_TRUST = 'trust';
const ELLIPSIS = '…';

// Hardcoded Web Bridge promotion: a built-in fallback shown only while the
// marketplace catalog is loading, unreachable, or predates the real
// `kimi-webbridge` entry. Selecting it opens the install page in the browser;
// once the catalog carries the real entry, that row wins and installs
// normally.
const WEB_BRIDGE_URL = 'https://www.kimi.com/features/webbridge#local-agent';
// The description is read lazily on the render path so the locale applied at
// runtime (not the one detected at import time) is used.
const WEB_BRIDGE_ENTRY: PluginMarketplaceEntry = {
  id: 'kimi-webbridge',
  displayName: 'Kimi Browser Extension',
  source: WEB_BRIDGE_URL,
  tier: 'official',
  homepage: WEB_BRIDGE_URL,
  get description(): string {
    return webBridgeDescription();
  },
};

function webBridgeDescription(): string {
  return t('tui.dialogs.pluginsSelector.webBridgeDescription');
}

// Only the hardcoded pinned row should open the WebBridge install page. Match
// by reference (not id) so a catalog entry on another tab that happens to
// reuse the same id still installs normally instead of being hijacked.
function isPinnedWebBridgeEntry(entry: PluginMarketplaceEntry): boolean {
  return entry === WEB_BRIDGE_ENTRY;
}

interface PluginsOverviewItem {
  readonly value: string;
  readonly kind: 'plugin' | 'action';
  readonly label: string;
  /** Internal status token used for styling logic (kept in English). */
  readonly status?: string;
  /** Translated status label shown to the user. */
  readonly statusLabel?: string;
  readonly description: string;
}

export type PluginMcpSelection =
  | {
      readonly kind: 'toggle';
      readonly pluginId: string;
      readonly server: string;
      readonly enabled: boolean;
    }
  | { readonly kind: 'back'; readonly pluginId: string };

export interface PluginMcpSelectorOptions {
  readonly info: PluginInfo;
  readonly selectedServer?: string;
  readonly serverHint?: {
    readonly server: string;
    readonly text: string;
  };
  readonly onSelect: (selection: PluginMcpSelection) => void;
  readonly onCancel: () => void;
  /**
   * Terminal height, when the host can supply it. Every MCP server renders
   * (label + wrapped description), so a plugin with many servers pushes the
   * Actions section off a short terminal; with a height the visible items
   * are a line-budgeted window centered on the selection instead. Absent,
   * or when everything fits, the full list renders as before.
   */
  readonly terminalRows?: () => number;
}

export class PluginMcpSelectorComponent extends Container implements Focusable {
  focused = false;

  private readonly opts: PluginMcpSelectorOptions;
  private readonly items: readonly PluginsOverviewItem[];
  private selectedIndex = 0;

  constructor(opts: PluginMcpSelectorOptions) {
    super();
    this.opts = opts;
    this.items = buildMcpItems(opts.info);
    const selectedIndex = this.items.findIndex(
      (item) => item.value === `${MCP_SERVER_PREFIX}${opts.selectedServer}`,
    );
    this.selectedIndex = Math.max(0, selectedIndex);
  }

  handleInput(data: string): void {
    if (matchesKey(data, Key.escape)) {
      this.opts.onCancel();
      return;
    }
    if (matchesKey(data, Key.up)) {
      this.selectedIndex = Math.max(0, this.selectedIndex - 1);
      return;
    }
    if (matchesKey(data, Key.down)) {
      this.selectedIndex = Math.min(this.items.length - 1, this.selectedIndex + 1);
      return;
    }
    if (matchesKey(data, Key.enter) || matchesKey(data, Key.space) || printableChar(data) === ' ') {
      const chosen = this.items[this.selectedIndex];
      if (chosen === undefined) return;
      if (chosen.value === 'back') {
        this.opts.onSelect({ kind: 'back', pluginId: this.opts.info.id });
        return;
      }
      const serverName = mcpItemServerName(chosen);
      if (serverName === undefined) return;
      const server = this.opts.info.mcpServers.find((item) => item.name === serverName);
      if (server === undefined || this.opts.info.managed === true) return;
      this.opts.onSelect({
        kind: 'toggle',
        pluginId: this.opts.info.id,
        server: server.name,
        enabled: !server.enabled,
      });
    }
  }

  override render(width: number): string[] {
    const { info } = this.opts;
    const colors = currentTheme.palette;
    const serverItems = this.items.filter((item) => item.kind === 'plugin');
    const hint =
      info.managed === true
        ? t('tui.dialogs.pluginsSelector.mcpNavHintManaged')
        : t('tui.dialogs.pluginsSelector.mcpNavHint');
    const itemLines = this.items.map((item, index) => this.renderItem(item, index, width));
    const serversSection = sectionLabel(
      t('tui.dialogs.pluginsSelector.mcpServersSection', {
        enabled: info.enabledMcpServerCount,
        total: info.mcpServerCount,
      }),
      colors,
    );
    const actionsSection = sectionLabel(t('tui.dialogs.pluginsSelector.actionsSection'), colors);
    const headerLines = [
      chalk.hex(colors.primary)('─'.repeat(width)),
      chalk
        .hex(colors.primary)
        .bold(` ${t('tui.dialogs.pluginsSelector.mcpServersTitle', { name: info.displayName })}`),
      mutedHintLine(hint, colors),
      '',
    ];

    // Full render: fixed chrome (9 lines) + every item (plus the empty-state
    // line when there are no servers). Short terminals get the windowed
    // render below instead of pushing Actions off-screen.
    const itemLineTotal = itemLines.reduce((sum, lines) => sum + lines.length, 0);
    const fullLineCount = 9 + itemLineTotal + (serverItems.length === 0 ? 1 : 0);
    const terminalRows = this.opts.terminalRows?.();
    const windowed =
      terminalRows !== undefined &&
      Number.isFinite(terminalRows) &&
      terminalRows > 0 &&
      fullLineCount > terminalRows;

    if (!windowed) {
      const lines: string[] = [...headerLines, serversSection];
      if (serverItems.length === 0) {
        lines.push(
          chalk.hex(colors.textMuted)(`  ${t('tui.dialogs.pluginsSelector.noMcpServers')}`),
        );
      } else {
        for (let i = 0; i < this.items.length; i++) {
          if (this.items[i]!.kind === 'plugin') lines.push(...itemLines[i]!);
        }
      }
      lines.push('', actionsSection);
      for (let i = 0; i < this.items.length; i++) {
        if (this.items[i]!.kind === 'action') lines.push(...itemLines[i]!);
      }
      lines.push('', chalk.hex(colors.primary)('─'.repeat(width)));
      return lines.map((line) => truncateToWidth(line, width, ELLIPSIS));
    }

    // Windowed: reserve the chrome (header, both section labels, blanks,
    // indicators, bottom border) and center the item window on the selection.
    const maxLines = Math.max(1, Math.floor(terminalRows) - 11);
    const view = centeredWindowByLines(
      itemLines.map((lines) => lines.length),
      this.selectedIndex,
      maxLines,
    );
    const lines: string[] = [...headerLines];
    if (view.start > 0) {
      lines.push(
        chalk.hex(colors.textMuted)(
          `  ${t('tui.dialogs.pluginsSelector.mcpMoreAbove', { count: String(view.start) })}`,
        ),
      );
    }
    let lastKind: PluginsOverviewItem['kind'] | undefined;
    for (let i = view.start; i < view.end; i++) {
      const item = this.items[i]!;
      if (item.kind !== lastKind) {
        if (lastKind !== undefined) lines.push('');
        lines.push(item.kind === 'plugin' ? serversSection : actionsSection);
        lastKind = item.kind;
      }
      lines.push(...itemLines[i]!);
    }
    if (view.end < this.items.length) {
      lines.push(
        chalk.hex(colors.textMuted)(
          `  ${t('tui.dialogs.pluginsSelector.mcpMoreBelow', {
            count: String(this.items.length - view.end),
          })}`,
        ),
      );
    }
    lines.push('', chalk.hex(colors.primary)('─'.repeat(width)));
    return lines.map((line) => truncateToWidth(line, width, ELLIPSIS));
  }

  private renderItem(item: PluginsOverviewItem, index: number, width: number): string[] {
    const colors = currentTheme.palette;
    const selected = index === this.selectedIndex;
    const pointer = selected ? SELECT_POINTER : ' ';
    const labelStyle = selected ? chalk.hex(colors.primary).bold : chalk.hex(colors.text);
    const prefix = chalk.hex(selected ? colors.primary : colors.textDim)(`  ${pointer} `);
    let line = prefix + labelStyle(item.label);
    if (item.status !== undefined && item.statusLabel !== undefined) {
      line += '  ' + statusStyle(item, colors)(item.statusLabel);
    }
    const serverName = mcpItemServerName(item);
    if (serverName !== undefined && this.opts.serverHint?.server === serverName) {
      line += '  ' + chalk.hex(colors.warning)(this.opts.serverHint.text);
    }
    const descriptionWidth = Math.max(1, width - 4);
    const lines = [line];
    for (const descLine of wrapOverviewDescription(item.description, descriptionWidth)) {
      lines.push(mutedHintLine(`    ${descLine}`, colors));
    }
    return lines;
  }
}

export type PluginRemoveConfirmResult = { readonly kind: 'confirm' } | { readonly kind: 'cancel' };

export interface PluginRemoveConfirmOptions {
  readonly id: string;
  readonly displayName: string;
  readonly onDone: (result: PluginRemoveConfirmResult) => void;
}

export class PluginRemoveConfirmComponent extends ChoicePickerComponent {
  constructor(opts: PluginRemoveConfirmOptions) {
    super({
      title: t('tui.dialogs.pluginsSelector.removeConfirmTitle', {
        name: opts.displayName,
        id: opts.id,
      }),
      hint: t('tui.dialogs.pluginsSelector.removeConfirmHint'),
      formatHint: mutedHintLine,
      options: [
        {
          value: REMOVE_CONFIRM_CANCEL,
          label: t('tui.dialogs.pluginsSelector.removeCancelLabel'),
          description: t('tui.dialogs.pluginsSelector.removeCancelDesc'),
        },
        {
          value: REMOVE_CONFIRM_REMOVE,
          label: t('tui.dialogs.pluginsSelector.removeConfirmLabel'),
          tone: 'danger',
          description: t('tui.dialogs.pluginsSelector.removeConfirmDesc'),
        },
      ],
      onSelect: (value) => {
        opts.onDone(value === REMOVE_CONFIRM_REMOVE ? { kind: 'confirm' } : { kind: 'cancel' });
      },
      onCancel: () => {
        opts.onDone({ kind: 'cancel' });
      },
    });
  }
}

export type PluginInstallTrustConfirmResult =
  | { readonly kind: 'confirm' }
  | { readonly kind: 'cancel' };

export interface PluginInstallTrustConfirmOptions {
  /** Plugin display name or source, shown in the title for identification. */
  readonly label: string;
  readonly onDone: (result: PluginInstallTrustConfirmResult) => void;
}

/**
 * Confirmation shown before installing a third-party (unofficial) plugin.
 * Defaults to "Exit" so the user must explicitly switch to "Trust and install"
 * to proceed with a plugin that Kimi has not reviewed.
 */
export class PluginInstallTrustConfirmComponent extends ChoicePickerComponent {
  constructor(opts: PluginInstallTrustConfirmOptions) {
    super({
      title: t('tui.dialogs.pluginsSelector.installTrustTitle', { label: opts.label }),
      hint: t('tui.dialogs.pluginsSelector.installTrustHint'),
      formatHint: mutedHintLine,
      notice: t('tui.dialogs.pluginsSelector.installTrustNotice'),
      noticeTone: 'warning',
      options: [
        {
          value: INSTALL_TRUST_EXIT,
          label: t('tui.dialogs.pluginsSelector.installTrustExitLabel'),
          description: t('tui.dialogs.pluginsSelector.installTrustExitDesc'),
        },
        {
          value: INSTALL_TRUST_TRUST,
          label: t('tui.dialogs.pluginsSelector.installTrustTrustLabel'),
          tone: 'danger',
          description: t('tui.dialogs.pluginsSelector.installTrustTrustDesc'),
        },
      ],
      onSelect: (value) => {
        opts.onDone(value === INSTALL_TRUST_TRUST ? { kind: 'confirm' } : { kind: 'cancel' });
      },
      onCancel: () => {
        opts.onDone({ kind: 'cancel' });
      },
    });
  }
}

export class PluginStopProcessesConfirmComponent extends ChoicePickerComponent {
  constructor(opts: { readonly label: string; readonly onDone: (confirmed: boolean) => void }) {
    super({
      title: t('tui.dialogs.pluginsSelector.stopProcessesTitle', { label: opts.label }),
      hint: t('tui.dialogs.pluginsSelector.stopProcessesHint'),
      formatHint: mutedHintLine,
      notice: t('tui.dialogs.pluginsSelector.stopProcessesNotice'),
      noticeTone: 'warning',
      spaceSelect: false,
      options: [
        {
          value: 'cancel',
          label: t('tui.dialogs.pluginsSelector.stopProcessesCancel'),
          description: t('tui.dialogs.pluginsSelector.stopProcessesCancelDesc'),
        },
        {
          value: 'confirm',
          label: t('tui.dialogs.pluginsSelector.stopProcessesConfirm'),
          tone: 'danger',
        },
      ],
      onSelect: (value) => {
        opts.onDone(value === 'confirm');
      },
      onCancel: () => {
        opts.onDone(false);
      },
    });
  }
}

function overviewPluginDescription(plugin: PluginSummary): string {
  const state =
    plugin.state === 'ok'
      ? ''
      : ` · ${t('tui.dialogs.pluginsSelector.pluginState', { state: plugin.state })}`;
  const skills = t(
    plugin.skillCount === 1
      ? 'tui.dialogs.pluginsSelector.skillCount_one'
      : 'tui.dialogs.pluginsSelector.skillCount_other',
    { count: plugin.skillCount },
  );
  const mcp =
    plugin.mcpServerCount > 0
      ? ` · ${t('tui.dialogs.pluginsSelector.mcpCount', {
          enabled: plugin.enabledMcpServerCount,
          total: plugin.mcpServerCount,
        })}`
      : '';
  const diagnostics = plugin.hasErrors
    ? ` · ${t('tui.dialogs.pluginsSelector.diagnosticsAvailable')}`
    : '';
  const source = ` · ${formatPluginSourceLabel(plugin)}`;
  const trust = ` · ${pluginTrustLabel(plugin)}`;
  return `${t('tui.dialogs.pluginsSelector.pluginId', { id: plugin.id })} · ${skills}${mcp}${source}${trust}${state}${diagnostics}`;
}

function pluginStatus(plugin: PluginSummary): string | undefined {
  if (plugin.state !== 'ok') return plugin.state;
  if (plugin.managed === true) return 'managed';
  return plugin.enabled ? 'enabled' : 'disabled';
}

function pluginStatusLabel(status: string): string {
  switch (status) {
    case 'enabled':
      return t('tui.dialogs.pluginsSelector.statusEnabled');
    case 'disabled':
      return t('tui.dialogs.pluginsSelector.statusDisabled');
    case 'managed':
      return t('tui.dialogs.pluginsSelector.statusManaged');
    default:
      return status;
  }
}

function marketplaceStatusStyle(status: string, colors: ColorPalette): (text: string) => string {
  // States recede, actions pop: "installed …" is a quiet fact (dim), while
  // "install …" (the available action) stays primary and "update …" stays a
  // warning — the two used to share near-identical green-ish treatments in
  // the same column and read as interchangeable.
  if (status.startsWith('update')) return chalk.hex(colors.warning);
  if (status.startsWith('installed')) return chalk.hex(colors.textDim);
  return chalk.hex(colors.primary);
}

/** Rounded single-line URL input box (DESIGN §9), shared by the marketplace
 * Custom tab and the unified plugins panel. */
function renderUrlInputBox(
  input: Input,
  focused: boolean,
  width: number,
  colors: ColorPalette,
): string[] {
  input.focused = focused;
  const border = (s: string): string => chalk.hex(colors.primary)(s);
  const boxWidth = Math.max(24, width - 2);
  const innerWidth = Math.max(10, boxWidth - 4);
  const inputLine = input.render(innerWidth)[0] ?? '';
  const rightPad = Math.max(0, innerWidth - visibleWidth(inputLine));
  return [
    ' ' + border('╭' + '─'.repeat(boxWidth - 2) + '╮'),
    ' ' + border('│') + '  ' + inputLine + ' '.repeat(rightPad) + border('│'),
    ' ' + border('╰' + '─'.repeat(boxWidth - 2) + '╯'),
  ];
}

// ===========================================================================
// Unified /plugins panel: Installed / Official / Curated / Custom tabs.
// ===========================================================================

export type PluginsPanelTabId = 'installed' | 'official' | 'third-party' | 'custom';

export type PluginsPanelSelection =
  | { readonly kind: 'toggle'; readonly id: string; readonly enabled: boolean }
  | { readonly kind: 'remove'; readonly id: string }
  | { readonly kind: 'mcp'; readonly id: string }
  | { readonly kind: 'details'; readonly id: string }
  | { readonly kind: 'reload' }
  | { readonly kind: 'install'; readonly entry: PluginMarketplaceEntry }
  | { readonly kind: 'install-source'; readonly source: string }
  | { readonly kind: 'open-url'; readonly url: string; readonly label: string };

export interface PluginsPanelOptions {
  installed: readonly PluginSummary[];
  readonly installedIds: ReadonlySet<string>;
  readonly capabilities?: readonly CapabilityStatus[];
  /**
   * False when the marketplace was explicitly replaced (slash-command
   * source or env override): built-in rows then stay out of the Official
   * tab entirely. Undefined means the default catalog.
   */
  readonly catalogIsDefault?: boolean;
  readonly initialTab?: PluginsPanelTabId;
  readonly selectedId?: string;
  readonly pluginHint?: { readonly id: string; readonly text: string };
  readonly terminalRows?: () => number;
  readonly onSelect: (selection: PluginsPanelSelection) => void;
  readonly onCancel: () => void;
  /** Called the first time the Official or Curated tab needs its catalog.
   * The host fetches the marketplace and calls setMarketplace / setMarketplaceError. */
  readonly onRequestMarketplace?: () => void;
}

type MarketState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | {
      readonly status: 'loaded';
      readonly entries: readonly PluginMarketplaceEntry[];
      readonly source: string;
    };

function getPluginsPanelTabs(): readonly { id: PluginsPanelTabId; label: string }[] {
  return [
    { id: 'installed', label: t('tui.dialogs.pluginsSelector.tabInstalled') },
    { id: 'official', label: t('tui.dialogs.pluginsSelector.tabOfficial') },
    { id: 'third-party', label: t('tui.dialogs.pluginsSelector.tabThirdParty') },
    { id: 'custom', label: t('tui.dialogs.pluginsSelector.tabCustom') },
  ];
}

const PLUGINS_PANEL_VISIBLE_CONTENT_LINES = 16;
const PLUGINS_PANEL_MAX_PANEL_LINES = 28;
const PLUGINS_PANEL_EXTERNAL_LINES = 2;
const PLUGINS_PANEL_DEFAULT_TERMINAL_ROWS = 30;

export class PluginsPanelComponent extends Container implements Focusable {
  focused = false;

  private readonly opts: PluginsPanelOptions;
  private readonly customInput = new Input();
  private readonly tabs: readonly { id: PluginsPanelTabId; label: string }[] =
    getPluginsPanelTabs();
  private activeTabIndex: number;
  private selectedIndex = 0;
  private listStart = 0;
  private market: MarketState = { status: 'idle' };
  private installing: string | undefined;

  /** Rows and tabs recorded by the last render, for pointer hits. */
  private readonly rowRegions: ListRowRegion[] = [];
  private tabRow: number | undefined;
  private tabSpans: readonly TabStripSpan[] = [];
  private readonly mouse = new DialogMouse(() => this.focused);

  constructor(opts: PluginsPanelOptions) {
    super();
    this.opts = opts;
    this.activeTabIndex = Math.max(
      0,
      this.tabs.findIndex((tab) => tab.id === (opts.initialTab ?? 'installed')),
    );
    if (opts.selectedId !== undefined && this.activeTab.id === 'installed') {
      const idx = opts.installed.findIndex((p) => p.id === opts.selectedId);
      if (idx >= 0) {
        this.selectedIndex = idx;
        this.listStart = idx;
      }
    }
    this.customInput.onSubmit = (value) => {
      const source = value.trim();
      if (source.length > 0) this.opts.onSelect({ kind: 'install-source', source });
    };
  }

  marketplaceStatus(): MarketState['status'] {
    return this.market.status;
  }

  setMarketplaceLoading(): void {
    this.market = { status: 'loading' };
  }

  setInstalled(plugins: readonly PluginSummary[]): void {
    this.opts.installed = plugins;
    this.selectedIndex = Math.min(this.selectedIndex, Math.max(0, plugins.length - 1));
    this.listStart = Math.min(this.listStart, Math.max(0, plugins.length - 1));
  }

  setMarketplace(entries: readonly PluginMarketplaceEntry[], source: string): void {
    this.market = { status: 'loaded', entries, source };
  }

  setMarketplaceError(message: string): void {
    this.market = { status: 'error', message };
  }

  setInstalling(label: string): void {
    this.installing = label;
    this.invalidate();
  }

  clearInstalling(): void {
    this.installing = undefined;
    this.invalidate();
  }

  private get activeTab(): { id: PluginsPanelTabId; label: string } {
    return this.tabs[this.activeTabIndex]!;
  }

  private get marketplaceEntries(): readonly PluginMarketplaceEntry[] {
    if (this.market.status !== 'loaded') return [];
    return this.market.entries
      .filter((entry) => marketplaceEntryVisibleOnHost(entry, 'cli', process.platform))
      .toSorted(
        (a, b) =>
          Number(this.isMarketplaceEntryInstalled(b)) - Number(this.isMarketplaceEntryInstalled(a)),
      );
  }

  private get installedVersions(): ReadonlyMap<string, string | undefined> {
    return new Map(this.opts.installed.map((plugin) => [plugin.id, plugin.version]));
  }

  private capabilityFor(id: string): CapabilityStatus | undefined {
    return this.opts.capabilities?.find((capability) => capability.id === id);
  }

  /** Capability state for a MARKETPLACE row: only our own injected rows
   * (flagged `builtIn` — a custom catalog cannot forge the flag) may show
   * capability status, matching how Enter routes them. */
  private capabilityForEntry(entry: PluginMarketplaceEntry): CapabilityStatus | undefined {
    return entry.builtIn === true ? this.capabilityFor(entry.id) : undefined;
  }

  private installedPluginId(entry: PluginMarketplaceEntry): string {
    return this.capabilityForEntry(entry)?.pluginId ?? entry.id;
  }

  private isMarketplaceEntryInstalled(entry: PluginMarketplaceEntry): boolean {
    return this.opts.installedIds.has(this.installedPluginId(entry));
  }

  private get officialEntries(): readonly PluginMarketplaceEntry[] {
    // While the catalog is loading or unreachable, the locally-known
    // capability rows still render and install — built-in runtime setup
    // must never be blocked by an unrelated catalog fetch.
    if (this.market.status !== 'loaded') {
      return this.pendingBuiltInEntries.some((entry) => entry.id === WEB_BRIDGE_ENTRY.id)
        ? this.pendingBuiltInEntries
        : [...this.pendingBuiltInEntries, WEB_BRIDGE_ENTRY];
    }
    // The real catalog entry wins when present (it installs the actual
    // plugin); the hardcoded promo row is only a fallback while the catalog
    // is loading, unreachable, or predates it — never a duplicate row.
    return this.officialCatalogEntries.some((entry) => entry.id === WEB_BRIDGE_ENTRY.id)
      ? this.officialCatalogEntries
      : [WEB_BRIDGE_ENTRY, ...this.officialCatalogEntries];
  }

  /** Capability rows synthesized from the engine's registry, independent of
   * the marketplace state; unsupported platforms hide them entirely. Only
   * the default catalog gets built-in rows — an explicitly overridden
   * marketplace must be able to fully replace the Official tab. */
  private get pendingBuiltInEntries(): readonly PluginMarketplaceEntry[] {
    if (this.opts.catalogIsDefault === false) return [];
    return (this.opts.capabilities ?? [])
      .filter((capability) => capability.supported)
      .map(capabilityMarketplaceEntry);
  }

  private get officialCatalogEntries(): readonly PluginMarketplaceEntry[] {
    return this.marketplaceEntries.filter((entry) => {
      if (entry.tier !== 'official') return false;
      return this.capabilityForEntry(entry)?.supported !== false;
    });
  }

  private get thirdPartyEntries(): readonly PluginMarketplaceEntry[] {
    // Anything not explicitly marked official lands here: `curated` entries plus
    // entries that omit `tier` (custom marketplaces often do). Without this,
    // untiered entries would be invisible in both marketplace tabs.
    return this.marketplaceEntries.filter((entry) => entry.tier !== 'official');
  }

  private requestMarketplaceIfNeeded(): void {
    // The Installed tab also needs the catalog to render update badges; only the
    // Custom tab (manual URL entry) can skip the fetch entirely.
    if (this.market.status === 'idle' && this.activeTab.id !== 'custom') {
      this.market = { status: 'loading' };
      this.opts.onRequestMarketplace?.();
    }
  }

  handleInput(data: string): void {
    if (matchesKey(data, Key.escape)) {
      this.opts.onCancel();
      return;
    }
    if (matchesKey(data, Key.tab)) {
      this.activeTabIndex = (this.activeTabIndex + 1) % this.tabs.length;
      this.selectedIndex = 0;
      this.listStart = 0;
      this.requestMarketplaceIfNeeded();
      return;
    }
    if (matchesKey(data, Key.shift('tab'))) {
      this.activeTabIndex = (this.activeTabIndex - 1 + this.tabs.length) % this.tabs.length;
      this.selectedIndex = 0;
      this.listStart = 0;
      this.requestMarketplaceIfNeeded();
      return;
    }
    switch (this.activeTab.id) {
      case 'installed':
        this.handleInstalledInput(data);
        return;
      case 'official':
      case 'third-party':
        this.handleMarketplaceInput(data);
        return;
      case 'custom':
        this.customInput.handleInput(data);
        return;
    }
  }

  private handleInstalledInput(data: string): void {
    const plugins = this.opts.installed;
    if (matchesKey(data, Key.up)) {
      this.moveListSelection(plugins.length, -1);
      return;
    }
    if (matchesKey(data, Key.down)) {
      this.moveListSelection(plugins.length, 1);
      return;
    }
    const plugin = plugins[this.selectedIndex];
    const ch = printableChar(data);
    // Decode Space for terminals that send printable keys via Kitty/CSI-u
    // sequences (e.g. VS Code's integrated terminal); `matchesKey(Key.space)`
    // alone misses those and the toggle silently stops working.
    if (matchesKey(data, Key.space) || ch === ' ') {
      if (plugin !== undefined && plugin.managed !== true) {
        this.opts.onSelect({ kind: 'toggle', id: plugin.id, enabled: !plugin.enabled });
      }
      return;
    }
    if (ch === 'd' || ch === 'D') {
      if (plugin !== undefined && plugin.managed !== true) {
        this.opts.onSelect({ kind: 'remove', id: plugin.id });
      }
      return;
    }
    if (ch === 'm' || ch === 'M') {
      if (plugin !== undefined) this.opts.onSelect({ kind: 'mcp', id: plugin.id });
      return;
    }
    if (ch === 'r' || ch === 'R') {
      this.opts.onSelect({ kind: 'reload' });
      return;
    }
    if (matchesKey(data, Key.enter)) {
      if (plugin === undefined) return;
      const update = this.installedUpdateStatus(plugin);
      if (update !== undefined) {
        this.opts.onSelect({ kind: 'install', entry: update.entry });
      } else {
        this.opts.onSelect({ kind: 'details', id: plugin.id });
      }
      return;
    }
    if (ch === 'i' || ch === 'I') {
      if (plugin !== undefined) this.opts.onSelect({ kind: 'details', id: plugin.id });
    }
  }

  private handleMarketplaceInput(data: string): void {
    const entries =
      this.activeTab.id === 'official' ? this.officialEntries : this.thirdPartyEntries;
    if (matchesKey(data, Key.up)) {
      this.moveListSelection(entries.length, -1);
      return;
    }
    if (matchesKey(data, Key.down)) {
      this.moveListSelection(entries.length, 1);
      return;
    }
    if (matchesKey(data, Key.enter)) {
      const entry = entries[this.selectedIndex];
      if (entry === undefined) return;
      if (isPinnedWebBridgeEntry(entry)) {
        this.opts.onSelect({ kind: 'open-url', url: WEB_BRIDGE_URL, label: entry.displayName });
        return;
      }
      this.opts.onSelect({ kind: 'install', entry });
    }
  }

  override handleMouse(event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
    return mouseDispatch(this, event, this.mouseEvent(event));
  }

  private mouseEvent(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const handoff = this.mouse.handoff(event);
    if (handoff !== undefined) return handoff;

    if (event.type === 'wheel') {
      const direction = this.mouse.wheel(event);
      if (direction === 0) return { handled: true };
      return { handled: true, render: this.stepSelection(direction) };
    }

    if (this.tabRow !== undefined && event.y === this.tabRow) {
      if (event.type !== 'press' && event.type !== 'click') return undefined;
      const span = this.tabSpans.find(
        (candidate) => event.x >= candidate.start && event.x < candidate.end,
      );
      if (span === undefined || span.index === this.activeTabIndex) return { handled: true };
      this.activeTabIndex = span.index;
      this.selectedIndex = 0;
      this.requestMarketplaceIfNeeded();
      return { handled: true, render: true };
    }

    const row = regionAt(this.rowRegions, event);
    if (event.type !== 'move' && event.button !== 'left') return undefined;
    if (row === undefined) return undefined;
    // A click selects the row the way ↑/↓ would. Acting on it stays on the
    // keyboard: a pointer landing on a row cannot mean "delete this plugin".
    if (event.type === 'click' || event.type === 'press' || event.type === 'move') {
      return { handled: true, render: this.selectIndex(row.index) };
    }
    return { handled: true };
  }

  private selectIndex(index: number): boolean {
    const last = Math.max(0, this.activeRowCount() - 1);
    const next = Math.max(0, Math.min(last, index));
    if (next === this.selectedIndex) return false;
    this.selectedIndex = next;
    return true;
  }

  private stepSelection(delta: number): boolean {
    return this.selectIndex(this.selectedIndex + delta);
  }

  private activeRowCount(): number {
    switch (this.activeTab.id) {
      case 'installed':
        return this.opts.installed.length;
      case 'official':
        return this.officialEntries.length;
      case 'third-party':
        return this.thirdPartyEntries.length;
      case 'custom':
        return 0;
    }
  }

  private moveListSelection(total: number, delta: number): void {
    this.selectedIndex = total === 0
      ? 0
      : Math.min(Math.max(0, this.selectedIndex + delta), total - 1);
  }

  private visibleListRange(rowLines: readonly number[], reservedLines: number): { start: number; end: number } {
    const total = rowLines.length;
    if (total === 0) {
      this.listStart = 0;
      return { start: 0, end: 0 };
    }
    const terminalRows = this.opts.terminalRows?.() ?? PLUGINS_PANEL_DEFAULT_TERMINAL_ROWS;
    const maxLines = Math.max(
      2,
      Math.min(PLUGINS_PANEL_VISIBLE_CONTENT_LINES, terminalRows - reservedLines),
    );
    const rangeFrom = (start: number): { start: number; end: number } => {
      let end = start;
      let lines = 0;
      while (end < total) {
        const nextLines = rowLines[end]!;
        if (end > start && lines + nextLines > maxLines) break;
        lines += nextLines;
        end++;
        if (lines >= maxLines) break;
      }
      return { start, end };
    };
    const fullRange = rangeFrom(0);
    if (fullRange.end === total) {
      this.listStart = 0;
      return fullRange;
    }
    // Centered on the selection (sized by how many items fit from the top),
    // then nudged forward until the selection is inside the fitted range —
    // variable row heights can make the centered guess end early.
    const approxCount = Math.max(1, fullRange.end - fullRange.start);
    let view = rangeFrom(centeredWindow(total, this.selectedIndex, approxCount).start);
    while (this.selectedIndex >= view.end && view.start < total - 1) {
      view = rangeFrom(view.start + 1);
    }
    if (this.selectedIndex < view.start) {
      view = rangeFrom(Math.max(0, this.selectedIndex));
    }
    this.listStart = view.start;
    return view;
  }

  override invalidate(): void {
    super.invalidate();
    this.customInput.invalidate();
  }

  override render(width: number): string[] {
    this.rowRegions.length = 0;
    this.tabRow = undefined;
    this.tabSpans = [];
    if (this.installing !== undefined) {
      return this.renderInstalling(width);
    }
    const colors = currentTheme.palette;
    const tab = this.activeTab.id;
    const hint =
      tab === 'installed'
        ? this.installedHint()
        : tab === 'custom'
          ? t('tui.dialogs.pluginsSelector.tabHintCustom')
          : t('tui.dialogs.pluginsSelector.tabHintMarketplace');
    const lines: string[] = [
      chalk.hex(colors.primary)('─'.repeat(width)),
      chalk.hex(colors.primary).bold(` ${t('tui.dialogs.pluginsSelector.panelTitle')}`),
      mutedHintLine(hint, colors),
      '',
    ];
    const strip = layoutTabStrip({
      labels: this.tabs.map((t) => t.label),
      activeIndex: this.activeTabIndex,
      width,
      colors,
    });
    this.tabRow = lines.length;
    this.tabSpans = strip.spans;
    lines.push(strip.text, '');

    if (tab === 'installed') this.renderInstalled(lines, width);
    else if (tab === 'official') this.renderOfficial(lines, width);
    else if (tab === 'third-party') this.renderThirdParty(lines, width);
    else this.renderCustom(lines, width);

    const terminalRows = this.opts.terminalRows?.() ?? PLUGINS_PANEL_DEFAULT_TERMINAL_ROWS;
    const targetLines = Math.min(
      PLUGINS_PANEL_MAX_PANEL_LINES,
      Math.max(0, terminalRows - PLUGINS_PANEL_EXTERNAL_LINES),
    );
    while (lines.length < targetLines - 1) lines.push('');
    lines.push(chalk.hex(colors.primary)('─'.repeat(width)));
    return lines.map((line) => truncateToWidth(line, width, ELLIPSIS));
  }

  private renderInstalled(lines: string[], width: number): void {
    const { installed } = this.opts;
    const colors = currentTheme.palette;
    const rows = installed.map((plugin, index) => this.renderInstalledRow(plugin, index, width));
    const reservedLines = lines.length + 3 + PLUGINS_PANEL_EXTERNAL_LINES;
    const view = this.visibleListRange(rows.map((row) => row.length), reservedLines);
    if (installed.length === 0) {
      lines.push(
        chalk.hex(colors.textMuted)(`  ${t('tui.dialogs.pluginsSelector.noPluginsInstalled')}`),
      );
    } else {
      for (let i = view.start; i < view.end; i++) {
        const start = lines.length;
        for (const line of rows[i]!) lines.push(line);
        this.rowRegions.push({ start, end: lines.length, index: i });
      }
    }
    lines.push('');
    const summary = view.start > 0 || view.end < installed.length
      ? ` ${this.selectedIndex + 1} / ${installed.length}`
      : ` ${installed.length}`;
    lines.push(
      mutedHintLine(
        ` ${t('tui.dialogs.pluginsSelector.countInstalled', { count: summary })}`,
        colors,
      ),
    );
  }

  private installedHint(): string {
    const plugin = this.opts.installed[this.selectedIndex];
    if (plugin?.managed === true) {
      return t('tui.dialogs.pluginsSelector.tabHintInstalledManaged');
    }
    const hasUpdate = plugin !== undefined && this.installedUpdateStatus(plugin) !== undefined;
    const enterAction = hasUpdate
      ? t('tui.dialogs.pluginsSelector.enterUpdate')
      : t('tui.dialogs.pluginsSelector.enterDetails');
    return t('tui.dialogs.pluginsSelector.tabHintInstalled', { enterAction });
  }

  private installedUpdateStatus(
    plugin: PluginSummary,
  ): { entry: PluginMarketplaceEntry; local: string; latest: string } | undefined {
    if (plugin.managed === true) return undefined;
    if (this.market.status !== 'loaded') return undefined;
    const entry = this.market.entries.find(
      (candidate) =>
        candidate.id === plugin.id ||
        (candidate.builtIn === true && this.capabilityForEntry(candidate)?.pluginId === plugin.id),
    );
    if (entry === undefined) return undefined;
    const status = computeUpdateStatus(entry.version, plugin.version, true);
    return status.kind === 'update'
      ? { entry, local: status.local, latest: status.latest }
      : undefined;
  }

  private renderInstalledRow(plugin: PluginSummary, index: number, width: number): string[] {
    const colors = currentTheme.palette;
    const selected = index === this.selectedIndex;
    const pointer = selected ? SELECT_POINTER : ' ';
    const labelStyle = selected ? chalk.hex(colors.primary).bold : chalk.hex(colors.text);
    const prefix = chalk.hex(selected ? colors.primary : colors.textDim)(`  ${pointer} `);
    const status = pluginStatus(plugin);
    const statusLabel = status === undefined ? undefined : pluginStatusLabel(status);
    const update = this.installedUpdateStatus(plugin);
    let line = prefix + labelStyle(plugin.displayName);
    if (status !== undefined && statusLabel !== undefined) {
      line +=
        '  ' +
        statusStyle(
          { kind: 'plugin', value: '', label: '', description: '', status },
          colors,
        )(statusLabel);
    }
    if (update !== undefined) {
      const badge = t('tui.dialogs.pluginsSelector.updateStatus', {
        local: update.local,
        latest: update.latest,
      });
      line += '  ' + marketplaceStatusStyle(`update ${update.local}`, colors)(badge);
    }
    if (this.opts.pluginHint?.id === plugin.id) {
      line += '  ' + chalk.hex(colors.warning)(this.opts.pluginHint.text);
    }
    const descWidth = Math.max(1, width - 4);
    const out = [line];
    for (const descLine of wrapOverviewDescription(overviewPluginDescription(plugin), descWidth)) {
      out.push(mutedHintLine(`    ${descLine}`, colors));
    }
    return out;
  }

  private renderMarketplaceTab(
    lines: string[],
    width: number,
    entries: readonly PluginMarketplaceEntry[],
    indexOffset = 0,
    // Counts (installed/available footer) are computed over this list:
    // the Official tab renders the pinned promo as a row but excludes it
    // from the catalog counts, matching its pre-catalog semantics.
    entriesForCount: readonly PluginMarketplaceEntry[] = entries,
  ): void {
    const colors = currentTheme.palette;
    if (this.market.status === 'loading' || this.market.status === 'idle') {
      lines.push(
        chalk.hex(colors.textMuted)(`  ${t('tui.dialogs.pluginsSelector.loadingMarketplace')}`),
      );
      return;
    }
    if (this.market.status === 'error') {
      lines.push(
        chalk.hex(colors.warning)(
          `  ${t('tui.dialogs.pluginsSelector.marketplaceUnavailable', { message: this.market.message })}`,
        ),
      );
      lines.push(mutedHintLine(`  ${t('tui.dialogs.pluginsSelector.useCustomTabHint')}`, colors));
      return;
    }
    const rows = entries.map((entry, index) => this.renderMarketplaceRow(entry, index, width));
    const reservedLines = lines.length + 3 +
      (this.market.status === 'loaded' ? 1 : 0) + PLUGINS_PANEL_EXTERNAL_LINES;
    const view = this.visibleListRange(rows.map((row) => row.length), reservedLines);
    if (entries.length === 0) {
      lines.push(
        chalk.hex(colors.textMuted)(`  ${t('tui.dialogs.pluginsSelector.noPluginsFound')}`),
      );
    } else {
      for (let i = view.start; i < view.end; i++) {
        const start = lines.length;
        for (const line of rows[i]!) lines.push(line);
        this.rowRegions.push({ start, end: lines.length, index: i + indexOffset });
      }
    }
    const installedCount = entriesForCount.filter((entry) =>
      this.isMarketplaceEntryInstalled(entry),
    ).length;
    lines.push('');
    lines.push(
      mutedHintLine(
        ` ${t('tui.dialogs.pluginsSelector.marketplaceCount', {
          installed: installedCount,
          available: entriesForCount.length - installedCount,
        })}`,
        colors,
      ),
    );
    lines.push(
      mutedHintLine(
        ` ${t('tui.dialogs.pluginsSelector.marketplaceSource', { source: this.market.source })}`,
        colors,
      ),
    );
  }

  private renderOfficial(lines: string[], width: number): void {
    // Loading / error: `officialEntries` carries the locally-known
    // capability rows (plus the promo fallback when webbridge is not among
    // them), so built-in setup works before the catalog arrives. Once
    // loaded, the promo appears only when the catalog lacks the real entry.
    if (this.market.status !== 'loaded') {
      const entries = this.officialEntries;
      for (let i = 0; i < entries.length; i += 1) {
        const start = lines.length;
        lines.push(...this.renderMarketplaceRow(entries[i]!, i, width));
        this.rowRegions.push({ start, end: lines.length, index: i });
      }
      this.renderMarketplaceTab(lines, width, [], entries.length);
      return;
    }
    this.renderMarketplaceTab(lines, width, this.officialEntries, 0, this.officialCatalogEntries);
  }

  private renderThirdParty(lines: string[], width: number): void {
    if (this.opts.catalogIsDefault !== false) {
      const colors = currentTheme.palette;
      lines.push(
        mutedHintLine(` ${t('tui.dialogs.pluginsSelector.thirdPartySourceHint')}`, colors),
      );
      lines.push('');
    }
    this.renderMarketplaceTab(lines, width, this.thirdPartyEntries);
  }

  private renderMarketplaceRow(
    entry: PluginMarketplaceEntry,
    index: number,
    width: number,
  ): string[] {
    const colors = currentTheme.palette;
    const selected = index === this.selectedIndex;
    const pointer = selected ? SELECT_POINTER : ' ';
    const labelStyle = selected ? chalk.hex(colors.primary).bold : chalk.hex(colors.text);
    const prefix = chalk.hex(selected ? colors.primary : colors.textDim)(`  ${pointer} `);
    const capability = this.capabilityForEntry(entry);
    const status = isPinnedWebBridgeEntry(entry)
      ? 'open-in-browser'
      : capability?.install.running === true
        ? 'installing…'
        : marketplaceEntryStatus(entry, this.installedVersions, this.installedPluginId(entry));
    const statusLabel = marketplaceStatusLabel(status);
    const line =
      prefix +
      labelStyle(entry.displayName) +
      '  ' +
      marketplaceStatusStyle(status, colors)(statusLabel);
    const descWidth = Math.max(1, width - 4);
    const out = [line];
    const isOfficial = this.activeTab.id === 'official';
    const description = isOfficial
      ? officialMarketplaceEntryDescription(entry)
      : marketplaceEntryDescription(entry);
    const descriptionLines = wrapOverviewDescription(description, descWidth);
    const visibleDescriptionLines = descriptionLines.slice(0, 3);
    if (descriptionLines.length > 3) {
      visibleDescriptionLines[2] = truncateToWidth(`${visibleDescriptionLines[2]}…`, descWidth, ELLIPSIS);
    }
    for (const descLine of visibleDescriptionLines) {
      out.push(mutedHintLine(`    ${descLine}`, colors));
    }
    return out;
  }

  private renderCustom(lines: string[], width: number): void {
    const colors = currentTheme.palette;
    lines.push(mutedHintLine(` ${t('tui.dialogs.pluginsSelector.installFromUrlHint')}`, colors));
    lines.push('');
    lines.push(...renderUrlInputBox(this.customInput, this.focused, width, colors));
  }

  private renderInstalling(width: number): string[] {
    const colors = currentTheme.palette;
    const lines = [
      chalk.hex(colors.primary)('─'.repeat(width)),
      chalk.hex(colors.primary).bold(` ${t('tui.dialogs.pluginsSelector.panelTitle')}`),
      '',
      chalk.hex(colors.textMuted)(
        `  ${t('tui.dialogs.pluginsSelector.installingFromMarketplace', { label: this.installing ?? '' })}`,
      ),
      '',
      chalk.hex(colors.primary)('─'.repeat(width)),
    ];
    return lines.map((line) => truncateToWidth(line, width, ELLIPSIS));
  }
}

function buildMcpItems(info: PluginInfo): PluginsOverviewItem[] {
  const items: PluginsOverviewItem[] = info.mcpServers.map((server) => {
    const status = server.enabled ? 'enabled' : 'disabled';
    return {
      value: `${MCP_SERVER_PREFIX}${server.name}`,
      kind: 'plugin',
      label: server.name,
      status,
      statusLabel: t(
        `tui.dialogs.pluginsSelector.status${status.charAt(0).toUpperCase() + status.slice(1)}`,
      ),
      description: mcpServerDescription(server, info.managed === true),
    };
  });
  items.push({
    value: 'back',
    kind: 'action',
    label: t('tui.dialogs.pluginsSelector.backToInstalled'),
    description: t('tui.dialogs.pluginsSelector.backToInstalledDesc'),
  });
  return items;
}

function mcpServerDescription(server: PluginMcpServerInfo, managed: boolean): string {
  const action = managed
    ? t('tui.dialogs.pluginsSelector.mcpManaged')
    : server.enabled
      ? t('tui.dialogs.pluginsSelector.mcpDisable')
      : t('tui.dialogs.pluginsSelector.mcpEnable');
  if (server.transport === 'http' || server.transport === 'sse') {
    return t('tui.dialogs.pluginsSelector.mcpServerTransportHint', {
      action,
      transport: server.transport.toUpperCase(),
      target: server.url ?? server.runtimeName,
    });
  }
  const args =
    server.args !== undefined && server.args.length > 0 ? ` ${server.args.join(' ')}` : '';
  const command = `${server.command ?? ''}${args}`.trim();
  const base = t('tui.dialogs.pluginsSelector.mcpServerStdioHint', {
    action,
    command: command || server.runtimeName,
  });
  return server.cwd === undefined
    ? base
    : `${base}${t('tui.dialogs.pluginsSelector.mcpServerCwdSuffix', { cwd: server.cwd })}`;
}

function mcpItemServerName(item: PluginsOverviewItem): string | undefined {
  if (!item.value.startsWith(MCP_SERVER_PREFIX)) return undefined;
  return item.value.slice(MCP_SERVER_PREFIX.length);
}

function marketplaceEntryDescription(entry: PluginMarketplaceEntry): string {
  const tier = marketplaceTierLabel(entry.tier);
  const description = entry.description ?? tier;
  const version =
    entry.version !== undefined
      ? ` · ${t('tui.dialogs.pluginsSelector.versionPrefix', { version: entry.version })}`
      : '';
  const keywords =
    entry.keywords !== undefined && entry.keywords.length > 0
      ? ` · ${entry.keywords.join(', ')}`
      : '';
  const tierSuffix = entry.description !== undefined ? ` · ${tier}` : '';
  return `${description} · ${t('tui.dialogs.pluginsSelector.pluginId', { id: entry.id })}${version}${tierSuffix}${keywords}`;
}

function officialMarketplaceEntryDescription(entry: PluginMarketplaceEntry): string {
  return entry.description ?? '';
}

function marketplaceTierLabel(tier: PluginMarketplaceEntry['tier']): string {
  if (tier === 'official') return t('tui.dialogs.pluginsSelector.marketplaceTierOfficial');
  if (tier === 'curated') return t('tui.dialogs.pluginsSelector.marketplaceTierCurated');
  return t('tui.dialogs.pluginsSelector.marketplaceTierUnknown');
}

function capabilityMarketplaceEntry(capability: CapabilityStatus): PluginMarketplaceEntry {
  return {
    id: capability.id,
    displayName: capability.displayName,
    source: `capability:${capability.id}`,
    tier: 'official',
    description: capability.description,
    builtIn: true,
  };
}

function installStatus(entry: PluginMarketplaceEntry): string {
  return entry.version === undefined ? 'install' : `install v${entry.version}`;
}

function marketplaceEntryStatus(
  entry: PluginMarketplaceEntry,
  installed: ReadonlyMap<string, string | undefined>,
  installedPluginId = entry.id,
): string {
  const status = computeUpdateStatus(
    entry.version,
    installed.get(installedPluginId),
    installed.has(installedPluginId),
  );
  switch (status.kind) {
    case 'update':
      return `update ${status.local} → ${status.latest}`;
    case 'up-to-date':
      return status.version === undefined ? 'installed' : `installed v${status.version}`;
    case 'not-installed':
      return installStatus(entry);
  }
}

function marketplaceStatusLabel(status: string): string {
  if (status === 'open-in-browser') {
    return t('tui.dialogs.pluginsSelector.openInBrowser');
  }
  if (status === 'installed') {
    return t('tui.dialogs.pluginsSelector.installedStatus');
  }
  if (status.startsWith('install v')) {
    const version = status.slice('install v'.length);
    return t('tui.dialogs.pluginsSelector.installStatusVersion', { version });
  }
  if (status === 'install') {
    return t('tui.dialogs.pluginsSelector.installStatus');
  }
  if (status.startsWith('installed v')) {
    const version = status.slice('installed v'.length);
    return t('tui.dialogs.pluginsSelector.installedStatusVersion', { version });
  }
  if (status.startsWith('update ')) {
    const remainder = status.slice('update '.length);
    const arrowIndex = remainder.indexOf(' → ');
    if (arrowIndex >= 0) {
      const local = remainder.slice(0, arrowIndex);
      const latest = remainder.slice(arrowIndex + ' → '.length);
      return t('tui.dialogs.pluginsSelector.updateStatus', { local, latest });
    }
  }
  if (status === 'installing…') {
    return t('tui.dialogs.pluginsSelector.installingStatus');
  }
  return status;
}

function sectionLabel(label: string, colors: ColorPalette): string {
  return chalk.hex(colors.textDim).bold(` ${label}`);
}

function statusStyle(item: PluginsOverviewItem, colors: ColorPalette): (text: string) => string {
  if (item.kind === 'action') return chalk.hex(colors.textDim);
  if (item.status === 'enabled' || item.status === 'installed') return chalk.hex(colors.success);
  if (item.status === 'managed' || item.status?.startsWith('install')) {
    return chalk.hex(colors.primary);
  }
  if (item.status === 'disabled') return chalk.hex(colors.textDim);
  if (item.status !== undefined && /^\d/.test(item.status)) return chalk.hex(colors.textDim);
  return chalk.hex(colors.warning);
}

function mutedHintLine(text: string, colors?: ColorPalette): string {
  if (colors !== undefined) {
    return chalk.hex(colors.textMuted)(text);
  }
  return currentTheme.fg('textMuted', text);
}
