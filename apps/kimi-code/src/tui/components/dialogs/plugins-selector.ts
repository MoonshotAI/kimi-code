import {
  Key,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  type Input,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import {
  Box,
  eventMap,
  Input as DomInput,
  ScrollView,
  Span,
  TextBlock,
  themeColor,
  TuiCustomEvent,
  type ElementEventMap,
} from '@moonshot-ai/pi-tui/dom';
import {
  marketplaceEntryVisibleOnHost,
  type CapabilityStatus,
  type PluginInfo,
  type PluginMcpServerInfo,
  type PluginSummary,
} from '@moonshot-ai/kimi-code-sdk/lite';

import { CONTROL_HOVER_BG } from '#/tui/components/ui/styles';
import { SELECT_POINTER } from '#/tui/constant/symbols';
import { t, type LocalizedText } from '#/tui/i18n';
import { currentTheme, fgHex, type ColorToken } from '#/tui/theme';
import type { ColorPalette } from '#/tui/theme/colors';
import {
  capabilityIdForMarketplaceEntry,
  dedupeCapabilityMarketplaceEntries,
  installedPluginForMarketplaceEntry,
} from '#/tui/utils/capability-marketplace';
import { focusOnUnfocusedMouse } from '#/tui/utils/mouse-hit-test';
import {
  formatPluginSourceLabel,
  PLUGIN_TRUST_NAMES,
  pluginTrustLabel,
} from '#/tui/utils/plugin-source-label';
import { printableChar } from '#/tui/utils/printable-key';
import { renderTabStrip } from '#/tui/utils/tab-strip';
import { wrapWords } from '#/tui/utils/text-width';
import { computeUpdateStatus, pluginMarketplaceCliDescription, type PluginMarketplaceEntry } from '#/utils/plugin-marketplace';

import { ChoicePickerComponent, DialogTitleRow, TitledRuledDialogView } from './choice-picker';
import {
  choiceLine,
  ElementDialog,
  listView,
  ONE_ROW,
  PointerPressTracker,
  revealRow,
  showChoice,
  showText,
  textRows,
} from './dialog-elements';
import { HintRow, hintRows, inlineHint, KeyHints } from './key-hints';
import {
  bindPanelKeys,
  DomTabStrip,
  focusOnPress,
  FormDialogContainer,
  laidOutWidth,
  promptedRow,
  syncControlFocus,
} from './form-elements';
import { legacyInput, TextField } from './text-field';

const MCP_SERVER_PREFIX = 'mcp:';

const REMOVE_CONFIRM_CANCEL = 'cancel';
const REMOVE_CONFIRM_REMOVE = 'remove';
const INSTALL_TRUST_EXIT = 'exit';
const INSTALL_TRUST_TRUST = 'trust';
const ELLIPSIS = '…';
const NO_MCP_SERVERS: LocalizedText = {
  en: 'No MCP servers declared.',
  zh: '这个插件没有 MCP 服务器。',
};
const PARTNERS_NOTE: LocalizedText = {
  en: 'Third-party plugins from our partners.',
  zh: '来自合作伙伴的第三方插件。',
};
const INSTALL_NOTE: LocalizedText = {
  en: 'Install from a GitHub URL (or zip URL / local path):',
  zh: '从 GitHub URL（或 zip URL / 本地路径）安装：',
};

interface StatusText {
  readonly text: string;
  readonly tone: ColorToken;
}

interface PluginsOverviewItem {
  readonly value: string;
  readonly kind: 'plugin' | 'action';
  readonly label: string;
  readonly status?: StatusText;
  readonly key?: string;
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

interface McpRowData {
  readonly item: PluginsOverviewItem;
  readonly serverHint?: string;
}

export interface PluginMcpSelectorViewOptions {
  title?: string;
  hint?: string;
  serversLabel?: string;
  items?: readonly McpRowData[];
  selectedIndex?: number;
  focused?: boolean;
  shownAt?: number;
}

export interface PluginMcpSelectorViewEventMap extends ElementEventMap {
  itemselect: TuiCustomEvent<{ readonly index: number }>;
  itemactivate: TuiCustomEvent<{ readonly index: number }>;
}

export class PluginMcpSelectorView extends TitledRuledDialogView {
  declare readonly [eventMap]: PluginMcpSelectorViewEventMap;

  readonly #list = listView();
  #rows: McpItemRow[] = [];
  #serversLabel = '';
  #items: readonly McpRowData[] = [];
  #selectedIndex = 0;

  constructor(options: PluginMcpSelectorViewOptions = {}) {
    super({
      title: options.title,
      hint: options.hint,
      focused: options.focused,
      shownAt: options.shownAt,
      fadeOnBlur: false,
    });

    const topSpacer = new Box();
    topSpacer.style.height = 1;
    const bottomSpacer = new Box();
    bottomSpacer.style.height = 1;

    this.append(this.titleRow, this.hintRow.element, topSpacer, this.#list, bottomSpacer);

    this.#serversLabel = options.serversLabel ?? '';
    this.#items = options.items ?? [];
    this.#selectedIndex = options.selectedIndex ?? 0;
    this.#rebuildList();
  }

  get serversLabel(): string {
    return this.#serversLabel;
  }

  set serversLabel(value: string) {
    if (value === this.#serversLabel) return;
    this.#serversLabel = value;
    this.#rebuildList();
  }

  get items(): readonly McpRowData[] {
    return this.#items;
  }

  set items(value: readonly McpRowData[]) {
    this.#items = value;
    this.#rebuildList();
  }

  get selectedIndex(): number {
    return this.#selectedIndex;
  }

  set selectedIndex(value: number) {
    this.#selectedIndex = value;
    this.#syncSelection();
  }

  #rebuildList(): void {
    this.#rows = this.#items.map(({ item, serverHint }) => buildMcpItemRow(item, serverHint));
    this.#rows.forEach((row, index) => {
      this.bindRow(
        row.element,
        () => this.dispatchEvent(new TuiCustomEvent('itemselect', { detail: { index } })),
        () => this.dispatchEvent(new TuiCustomEvent('itemactivate', { detail: { index } })),
      );
    });
    const servers = this.#rows.filter((_, index) => this.#items[index]!.item.kind === 'plugin');
    const actions = this.#rows.filter((_, index) => this.#items[index]!.item.kind === 'action');
    const emptyText = new TextBlock(t(NO_MCP_SERVERS));
    emptyText.style.textWrap = 'nowrap';
    emptyText.style.textOverflow = 'ellipsis';
    emptyText.style.color = themeColor('textMuted');
    const emptyRow = new Box();
    emptyRow.style.paddingLeft = 2;
    emptyRow.append(emptyText);
    const spacer = new Box();
    spacer.style.height = 1;
    this.#list.replaceChildren(
      sectionElement(this.#serversLabel),
      ...(servers.length === 0 ? [emptyRow] : servers.map((row) => row.element)),
      spacer,
      sectionElement(t({ en: 'Actions', zh: '操作' })),
      ...actions.map((row) => row.element),
    );
    this.#syncSelection();
  }

  #syncSelection(): void {
    this.#rows.forEach(({ pointer, label }, index) => {
      showChoice(pointer, label, index === this.#selectedIndex);
    });
    revealRow(this.#rows[this.#selectedIndex]?.element);
  }
}

interface McpSelectorElements {
  readonly root: PluginMcpSelectorView;
}

export class PluginMcpSelectorComponent extends ElementDialog<McpSelectorElements> {
  private readonly opts: PluginMcpSelectorOptions;
  private readonly items: readonly PluginsOverviewItem[];
  private selectedIndex = 0;
  private readonly shownAt = Date.now();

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
      fgHex(colors.primary)('─'.repeat(width)),
      fgHex(colors.primary).bold(` ${this.title()}`),
      mutedHintLine(` ${this.hint()}`, colors),
      '',
      sectionLabel(this.serversLabel(), colors),
    ];

    if (serverItems.length === 0) {
      lines.push(fgHex(colors.textMuted)(`  ${t(NO_MCP_SERVERS)}`));
    } else {
      for (let i = 0; i < serverItems.length; i++) {
        lines.push(...this.renderItem(serverItems[i]!, i, width));
      }
    }

    lines.push('');
    lines.push(sectionLabel(t({ en: 'Actions', zh: '操作' }), colors));
    for (let i = 0; i < actionItems.length; i++) {
      lines.push(...this.renderItem(actionItems[i]!, serverItems.length + i, width));
    }

    lines.push('');
    lines.push(fgHex(colors.primary)('─'.repeat(width)));
    return lines.map((line) => truncateToWidth(line, width, ELLIPSIS));
  }

  private renderItem(item: PluginsOverviewItem, index: number, width: number): string[] {
    const colors = currentTheme.palette;
    const selected = index === this.selectedIndex;
    let line = formatPointerLabel(item.label, selected, colors);
    if (item.status !== undefined) {
      line += '  ' + fgHex(colors[item.status.tone])(item.status.text);
    }
    const hint = this.serverHint(item);
    if (hint !== undefined) {
      line += '  ' + fgHex(colors.warning)(hint);
    }
    const descriptionWidth = Math.max(1, width - 4);
    const description = item.key === undefined ? item.description : `${item.key} · ${item.description}`;
    const lines = [line];
    for (const descLine of wrapWords(description, descriptionWidth)) {
      lines.push(mutedHintLine(`    ${descLine}`, colors));
    }
    return lines;
  }

  private title(): string {
    return t({
      en: `MCP servers · ${this.opts.info.displayName}`,
      zh: `${this.opts.info.displayName} 的 MCP 服务器`,
    });
  }

  private hint(): string {
    return this.opts.info.managed === true
      ? t({
          en: '↑↓ navigate · Managed by organization (read-only) · Esc cancel',
          zh: '↑↓ 移动 · 由组织管理（只读） · Esc 取消',
        })
      : t({
          en: '↑↓ navigate · Enter/Space enable/disable · Esc cancel',
          zh: '↑↓ 移动 · Enter/Space 启用/停用 · Esc 取消',
        });
  }

  private serversLabel(): string {
    const { info } = this.opts;
    return t({
      en: `MCP servers (${info.enabledMcpServerCount}/${info.mcpServerCount} enabled)`,
      zh: `MCP 服务器（已启用 ${info.enabledMcpServerCount}/${info.mcpServerCount}）`,
    });
  }

  private serverHint(item: PluginsOverviewItem): string | undefined {
    const serverName = mcpItemServerName(item);
    const hint = this.opts.serverHint;
    return serverName !== undefined && hint?.server === serverName ? hint.text : undefined;
  }

  protected createElements(): McpSelectorElements {
    const root = new PluginMcpSelectorView({
      title: this.title(),
      hint: this.hint(),
      serversLabel: this.serversLabel(),
      items: this.items.map((item) => ({ item, serverHint: this.serverHint(item) })),
      selectedIndex: this.selectedIndex,
      focused: this.focused,
      shownAt: this.shownAt,
    });
    root.addEventListener('itemselect', ({ detail }) => {
      if (this.selectedIndex !== detail.index) {
        this.selectedIndex = detail.index;
        this.updateElements();
      }
    });
    root.addEventListener('itemactivate', () => {
      this.activateSelected();
      this.updateElements();
    });
    return { root };
  }

  protected syncElements({ root }: McpSelectorElements): void {
    root.selectedIndex = this.selectedIndex;
    root.focused = this.focused;
  }
}

function buildMcpItemRow(item: PluginsOverviewItem, hint: string | undefined): McpItemRow {
  const { line: head, pointer, label } = choiceLine(item.label);
  if (item.status !== undefined) {
    const status = new Span(`  ${item.status.text}`);
    status.style.color = themeColor(item.status.tone);
    head.append(status);
  }
  if (hint !== undefined) {
    const hintSpan = new Span(`  ${hint}`);
    hintSpan.style.color = themeColor('warning');
    head.append(hintSpan);
  }
  const element = new Box();
  element.append(head, ...descriptionRows(item));
  return { element, pointer, label };
}

function sectionElement(label: string): Box {
  const block = new TextBlock(label);
  block.style.textWrap = 'nowrap';
  block.style.textOverflow = 'ellipsis';
  block.style.color = themeColor('textDim');
  block.style.bold = true;
  const row = new Box();
  row.style.paddingLeft = 1;
  row.append(block);
  return row;
}

function descriptionRows({ key, description }: PluginsOverviewItem): Box[] {
  const words = description.trim().split(/\s+/).join(' ');
  if (key === undefined) {
    if (words.length === 0) return [];
    const block = new TextBlock(words);
    block.style.color = themeColor('textMuted');
    const row = new Box();
    row.style.paddingLeft = 4;
    row.append(block);
    return [row];
  }
  const block = new TextBlock('');
  block.style.color = themeColor('textMuted');
  block.append(inlineHint(`${key} · `), words);
  const row = new Box();
  row.style.paddingLeft = 4;
  row.append(block);
  return [row];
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
      title: t({
        en: `Remove ${opts.displayName} (${opts.id})?`,
        zh: `移除 ${opts.displayName}（${opts.id}）？`,
      }),
      hint: t({
        en: '↑↓ navigate · Enter/Space select · ←/Esc cancel',
        zh: '↑↓ 移动 · Enter/Space 确认 · ←/Esc 取消',
      }),
      options: [
        {
          value: REMOVE_CONFIRM_CANCEL,
          label: t({ en: 'Cancel', zh: '取消' }),
          description: t({ en: 'Keep this plugin installed.', zh: '保留这个插件。' }),
        },
        {
          value: REMOVE_CONFIRM_REMOVE,
          label: t({ en: 'Remove plugin', zh: '移除插件' }),
          tone: 'danger',
          description: t({
            en: 'Remove only the install record; plugin files are left in place.',
            zh: '只移除安装记录，插件文件会保留。',
          }),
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

const THIRD_PARTY_PLUGIN_TRUST_NOTICE: LocalizedText = {
  en:
    '⚠️ This is a third-party plugin that Kimi has not reviewed. It can bundle MCP servers, ' +
    'skills, or files that run code and access your workspace. Install it only if you ' +
    'trust the source.',
  zh: '⚠️ 这是第三方插件，未经 Kimi 审核。它可能带有 MCP 服务器、技能或其他文件，能运行代码并访问你的工作区。只在信任来源时安装。',
};

const MEMBERSHIP_CREDITS_INSTALL_NOTICE: LocalizedText = {
  en: 'This plugin consumes membership credits based on usage.',
  zh: '这个插件会按用量消耗会员额度。',
};

export class PluginInstallTrustConfirmComponent extends ChoicePickerComponent {
  constructor(opts: PluginInstallTrustConfirmOptions) {
    const official = opts.official === true;
    const consumesCredits = opts.consumesMembershipCredits === true;
    const notice = !consumesCredits
      ? t(THIRD_PARTY_PLUGIN_TRUST_NOTICE)
      : official
        ? t(MEMBERSHIP_CREDITS_INSTALL_NOTICE)
        : {
            lines: [
              { text: t(THIRD_PARTY_PLUGIN_TRUST_NOTICE), tone: 'warning' as const },
              { text: t(MEMBERSHIP_CREDITS_INSTALL_NOTICE), tone: 'warning' as const },
            ],
          };
    super({
      title: official
        ? t({ en: `Install plugin ${opts.label}?`, zh: `安装插件 ${opts.label}？` })
        : t({
            en: `Install third-party plugin ${opts.label}?`,
            zh: `安装第三方插件 ${opts.label}？`,
          }),
      hint: t({
        en: '↑↓ navigate · Enter/Space select · ←/Esc cancel',
        zh: '↑↓ 移动 · Enter/Space 确认 · ←/Esc 取消',
      }),
      notice,
      noticeTone: 'warning',
      options: [
        {
          value: INSTALL_TRUST_EXIT,
          label: t({ en: 'Exit', zh: '取消' }),
          description: t({ en: 'Cancel the installation.', zh: '取消安装。' }),
        },
        {
          value: INSTALL_TRUST_TRUST,
          label: t({ en: 'Trust and install', zh: '信任并安装' }),
          tone: official ? undefined : 'danger',
          description: official
            ? t({ en: 'Install this plugin.', zh: '安装这个插件。' })
            : t({ en: 'Install this third-party plugin anyway.', zh: '仍然安装这个第三方插件。' }),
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
      title: t({
        en: `Stop running processes for ${opts.label}?`,
        zh: `停止 ${opts.label} 正在运行的进程？`,
      }),
      hint: t({
        en: '↑↓ navigate · Enter select · Esc cancel',
        zh: '↑↓ 移动 · Enter 确认 · Esc 取消',
      }),
      notice: t({
        en: 'Continuing will stop the running plugin processes and interrupt any computer operations in progress.',
        zh: '继续后会停止这个插件正在运行的进程，并中断正在进行的电脑操作。',
      }),
      noticeTone: 'warning',
      spaceSelect: false,
      options: [
        {
          value: 'cancel',
          label: t({ en: 'Cancel', zh: '取消' }),
          description: t({
            en: 'Leave running processes untouched.',
            zh: '不影响正在运行的进程。',
          }),
        },
        {
          value: 'confirm',
          label: t({ en: 'Stop processes and continue', zh: '停止进程并继续' }),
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
    plugin.state === 'ok' ? '' : t({ en: ` · state ${plugin.state}`, zh: ' · 加载出错' });
  const skills = t({
    en: `${plugin.skillCount} skill${plugin.skillCount === 1 ? '' : 's'}`,
    zh: `${plugin.skillCount} 个技能`,
  });
  const mcp =
    plugin.mcpServerCount > 0
      ? ` · MCP ${plugin.enabledMcpServerCount}/${plugin.mcpServerCount}`
      : '';
  const diagnostics = plugin.hasErrors
    ? t({ en: ' · diagnostics available', zh: ' · 有诊断信息' })
    : '';
  const source = ` · ${formatPluginSourceLabel(plugin)}`;
  const trust = ` · ${t(PLUGIN_TRUST_NAMES[pluginTrustLabel(plugin)])}`;
  return `id ${plugin.id} · ${skills}${mcp}${source}${trust}${state}${diagnostics}`;
}

function pluginStatus(plugin: PluginSummary): StatusText {
  if (plugin.state !== 'ok') {
    return { text: t({ en: plugin.state, zh: '加载出错' }), tone: 'warning' };
  }
  if (plugin.managed === true) return { text: t(PLUGIN_TRUST_NAMES.managed), tone: 'primary' };
  return enabledStatus(plugin.enabled);
}

function enabledStatus(enabled: boolean): StatusText {
  return enabled
    ? { text: t({ en: 'enabled', zh: '已启用' }), tone: 'success' }
    : { text: t({ en: 'disabled', zh: '已停用' }), tone: 'textDim' };
}

function renderUrlInputBox(
  input: Input,
  focused: boolean,
  width: number,
  colors: ColorPalette,
): string[] {
  input.focused = focused;
  const border = (s: string): string => fgHex(colors.primary)(s);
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

const PLUGINS_PANEL_TABS: readonly { id: PluginsPanelTabId; label: LocalizedText }[] = [
  { id: 'installed', label: { en: 'Installed', zh: '已安装' } },
  { id: 'official', label: { en: 'Official', zh: '官方' } },
  { id: 'third-party', label: { en: 'Curated', zh: '精选' } },
  { id: 'custom', label: { en: 'Custom', zh: '自定义' } },
];
const PLUGINS_PANEL_VISIBLE_CONTENT_LINES = 16;
const PLUGINS_PANEL_MAX_PANEL_LINES = 28;
const PLUGINS_PANEL_CHROME_LINES = 6;
const PLUGINS_PANEL_URL_LINES = 4;
const PLUGINS_PANEL_SUMMARY_LINES = 2;
const PLUGINS_PANEL_MIN_BODY_LINES = 5;
const PLUGINS_PANEL_EXTERNAL_LINES = 2;
const PLUGINS_PANEL_FOOTER_AND_TRANSCRIPT_ROWS = 3;
const PLUGINS_PANEL_DEFAULT_TERMINAL_ROWS = 30;

export class PluginsPanelView extends ScrollView {
  constructor() {
    super();
    this.style.borderTopStyle = 'solid';
    this.style.borderBottomStyle = 'solid';
    this.style.borderColor = themeColor('primary');
  }
}

interface PluginsListView {
  readonly listView: Box;
  readonly partnerBox: Box;
  readonly noticeBox: Box;
  readonly rowsBox: Box;
  readonly summary: HintRow;
  readonly sourceBox: Box;
  readonly sourceText: TextBlock;
}

interface PluginsPanelDom extends PluginsListView {
  readonly root: PluginsPanelView;
  readonly installingBox: Box;
  readonly installingText: TextBlock;
  readonly mainBox: Box;
  readonly hint: KeyHints;
  readonly tabs: DomTabStrip;
  readonly customView: Box;
  readonly spacer: Box;
  listKey: string;
  rowBindings: {
    readonly element: Box;
    readonly pointer: Span;
    readonly label: Span;
    readonly index: number;
  }[];
  laidOut:
    | { readonly width: number; readonly textWidth: number; readonly terminalRows: number }
    | undefined;
}

function buildListView(): PluginsListView {
  const partnerText = new TextBlock(t(PARTNERS_NOTE));
  partnerText.style.color = themeColor('textMuted');
  const partnerRow = new Box();
  partnerRow.style.paddingLeft = 1;
  partnerRow.append(partnerText);
  const partnerSpacer = new Box();
  partnerSpacer.style.height = 1;
  const partnerBox = new Box();
  partnerBox.append(partnerRow, partnerSpacer);

  const noticeBox = new Box();
  const rowsBox = new Box();
  const summary = new HintRow({ ...ONE_ROW, color: themeColor('textMuted') }, { paddingLeft: 1 });
  const sourceText = new TextBlock('');
  sourceText.style.textWrap = 'nowrap';
  sourceText.style.textOverflow = 'ellipsis';
  sourceText.style.color = themeColor('textMuted');
  const sourceBox = new Box();
  sourceBox.style.paddingLeft = 1;
  sourceBox.append(sourceText);
  const listSpacer = new Box();
  listSpacer.style.height = 1;
  const listView = new Box();
  listView.append(partnerBox, noticeBox, rowsBox, listSpacer, summary.element, sourceBox);
  return { listView, partnerBox, noticeBox, rowsBox, summary, sourceBox, sourceText };
}

export class PluginsPanelComponent extends FormDialogContainer<PluginsPanelDom> {
  private readonly opts: PluginsPanelOptions;
  private readonly source = new TextField({
    element: () => new DomInput(),
    legacy: () => legacyInput(() => this.installSource()),
  });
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
  }

  consumeLayoutChange(): boolean {
    const dom = this.dom;
    if (dom?.root.isConnected !== true) return false;
    const width = dom.root.getBoundingClientRect().width;
    const textWidth = dom.mainBox.getBoundingClientRect().width;
    const terminalRows = this.opts.terminalRows?.() ?? PLUGINS_PANEL_DEFAULT_TERMINAL_ROWS;
    if (
      dom.laidOut !== undefined &&
      dom.laidOut.width === width &&
      dom.laidOut.textWidth === textWidth &&
      dom.laidOut.terminalRows === terminalRows
    ) {
      return false;
    }
    dom.laidOut = { width, textWidth, terminalRows };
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
    this.showNewRows();
  }

  setInstalled(plugins: readonly PluginSummary[]): void {
    this.opts.installed = plugins;
    this.selectedIndex = Math.min(this.selectedIndex, Math.max(0, plugins.length - 1));
    this.listStart = Math.min(this.listStart, Math.max(0, plugins.length - 1));
    this.showNewRows();
  }

  setMarketplace(entries: readonly PluginMarketplaceEntry[], source: string): void {
    this.market = { status: 'loaded', entries, source };
    this.showNewRows();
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
    this.showNewRows();
  }

  private showNewRows(): void {
    if (this.dom !== undefined) this.dom.listKey = '';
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
    const targetIndex = ((nextIndex % count) + count) % count;
    if (targetIndex === this.activeTabIndex) return;
    this.activeTabIndex = targetIndex;
    this.selectedIndex = 0;
    this.listStart = 0;
    this.requestMarketplaceIfNeeded();
    this.syncDom(moveFocus);
  }

  handleInput(data: string): void {
    if (this.handlePanelKey(data)) return;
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
        this.source.legacy().handleInput(data);
        return;
    }
  }

  private handlePanelKey(data: string): boolean {
    if (matchesKey(data, Key.escape)) {
      this.opts.onCancel();
      return true;
    }
    if (matchesKey(data, Key.tab)) {
      this.selectTabIndex(this.activeTabIndex + 1, true);
      return true;
    }
    if (matchesKey(data, Key.shift('tab'))) {
      this.selectTabIndex(this.activeTabIndex - 1, true);
      return true;
    }
    return false;
  }

  private installSource(): void {
    const source = this.source.value.trim();
    if (source.length > 0) this.opts.onSelect({ kind: 'install-source', source });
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
    this.syncDom(false);
  }

  protected override createDom(): PluginsPanelDom {
    const root = new PluginsPanelView();
    this.press.watch(root);

    const makeTitle = (): DialogTitleRow =>
      new DialogTitleRow({ title: t({ en: 'Plugins', zh: '插件' }) });
    const makeSpacer = (): Box => {
      const box = new Box();
      box.style.height = 1;
      return box;
    };

    const installingText = new TextBlock('');
    installingText.style.color = themeColor('textMuted');
    const installingRow = new Box();
    installingRow.style.paddingLeft = 2;
    installingRow.append(installingText);
    const installingBox = new Box();
    installingBox.append(makeTitle(), makeSpacer(), installingRow, makeSpacer());

    const hint = new KeyHints('textMuted', { paddingLeft: 1 });
    const tabs = new DomTabStrip({
      tone: 'textMuted',
      shownAt: this.shownAt,
      wheelSteppable: true,
    });
    tabs.addEventListener('tabselect', (event) => {
      this.selectTabIndex(event.detail.index, true);
    });
    tabs.addEventListener('wheelstep', (event) => {
      this.selectTabIndex(this.activeTabIndex + event.detail.delta, true);
    });
    const list = buildListView();
    const customView = this.buildCustomView();
    const spacer = new Box();
    spacer.style.flexShrink = 1;
    const mainBox = new Box();
    mainBox.append(
      makeTitle(),
      hint.element,
      makeSpacer(),
      tabs,
      makeSpacer(),
      list.listView,
      customView,
    );

    root.append(installingBox, mainBox, spacer);
    bindPanelKeys(root, (data) => {
      if (this.handlePanelKey(data)) return true;
      if (!matchesKey(data, Key.enter)) return false;
      this.installSource();
      return true;
    });

    return {
      root,
      installingBox,
      installingText,
      mainBox,
      hint,
      tabs,
      ...list,
      customView,
      spacer,
      listKey: '',
      rowBindings: [],
      laidOut: undefined,
    };
  }

  private buildCustomView(): Box {
    const source = this.source.element();
    const urlCard = new Box();
    urlCard.style.borderStyle = 'rounded';
    urlCard.style.borderColor = themeColor('primary');
    urlCard.style.paddingLeft = 2;
    urlCard.append(promptedRow(source));
    focusOnPress(urlCard, source);
    const urlWrap = new Box();
    urlWrap.style.paddingLeft = 1;
    urlWrap.style.paddingRight = 1;
    urlWrap.append(urlCard);

    const note = new TextBlock(t(INSTALL_NOTE));
    note.style.color = themeColor('textMuted');
    const noteRow = new Box();
    noteRow.style.paddingLeft = 1;
    noteRow.append(note);
    const customSpacer = new Box();
    customSpacer.style.height = 1;
    const customView = new Box();
    customView.append(noteRow, customSpacer, urlWrap);
    return customView;
  }

  protected override syncDom(moveFocus: boolean): void {
    const dom = this.dom;
    if (dom === undefined) return;

    dom.installingBox.hidden = this.installing === undefined;
    dom.mainBox.style.height = this.installing === undefined ? undefined : 0;
    dom.spacer.hidden = this.installing !== undefined;
    showText(
      dom.installingText,
      t({ en: `Installing ${this.installing ?? ''}…`, zh: `正在安装 ${this.installing ?? ''}…` }),
    );

    const tab = this.activeTab.id;
    const rawHint =
      tab === 'installed'
        ? this.installedHint()
        : tab === 'custom'
          ? t({
              en: ' Tab switch · Enter install · Esc cancel',
              zh: ' Tab 切换标签页 · Enter 安装 · Esc 取消',
            })
          : this.marketplaceHint();
    dom.hint.text = rawHint.trimStart();

    const width = laidOutWidth(dom.root);
    const textWidth = laidOutWidth(dom.mainBox);
    const terminalRows = this.opts.terminalRows?.() ?? PLUGINS_PANEL_DEFAULT_TERMINAL_ROWS;
    const panelRows = terminalRows - PLUGINS_PANEL_FOOTER_AND_TRANSCRIPT_ROWS;
    const freeRows = panelRows - PLUGINS_PANEL_CHROME_LINES - PLUGINS_PANEL_MIN_BODY_LINES;
    const shownHintRows = (at: number): number =>
      Math.max(1, Math.min(freeRows, hintRows(dom.hint.text, at - 1)));
    dom.hint.element.style.height = shownHintRows(textWidth);
    const chromeRows = PLUGINS_PANEL_CHROME_LINES + shownHintRows(width);
    dom.tabs.disabled = !this.isFocused || this.installing !== undefined;
    dom.tabs.sync(
      PLUGINS_PANEL_TABS.map((entry) => ({ text: ` ${t(entry.label)} ` })),
      this.activeTabIndex,
      textWidth,
    );

    const isCustom = tab === 'custom';
    dom.listView.hidden = isCustom;
    dom.customView.hidden = !isCustom;

    const usedBodyRows = isCustom
      ? PLUGINS_PANEL_URL_LINES + textRows(t(INSTALL_NOTE), width - 1)
      : this.syncListDom(dom, tab, width, chromeRows);

    const targetLines = Math.min(PLUGINS_PANEL_MAX_PANEL_LINES, panelRows);
    dom.spacer.style.height = Math.max(0, targetLines - chromeRows - usedBodyRows);

    syncControlFocus(
      [{ element: this.source.element(), active: isCustom }],
      moveFocus && this.isFocused,
    );
  }

  private syncListDom(
    dom: PluginsPanelDom,
    tab: Exclude<PluginsPanelTabId, 'custom'>,
    width: number,
    chromeRows: number,
  ): number {
    const showPartners = tab === 'third-party' && this.catalogIsDefault;
    dom.partnerBox.hidden = !showPartners;
    if (tab === 'installed') return this.syncInstalledDom(dom, width, chromeRows);
    const partnerRows = showPartners ? 1 + textRows(t(PARTNERS_NOTE), width - 1) : 0;
    return partnerRows + this.syncMarketplaceDom(dom, tab, width, chromeRows + partnerRows);
  }

  private syncInstalledDom(dom: PluginsPanelDom, width: number, chromeRows: number): number {
    const { installed } = this.opts;
    const descWidth = Math.max(1, width - 4);
    const rowCounts = installed.map(
      (plugin) => 1 + wrapWords(overviewPluginDescription(plugin), descWidth).length,
    );
    const view = this.visibleListRange(
      rowCounts,
      chromeRows + PLUGINS_PANEL_SUMMARY_LINES + PLUGINS_PANEL_FOOTER_AND_TRANSCRIPT_ROWS,
    );

    dom.noticeBox.replaceChildren();
    dom.sourceBox.hidden = true;
    dom.summary.text = this.installedSummary(view);

    const slice = installed.slice(view.start, view.end);
    this.rebuildRowsIfChanged(
      dom,
      `installed:${String(view.start)}-${String(view.end)}`,
      t({ en: 'No plugins installed.', zh: '还没有安装插件。' }),
      () =>
        slice.map((plugin, offset) => this.buildInstalledRowDom(dom, plugin, view.start + offset)),
    );
    return PLUGINS_PANEL_SUMMARY_LINES + shownRows(rowCounts, view);
  }

  private syncMarketplaceDom(
    dom: PluginsPanelDom,
    tab: 'official' | 'third-party',
    width: number,
    chromeRows: number,
  ): number {
    const { market } = this;
    const entries = tab === 'official' ? this.officialEntries : this.thirdPartyEntries;
    const notices = this.marketplaceNotices();
    dom.noticeBox.replaceChildren(
      ...notices.map(({ text, tone }) => {
        const block = new TextBlock(text);
        block.style.color = themeColor(tone);
        const row = new Box();
        row.style.paddingLeft = 2;
        row.append(block);
        return row;
      }),
    );
    const noticeRows = notices.reduce((rows, { text }) => rows + textRows(text, width - 2), 0);
    dom.sourceBox.hidden = market.status !== 'loaded';

    if (market.status !== 'loaded' && entries.length === 0) {
      dom.listKey = `market-empty:${market.status}`;
      dom.rowBindings = [];
      dom.rowsBox.replaceChildren();
      dom.summary.text = '';
      return noticeRows + 1;
    }

    const rowCounts = entries.map((entry) => 1 + this.marketplaceRowDescription(entry, width).length);
    const sourceRows = market.status === 'loaded' ? 1 : 0;
    const view = this.visibleListRange(
      rowCounts,
      chromeRows +
        noticeRows +
        PLUGINS_PANEL_SUMMARY_LINES +
        sourceRows +
        PLUGINS_PANEL_FOOTER_AND_TRANSCRIPT_ROWS,
    );

    dom.summary.text = this.marketplaceSummary(entries);
    if (market.status === 'loaded') showText(dom.sourceText, marketplaceSourceText(market.source));

    const slice = entries.slice(view.start, view.end);
    const textWidth = laidOutWidth(dom.mainBox);
    this.rebuildRowsIfChanged(
      dom,
      `${tab}:${String(textWidth)}:${String(view.start)}-${String(view.end)}`,
      t({ en: 'No plugins found.', zh: '没有找到插件。' }),
      () =>
        slice.map((entry, offset) =>
          this.buildMarketplaceRowDom(
            dom,
            entry,
            view.start + offset,
            this.marketplaceRowDescription(entry, textWidth),
          ),
        ),
    );
    return noticeRows + PLUGINS_PANEL_SUMMARY_LINES + sourceRows + shownRows(rowCounts, view);
  }

  private marketplaceNotices(): readonly { readonly text: string; readonly tone: ColorToken }[] {
    if (this.market.status === 'loaded') return [];
    if (this.market.status !== 'error')
      return [
        { text: t({ en: 'Loading marketplace…', zh: '正在加载插件市场…' }), tone: 'textMuted' },
      ];
    return [
      {
        text: t({
          en: `Marketplace unavailable: ${this.market.message}`,
          zh: `无法加载插件市场：${this.market.message}`,
        }),
        tone: 'warning',
      },
      {
        text: t({
          en: 'Use the Custom tab to install from a URL.',
          zh: '可以在「自定义」标签页中从 URL 安装。',
        }),
        tone: 'textMuted',
      },
    ];
  }

  private rebuildRowsIfChanged(
    dom: PluginsPanelDom,
    key: string,
    emptyText: string,
    build: () => Box[],
  ): void {
    if (dom.listKey !== key) {
      dom.listKey = key;
      dom.rowBindings = [];
      const rows = build();
      if (rows.length > 0) {
        dom.rowsBox.replaceChildren(...rows);
      } else {
        const empty = new TextBlock(emptyText);
        empty.style.textWrap = 'nowrap';
        empty.style.textOverflow = 'ellipsis';
        empty.style.color = themeColor('textMuted');
        const emptyRow = new Box();
        emptyRow.style.paddingLeft = 2;
        emptyRow.append(empty);
        dom.rowsBox.replaceChildren(emptyRow);
      }
    }
    this.paintDomSelection(dom);
  }

  private bindPluginRowDom(
    dom: PluginsPanelDom,
    element: Box,
    pointer: Span,
    label: Span,
    index: number,
    onActivate: () => void,
  ): Box {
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
    dom.rowBindings.push({ element, pointer, label, index });
    return element;
  }

  private buildInstalledRowDom(dom: PluginsPanelDom, plugin: PluginSummary, index: number): Box {
    const { line: head, pointer, label } = choiceLine(plugin.displayName);
    const status = pluginStatus(plugin);
    const statusSpan = new Span(`  ${status.text}`);
    statusSpan.style.color = themeColor(status.tone);
    head.append(statusSpan);
    const update = this.installedUpdateStatus(plugin);
    if (update !== undefined) {
      const updateSpan = new Span(`  ${updateText(update)}`);
      updateSpan.style.color = themeColor('warning');
      head.append(updateSpan);
    }
    if (this.opts.pluginHint?.id === plugin.id) {
      const hintSpan = new Span(`  ${this.opts.pluginHint.text}`);
      hintSpan.style.color = themeColor('warning');
      head.append(hintSpan);
    }
    const element = new Box();
    element.append(head);
    const descWords = overviewPluginDescription(plugin).trim().split(/\s+/).join(' ');
    if (descWords.length > 0) {
      const desc = new TextBlock(descWords);
      desc.style.color = themeColor('textMuted');
      const descRow = new Box();
      descRow.style.paddingLeft = 4;
      descRow.append(desc);
      element.append(descRow);
    }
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

  private marketplaceRowStatus(entry: PluginMarketplaceEntry): StatusText {
    const capability = this.capabilityForEntry(entry);
    return marketplaceEntryIsCloudOnly(entry)
      ? { text: t({ en: 'cloud only', zh: '仅限云端' }), tone: 'textDim' }
      : capability?.install.running === true
        ? { text: t({ en: 'installing…', zh: '正在安装…' }), tone: 'primary' }
        : marketplaceEntryStatus(entry, this.installedPluginForEntry(entry));
  }

  private marketplaceRowDescription(entry: PluginMarketplaceEntry, width: number): string[] {
    const descWidth = Math.max(1, width - 4);
    const description =
      this.activeTab.id === 'official'
        ? officialMarketplaceEntryDescription(entry)
        : marketplaceEntryDescription(entry);
    const lines = wrapWords(description, descWidth);
    const visible = lines.slice(0, 3);
    if (lines.length > 3) visible[2] = truncateToWidth(`${visible[2]}…`, descWidth, ELLIPSIS);
    return visible;
  }

  private buildMarketplaceRowDom(
    dom: PluginsPanelDom,
    entry: PluginMarketplaceEntry,
    index: number,
    descLines: readonly string[],
  ): Box {
    const { line: head, pointer, label } = choiceLine(entry.displayName);
    const status = this.marketplaceRowStatus(entry);
    const statusSpan = new Span(`  ${status.text}`);
    statusSpan.style.color = themeColor(status.tone);
    head.append(statusSpan);
    const element = new Box();
    element.append(
      head,
      ...descLines.map((line) => {
        const block = new TextBlock(line);
        block.style.textWrap = 'nowrap';
        block.style.textOverflow = 'ellipsis';
        block.style.color = themeColor('textMuted');
        const row = new Box();
        row.style.paddingLeft = 4;
        row.append(block);
        return row;
      }),
    );
    return this.bindPluginRowDom(dom, element, pointer, label, index, () => {
      if (!marketplaceEntryIsCloudOnly(entry)) {
        this.opts.onSelect({ kind: 'install', entry });
      }
    });
  }

  private paintDomSelection(dom: PluginsPanelDom): void {
    const hover = this.isFocused ? { backgroundColor: CONTROL_HOVER_BG } : undefined;
    for (const binding of dom.rowBindings) {
      showChoice(binding.pointer, binding.label, binding.index === this.selectedIndex);
      binding.element.style['&:hover'] = hover;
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
          ? t({
              en: ' Tab switch · Enter install · Esc cancel',
              zh: ' Tab 切换标签页 · Enter 安装 · Esc 取消',
            })
          : this.marketplaceHint();
    const lines: string[] = [
      fgHex(colors.primary)('─'.repeat(width)),
      fgHex(colors.primary).bold(t({ en: ' Plugins', zh: ' 插件' })),
      mutedHintLine(hint, colors),
      '',
      renderTabStrip({
        labels: PLUGINS_PANEL_TABS.map((entry) => t(entry.label)),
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
    lines.push(fgHex(colors.primary)('─'.repeat(width)));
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
        fgHex(colors.textMuted)(t({ en: '  No plugins installed.', zh: '  还没有安装插件。' })),
      );
    } else {
      for (let i = view.start; i < view.end; i++) {
        lines.push(...rows[i]!);
      }
    }
    lines.push('');
    lines.push(mutedHintLine(` ${this.installedSummary(view)}`, colors));
  }

  private installedSummary(view: { readonly start: number; readonly end: number }): string {
    const position = this.selectedIndex + 1;
    const total = this.opts.installed.length;
    return view.start > 0 || view.end < total
      ? t({ en: `${position} / ${total} installed`, zh: `${position} / ${total} 个已安装插件` })
      : t({ en: `${total} installed`, zh: `${total} 个已安装插件` });
  }

  private marketplaceSummary(entries: readonly PluginMarketplaceEntry[]): string {
    const position = this.selectedIndex + 1;
    const total = entries.length;
    const installed = entries.filter((entry) => this.isMarketplaceEntryInstalled(entry)).length;
    return total > 0
      ? t({
          en: `${position} / ${total} · ${installed} installed`,
          zh: `${position} / ${total} · 已安装 ${installed} 个`,
        })
      : t({ en: `${installed} installed`, zh: `已安装 ${installed} 个` });
  }

  private marketplaceHint(): string {
    const entries = this.activeTab.id === 'official' ? this.officialEntries : this.thirdPartyEntries;
    const entry = entries[this.selectedIndex];
    return entry !== undefined && marketplaceEntryIsCloudOnly(entry)
      ? t({
          en: ' Tab switch · ↑↓ navigate · Esc cancel',
          zh: ' Tab 切换标签页 · ↑↓ 移动 · Esc 取消',
        })
      : t({
          en: ' Tab switch · ↑↓ navigate · Enter install · Esc cancel',
          zh: ' Tab 切换标签页 · ↑↓ 移动 · Enter 安装 · Esc 取消',
        });
  }

  private installedHint(): string {
    const plugin = this.opts.installed[this.selectedIndex];
    if (plugin?.managed === true) {
      return t({
        en: ' Tab switch · ↑↓ navigate · Enter details · M MCP · I details · R reload · Esc cancel',
        zh: ' Tab 切换标签页 · ↑↓ 移动 · Enter 详情 · M MCP · I 详情 · R 重新加载 · Esc 取消',
      });
    }
    const hasUpdate = plugin !== undefined && this.installedUpdateStatus(plugin) !== undefined;
    const enter = hasUpdate
      ? t({ en: 'Enter update', zh: 'Enter 更新' })
      : t({ en: 'Enter details', zh: 'Enter 详情' });
    return t({
      en: ` Tab switch · ↑↓ navigate · Space toggle · D remove · M MCP · ${enter} · I details · R reload · Esc cancel`,
      zh: ` Tab 切换标签页 · ↑↓ 移动 · Space 启用/停用 · D 移除 · M MCP · ${enter} · I 详情 · R 重新加载 · Esc 取消`,
    });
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
    const status = pluginStatus(plugin);
    const update = this.installedUpdateStatus(plugin);
    let line = formatPointerLabel(plugin.displayName, index === this.selectedIndex, colors);
    line += '  ' + fgHex(colors[status.tone])(status.text);
    if (update !== undefined) {
      line += '  ' + fgHex(colors.warning)(updateText(update));
    }
    if (this.opts.pluginHint?.id === plugin.id) {
      line += '  ' + fgHex(colors.warning)(this.opts.pluginHint.text);
    }
    const descWidth = Math.max(1, width - 4);
    const out = [line];
    for (const descLine of wrapWords(overviewPluginDescription(plugin), descWidth)) {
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
      lines.push(
        fgHex(colors.textMuted)(t({ en: '  Loading marketplace…', zh: '  正在加载插件市场…' })),
      );
      if (entries.length === 0) return;
    } else if (this.market.status === 'error') {
      lines.push(
        fgHex(colors.warning)(
          t({
            en: `  Marketplace unavailable: ${this.market.message}`,
            zh: `  无法加载插件市场：${this.market.message}`,
          }),
        ),
      );
      lines.push(
        mutedHintLine(
          t({
            en: '  Use the Custom tab to install from a URL.',
            zh: '  可以在「自定义」标签页中从 URL 安装。',
          }),
          colors,
        ),
      );
      if (entries.length === 0) return;
    }
    const rows = entries.map((entry, index) => this.renderMarketplaceRow(entry, index, width));
    const reservedLines = lines.length + 3 +
      (this.market.status === 'loaded' ? 1 : 0) + PLUGINS_PANEL_EXTERNAL_LINES;
    const view = this.visibleListRange(rows.map((row) => row.length), reservedLines);
    if (entries.length === 0) {
      lines.push(
        fgHex(colors.textMuted)(t({ en: '  No plugins found.', zh: '  没有找到插件。' })),
      );
    } else {
      for (let i = view.start; i < view.end; i++) {
        lines.push(...rows[i]!);
      }
    }
    lines.push('');
    lines.push(mutedHintLine(` ${this.marketplaceSummary(entries)}`, colors));
    if (this.market.status === 'loaded') {
      lines.push(mutedHintLine(` ${marketplaceSourceText(this.market.source)}`, colors));
    }
  }

  private renderOfficial(lines: string[], width: number): void {
    this.renderMarketplaceTab(lines, width, this.officialEntries);
  }

  private renderThirdParty(lines: string[], width: number): void {
    if (this.catalogIsDefault) {
      const colors = currentTheme.palette;
      lines.push(mutedHintLine(` ${t(PARTNERS_NOTE)}`, colors));
      lines.push('');
    }
    this.renderMarketplaceTab(lines, width, this.thirdPartyEntries);
  }

  private renderMarketplaceRow(entry: PluginMarketplaceEntry, index: number, width: number): string[] {
    const colors = currentTheme.palette;
    const status = this.marketplaceRowStatus(entry);
    return [
      formatPointerLabel(entry.displayName, index === this.selectedIndex, colors) +
        '  ' +
        fgHex(colors[status.tone])(status.text),
      ...this.marketplaceRowDescription(entry, width).map((line) =>
        mutedHintLine(`    ${line}`, colors),
      ),
    ];
  }

  private renderCustom(lines: string[], width: number): void {
    const colors = currentTheme.palette;
    lines.push(mutedHintLine(` ${t(INSTALL_NOTE)}`, colors));
    lines.push('');
    lines.push(...renderUrlInputBox(this.source.legacy(), this.focused, width, colors));
  }

  private renderInstalling(width: number): string[] {
    const colors = currentTheme.palette;
    const lines = [
      fgHex(colors.primary)('─'.repeat(width)),
      fgHex(colors.primary).bold(t({ en: ' Plugins', zh: ' 插件' })),
      '',
      fgHex(colors.textMuted)(
        t({ en: `  Installing ${this.installing}…`, zh: `  正在安装 ${this.installing}…` }),
      ),
      '',
      fgHex(colors.primary)('─'.repeat(width)),
    ];
    return lines.map((line) => truncateToWidth(line, width, ELLIPSIS));
  }
}

function buildMcpItems(info: PluginInfo): PluginsOverviewItem[] {
  const items: PluginsOverviewItem[] = info.mcpServers.map((server) => ({
    value: `${MCP_SERVER_PREFIX}${server.name}`,
    kind: 'plugin',
    label: server.name,
    status: enabledStatus(server.enabled),
    key:
      info.managed === true
        ? undefined
        : server.enabled
          ? t({ en: 'Enter/Space disable', zh: 'Enter/Space 停用' })
          : t({ en: 'Enter/Space enable', zh: 'Enter/Space 启用' }),
    description: mcpServerDescription(server, info.managed === true),
  }));
  items.push({
    value: 'back',
    kind: 'action',
    label: t({ en: 'Back to installed plugins', zh: '返回已安装的插件' }),
    description: t({ en: 'Return to the local plugin manager.', zh: '回到插件管理面板。' }),
  });
  return items;
}

function mcpServerDescription(server: PluginMcpServerInfo, managed: boolean): string {
  const managedBy = managed ? t({ en: 'Managed by organization · ', zh: '由组织管理 · ' }) : '';
  if (server.transport === 'http' || server.transport === 'sse') {
    return `${managedBy}${server.transport.toUpperCase()} · ${server.url ?? server.runtimeName}`;
  }
  const args = server.args !== undefined && server.args.length > 0 ? ` ${server.args.join(' ')}` : '';
  const command = `${server.command ?? ''}${args}`.trim();
  const cwd =
    server.cwd === undefined
      ? ''
      : t({ en: ` · cwd ${server.cwd}`, zh: ` · 工作目录 ${server.cwd}` });
  return `${managedBy}stdio · ${command || server.runtimeName}${cwd}`;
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
  if (tier === 'official') return t({ en: 'Official plugin', zh: '官方插件' });
  if (tier === 'curated') return t({ en: 'Curated plugin', zh: '精选插件' });
  return t({ en: 'Plugin', zh: '插件' });
}

function marketplaceEntryIsVisible(entry: PluginMarketplaceEntry): boolean {
  return marketplaceEntryVisibleOnHost(entry, 'cli', process.platform);
}

function marketplaceEntryIsCloudOnly(entry: PluginMarketplaceEntry): boolean {
  const platforms: readonly string[] | undefined = entry.platforms;
  return platforms?.every((platform) => platform === 'cloud') === true;
}

function installText(entry: PluginMarketplaceEntry): string {
  return entry.version === undefined
    ? t({ en: 'install', zh: '可安装' })
    : t({ en: `install v${entry.version}`, zh: `可安装 v${entry.version}` });
}

function installedText(version: string | undefined): string {
  return version === undefined
    ? t({ en: 'installed', zh: '已安装' })
    : t({ en: `installed · v${version}`, zh: `已安装 · v${version}` });
}

function updateText({
  local,
  latest,
}: {
  readonly local: string;
  readonly latest: string;
}): string {
  return t({ en: `update ${local} → ${latest}`, zh: `可更新 ${local} → ${latest}` });
}

function marketplaceSourceText(source: string): string {
  return t({ en: `Source: ${source}`, zh: `来源：${source}` });
}

function marketplaceEntryStatus(
  entry: PluginMarketplaceEntry,
  installed: PluginSummary | undefined,
): StatusText {
  const status = computeUpdateStatus(entry.version, installed?.version, installed !== undefined);
  switch (status.kind) {
    case 'update':
      return { text: updateText(status), tone: 'warning' };
    case 'up-to-date':
      return { text: installedText(status.version), tone: 'textDim' };
    case 'not-installed':
      return { text: installText(entry), tone: 'primary' };
  }
}

function shownRows(
  rowCounts: readonly number[],
  view: { readonly start: number; readonly end: number },
): number {
  if (rowCounts.length === 0) return 1;
  return rowCounts.slice(view.start, view.end).reduce((total, rows) => total + rows, 0);
}

function formatPointerLabel(label: string, selected: boolean, colors: ColorPalette): string {
  const pointer = selected ? SELECT_POINTER : ' ';
  const labelStyle = selected ? fgHex(colors.primary).bold : fgHex(colors.text);
  const prefix = fgHex(selected ? colors.primary : colors.textDim)(`  ${pointer} `);
  return prefix + labelStyle(label);
}

function sectionLabel(label: string, colors: ColorPalette): string {
  return fgHex(colors.textDim).bold(` ${label}`);
}

function mutedHintLine(text: string, colors?: ColorPalette): string {
  if (colors !== undefined) {
    return fgHex(colors.textMuted)(text);
  }
  return currentTheme.fg('textMuted', text);
}
