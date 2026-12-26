import { homedir as osHomedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

import { homeRelativePath } from '@moonshot-ai/agent-core-v2/_base/utils/paths';
import {
  isRemoteOrGitPluginSource,
  log,
  type CapabilityStatus,
  type PluginInfo,
  type PluginSummary,
  type Session,
} from '@moonshot-ai/kimi-code-sdk/lite';

import { Markdown } from '#/tui/components/markdown/markdown';

import {
  PluginInstallTrustConfirmComponent,
  PluginMcpSelectorComponent,
  PluginRemoveConfirmComponent,
  PluginStopProcessesConfirmComponent,
  PluginsPanelComponent,
  type PluginInstallTrustConfirmOptions,
  type PluginInstallTrustConfirmResult,
  type PluginMcpSelection,
  type PluginRemoveConfirmResult,
  type PluginsPanelSelection,
  type PluginsPanelTabId,
} from '../components/dialogs/plugins-selector';
import { BlankLineComponent } from '../components/messages/blank-line';
import {
  pluginsInfoParts,
  pluginsListParts,
} from '../components/messages/plugins-status-panel';
import { UsagePanelComponent } from '../components/messages/usage-panel';
import { createMarkdownTheme } from '../theme/pi-tui-theme';
import { formatErrorMessage } from '../utils/event-payload';
import { createMarkdownOptions } from '../utils/markdown-options';
import {
  capabilityIdForMarketplaceEntry,
  installedPluginForMarketplaceEntry,
  isCapabilityPluginId,
} from '../utils/capability-marketplace';
import {
  describePluginSource,
  formatPluginSourceLabel,
  isOfficialPluginInstall,
  isOfficialPluginSource,
} from '../utils/plugin-source-label';
import {
  KIMI_CODE_PLUGIN_MARKETPLACE_URL_ENV,
  QUOTA_CONSUMING_PLUGIN_IDS,
} from '#/constant/app';
import { t, type LocalizedText } from '#/tui/i18n';
import {
  loadPluginMarketplace,
  withMarketplaceLatestVersions,
  type PluginMarketplaceEntry,
} from '#/utils/plugin-marketplace';
import {
  isMembershipCreditPluginEntry,
  pluginMembershipUpgradeUrl,
  probePluginInstallMembership,
} from '#/utils/plugin-membership';
import type { SlashCommandHost } from './dispatch';

interface ShowPluginsPickerOptions {
  readonly selectedId?: string;
  readonly pluginHint?: {
    readonly id: string;
    readonly text: string;
  };
  readonly initialTab?: PluginsPanelTabId;
  readonly marketplaceSource?: string;
}

interface PluginMcpServerHint {
  readonly server: string;
  readonly text: string;
}

interface ShowPluginMcpPickerOptions {
  readonly selectedServer?: string;
  readonly serverHint?: PluginMcpServerHint;
}

type PluginApi = Pick<
  Session,
  | 'listPlugins'
  | 'installPlugin'
  | 'setPluginEnabled'
  | 'setPluginMcpServerEnabled'
  | 'removePlugin'
  | 'reloadPlugins'
  | 'getPluginInfo'
>;

async function resolvePluginApi(host: SlashCommandHost): Promise<PluginApi> {
  if (host.session !== undefined) return host.session;
  return {
    listPlugins: () => host.harness.listPlugins(),
    installPlugin: (source) => host.harness.installPlugin(source),
    setPluginEnabled: (id, enabled) => host.harness.setPluginEnabled(id, enabled),
    setPluginMcpServerEnabled: (id, server, enabled) =>
      host.harness.setPluginMcpServerEnabled(id, server, enabled),
    removePlugin: (id) => host.harness.removePlugin(id),
    reloadPlugins: () => host.harness.reloadPlugins(),
    getPluginInfo: (id) => host.harness.getPluginInfo(id),
  };
}

export async function handlePluginsCommand(host: SlashCommandHost, rawArgs: string): Promise<void> {
  const args = rawArgs.trim().split(/\s+/).filter((part) => part.length > 0);
  const sub = args[0];
  const rest = args.slice(1);
  const session = await resolvePluginApi(host);

  try {
    if (sub === undefined) {
      await showPluginsPicker(host);
      return;
    }
    if (sub === 'list') {
      await renderPluginsList(host);
      return;
    }
    if (sub === 'install') {
      const source = rest.join(' ').trim();
      if (source.length === 0) {
        host.showError(
          t({
            en: 'Usage: /plugins install <local-path-or-zip-url>',
            zh: '用法：/plugins install <本地路径或 zip URL>',
          }),
        );
        return;
      }
      if (!(await confirmInstallTrust(host, source, isOfficialPluginSource(source)))) {
        host.showStatus(t({ en: 'Install cancelled.', zh: '已取消安装。' }));
        return;
      }
      const spinner = host.showProgressSpinner(
        t({
          en: `Installing plugin from ${truncateForStatus(source)}…`,
          zh: `正在从 ${truncateForStatus(source)} 安装插件…`,
        }),
      );
      try {
        await installPluginFromSource(host, source);
        spinner.stop({
          ok: true,
          label: t({ en: `Install finished — see details below.`, zh: `安装完成，详情见下方。` }),
        });
      } catch (error) {
        spinner.stop({
          ok: false,
          label: t({
            en: `Install failed: ${formatErrorMessage(error)}`,
            zh: `安装失败：${formatErrorMessage(error)}`,
          }),
        });
        throw error;
      }
      return;
    }
    if (sub === 'marketplace') {
      const marketplaceSource = rest.join(' ').trim() || undefined;
      await showPluginsPicker(host, {
        initialTab: marketplaceSource === undefined ? 'official' : 'third-party',
        marketplaceSource,
      });
      return;
    }
    if (sub === 'info') {
      const id = rest[0];
      if (id === undefined) {
        await showPluginsPicker(host);
        return;
      }
      await renderPluginInfo(host, id);
      return;
    }
    if (sub === 'mcp') {
      const action = rest[0];
      const id = rest[1];
      const server = rest[2];
      if ((action !== 'enable' && action !== 'disable') || id === undefined || server === undefined) {
        host.showError(
          t({
            en: 'Usage: /plugins mcp enable|disable <id> <server>',
            zh: '用法：/plugins mcp enable|disable <id> <server>',
          }),
        );
        return;
      }
      await session.setPluginMcpServerEnabled(id, server, action === 'enable');
      host.showStatus(
        t({
          en: `${action === 'enable' ? 'Enabled' : 'Disabled'} MCP server ${server} for ${id}. Run /reload or /new to apply.`,
          zh:
            action === 'enable'
              ? `已启用 ${id} 的 MCP server ${server}。运行 /reload 或 /new 后生效。`
              : `已停用 ${id} 的 MCP server ${server}。运行 /reload 或 /new 后生效。`,
        }),
      );
      return;
    }
    if (sub === 'enable' || sub === 'disable') {
      const id = rest[0];
      if (id === undefined) {
        await showPluginsPicker(host);
        return;
      }
      await applyPluginEnabled(host, id, sub === 'enable');
      return;
    }
    if (sub === 'remove') {
      const id = rest[0];
      if (id === undefined) {
        host.showError(t({ en: 'Usage: /plugins remove <id>', zh: '用法：/plugins remove <id>' }));
        return;
      }
      if (!(await confirmRemovePlugin(host, id))) {
        host.showStatus(t({ en: `Remove cancelled: ${id}.`, zh: `已取消移除 ${id}。` }));
        return;
      }
      await removePlugin(host, id);
      return;
    }
    if (sub === 'reload') {
      await reloadPlugins(host);
      return;
    }
    const plugins = await session.listPlugins();
    if (plugins.some((plugin) => plugin.id === sub)) {
      await renderPluginInfo(host, sub);
      return;
    }
    host.showError(
      t({
        en: `Unknown /plugins action: ${sub}. Run /plugins to choose interactively.`,
        zh: `未知的 /plugins 操作：${sub}。运行 /plugins 可以在面板中选择。`,
      }),
    );
  } catch (error) {
    host.showError(
      t({
        en: `/plugins ${sub ?? ''} failed: ${formatErrorMessage(error)}`,
        zh: `/plugins ${sub ?? ''} 执行失败：${formatErrorMessage(error)}`,
      }),
    );
  }
}

type CapabilityApi = Pick<Session, 'listCapabilities' | 'getCapability' | 'installCapability'>;

async function resolveCapabilityApi(host: SlashCommandHost): Promise<CapabilityApi> {
  if (host.session !== undefined) return host.session;
  return host.harness;
}

function logCapabilityStatus(capability: CapabilityStatus, installed?: boolean): void {
  const payload = {
    capabilityId: capability.id,
    pluginId: capability.pluginId,
    installed,
    supported: capability.supported,
    state: capability.state,
    version: capability.version,
    install: capability.install,
    steps: capability.steps,
  };
  const hasStepIssues = capability.steps.some((step) => step.state !== 'ok');
  if (
    capability.install.error !== undefined ||
    (installed !== false && hasStepIssues)
  ) {
    log.warn('capability needs attention', payload);
  } else {
    log.info('capability status', payload);
  }
}

async function showPluginsPicker(
  host: SlashCommandHost,
  options?: ShowPluginsPickerOptions,
): Promise<void> {
  let plugins: readonly PluginSummary[];
  try {
    plugins = await (await resolvePluginApi(host)).listPlugins();
  } catch (error) {
    host.showError(
      t({
        en: `Failed to load plugins: ${formatErrorMessage(error)}`,
        zh: `加载插件失败：${formatErrorMessage(error)}`,
      }),
    );
    return;
  }

  let capabilities: readonly CapabilityStatus[] = [];
  try {
    capabilities = await (await resolveCapabilityApi(host)).listCapabilities();
  } catch (error) {
    log.warn('capability status unavailable', { error });
  }

  for (const capability of capabilities) {
    const installed = installedPluginForMarketplaceEntry(
      capability.pluginId ?? capability.id,
      plugins,
      capability,
      true,
    );
    logCapabilityStatus(capability, installed !== undefined);
  }

  const catalogIsDefault = isDefaultMarketplaceCatalog(options?.marketplaceSource);
  const panel = new PluginsPanelComponent({
    installed: plugins,
    capabilities,
    catalogIsDefault,
    initialTab: options?.initialTab,
    selectedId: options?.selectedId,
    pluginHint: options?.pluginHint,
    terminalRows: () => host.state.terminal.rows,
    onSelect: (selection) => {
      void handlePluginsPanelSelection(
        host,
        panel,
        selection,
        catalogIsDefault,
        options?.marketplaceSource !== undefined ||
        process.env[KIMI_CODE_PLUGIN_MARKETPLACE_URL_ENV] !== undefined
          ? panel.marketplaceSource()
          : undefined,
      ).catch((error: unknown) => {
        host.showError(
          t({
            en: `/plugins failed: ${formatErrorMessage(error)}`,
            zh: `/plugins 执行失败：${formatErrorMessage(error)}`,
          }),
        );
      });
    },
    onCancel: () => {
      host.restoreEditor();
    },
    onRequestMarketplace: () => {
      void loadMarketplaceCatalog(host, panel, options?.marketplaceSource);
    },
  });
  host.mountEditorReplacement(panel);
  if (options?.initialTab !== 'custom') {
    panel.setMarketplaceLoading();
    void loadMarketplaceCatalog(host, panel, options?.marketplaceSource);
  }
}

function isDefaultMarketplaceCatalog(
  source: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (source !== undefined) return false;
  if (env[KIMI_CODE_PLUGIN_MARKETPLACE_URL_ENV] !== undefined) {
    return env['KIMI_CODE_PLUGIN_MARKETPLACE_FROM_DEV_SERVER'] === '1';
  }
  return true;
}

async function loadMarketplaceCatalog(
  host: SlashCommandHost,
  panel: PluginsPanelComponent,
  source: string | undefined,
): Promise<void> {
  try {
    const catalog = await loadPluginMarketplace({
      workDir: host.state.appState.workDir,
      source,
      reconcileAvailability: async (changed) => {
        if (!changed) return;
        const plugins = await resolvePluginApi(host);
        await plugins.reloadPlugins();
        await host.refreshPluginCommands(host.session);
        panel.setInstalled(await plugins.listPlugins());
      },
    });
    panel.setMarketplace(catalog.plugins, catalog.source);
    panel.setMarketplaceCatalogVersions(catalog.plugins);
    host.state.ui.requestRender();
    try {
      const enriched = await withMarketplaceLatestVersions(catalog);
      panel.setMarketplace(enriched.plugins, enriched.source);
    } catch (error) {
      log.warn('marketplace version lookup failed', { error });
    }
    host.state.ui.requestRender();
  } catch (error) {
    panel.setMarketplaceError(formatErrorMessage(error));
    host.state.ui.requestRender();
  }
}

async function showPluginMcpPicker(
  host: SlashCommandHost,
  id: string,
  options?: ShowPluginMcpPickerOptions,
): Promise<void> {
  let info: PluginInfo;
  try {
    info = await (await resolvePluginApi(host)).getPluginInfo(id);
  } catch (error) {
    host.showError(
      t({
        en: `Failed to load plugin MCP servers: ${formatErrorMessage(error)}`,
        zh: `加载插件的 MCP server 失败：${formatErrorMessage(error)}`,
      }),
    );
    return;
  }

  host.mountEditorReplacement(
    new PluginMcpSelectorComponent({
      info,
      selectedServer: options?.selectedServer,
      serverHint: options?.serverHint,
      onSelect: (selection) => {
        void handlePluginMcpSelection(host, selection).catch((error: unknown) => {
          host.showError(
            t({
              en: `/plugins mcp failed: ${formatErrorMessage(error)}`,
              zh: `/plugins mcp 执行失败：${formatErrorMessage(error)}`,
            }),
          );
        });
      },
      onCancel: () => {
        host.restoreEditor();
        void showPluginsPicker(host, { selectedId: id });
      },
    }),
  );
}

async function confirmRemovePlugin(host: SlashCommandHost, id: string): Promise<boolean> {
  let displayName = id;
  try {
    displayName = (await (await resolvePluginApi(host)).getPluginInfo(id)).displayName;
  } catch {}

  return new Promise((resolveConfirmed) => {
    host.mountEditorReplacement(
      new PluginRemoveConfirmComponent({
        id,
        displayName,
        onDone: (result: PluginRemoveConfirmResult) => {
          host.restoreEditor();
          resolveConfirmed(result.kind === 'confirm');
        },
      }),
    );
  });
}

async function confirmInstallTrust(
  host: SlashCommandHost,
  label: string,
  official: boolean,
): Promise<boolean> {
  if (official) return true;
  return promptInstallTrust(host, { label });
}

function promptInstallTrust(
  host: SlashCommandHost,
  options: Omit<PluginInstallTrustConfirmOptions, 'onDone'>,
): Promise<boolean> {
  return new Promise((resolveConfirmed) => {
    host.mountEditorReplacement(
      new PluginInstallTrustConfirmComponent({
        ...options,
        onDone: (result: PluginInstallTrustConfirmResult) => {
          host.restoreEditor();
          resolveConfirmed(result.kind === 'confirm');
        },
      }),
    );
  });
}

async function confirmMembershipPluginInstall(
  host: SlashCommandHost,
  label: string,
  official: boolean,
): Promise<'confirmed' | 'cancelled' | 'blocked'> {
  const membership = await probePluginInstallMembership();
  if (membership.kind === 'signed-out') {
    host.restoreEditor();
    host.showStatus(
      t({
        en: 'Kimi Code membership required. Run /login to log in.',
        zh: '需要 Kimi Code 会员。运行 /login 登录。',
      }),
      'warning',
    );
    return 'blocked';
  }
  if (!membership.codeMember) {
    const url = pluginMembershipUpgradeUrl();
    host.restoreEditor();
    host.showStatus(
      [
        t({ en: 'Kimi Code membership required. Upgrade: ', zh: '需要 Kimi Code 会员。升级：' }),
        { text: url, href: url },
      ],
      'warning',
    );
    return 'blocked';
  }
  const confirmed = await promptInstallTrust(host, {
    label,
    official,
    consumesMembershipCredits: true,
  });
  return confirmed ? 'confirmed' : 'cancelled';
}

const CAPABILITY_POLL_INTERVAL_MS = 700;
const CAPABILITY_POLL_ATTEMPTS = 260;

async function pollCapabilityInstall(
  host: SlashCommandHost,
  id: string,
): Promise<CapabilityStatus | undefined> {
  const api = await resolveCapabilityApi(host);
  let previousProgress = '';
  for (let attempt = 0; attempt < CAPABILITY_POLL_ATTEMPTS; attempt += 1) {
    await new Promise((resolve) => {
      setTimeout(resolve, CAPABILITY_POLL_INTERVAL_MS);
    });
    const status = await api.getCapability(id);
    if (!status.install.running) return status;
    const progress = `${status.install.step ?? ''}:${status.install.percent ?? ''}`;
    if (progress !== previousProgress) {
      previousProgress = progress;
      log.info('capability install progress', {
        capabilityId: id,
        step: status.install.step,
        percent: status.install.percent,
      });
    }
  }
  return undefined;
}

export const __pluginsCommandInternals = {
  confirmMembershipPluginInstall,
  installCapabilityFromPanel,
  installMarketplaceEntryFromPanel,
  installPluginFromSource,
  isDefaultMarketplaceCatalog,
  loadMarketplaceCatalog,
  pollCapabilityInstall,
  removePlugin,
};

async function installCapabilityFromPanel(
  host: SlashCommandHost,
  panel: PluginsPanelComponent,
  entry: PluginMarketplaceEntry,
  capabilityId: CapabilityStatus['id'],
): Promise<void> {
  const label = entry.displayName;
  panel.setInstalling(truncateForStatus(label));
  host.state.ui.requestRender();
  const api = await resolveCapabilityApi(host);
  log.info('capability install requested', { capabilityId });
  try {
    const alreadyRunning = await api
      .getCapability(capabilityId)
      .then((status) => status.install.running, () => false);
    if (!alreadyRunning) {
      await api.installCapability(capabilityId);
    } else {
      log.info('following running capability install', { capabilityId });
    }
  } catch (error) {
    log.warn('capability install failed to start', { capabilityId, error });
    panel.clearInstalling();
    host.state.ui.requestRender();
    host.showError(
      t({
        en: `Failed to install ${label}: ${formatErrorMessage(error)}`,
        zh: `安装 ${label} 失败：${formatErrorMessage(error)}`,
      }),
    );
    host.restoreEditor();
    return;
  }
  let result: CapabilityStatus | undefined;
  try {
    result = await pollCapabilityInstall(host, capabilityId);
    if (result?.install.confirmationRequired === 'stop-processes') {
      panel.clearInstalling();
      const confirmed = await new Promise<boolean>((resolveConfirmed) => {
        host.mountEditorReplacement(
          new PluginStopProcessesConfirmComponent({ label, onDone: resolveConfirmed }),
        );
      });
      if (!confirmed) {
        host.restoreEditor();
        host.showStatus(t({ en: `Install cancelled: ${label}.`, zh: `已取消安装 ${label}。` }));
        return;
      }
      panel.setInstalling(truncateForStatus(label));
      host.mountEditorReplacement(panel);
      try {
        await api.installCapability(capabilityId, { stopRunningProcesses: true });
      } catch (error) {
        panel.clearInstalling();
        host.restoreEditor();
        host.showError(
          t({
            en: `Failed to install ${label}: ${formatErrorMessage(error)}`,
            zh: `安装 ${label} 失败：${formatErrorMessage(error)}`,
          }),
        );
        return;
      }
      result = await pollCapabilityInstall(host, capabilityId);
    }
  } catch (error) {
    log.warn('capability install polling failed', { capabilityId, error });
    result = undefined;
  }
  panel.clearInstalling();
  host.restoreEditor();
  if (result === undefined) {
    host.showStatus(
      t({
        en: `${label} installation is still running in the background.`,
        zh: `${label} 仍在后台安装。`,
      }),
    );
    return;
  }
  logCapabilityStatus(result);
  if (result.install.confirmationRequired !== undefined) {
    host.showError(
      t({
        en: `${label} installation did not complete. Processes are still running; install again from /plugins.`,
        zh: `${label} 安装未完成，相关进程仍在运行。运行 /plugins 重新安装。`,
      }),
    );
    return;
  }
  if (result.install.error !== undefined) {
    host.showError(
      t({
        en: `${label} installation failed: ${result.install.error}`,
        zh: `${label} 安装失败：${result.install.error}`,
      }),
    );
    host.showStatus(
      t({
        en: 'Fix the reported error, then install again from /plugins.',
        zh: '解决上面的错误后，运行 /plugins 重新安装。',
      }),
      'warning',
    );
    return;
  }
  if (result.state !== 'ready') {
    const permissionsRequired =
      capabilityId === 'kimi-cu' &&
      result.steps.some((step) => step.id.startsWith('permissions.') && step.state !== 'ok');
    if (permissionsRequired) {
      host.showStatus(
        t({
          en: 'Grant Accessibility and Screen Recording in System Settings → Privacy & Security.',
          zh: '在「系统设置 → 隐私与安全性」中开启「辅助功能」和「屏幕录制」权限。',
        }),
        'warning',
      );
    } else {
      host.showError(
        t({
          en: `${label} installation did not complete. Check the logs and install again from /plugins.`,
          zh: `${label} 安装未完成。查看日志后，运行 /plugins 重新安装。`,
        }),
      );
    }
    host.showStatus(t(PLUGIN_RELOAD_HINT), 'warning');
    return;
  }
  if (capabilityId === 'kimi-webbridge') {
    host.showNotice(t({ en: `${label} is installed.`, zh: `已安装 ${label}。` }));
    host.state.transcriptContainer.addChild(new BlankLineComponent());
    host.state.transcriptContainer.addChild(
      new Markdown(webbridgePostInstallMarkdown(), 2, 0, createMarkdownTheme(), undefined, {
        ...createMarkdownOptions(),
        copySource: true,
      }),
    );
    host.state.ui.requestRender();
    return;
  }
  host.showStatus(t({ en: `${label} is installed.`, zh: `已安装 ${label}。` }));
  host.showStatus(t(PLUGIN_RELOAD_HINT), 'warning');
}

async function installFromPanel(
  host: SlashCommandHost,
  panel: PluginsPanelComponent,
  label: string,
  official: boolean,
  install: () => Promise<void>,
  trustAlreadyConfirmed = false,
): Promise<void> {
  if (!trustAlreadyConfirmed && !(await confirmInstallTrust(host, label, official))) {
    host.showStatus(t({ en: `Install cancelled: ${label}.`, zh: `已取消安装 ${label}。` }));
    host.restoreEditor();
    return;
  }
  if (official) {
    panel.setInstalling(truncateForStatus(label));
  } else {
    host.showStatus(
      t({
        en: `Installing or updating ${label} from marketplace…`,
        zh: `正在从插件市场安装或更新 ${label}…`,
      }),
    );
  }
  host.state.ui.requestRender();
  try {
    await install();
  } catch (error) {
    if (official) {
      panel.clearInstalling();
      host.state.ui.requestRender();
    } else {
      host.mountEditorReplacement(panel);
    }
    host.showError(
      t({
        en: `Failed to install ${label}: ${formatErrorMessage(error)}`,
        zh: `安装 ${label} 失败：${formatErrorMessage(error)}`,
      }),
    );
    return;
  }
  host.restoreEditor();
}

async function installMarketplaceEntryFromPanel(
  host: SlashCommandHost,
  panel: PluginsPanelComponent,
  entry: PluginMarketplaceEntry,
  catalogIsDefault: boolean,
  marketplaceSource?: string,
): Promise<void> {
  if (entry.id === 'kimi-webbridge') {
    throw new Error(
      t({
        en: 'Marketplace plugin "kimi-webbridge" is legacy; install "kimi-browser-extension" instead',
        zh: '插件市场中的「kimi-webbridge」是旧版插件，请改用「kimi-browser-extension」',
      }),
    );
  }
  const official = isOfficialPluginSource(entry.source);
  let membershipConfirmed = false;
  if (marketplaceSource === undefined && isMembershipCreditPluginEntry(entry)) {
    const api = await resolvePluginApi(host);
    const alreadyInstalled = installedPluginForMarketplaceEntry(
      entry.id,
      await api.listPlugins(),
      undefined,
      catalogIsDefault,
    );
    if (alreadyInstalled === undefined) {
      const outcome = await confirmMembershipPluginInstall(host, entry.displayName, official);
      if (outcome === 'blocked') return;
      if (outcome === 'cancelled') {
        host.showStatus(
          t({
            en: `Install cancelled: ${entry.displayName}.`,
            zh: `已取消安装 ${entry.displayName}。`,
          }),
        );
        return;
      }
      membershipConfirmed = true;
    }
  }
  const capabilityId = capabilityIdForMarketplaceEntry(entry.id, catalogIsDefault);
  if (capabilityId !== undefined) {
    await installCapabilityFromPanel(host, panel, entry, capabilityId);
    return;
  }
  await installFromPanel(
    host,
    panel,
    entry.displayName,
    official,
    () => installPluginFromMarketplace(
      host,
      entry,
      panel.expectedMarketplaceVersion(entry),
      marketplaceSource,
    ),
    membershipConfirmed,
  );
}

async function applyPluginEnabled(
  host: SlashCommandHost,
  id: string,
  enabled: boolean,
  showStatus = true,
): Promise<string> {
  const session = await resolvePluginApi(host);
  await session.setPluginEnabled(id, enabled);
  let info: PluginInfo | undefined;
  try {
    info = await session.getPluginInfo(id);
  } catch {
    info = undefined;
  }
  const mcpHint =
    enabled && info !== undefined && info.mcpServerCount > info.enabledMcpServerCount
      ? t({
          en: ` Some MCP servers are disabled; re-enable with /plugins mcp enable ${id} <server>.`,
          zh: `部分 MCP server 已停用，运行 /plugins mcp enable ${id} <server> 重新启用。`,
        })
      : '';
  if (showStatus) {
    host.showStatus(
      t({
        en: `${enabled ? 'Enabled' : 'Disabled'} ${id}. Run /reload or /new to apply.${mcpHint}`,
        zh: `${enabled ? '已启用' : '已停用'} ${id}。运行 /reload 或 /new 后生效。${mcpHint}`,
      }),
    );
  }
  const inlineMcpHint =
    mcpHint.length > 0 ? t({ en: ' · MCP servers disabled', zh: ' · 部分 MCP server 已停用' }) : '';
  return `${pluginInlineChangeHint()}${inlineMcpHint}`;
}

async function handlePluginsPanelSelection(
  host: SlashCommandHost,
  panel: PluginsPanelComponent,
  selection: PluginsPanelSelection,
  catalogIsDefault: boolean,
  marketplaceSource?: string,
): Promise<void> {
  switch (selection.kind) {
    case 'toggle': {
      const hint = await applyPluginEnabled(host, selection.id, selection.enabled, false);
      await showPluginsPicker(host, {
        initialTab: 'installed',
        selectedId: selection.id,
        pluginHint: { id: selection.id, text: hint },
      });
      return;
    }
    case 'remove':
      if (!(await confirmRemovePlugin(host, selection.id))) {
        host.showStatus(
          t({ en: `Remove cancelled: ${selection.id}.`, zh: `已取消移除 ${selection.id}。` }),
        );
        await showPluginsPicker(host, { initialTab: 'installed', selectedId: selection.id });
        return;
      }
      await removePlugin(host, selection.id);
      await showPluginsPicker(host, { initialTab: 'installed' });
      return;
    case 'mcp':
      await showPluginMcpPicker(host, selection.id);
      return;
    case 'details':
      host.restoreEditor();
      await renderPluginInfo(host, selection.id);
      return;
    case 'reload':
      await reloadPlugins(host);
      await showPluginsPicker(host, { initialTab: 'installed' });
      return;
    case 'install':
      await installMarketplaceEntryFromPanel(
        host,
        panel,
        selection.entry,
        catalogIsDefault,
        marketplaceSource,
      );
      return;
    case 'install-source':
      await installFromPanel(
        host,
        panel,
        selection.source,
        isOfficialPluginSource(selection.source),
        () => installPluginFromSource(host, selection.source),
      );
      return;
  }
}

async function handlePluginMcpSelection(
  host: SlashCommandHost,
  selection: PluginMcpSelection,
): Promise<void> {
  switch (selection.kind) {
    case 'toggle':
      await (
        await resolvePluginApi(host)
      ).setPluginMcpServerEnabled(selection.pluginId, selection.server, selection.enabled);
      await showPluginMcpPicker(host, selection.pluginId, {
        selectedServer: selection.server,
        serverHint: {
          server: selection.server,
          text: pluginInlineChangeHint(),
        },
      });
      return;
    case 'back':
      await showPluginsPicker(host, { selectedId: selection.pluginId });
      return;
  }
}

async function removePlugin(host: SlashCommandHost, id: string): Promise<void> {
  await (await resolvePluginApi(host)).removePlugin(id);
  host.showStatus(t({ en: `Removed ${id}.`, zh: `已移除 ${id}。` }));
  if (isCapabilityPluginId(id)) {
    host.showStatus(
      t({
        en: 'Note: the runtime binaries were left untouched, but Kimi Code plugin wiring is disabled for new sessions. Restart Kimi Code before reinstalling from the Official tab.',
        zh: '注意：插件的程序文件仍然保留，但新会话不再使用这个插件。要重新安装，先重启 Kimi Code，再到「官方」标签页安装。',
      }),
    );
    return;
  }
  host.showStatus(t(PLUGIN_RELOAD_HINT), 'warning');
}

async function renderPluginsList(
  host: SlashCommandHost,
  plugins?: readonly PluginSummary[],
): Promise<void> {
  const currentPlugins = plugins ?? (await (await resolvePluginApi(host)).listPlugins());
  const title = t({
    en: ` Plugins (${currentPlugins.length}) `,
    zh: ` 插件（${currentPlugins.length}） `,
  });
  const panel = new UsagePanelComponent(
    () => pluginsListParts({ plugins: currentPlugins }),
    'primary',
    title,
  );
  host.state.transcriptContainer.addChild(panel);
  host.state.ui.requestRender();
}

async function renderPluginInfo(host: SlashCommandHost, id: string): Promise<void> {
  const info = await (await resolvePluginApi(host)).getPluginInfo(id);
  const panel = new UsagePanelComponent(
    () => pluginsInfoParts({ info }),
    'primary',
    ` ${info.id} `,
  );
  host.state.transcriptContainer.addChild(panel);
  host.state.ui.requestRender();
}

async function installPluginFromSource(
  host: SlashCommandHost,
  source: string,
): Promise<void> {
  const session = await resolvePluginApi(host);
  const beforeList = await session.listPlugins();
  const resolvedSource = resolvePluginInstallSource(source, host.state.appState.workDir);
  const summary = await session.installPlugin({
    source: resolvedSource,
    ...(isRemoteOrGitPluginSource(resolvedSource) ? {} : { grantPermissions: true }),
  });
  showPluginInstallResult(host, beforeList, summary);
}

async function installPluginFromMarketplace(
  host: SlashCommandHost,
  entry: PluginMarketplaceEntry,
  expectedVersion: string | undefined,
  marketplaceSource?: string,
): Promise<void> {
  const session = await resolvePluginApi(host);
  const beforeList = await session.listPlugins();
  const migrateFrom =
    entry.id === 'kimi-browser-extension' &&
    beforeList.some((plugin) => plugin.id === 'kimi-webbridge')
      ? 'kimi-webbridge'
      : undefined;
  const summary = await session.installPlugin({
    marketplaceId: entry.id,
    expectedVersion,
    expectedSha256: entry.sha256sum,
    migrateFrom,
    marketplaceSource,
  });
  showPluginInstallResult(host, beforeList, summary, isMembershipCreditPluginEntry(entry));
}

const PLUGIN_RELOAD_HINT: LocalizedText = {
  en: 'Run /new or /reload to apply plugin changes.',
  zh: '运行 /new 或 /reload 后，插件更改生效。',
};

const webbridgePostInstallMarkdown = (): string => [
  t({
    en: '*Two steps left to use Kimi Browser Extension:*',
    zh: '*还差两步就能使用 Kimi Browser Extension：*',
  }),
  t({ en: '1. Install the browser extension', zh: '1. 安装浏览器扩展' }),
  '',
  '   - [Chrome Web Store](https://chromewebstore.google.com/detail/kimi-webbridge/fldmhceldgbpfpkbgopacenieobmligc)',
  '   - [Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/kimi-webbridge/bnlffdbcfnanfbknnlaflhlhkocccckg)',
  `   - [${t({ en: 'Manual installation guide', zh: '手动安装指南' })}](https://www.kimi.com/code/docs/kimi-code-cli/customization/plugins.html#install-the-browser-extension)`,
  '',
  t({ en: '2. Run `/reload` or `/new` to apply it.', zh: '2. 运行 `/reload` 或 `/new`，使它生效。' }),
].join('\n');

const PLUGIN_QUOTA_NOTE: LocalizedText = {
  en: 'Note: This plugin consumes membership credits based on usage.',
  zh: '注意：这个插件会按用量消耗会员额度。',
};

function showPluginInstallResult(
  host: SlashCommandHost,
  beforeList: readonly PluginSummary[],
  summary: PluginSummary,
  consumesMembershipCredits = false,
): void {
  const previous = beforeList.find((entry) => entry.id === summary.id);
  const serverWord = summary.mcpServerCount === 1 ? 'server' : 'servers';
  const mcpHint =
    summary.mcpServerCount > 0
      ? t({
          en: ` Declares ${summary.mcpServerCount} MCP ${serverWord}; enabled by default and configurable from /plugins.`,
          zh: `包含 ${summary.mcpServerCount} 个 MCP server，默认启用，可在 /plugins 中设置。`,
        })
      : '';
  host.showStatus(`${describeInstall(previous, summary)}${mcpHint}`);
  host.showStatus(t(PLUGIN_RELOAD_HINT), 'warning');
  if (
    (consumesMembershipCredits || QUOTA_CONSUMING_PLUGIN_IDS.includes(summary.id)) &&
    isOfficialPluginInstall(summary)
  ) {
    host.showStatus(t(PLUGIN_QUOTA_NOTE), 'warning');
  }
}

function describeInstall(previous: PluginSummary | undefined, next: PluginSummary): string {
  const { displayName, id } = next;
  const source = describePluginSource(next);
  const sourcePhrase = source.viaHost ? `via ${source.name}` : `from ${source.name}`;
  const versionFromTo = (prev?: string, cur?: string): string => {
    if (prev === undefined || prev === cur) return cur === undefined ? '' : ` ${cur}`;
    return ` ${prev} → ${cur ?? '-'}`;
  };
  const version = versionFromTo(previous?.version, next.version);
  if (previous === undefined) {
    return t({
      en: `Installed ${displayName}${version} ${sourcePhrase} (${id}).`,
      zh: `已安装 ${displayName}${version}（${id}），来源：${source.name}。`,
    });
  }
  if (sourceIdentity(previous) !== sourceIdentity(next)) {
    return t({
      en: `Migrated ${displayName}: ${formatPluginSourceLabel(previous)} → ${formatPluginSourceLabel(next)}${version} (${id}).`,
      zh: `已迁移 ${displayName}${version}（${id}），来源：${describePluginSource(previous).name} → ${source.name}。`,
    });
  }
  return t({
    en: `Updated ${displayName}${version} ${sourcePhrase} (${id}).`,
    zh: `已更新 ${displayName}${version}（${id}），来源：${source.name}。`,
  });
}

function sourceIdentity(plugin: PluginSummary): string {
  if (plugin.source === 'github' && plugin.github !== undefined) {
    return `github:${plugin.github.owner}/${plugin.github.repo}`;
  }
  if (plugin.source === 'git') {
    return `git:${plugin.originalSource ?? plugin.id}`;
  }
  return plugin.source;
}

function truncateForStatus(input: string): string {
  const max = 80;
  return input.length > max ? `${input.slice(0, max - 1)}…` : input;
}

async function reloadPlugins(host: SlashCommandHost): Promise<void> {
  const summary = await (await resolvePluginApi(host)).reloadPlugins();
  host.showStatus(
    t({
      en:
        `Reload: +${summary.added.length} -${summary.removed.length}` +
        (summary.errors.length > 0 ? ` (${summary.errors.length} errors)` : ''),
      zh:
        summary.errors.length > 0
          ? `插件已重新加载：新增 ${summary.added.length} 个，移除 ${summary.removed.length} 个，${summary.errors.length} 个出错`
          : `插件已重新加载：新增 ${summary.added.length} 个，移除 ${summary.removed.length} 个`,
    }),
  );
  await host.refreshPluginCommands(host.session);
}

function resolvePluginInstallSource(source: string, workDir: string): string {
  const trimmed = source.trim();
  if (isRemoteOrGitPluginSource(trimmed)) return trimmed;
  const inHome = homeRelativePath(trimmed, osHomedir());
  if (inHome !== undefined) return join(osHomedir(), inHome);
  return isAbsolute(trimmed) ? trimmed : resolve(workDir, trimmed);
}

function pluginInlineChangeHint(): string {
  return t({ en: 'run /reload or /new to apply', zh: '运行 /reload 或 /new 后生效' });
}
