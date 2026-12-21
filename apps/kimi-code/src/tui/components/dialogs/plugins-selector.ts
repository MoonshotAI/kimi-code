import {
  Input,
  Key,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import {
  Box,
  Input as DomInput,
  Span,
  TextBlock,
  themeColor,
} from '@moonshot-ai/pi-tui/dom';
import {
  marketplaceEntryVisibleOnHost,
  type CapabilityStatus,
  type PluginInfo,
  type PluginMcpServerInfo,
  type PluginSummary,
} from '@moonshot-ai/kimi-code-sdk/lite';
import chalk from 'chalk';

import { SELECT_POINTER } from '#/tui/constant/symbols';
import { currentTheme, type ColorToken } from '#/tui/theme';
import type { ColorPalette } from '#/tui/theme/colors';
import {
  capabilityIdForMarketplaceEntry,
  dedupeCapabilityMarketplaceEntries,
  installedPluginForMarketplaceEntry,
} from '#/tui/utils/capability-marketplace';
import { focusOnUnfocusedMouse } from '#/tui/utils/mouse-hit-test';
import { formatPluginSourceLabel, pluginTrustLabel } from '#/tui/utils/plugin-source-label';
import { printableChar } from '#/tui/utils/printable-key';
import { renderTabStrip } from '#/tui/utils/tab-strip';
import { computeUpdateStatus, pluginMarketplaceCliDescription, type PluginMarketplaceEntry } from '#/utils/plugin-marketplace';

import { ChoicePickerComponent } from './choice-picker';
import {
  blankRow,
  choiceLine,
  ElementDialog,
  fadeUnlessFocused,
  indented,
  PointerPressTracker,
  ruledFrame,
  showChoice,
  showText,
  singleLine,
  span,
  wrappedText,
} from './dialog-elements';
import {
  bindHoverBackground,
  DomTabStrip,
  FormDialogContainer,
  isCancelKeyEvent,
  syncControlFocus,
} from './form-elements';

const MCP_SERVER_PREFIX = 'mcp:';

const REMOVE_CONFIRM_CANCEL = 'cancel';
const REMOVE_CONFIRM_REMOVE = 'remove';
const INSTALL_TRUST_EXIT = 'exit';
const INSTALL_TRUST_TRUST = 'trust';
const ELLIPSIS = '…';
const NO_MCP_SERVERS = 'No MCP servers declared.';

interface PluginsOverviewItem {
  readonly value: string;
  readonly kind: 'plugin' | 'action';
  readonly label: string;
  readonly status?: string;
  readonly description: string;
}

export type PluginMcpSelection =
  | { readonly kind: 'toggle'; readonly pluginId: string; readonly server: string; readonly enabled: boolean }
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
}

interface McpItemRow {
  readonly element: Box;
  readonly pointer: Span;
  readonly label: Span;
}

interface McpSelectorElements {
  readonly root: Box;
  readonly rows: readonly McpItemRow[];
}

export class PluginMcpSelectorComponent extends ElementDialog<McpSelectorElements> {
  private readonly opts: PluginMcpSelectorOptions;
  private readonly items: readonly PluginsOverviewItem[];
  private selectedIndex = 0;
  private readonly shownAt = Date.now();
  private readonly press = new PointerPressTracker();

  constructor(opts: PluginMcpSelectorOptions) {
    super();
    this.opts = opts;
    this.items = buildMcpItems(opts.info);
    const selectedIndex = this.items.findIndex(
      (item) => item.value === `${MCP_SERVER_PREFIX}${opts.selectedServer}`,
    );
    this.selectedIndex = Math.max(0, selectedIndex);
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (this.elements?.root.isConnected !== true) return undefined;
    return this.focused ? undefined : focusOnUnfocusedMouse(event);
  }

  protected applyInput(data: string): void {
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
      this.activateSelected();
    }
  }

  private activateSelected(): void {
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

  render(width: number): string[] {
    const colors = currentTheme.palette;
    const serverItems = this.items.filter((item) => item.kind === 'plugin');
    const actionItems = this.items.filter((item) => item.kind === 'action');
    const lines: string[] = [
      chalk.hex(colors.primary)('─'.repeat(width)),
      chalk.hex(colors.primary).bold(` ${this.title()}`),
      mutedHintLine(` ${this.hint()}`, colors),
      '',
      sectionLabel(this.serversLabel(), colors),
    ];

    if (serverItems.length === 0) {
      lines.push(chalk.hex(colors.textMuted)(`  ${NO_MCP_SERVERS}`));
    } else {
      for (let i = 0; i < serverItems.length; i++) {
        lines.push(...this.renderItem(serverItems[i]!, i, width));
      }
    }

    lines.push('');
    lines.push(sectionLabel('Actions', colors));
    for (let i = 0; i < actionItems.length; i++) {
      lines.push(...this.renderItem(actionItems[i]!, serverItems.length + i, width));
    }

    lines.push('');
    lines.push(chalk.hex(colors.primary)('─'.repeat(width)));
    return lines.map((line) => truncateToWidth(line, width, ELLIPSIS));
  }

  private renderItem(item: PluginsOverviewItem, index: number, width: number): string[] {
    const colors = currentTheme.palette;
    const selected = index === this.selectedIndex;
    let line = formatPointerLabel(item.label, selected, colors);
    if (item.status !== undefined) {
      line += '  ' + statusStyle(item, colors)(item.status);
    }
    const hint = this.serverHint(item);
    if (hint !== undefined) {
      line += '  ' + chalk.hex(colors.warning)(hint);
    }
    const descriptionWidth = Math.max(1, width - 4);
    const lines = [line];
    for (const descLine of wrapOverviewDescription(item.description, descriptionWidth)) {
      lines.push(mutedHintLine(`    ${descLine}`, colors));
    }
    return lines;
  }

  private title(): string {
    return `MCP servers · ${this.opts.info.displayName}`;
  }

  private hint(): string {
    return this.opts.info.managed === true
      ? '↑↓ navigate · Managed by organization (read-only) · Esc cancel'
      : '↑↓ navigate · Enter/Space enable/disable · Esc cancel';
  }

  private serversLabel(): string {
    const { info } = this.opts;
    return `MCP servers (${info.enabledMcpServerCount}/${info.mcpServerCount} enabled)`;
  }

  private serverHint(item: PluginsOverviewItem): string | undefined {
    const serverName = mcpItemServerName(item);
    const hint = this.opts.serverHint;
    return serverName !== undefined && hint?.server === serverName ? hint.text : undefined;
  }

  protected createElements(): McpSelectorElements {
    const rows = this.items.map((item) => this.itemRow(item));
    const servers = rows.filter((_, index) => this.items[index]!.kind === 'plugin');
    const actions = rows.filter((_, index) => this.items[index]!.kind === 'action');
    const root = ruledFrame();
    this.press.watch(root);
    rows.forEach((row, index) => {
      this.press.bind(row.element, {
        active: () => this.focused,
        shownAt: this.shownAt,
        select: () => {
          if (this.selectedIndex !== index) {
            this.selectedIndex = index;
            this.updateElements();
          }
        },
        activate: () => {
          this.activateSelected();
          this.updateElements();
        },
      });
    });
    root.append(
      indented(1, singleLine(this.title(), { color: themeColor('primary'), bold: true })),
      indented(1, singleLine(this.hint(), { color: themeColor('textMuted') })),
      blankRow(),
      sectionElement(this.serversLabel()),
      ...(servers.length === 0
        ? [indented(2, singleLine(NO_MCP_SERVERS, { color: themeColor('textMuted') }))]
        : servers.map((row) => row.element)),
      blankRow(),
      sectionElement('Actions'),
      ...actions.map((row) => row.element),
      blankRow(),
    );
    return { root, rows };
  }

  private itemRow(item: PluginsOverviewItem): McpItemRow {
    const { line: head, pointer, label } = choiceLine(item.label);
    if (item.status !== undefined) {
      head.append(span(`  ${item.status}`, { color: themeColor(itemStatusTone(item)) }));
    }
    const hint = this.serverHint(item);
    if (hint !== undefined) head.append(span(`  ${hint}`, { color: themeColor('warning') }));
    const element = new Box();
    element.append(head, ...wrappedText(4, item.description, 'textMuted'));
    return { element, pointer, label };
  }

  protected syncElements(elements: McpSelectorElements): void {
    elements.rows.forEach(({ pointer, label }, index) => {
      showChoice(pointer, label, index === this.selectedIndex);
    });
  }
}

function sectionElement(label: string): Box {
  return indented(1, singleLine(label, { color: themeColor('textDim'), bold: true }));
}

function itemStatusTone(item: PluginsOverviewItem): ColorToken {
  return item.kind === 'plugin' && item.status === 'enabled' ? 'success' : 'textDim';
}

export type PluginRemoveConfirmResult =
  | { readonly kind: 'confirm' }
  | { readonly kind: 'cancel' };

export interface PluginRemoveConfirmOptions {
  readonly id: string;
  readonly displayName: string;
  readonly onDone: (result: PluginRemoveConfirmResult) => void;
}

export class PluginRemoveConfirmComponent extends ChoicePickerComponent {
  constructor(opts: PluginRemoveConfirmOptions) {
    super({
      title: `Remove ${opts.displayName} (${opts.id})?`,
      hint: '↑↓ navigate · Enter/Space select · ←/Esc cancel',
      options: [
        {
          value: REMOVE_CONFIRM_CANCEL,
          label: 'Cancel',
          description: 'Keep this plugin installed.',
        },
        {
          value: REMOVE_CONFIRM_REMOVE,
          label: 'Remove plugin',
          tone: 'danger',
          description: 'Remove only the install record; plugin files are left in place.',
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
  readonly label: string;
  readonly official?: boolean;
  readonly consumesMembershipCredits?: boolean;
  readonly onDone: (result: PluginInstallTrustConfirmResult) => void;
}

const THIRD_PARTY_PLUGIN_TRUST_NOTICE =
  '⚠️ This is a third-party plugin that Kimi has not reviewed. It can bundle MCP servers, ' +
  'skills, or files that run code and access your workspace. Install it only if you ' +
  'trust the source.';

const MEMBERSHIP_CREDITS_INSTALL_NOTICE = 'This plugin consumes membership credits based on usage.';

export class PluginInstallTrustConfirmComponent extends ChoicePickerComponent {
  constructor(opts: PluginInstallTrustConfirmOptions) {
    const official = opts.official === true;
    const consumesCredits = opts.consumesMembershipCredits === true;
    const notice = !consumesCredits
      ? THIRD_PARTY_PLUGIN_TRUST_NOTICE
      : official
        ? MEMBERSHIP_CREDITS_INSTALL_NOTICE
        : {
            lines: [
              { text: THIRD_PARTY_PLUGIN_TRUST_NOTICE, tone: 'warning' as const },
              { text: MEMBERSHIP_CREDITS_INSTALL_NOTICE, tone: 'warning' as const },
            ],
          };
    super({
      title: official
        ? `Install plugin ${opts.label}?`
        : `Install third-party plugin ${opts.label}?`,
      hint: '↑↓ navigate · Enter/Space select · ←/Esc cancel',
      notice,
      noticeTone: 'warning',
      options: [
        {
          value: INSTALL_TRUST_EXIT,
          label: 'Exit',
          description: 'Cancel the installation.',
        },
        {
          value: INSTALL_TRUST_TRUST,
          label: 'Trust and install',
          tone: official ? undefined : 'danger',
          description: official
            ? 'Install this plugin.'
            : 'Install this third-party plugin anyway.',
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
      title: `Stop running processes for ${opts.label}?`,
      hint: '↑↓ navigate · Enter select · Esc cancel',
      notice:
        'Continuing will stop the running plugin processes and interrupt any computer operations in progress.',
      noticeTone: 'warning',
      spaceSelect: false,
      options: [
        { value: 'cancel', label: 'Cancel', description: 'Leave running processes untouched.' },
        { value: 'confirm', label: 'Stop processes and continue', tone: 'danger' },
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
  const state = plugin.state === 'ok' ? '' : ` · state ${plugin.state}`;
  const skills = `${plugin.skillCount} skill${plugin.skillCount === 1 ? '' : 's'}`;
  const mcp =
    plugin.mcpServerCount > 0
      ? ` · MCP ${plugin.enabledMcpServerCount}/${plugin.mcpServerCount}`
      : '';
  const diagnostics = plugin.hasErrors ? ' · diagnostics available' : '';
  const source = ` · ${formatPluginSourceLabel(plugin)}`;
  const trust = ` · ${pluginTrustLabel(plugin)}`;
  return `id ${plugin.id} · ${skills}${mcp}${source}${trust}${state}${diagnostics}`;
}

function pluginStatus(plugin: PluginSummary): string | undefined {
  if (plugin.state !== 'ok') return plugin.state;
  if (plugin.managed === true) return 'managed';
  return plugin.enabled ? 'enabled' : 'disabled';
}

function marketplaceStatusStyle(status: string, colors: ColorPalette): (text: string) => string {
  if (status.startsWith('update')) return chalk.hex(colors.warning);
  if (status.startsWith('installed') || status === 'cloud only') {
    return chalk.hex(colors.textDim);
  }
  return chalk.hex(colors.primary);
}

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

export type PluginsPanelTabId = 'installed' | 'official' | 'third-party' | 'custom';

export type PluginsPanelSelection =
  | { readonly kind: 'toggle'; readonly id: string; readonly enabled: boolean }
  | { readonly kind: 'remove'; readonly id: string }
  | { readonly kind: 'mcp'; readonly id: string }
  | { readonly kind: 'details'; readonly id: string }
  | { readonly kind: 'reload' }
  | { readonly kind: 'install'; readonly entry: PluginMarketplaceEntry }
  | { readonly kind: 'install-source'; readonly source: string };

export interface PluginsPanelOptions {
  installed: readonly PluginSummary[];
  readonly capabilities?: readonly CapabilityStatus[];
  readonly catalogIsDefault?: boolean;
  readonly initialTab?: PluginsPanelTabId;
  readonly selectedId?: string;
  readonly pluginHint?: { readonly id: string; readonly text: string };
  readonly terminalRows?: () => number;
  readonly onSelect: (selection: PluginsPanelSelection) => void;
  readonly onCancel: () => void;
  readonly onRequestMarketplace?: () => void;
}

type MarketState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'loaded'; readonly entries: readonly PluginMarketplaceEntry[]; readonly source: string };

const PLUGINS_PANEL_TABS: readonly { id: PluginsPanelTabId; label: string }[] = [
  { id: 'installed', label: 'Installed' },
  { id: 'official', label: 'Official' },
  { id: 'third-party', label: 'Curated' },
  { id: 'custom', label: 'Custom' },
];
const PLUGINS_PANEL_VISIBLE_CONTENT_LINES = 16;
const PLUGINS_PANEL_MAX_PANEL_LINES = 28;
const PLUGINS_PANEL_EXTERNAL_LINES = 2;
const PLUGINS_PANEL_DEFAULT_TERMINAL_ROWS = 30;

interface PluginsPanelDom {
  readonly root: Box;
  readonly installingBox: Box;
  readonly installingText: TextBlock;
  readonly mainBox: Box;
  readonly hint: TextBlock;
  readonly tabs: DomTabStrip;
  readonly listView: Box;
  readonly partnerBox: Box;
  readonly noticeBox: Box;
  readonly rowsBox: Box;
  readonly summaryText: TextBlock;
  readonly sourceBox: Box;
  readonly sourceText: TextBlock;
  readonly customView: Box;
  readonly customInput: DomInput;
  readonly spacer: Box;
  listKey: string;
  rowBindings: {
    readonly pointer: Span;
    readonly label: Span;
    readonly syncHover: () => void;
    readonly index: number;
  }[];
  laidOut: { readonly width: number; readonly terminalRows: number } | undefined;
}

export class PluginsPanelComponent extends FormDialogContainer<PluginsPanelDom> {
  private readonly opts: PluginsPanelOptions;
  private readonly customInput = new Input();
  private readonly shownAt = Date.now();
  private readonly press = new PointerPressTracker();
  private activeTabIndex: number;
  private selectedIndex = 0;
  private listStart = 0;
  private market: MarketState = { status: 'idle' };
  private installing: string | undefined;
  private catalogVersions = new Map<string, string | undefined>();

  constructor(opts: PluginsPanelOptions) {
    super();
    this.opts = opts;
    this.activeTabIndex = Math.max(
      0,
      PLUGINS_PANEL_TABS.findIndex((tab) => tab.id === (opts.initialTab ?? 'installed')),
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

  consumeLayoutChange(): boolean {
    const dom = this.dom;
    if (dom?.root.isConnected !== true) return false;
    const width = dom.root.getBoundingClientRect().width;
    const terminalRows = this.opts.terminalRows?.() ?? PLUGINS_PANEL_DEFAULT_TERMINAL_ROWS;
    if (
      dom.laidOut !== undefined &&
      dom.laidOut.width === width &&
      dom.laidOut.terminalRows === terminalRows
    ) {
      return false;
    }
    dom.laidOut = { width, terminalRows };
    this.syncDom(false);
    return true;
  }

  marketplaceStatus(): MarketState['status'] {
    return this.market.status;
  }

  marketplaceSource(): string | undefined {
    return this.market.status === 'loaded' ? this.market.source : undefined;
  }

  setMarketplaceLoading(): void {
    this.market = { status: 'loading' };
    this.syncDom(false);
  }

  setInstalled(plugins: readonly PluginSummary[]): void {
    this.opts.installed = plugins;
    this.selectedIndex = Math.min(this.selectedIndex, Math.max(0, plugins.length - 1));
    this.listStart = Math.min(this.listStart, Math.max(0, plugins.length - 1));
    this.syncDom(false);
  }

  setMarketplace(entries: readonly PluginMarketplaceEntry[], source: string): void {
    this.market = { status: 'loaded', entries, source };
    this.syncDom(false);
  }

  setMarketplaceCatalogVersions(entries: readonly PluginMarketplaceEntry[]): void {
    this.catalogVersions = new Map(entries.map((entry) => [entry.id, entry.version]));
    this.syncDom(false);
  }

  expectedMarketplaceVersion(entry: PluginMarketplaceEntry): string | undefined {
    if (this.catalogVersions.has(entry.id)) return this.catalogVersions.get(entry.id);
    return entry.version;
  }

  setMarketplaceError(message: string): void {
    this.market = { status: 'error', message };
    this.syncDom(false);
  }

  setInstalling(label: string): void {
    this.installing = label;
    this.invalidate();
  }

  clearInstalling(): void {
    this.installing = undefined;
    this.invalidate();
  }

  private get activeTab(): (typeof PLUGINS_PANEL_TABS)[number] {
    return PLUGINS_PANEL_TABS[this.activeTabIndex]!;
  }

  private get marketplaceEntries(): readonly PluginMarketplaceEntry[] {
    const entries = this.market.status === 'loaded' ? this.market.entries : this.pendingBuiltInEntries;
    return dedupeCapabilityMarketplaceEntries(
      entries.filter(marketplaceEntryIsVisible),
      this.opts.capabilities ?? [],
      this.catalogIsDefault,
    );
  }

  private get pendingBuiltInEntries(): readonly PluginMarketplaceEntry[] {
    if (!this.catalogIsDefault) return [];
    return (this.opts.capabilities ?? [])
      .filter((capability) => capability.supported)
      .map((capability) => ({
        id: capability.pluginId ?? capability.id,
        displayName: capability.displayName,
        description: capability.description,
        tier: 'official',
        source: `capability:${capability.id}`,
        builtIn: true,
      }));
  }

  private get catalogIsDefault(): boolean {
    return this.opts.catalogIsDefault !== false;
  }

  private capabilityForEntry(entry: PluginMarketplaceEntry): CapabilityStatus | undefined {
    const capabilityId = capabilityIdForMarketplaceEntry(entry.id, this.catalogIsDefault);
    return this.opts.capabilities?.find((capability) => capability.id === capabilityId);
  }

  private installedPluginForEntry(entry: PluginMarketplaceEntry): PluginSummary | undefined {
    return installedPluginForMarketplaceEntry(
      entry.id,
      this.opts.installed,
      this.capabilityForEntry(entry),
      this.catalogIsDefault,
    );
  }

  private isMarketplaceEntryInstalled(entry: PluginMarketplaceEntry): boolean {
    return this.installedPluginForEntry(entry) !== undefined;
  }

  private get officialEntries(): readonly PluginMarketplaceEntry[] {
    return this.marketplaceEntries.filter((entry) => entry.tier === 'official');
  }

  private get thirdPartyEntries(): readonly PluginMarketplaceEntry[] {
    return this.marketplaceEntries.filter((entry) => entry.tier !== 'official');
  }

  private requestMarketplaceIfNeeded(): void {
    if (this.market.status === 'idle' && this.activeTab.id !== 'custom') {
      this.market = { status: 'loading' };
      this.opts.onRequestMarketplace?.();
    }
  }

  private selectTabIndex(nextIndex: number, moveFocus: boolean): void {
    const count = PLUGINS_PANEL_TABS.length;
    const wrapped = ((nextIndex % count) + count) % count;
    if (wrapped === this.activeTabIndex) return;
    this.activeTabIndex = wrapped;
    this.selectedIndex = 0;
    this.listStart = 0;
    this.requestMarketplaceIfNeeded();
    this.syncDom(moveFocus);
  }

  handleInput(data: string): void {
    if (matchesKey(data, Key.escape)) {
      this.opts.onCancel();
      return;
    }
    if (matchesKey(data, Key.tab)) {
      this.selectTabIndex(this.activeTabIndex + 1, true);
      return;
    }
    if (matchesKey(data, Key.shift('tab'))) {
      this.selectTabIndex(this.activeTabIndex - 1, true);
      return;
    }
    switch (this.activeTab.id) {
      case 'installed':
        this.handleInstalledInput(data);
        this.syncDom(false);
        return;
      case 'official':
      case 'third-party':
        this.handleMarketplaceInput(data);
        this.syncDom(false);
        return;
      case 'custom':
        this.customInput.handleInput(data);
        if (this.dom !== undefined && this.dom.customInput.value !== this.customInput.getValue()) {
          this.dom.customInput.value = this.customInput.getValue();
        }
        this.syncDom(true);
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
    const entries = this.activeTab.id === 'official' ? this.officialEntries : this.thirdPartyEntries;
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
      if (entry === undefined || marketplaceEntryIsCloudOnly(entry)) return;
      this.opts.onSelect({ kind: 'install', entry });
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
    const start = Math.max(0, Math.min(this.listStart, this.selectedIndex, total - 1));
    let view = rangeFrom(start);
    while (this.selectedIndex >= view.end && view.start < total - 1) {
      view = rangeFrom(view.start + 1);
    }
    this.listStart = view.start;
    return view;
  }

  override invalidate(): void {
    super.invalidate();
    this.customInput.invalidate();
    this.syncDom(false);
  }

  protected override createDom(): PluginsPanelDom {
    const root = ruledFrame();
    this.press.watch(root);

    const installingText = singleLine('', { color: themeColor('textDim') });
    const installingBox = new Box();
    installingBox.append(
      indented(1, singleLine('Plugins', { color: themeColor('primary'), bold: true })),
      blankRow(),
      indented(2, installingText),
      blankRow(),
    );

    const hint = singleLine('', { color: themeColor('textDim'), userSelect: 'none' });
    const tabs = new DomTabStrip({
      shownAt: this.shownAt,
      active: () => this.isFocused && this.installing === undefined,
      onSelect: (index) => this.selectTabIndex(index, true),
      onWheelStep: (delta) => this.selectTabIndex(this.activeTabIndex + delta, true),
    });

    const partnerBox = new Box();
    partnerBox.append(
      indented(1, singleLine('Third-party plugins from our partners.', { color: themeColor('textDim') })),
      blankRow(),
    );
    const noticeBox = new Box();
    const rowsBox = new Box();
    const summaryText = singleLine('', { color: themeColor('textDim') });
    const sourceText = singleLine('', { color: themeColor('textDim') });
    const sourceBox = indented(1, sourceText);
    const listView = new Box();
    listView.append(partnerBox, noticeBox, rowsBox, blankRow(), indented(1, summaryText), sourceBox);

    const customInput = new DomInput();
    if (this.customInput.getValue().length > 0) {
      customInput.value = this.customInput.getValue();
    }
    Object.assign(customInput.style, {
      color: themeColor('text'),
      placeholderColor: themeColor('textDim'),
    });
    customInput.addEventListener('input', () => {
      this.customInput.setValue(customInput.value);
    });
    const urlCard = new Box();
    Object.assign(urlCard.style, {
      borderStyle: 'rounded',
      borderColor: themeColor('primary'),
      paddingLeft: 2,
      paddingRight: 2,
    });
    urlCard.append(customInput);
    urlCard.addEventListener('pointerdown', (event) => {
      if (event.button !== 'left') return;
      if (event.target !== customInput && customInput.isConnected) {
        customInput.focus();
      }
    });
    const urlWrap = new Box();
    Object.assign(urlWrap.style, { paddingLeft: 1, paddingRight: 1 });
    urlWrap.append(urlCard);

    const customView = new Box();
    customView.append(
      indented(
        1,
        singleLine('Install from a GitHub URL (or zip URL / local path):', {
          color: themeColor('textDim'),
        }),
      ),
      blankRow(),
      urlWrap,
    );

    const spacer = new Box();
    const mainBox = new Box();
    mainBox.append(
      indented(1, singleLine('Plugins', { color: themeColor('primary'), bold: true })),
      indented(1, hint),
      blankRow(),
      tabs.box,
      blankRow(),
      listView,
      customView,
      spacer,
    );

    root.append(installingBox, mainBox);

    root.addEventListener('keydown', (event) => {
      if (this.installing !== undefined) return;
      if (isCancelKeyEvent(event)) {
        event.preventDefault();
        this.opts.onCancel();
        return;
      }
      if (matchesKey(event.sequence, Key.tab)) {
        event.preventDefault();
        this.selectTabIndex(this.activeTabIndex + 1, true);
        return;
      }
      if (matchesKey(event.sequence, Key.shift('tab'))) {
        event.preventDefault();
        this.selectTabIndex(this.activeTabIndex - 1, true);
        return;
      }
      if (this.activeTab.id === 'custom' && matchesKey(event.sequence, Key.enter)) {
        event.preventDefault();
        const source = customInput.value.trim();
        if (source.length > 0) {
          this.opts.onSelect({ kind: 'install-source', source });
        }
      }
    });

    return {
      root,
      installingBox,
      installingText,
      mainBox,
      hint,
      tabs,
      listView,
      partnerBox,
      noticeBox,
      rowsBox,
      summaryText,
      sourceBox,
      sourceText,
      customView,
      customInput,
      spacer,
      listKey: '',
      rowBindings: [],
      laidOut: undefined,
    };
  }

  protected override syncDom(moveFocus: boolean): void {
    const dom = this.dom;
    if (dom === undefined) return;
    fadeUnlessFocused(dom.root, this.isFocused);

    const isInstalling = this.installing !== undefined;
    dom.installingBox.hidden = !isInstalling;
    dom.mainBox.hidden = isInstalling;
    if (isInstalling) {
      showText(dom.installingText, `Installing ${this.installing}…`);
      syncControlFocus([{ element: dom.customInput, active: false }], moveFocus);
      return;
    }

    const tab = this.activeTab.id;
    const rawHint =
      tab === 'installed'
        ? this.installedHint()
        : tab === 'custom'
          ? ' Tab switch · Enter install · Esc cancel'
          : this.marketplaceHint();
    showText(dom.hint, rawHint.trimStart());

    const measuredWidth = dom.root.getBoundingClientRect().width;
    const width = measuredWidth > 0 ? measuredWidth : 80;
    dom.tabs.sync(
      PLUGINS_PANEL_TABS.map((entry) => ({ text: ` ${entry.label} `, tone: 'textDim' })),
      this.activeTabIndex,
      width,
    );

    const isCustom = tab === 'custom';
    dom.listView.hidden = isCustom;
    dom.customView.hidden = !isCustom;

    let usedBodyRows = 5;
    if (!isCustom) {
      usedBodyRows = this.syncListDom(dom, tab, width);
    }

    const terminalRows = this.opts.terminalRows?.() ?? PLUGINS_PANEL_DEFAULT_TERMINAL_ROWS;
    const targetLines = Math.min(
      PLUGINS_PANEL_MAX_PANEL_LINES,
      Math.max(0, terminalRows - PLUGINS_PANEL_EXTERNAL_LINES),
    );
    const chromeRows = 8;
    dom.spacer.style.height = Math.max(0, targetLines - chromeRows - usedBodyRows);

    syncControlFocus(
      [{ element: dom.customInput, active: isCustom }],
      moveFocus && this.isFocused,
    );
  }

  private syncListDom(
    dom: PluginsPanelDom,
    tab: Exclude<PluginsPanelTabId, 'custom'>,
    width: number,
  ): number {
    const showPartners = tab === 'third-party' && this.catalogIsDefault;
    dom.partnerBox.hidden = !showPartners;

    let headerRows = 6 + (showPartners ? 2 : 0);
    let usedRows = showPartners ? 2 : 0;

    if (tab === 'installed') {
      const { installed } = this.opts;
      const descWidth = Math.max(1, width - 4);
      const rowCounts = installed.map(
        (plugin) => 1 + wrapOverviewDescription(overviewPluginDescription(plugin), descWidth).length,
      );
      const view = this.visibleListRange(
        rowCounts,
        headerRows + 3 + PLUGINS_PANEL_EXTERNAL_LINES,
      );

      dom.noticeBox.replaceChildren();
      dom.sourceBox.hidden = true;
      const summary =
        view.start > 0 || view.end < installed.length
          ? `${String(this.selectedIndex + 1)} / ${String(installed.length)} installed`
          : `${String(installed.length)} installed`;
      showText(dom.summaryText, summary);

      const slice = installed.slice(view.start, view.end);
      const key = `installed:${String(view.start)}-${String(view.end)}:` +
        slice
          .map(
            (p) =>
              `${p.id}:${String(p.enabled)}:${p.state}:${p.version ?? ''}:${this.opts.pluginHint?.id === p.id ? this.opts.pluginHint.text : ''}:${this.installedUpdateStatus(p)?.latest ?? ''}`,
          )
          .join('|');
      if (dom.listKey !== key) {
        dom.listKey = key;
        dom.rowBindings = [];
        if (installed.length === 0) {
          dom.rowsBox.replaceChildren(
            indented(2, singleLine('No plugins installed.', { color: themeColor('textDim') })),
          );
        } else {
          const elements = slice.map((plugin, offset) =>
            this.buildInstalledRowDom(dom, plugin, view.start + offset),
          );
          dom.rowsBox.replaceChildren(...elements);
        }
      }
      this.paintDomSelection(dom);
      if (installed.length === 0) usedRows += 1;
      else {
        for (let i = view.start; i < view.end; i++) usedRows += rowCounts[i]!;
      }
      return usedRows + 2;
    }

    const entries = tab === 'official' ? this.officialEntries : this.thirdPartyEntries;
    const notices: Box[] = [];
    if (this.market.status === 'loading' || this.market.status === 'idle') {
      notices.push(indented(2, singleLine('Loading marketplace…', { color: themeColor('textDim') })));
    } else if (this.market.status === 'error') {
      notices.push(
        indented(
          2,
          singleLine(`Marketplace unavailable: ${this.market.message}`, {
            color: themeColor('warning'),
          }),
        ),
        indented(
          2,
          singleLine('Use the Custom tab to install from a URL.', { color: themeColor('textDim') }),
        ),
      );
    }
    dom.noticeBox.replaceChildren(...notices);
    headerRows += notices.length;
    usedRows += notices.length;

    if (
      (this.market.status === 'loading' ||
        this.market.status === 'idle' ||
        this.market.status === 'error') &&
      entries.length === 0
    ) {
      dom.listKey = `market-empty:${this.market.status}`;
      dom.rowBindings = [];
      dom.rowsBox.replaceChildren();
      showText(dom.summaryText, '');
      dom.sourceBox.hidden = true;
      return usedRows;
    }

    const descWidth = Math.max(1, width - 4);
    const isOfficial = tab === 'official';
    const rowDescriptions = entries.map((entry) => {
      const desc = isOfficial
        ? officialMarketplaceEntryDescription(entry)
        : marketplaceEntryDescription(entry);
      const lines = wrapOverviewDescription(desc, descWidth);
      const visible = lines.slice(0, 3);
      if (lines.length > 3) {
        visible[2] = truncateToWidth(`${visible[2]}…`, descWidth, ELLIPSIS);
      }
      return visible;
    });
    const rowCounts = rowDescriptions.map((lines) => 1 + lines.length);
    const view = this.visibleListRange(
      rowCounts,
      headerRows + 3 + (this.market.status === 'loaded' ? 1 : 0) + PLUGINS_PANEL_EXTERNAL_LINES,
    );

    const installedCount = entries.filter((entry) => this.isMarketplaceEntryInstalled(entry)).length;
    const position = entries.length > 0 ? `${String(this.selectedIndex + 1)} / ${String(entries.length)} · ` : '';
    showText(dom.summaryText, `${position}${String(installedCount)} installed`);
    if (this.market.status === 'loaded') {
      dom.sourceBox.hidden = false;
      showText(dom.sourceText, `Source: ${this.market.source}`);
    } else {
      dom.sourceBox.hidden = true;
    }

    const slice = entries.slice(view.start, view.end);
    const key = `${tab}:${String(width)}:${String(view.start)}-${String(view.end)}:` +
      slice
        .map((entry) => `${entry.id}:${this.marketplaceDomStatus(entry)}`)
        .join('|');
    if (dom.listKey !== key) {
      dom.listKey = key;
      dom.rowBindings = [];
      if (entries.length === 0) {
        dom.rowsBox.replaceChildren(
          indented(2, singleLine('No plugins found.', { color: themeColor('textDim') })),
        );
      } else {
        const elements = slice.map((entry, offset) =>
          this.buildMarketplaceRowDom(
            dom,
            entry,
            view.start + offset,
            rowDescriptions[view.start + offset] ?? [],
          ),
        );
        dom.rowsBox.replaceChildren(...elements);
      }
    }
    this.paintDomSelection(dom);
    if (entries.length === 0) usedRows += 1;
    else {
      for (let i = view.start; i < view.end; i++) usedRows += rowCounts[i]!;
    }
    return usedRows + 2 + (this.market.status === 'loaded' ? 1 : 0);
  }

  private bindPluginRowDom(
    dom: PluginsPanelDom,
    element: Box,
    pointer: Span,
    label: Span,
    index: number,
    onActivate: () => void,
  ): Box {
    const syncHover = bindHoverBackground(element, () => this.isFocused);
    this.press.bind(element, {
      active: () => this.isFocused,
      shownAt: this.shownAt,
      select: () => {
        if (this.selectedIndex !== index) {
          this.selectedIndex = index;
          this.syncDom(false);
        }
      },
      activate: () => {
        this.selectedIndex = index;
        onActivate();
      },
    });
    dom.rowBindings.push({ pointer, label, syncHover, index });
    return element;
  }

  private buildInstalledRowDom(dom: PluginsPanelDom, plugin: PluginSummary, index: number): Box {
    const { line: head, pointer, label } = choiceLine(plugin.displayName);
    const status = pluginStatus(plugin);
    if (status !== undefined) {
      head.append(span(`  ${status}`, { color: themeColor(installedStatusTone(status)) }));
    }
    const update = this.installedUpdateStatus(plugin);
    if (update !== undefined) {
      head.append(
        span(`  update ${update.local} → ${update.latest}`, { color: themeColor('warning') }),
      );
    }
    if (this.opts.pluginHint?.id === plugin.id) {
      head.append(span(`  ${this.opts.pluginHint.text}`, { color: themeColor('warning') }));
    }
    const element = new Box();
    element.append(head, ...wrappedText(4, overviewPluginDescription(plugin), 'textDim'));
    return this.bindPluginRowDom(dom, element, pointer, label, index, () => {
      const chosen = this.opts.installed[index];
      if (chosen === undefined) return;
      const chosenUpdate = this.installedUpdateStatus(chosen);
      if (chosenUpdate !== undefined) {
        this.opts.onSelect({ kind: 'install', entry: chosenUpdate.entry });
      } else {
        this.opts.onSelect({ kind: 'details', id: chosen.id });
      }
    });
  }

  private marketplaceDomStatus(entry: PluginMarketplaceEntry): string {
    const capability = this.capabilityForEntry(entry);
    return marketplaceEntryIsCloudOnly(entry)
      ? 'cloud only'
      : capability?.install.running === true
        ? 'installing…'
        : marketplaceEntryStatus(entry, this.installedPluginForEntry(entry));
  }

  private buildMarketplaceRowDom(
    dom: PluginsPanelDom,
    entry: PluginMarketplaceEntry,
    index: number,
    descLines: readonly string[],
  ): Box {
    const { line: head, pointer, label } = choiceLine(entry.displayName);
    const status = this.marketplaceDomStatus(entry);
    head.append(span(`  ${status}`, { color: themeColor(marketplaceStatusTone(status)) }));
    const element = new Box();
    element.append(
      head,
      ...descLines.map((line) => indented(4, singleLine(line, { color: themeColor('textDim') }))),
    );
    return this.bindPluginRowDom(dom, element, pointer, label, index, () => {
      if (!marketplaceEntryIsCloudOnly(entry)) {
        this.opts.onSelect({ kind: 'install', entry });
      }
    });
  }

  private paintDomSelection(dom: PluginsPanelDom): void {
    for (const binding of dom.rowBindings) {
      showChoice(binding.pointer, binding.label, binding.index === this.selectedIndex);
      binding.syncHover();
    }
  }

  override render(width: number): string[] {
    if (this.installing !== undefined) {
      return this.renderInstalling(width);
    }
    const colors = currentTheme.palette;
    const tab = this.activeTab.id;
    const hint =
      tab === 'installed'
        ? this.installedHint()
        : tab === 'custom'
          ? ' Tab switch · Enter install · Esc cancel'
          : this.marketplaceHint();
    const lines: string[] = [
      chalk.hex(colors.primary)('─'.repeat(width)),
      chalk.hex(colors.primary).bold(' Plugins'),
      mutedHintLine(hint, colors),
      '',
      renderTabStrip({
        labels: PLUGINS_PANEL_TABS.map((t) => t.label),
        activeIndex: this.activeTabIndex,
        width,
        colors,
      }),
      '',
    ];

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
      lines.push(chalk.hex(colors.textMuted)('  No plugins installed.'));
    } else {
      for (let i = view.start; i < view.end; i++) {
        lines.push(...rows[i]!);
      }
    }
    lines.push('');
    const summary = view.start > 0 || view.end < installed.length
      ? ` ${this.selectedIndex + 1} / ${installed.length} installed`
      : ` ${installed.length} installed`;
    lines.push(mutedHintLine(summary, colors));
  }

  private marketplaceHint(): string {
    const entries = this.activeTab.id === 'official' ? this.officialEntries : this.thirdPartyEntries;
    const entry = entries[this.selectedIndex];
    const install = entry !== undefined && marketplaceEntryIsCloudOnly(entry) ? '' : ' · Enter install';
    return ` Tab switch · ↑↓ navigate${install} · Esc cancel`;
  }

  private installedHint(): string {
    const plugin = this.opts.installed[this.selectedIndex];
    if (plugin?.managed === true) {
      return ' Tab switch · ↑↓ navigate · Enter details · M MCP · I details · R reload · Esc cancel';
    }
    const hasUpdate = plugin !== undefined && this.installedUpdateStatus(plugin) !== undefined;
    const enter = hasUpdate ? 'Enter update' : 'Enter details';
    return ` Tab switch · ↑↓ navigate · Space toggle · D remove · M MCP · ${enter} · I details · R reload · Esc cancel`;
  }

  private installedUpdateStatus(
    plugin: PluginSummary,
  ): { entry: PluginMarketplaceEntry; local: string; latest: string } | undefined {
    if (plugin.managed === true) return undefined;
    if (this.market.status !== 'loaded') return undefined;
    const entries = this.marketplaceEntries.filter((entry) => !marketplaceEntryIsCloudOnly(entry));
    const entry = entries.find(
      (candidate) => this.installedPluginForEntry(candidate)?.id === plugin.id,
    );
    if (entry === undefined) return undefined;
    const status = computeUpdateStatus(entry.version, plugin.version, true);
    return status.kind === 'update' ? { entry, local: status.local, latest: status.latest } : undefined;
  }

  private renderInstalledRow(plugin: PluginSummary, index: number, width: number): string[] {
    const colors = currentTheme.palette;
    const selected = index === this.selectedIndex;
    const pointer = selected ? SELECT_POINTER : ' ';
    const labelStyle = selected ? chalk.hex(colors.primary).bold : chalk.hex(colors.text);
    const prefix = chalk.hex(selected ? colors.primary : colors.textDim)(`  ${pointer} `);
    const status = pluginStatus(plugin);
    const update = this.installedUpdateStatus(plugin);
    let line = prefix + labelStyle(plugin.displayName);
    if (status !== undefined) {
      line += '  ' + statusStyle({ kind: 'plugin', value: '', label: '', description: '', status }, colors)(status);
    }
    if (update !== undefined) {
      const badge = `update ${update.local} → ${update.latest}`;
      line += '  ' + marketplaceStatusStyle(badge, colors)(badge);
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
  ): void {
    const colors = currentTheme.palette;
    if (this.market.status === 'loading' || this.market.status === 'idle') {
      lines.push(chalk.hex(colors.textMuted)('  Loading marketplace…'));
      if (entries.length === 0) return;
    } else if (this.market.status === 'error') {
      lines.push(chalk.hex(colors.warning)(`  Marketplace unavailable: ${this.market.message}`));
      lines.push(mutedHintLine('  Use the Custom tab to install from a URL.', colors));
      if (entries.length === 0) return;
    }
    const rows = entries.map((entry, index) => this.renderMarketplaceRow(entry, index, width));
    const reservedLines = lines.length + 3 +
      (this.market.status === 'loaded' ? 1 : 0) + PLUGINS_PANEL_EXTERNAL_LINES;
    const view = this.visibleListRange(rows.map((row) => row.length), reservedLines);
    if (entries.length === 0) {
      lines.push(chalk.hex(colors.textMuted)('  No plugins found.'));
    } else {
      for (let i = view.start; i < view.end; i++) {
        lines.push(...rows[i]!);
      }
    }
    const installedCount = entries.filter((entry) =>
      this.isMarketplaceEntryInstalled(entry),
    ).length;
    lines.push('');
    const position = entries.length > 0 ? `${this.selectedIndex + 1} / ${entries.length} · ` : '';
    lines.push(mutedHintLine(` ${position}${installedCount} installed`, colors));
    if (this.market.status === 'loaded') {
      lines.push(mutedHintLine(` Source: ${this.market.source}`, colors));
    }
  }

  private renderOfficial(lines: string[], width: number): void {
    this.renderMarketplaceTab(lines, width, this.officialEntries);
  }

  private renderThirdParty(lines: string[], width: number): void {
    if (this.catalogIsDefault) {
      const colors = currentTheme.palette;
      lines.push(mutedHintLine(' Third-party plugins from our partners.', colors));
      lines.push('');
    }
    this.renderMarketplaceTab(lines, width, this.thirdPartyEntries);
  }

  private renderMarketplaceRow(entry: PluginMarketplaceEntry, index: number, width: number): string[] {
    const colors = currentTheme.palette;
    const selected = index === this.selectedIndex;
    const capability = this.capabilityForEntry(entry);
    const status = marketplaceEntryIsCloudOnly(entry)
      ? 'cloud only'
      : capability?.install.running === true
        ? 'installing…'
        : marketplaceEntryStatus(entry, this.installedPluginForEntry(entry));
    const line =
      formatPointerLabel(entry.displayName, selected, colors) +
      '  ' +
      marketplaceStatusStyle(status, colors)(status);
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
    lines.push(mutedHintLine(' Install from a GitHub URL (or zip URL / local path):', colors));
    lines.push('');
    lines.push(...renderUrlInputBox(this.customInput, this.focused, width, colors));
  }

  private renderInstalling(width: number): string[] {
    const colors = currentTheme.palette;
    const lines = [
      chalk.hex(colors.primary)('─'.repeat(width)),
      chalk.hex(colors.primary).bold(' Plugins'),
      '',
      chalk.hex(colors.textMuted)(`  Installing ${this.installing}…`),
      '',
      chalk.hex(colors.primary)('─'.repeat(width)),
    ];
    return lines.map((line) => truncateToWidth(line, width, ELLIPSIS));
  }
}

function buildMcpItems(info: PluginInfo): PluginsOverviewItem[] {
  const items: PluginsOverviewItem[] = info.mcpServers.map((server) => ({
    value: `${MCP_SERVER_PREFIX}${server.name}`,
    kind: 'plugin',
    label: server.name,
    status: server.enabled ? 'enabled' : 'disabled',
    description: mcpServerDescription(server, info.managed === true),
  }));
  items.push({
    value: 'back',
    kind: 'action',
    label: 'Back to installed plugins',
    description: 'Return to the local plugin manager.',
  });
  return items;
}

function mcpServerDescription(server: PluginMcpServerInfo, managed: boolean): string {
  const action = managed
    ? 'Managed by organization'
    : server.enabled
      ? 'Enter/Space disable'
      : 'Enter/Space enable';
  if (server.transport === 'http' || server.transport === 'sse') {
    return `${action} · ${server.transport.toUpperCase()} · ${server.url ?? server.runtimeName}`;
  }
  const args = server.args !== undefined && server.args.length > 0 ? ` ${server.args.join(' ')}` : '';
  const command = `${server.command ?? ''}${args}`.trim();
  const cwd = server.cwd === undefined ? '' : ` · cwd ${server.cwd}`;
  return `${action} · stdio · ${command || server.runtimeName}${cwd}`;
}

function mcpItemServerName(item: PluginsOverviewItem): string | undefined {
  if (!item.value.startsWith(MCP_SERVER_PREFIX)) return undefined;
  return item.value.slice(MCP_SERVER_PREFIX.length);
}

function marketplaceEntryDescription(entry: PluginMarketplaceEntry): string {
  return pluginMarketplaceCliDescription(entry) ?? marketplaceTierLabel(entry.tier);
}

function officialMarketplaceEntryDescription(entry: PluginMarketplaceEntry): string {
  return pluginMarketplaceCliDescription(entry) ?? '';
}

function marketplaceTierLabel(tier: PluginMarketplaceEntry['tier']): string {
  if (tier === 'official') return 'Official plugin';
  if (tier === 'curated') return 'Curated plugin';
  return 'Plugin';
}

function marketplaceEntryIsVisible(entry: PluginMarketplaceEntry): boolean {
  return marketplaceEntryVisibleOnHost(entry, 'cli', process.platform);
}

function marketplaceEntryIsCloudOnly(entry: PluginMarketplaceEntry): boolean {
  const platforms: readonly string[] | undefined = entry.platforms;
  return platforms?.every((platform) => platform === 'cloud') === true;
}

function installStatus(entry: PluginMarketplaceEntry): string {
  return entry.version === undefined ? 'install' : `install v${entry.version}`;
}

function marketplaceEntryStatus(
  entry: PluginMarketplaceEntry,
  installed: PluginSummary | undefined,
): string {
  const status = computeUpdateStatus(entry.version, installed?.version, installed !== undefined);
  switch (status.kind) {
    case 'update':
      return `update ${status.local} → ${status.latest}`;
    case 'up-to-date':
      return status.version === undefined ? 'installed' : `installed · v${status.version}`;
    case 'not-installed':
      return installStatus(entry);
  }
}

function installedStatusTone(status: string): ColorToken {
  if (status === 'enabled' || status === 'installed') return 'success';
  if (status === 'managed' || status.startsWith('install')) return 'primary';
  if (status === 'disabled' || /^\d/.test(status)) return 'textDim';
  return 'warning';
}

function marketplaceStatusTone(status: string): ColorToken {
  if (status.startsWith('update')) return 'warning';
  if (status.startsWith('installed') || status === 'cloud only') return 'textDim';
  return 'primary';
}

function formatPointerLabel(label: string, selected: boolean, colors: ColorPalette): string {
  const pointer = selected ? SELECT_POINTER : ' ';
  const labelStyle = selected ? chalk.hex(colors.primary).bold : chalk.hex(colors.text);
  const prefix = chalk.hex(selected ? colors.primary : colors.textDim)(`  ${pointer} `);
  return prefix + labelStyle(label);
}

function sectionLabel(label: string, colors: ColorPalette): string {
  return chalk.hex(colors.textDim).bold(` ${label}`);
}

function statusStyle(
  item: PluginsOverviewItem,
  colors: ColorPalette,
): (text: string) => string {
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

function wrapOverviewDescription(text: string, width: number): string[] {
  const maxWidth = Math.max(1, width);
  const words = text
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 0);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current.length === 0 ? word : `${current} ${word}`;
    if (visibleWidth(candidate) <= maxWidth) {
      current = candidate;
      continue;
    }
    if (current.length > 0) lines.push(current);
    current = visibleWidth(word) <= maxWidth ? word : truncateToWidth(word, maxWidth, ELLIPSIS);
  }

  if (current.length > 0) lines.push(current);
  return lines;
}
