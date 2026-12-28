import {
  applyCatalogProvider,
  BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
  catalogProviderModels,
  CatalogFetchError,
  RegistryImportError,
  type ImportCustomRegistryResult,
  DEFAULT_CATALOG_URL,
  resolveCatalogImport,
  type Catalog,
  type ModelAlias,
  type RefreshProviderModelsResponse,
  type ThinkingEffort,
} from '@moonshot-ai/kimi-code-sdk/lite';

import { TuiDomScreen } from '@moonshot-ai/pi-tui';

import { createKimiCodeUserAgent } from '#/cli/host-identity';
import { t } from '#/tui/i18n';
import { fetchCatalogOrBuiltIn } from '#/utils/catalog-fetch';
import { refreshKimiRegion } from '#/utils/region';
import { resetSwitchConfirmConfigs } from '#/utils/switch-confirm-configs';
import { ChoicePickerComponent } from '../components/dialogs/choice-picker';
import {
  CustomRegistryImportDialogComponent,
  type CustomRegistryImportResult,
  type CustomRegistryImportValue,
} from '../components/dialogs/custom-registry-import';
import { openModelPickerDialog } from '../components/dialogs/model-picker-dialog';
import type { ModelSelection } from '../components/dialogs/model-selector';
import {
  ProviderManagerComponent,
  type ProviderManagerOptions,
} from '../components/dialogs/provider-manager';
import { TabbedModelSelectorComponent, type TabbedModelSelectorOptions } from '../components/dialogs/tabbed-model-selector';
import { DOCK_MODEL_SELECTOR_ROWS } from '../constant/rendering';
import { DEFAULT_OAUTH_PROVIDER_NAME } from '../constant/kimi-tui';
import { revokeCliBusinessMembership } from '../utils/business-membership';
import { formatErrorMessage } from '../utils/event-payload';
import { thinkingEffortToConfig } from '../utils/thinking-config';
import { effectiveModelForHost, thinkingEffortText } from '../utils/model-switch';
import {
  promptApiKey,
  promptBaseUrl,
  promptCatalogProviderSelection,
} from './prompts';
import type { SlashCommandHost } from './dispatch';

export async function handleProviderCommand(host: SlashCommandHost, rawArgs = ''): Promise<void> {
  const args = rawArgs.trim().split(/\s+/).filter((part) => part.length > 0);
  if (args[0] === 'refresh') {
    if (args.length > 2) {
      host.showError(
        t({
          en: 'Usage: /provider [refresh [providerId]]',
          zh: '用法：/provider [refresh [providerId]]',
        }),
      );
      return;
    }
    await handleProviderRefresh(host, args[1]);
    return;
  }
  if (args.length > 0) {
    host.showError(
      t({
        en: 'Usage: /provider [refresh [providerId]]',
        zh: '用法：/provider [refresh [providerId]]',
      }),
    );
    return;
  }
  const options = buildProviderManagerOptions(host);
  const component = new ProviderManagerComponent(options);
  host.mountEditorReplacement(component);
}

async function handleProviderRefresh(
  host: SlashCommandHost,
  providerId: string | undefined,
): Promise<void> {
  const spinner = host.showProgressSpinner(
    providerId === undefined
      ? t({ en: 'Refreshing models for all providers…', zh: '正在刷新所有供应商的模型…' })
      : t({ en: `Refreshing models for ${providerId}…`, zh: `正在刷新 ${providerId} 的模型…` }),
  );
  let result: RefreshProviderModelsResponse;
  try {
    result = await host.authFlow.refreshProviderModels(
      providerId === undefined ? undefined : { providerId },
    );
  } catch (error) {
    spinner.stop({ ok: false, label: t({ en: 'Refresh failed.', zh: '刷新失败。' }) });
    host.showError(
      t({
        en: `Failed to refresh models: ${formatErrorMessage(error)}`,
        zh: `刷新模型失败：${formatErrorMessage(error)}`,
      }),
    );
    return;
  }
  spinner.stop({ ok: true, label: t({ en: 'Refresh finished.', zh: '刷新完成。' }) });
  await reportProviderRefresh(host, result);
  if (result.retired_default !== undefined) {
    await host.modelMigration.retire(result.retired_default);
  }
}

async function reportProviderRefresh(
  host: SlashCommandHost,
  result: RefreshProviderModelsResponse,
): Promise<void> {
  for (const change of result.changed) {
    if (change.added === 0 && change.removed === 0) {
      host.showStatus(
        t({
          en: `${change.provider_name}: model metadata updated.`,
          zh: `${change.provider_name}：模型信息已更新。`,
        }),
      );
      continue;
    }
    const parts: string[] = [];
    if (change.added > 0) parts.push(`+${change.added}`);
    if (change.removed > 0) parts.push(`-${change.removed}`);
    const total = change.added + change.removed;
    host.showStatus(
      t({
        en: `${change.provider_name}: ${parts.join(' / ')} model${total === 1 ? '' : 's'}.`,
        zh: `${change.provider_name}：模型 ${parts.join(' / ')}。`,
      }),
      change.removed > 0 ? 'warning' : undefined,
    );
  }
  let membershipRevoked = false;
  for (const failure of result.failed) {
    if (
      failure.provider === DEFAULT_OAUTH_PROVIDER_NAME &&
      failure.reason === BUSINESS_MEMBERSHIP_REVOKED_MESSAGE
    ) {
      const message = revokeCliBusinessMembership(host);
      host.showError(message);
      membershipRevoked = true;
      continue;
    }
    host.showStatus(
      t({
        en: `Skipped refreshing ${failure.provider}: ${failure.reason}`,
        zh: `已跳过刷新 ${failure.provider}：${failure.reason}`,
      }),
      'warning',
    );
  }
  if (membershipRevoked) {
    await host.authFlow.waitForRevocationLogout?.();
  }
  if (result.changed.length === 0 && result.failed.length === 0) {
    const count = result.unchanged.length;
    host.showStatus(
      t({
        en: `No model changes (${count} provider${count === 1 ? '' : 's'} up to date).`,
        zh: `模型没有变化（${count} 个供应商已是最新）。`,
      }),
    );
  }
}

function buildProviderManagerOptions(host: SlashCommandHost): ProviderManagerOptions {
  const activeProviderId =
    host.state.appState.availableModels[host.state.appState.model]?.provider;
  return {
    providers: host.state.appState.availableProviders,
    activeProviderId,
    onAdd: () => {
      void handleProviderAdd(host).catch((error: unknown) => {
        host.showError(
          t({
            en: `Add provider failed: ${formatErrorMessage(error)}`,
            zh: `添加供应商失败：${formatErrorMessage(error)}`,
          }),
        );
      });
    },
    onDeleteSource: (providerIds) => {
      void handleProviderManagerDeleteSource(host, providerIds).catch((error: unknown) => {
        host.showError(
          t({
            en: `Remove provider failed: ${formatErrorMessage(error)}`,
            zh: `删除供应商失败：${formatErrorMessage(error)}`,
          }),
        );
      });
    },
    onClose: () => {
      host.restoreEditor();
    },
  };
}

async function handleProviderManagerDeleteSource(
  host: SlashCommandHost,
  providerIds: readonly string[],
): Promise<void> {
  for (const providerId of providerIds) {
    try {
      await handleProviderDelete(host, providerId);
    } catch (error) {
      const msg = formatErrorMessage(error);
      host.showError(
        t({
          en: `Failed to delete provider ${providerId}: ${msg}`,
          zh: `删除供应商 ${providerId} 失败：${msg}`,
        }),
      );
    }
  }
  reopenProviderManager(host);
}

async function handleProviderDelete(host: SlashCommandHost, providerId: string): Promise<void> {
  if (providerId === DEFAULT_OAUTH_PROVIDER_NAME) {
    await host.harness.auth.logout(DEFAULT_OAUTH_PROVIDER_NAME);
    resetSwitchConfirmConfigs();
    refreshKimiRegion();
    await host.authFlow.refreshConfigAfterLogout();
    return;
  }

  const activeProvider =
    host.state.appState.availableModels[host.state.appState.model]?.provider;
  const config = await host.harness.removeProvider(providerId);
  if (activeProvider === providerId) {
    await host.authFlow.refreshConfigAfterLogout();
  } else {
    host.setAppState({
      availableProviders: config.providers ?? {},
      availableModels: config.models ?? {},
    });
  }
}

async function handleProviderAdd(host: SlashCommandHost): Promise<void> {
  const source = await promptProviderAddSource(host);
  if (source === undefined) {
    reopenProviderManager(host);
    return;
  }

  if (source === 'known') {
    await handleCatalogProviderAdd(host);
    return;
  }
  const handled = await handleCustomRegistryAddViaDialog(host);
  if (!handled) {
    reopenProviderManager(host);
  }
}

function reopenProviderManager(host: SlashCommandHost): void {
  const options = buildProviderManagerOptions(host);
  const component = new ProviderManagerComponent(options);
  host.mountEditorReplacement(component);
}

function promptProviderAddSource(
  host: SlashCommandHost,
): Promise<'known' | 'custom' | undefined> {
  return new Promise((resolve) => {
    const picker = new ChoicePickerComponent({
      title: t({ en: 'Add provider', zh: '添加供应商' }),
      options: [
        {
          value: 'known',
          label: t({ en: 'Known third-party provider', zh: '已知的第三方供应商' }),
        },
        {
          value: 'custom',
          label: t({ en: 'Custom registry (api.json)', zh: '自定义 api.json 源' }),
        },
      ],
      onSelect: (value) => {
        host.restoreEditor();
        resolve(value === 'known' || value === 'custom' ? value : undefined);
      },
      onCancel: () => {
        host.restoreEditor();
        resolve(undefined);
      },
    });
    host.mountEditorReplacement(picker);
  });
}

async function handleCatalogProviderAdd(host: SlashCommandHost): Promise<void> {
  const controller = new AbortController();
  const cancel = (): void => {
    controller.abort();
  };
  host.cancelInFlight = cancel;

  const spinner = host.showLoginProgressSpinner(
    t({
      en: `Fetching catalog from ${DEFAULT_CATALOG_URL}`,
      zh: `正在从 ${DEFAULT_CATALOG_URL} 获取模型目录`,
    }),
  );
  let catalog: Catalog | undefined;
  try {
    const loaded = await fetchCatalogOrBuiltIn(DEFAULT_CATALOG_URL, {
      signal: controller.signal,
      userAgent: createKimiCodeUserAgent(),
    });
    catalog = loaded.catalog;
    spinner.stop({
      ok: true,
      label: loaded.fromBuiltIn
        ? t({
            en: 'Catalog loaded from built-in snapshot (models.dev unreachable).',
            zh: '无法访问 models.dev，已改用内置的模型目录快照。',
          })
        : t({ en: 'Catalog loaded.', zh: '模型目录已加载。' }),
    });
  } catch (error) {
    if (controller.signal.aborted) {
      spinner.stop({ ok: false, label: t({ en: 'Aborted.', zh: '已取消。' }) });
    } else {
      const hint =
        error instanceof CatalogFetchError
          ? t({ en: ` (HTTP ${error.status})`, zh: `（HTTP 状态码 ${error.status}）` })
          : '';
      spinner.stop({
        ok: false,
        label: t({ en: 'Failed to load catalog.', zh: '加载模型目录失败。' }),
      });
      host.showError(
        t({
          en: `Failed to fetch catalog${hint}: ${formatErrorMessage(error)}`,
          zh: `获取模型目录失败：${formatErrorMessage(error)}${hint}`,
        }),
      );
    }
  } finally {
    if (host.cancelInFlight === cancel) host.cancelInFlight = undefined;
  }

  if (catalog === undefined) return;

  const providerId = await promptCatalogProviderSelection(host, catalog);
  if (providerId === undefined) return;
  const entry = catalog[providerId];
  if (entry === undefined) return;

  const models = catalogProviderModels(entry);
  if (models.length === 0) {
    host.showError(
      t({
        en: `Provider "${providerId}" has no usable models in this catalog.`,
        zh: `模型目录中没有供应商「${providerId}」的可用模型。`,
      }),
    );
    return;
  }

  let resolution = resolveCatalogImport(entry);
  if (resolution.kind === 'needs-base-url') {
    const entered = await promptBaseUrl(host, entry.name ?? providerId);
    if (entered === undefined) return;
    resolution = resolveCatalogImport(entry, entered);
  }
  if (resolution.kind !== 'ok') {
    if (resolution.kind === 'invalid') {
      if (resolution.reason === 'unknown-explicit-type') {
        host.showError(
          t({
            en: `Provider "${providerId}" declares protocol "${entry.type}" in the catalog, which this client version does not support.`,
            zh: `供应商「${providerId}」在模型目录中声明的协议是「${entry.type}」，当前版本还不支持。`,
          }),
        );
      } else if (resolution.reason === 'proprietary-sdk') {
        host.showError(
          t({
            en: `Provider "${providerId}" uses a proprietary SDK this client cannot speak (e.g. Amazon Bedrock or Cohere); it cannot be imported from the catalog.`,
            zh: `供应商「${providerId}」使用专有 SDK（如 Amazon Bedrock、Cohere），无法从模型目录导入。`,
          }),
        );
      } else {
        host.showError(
          t({
            en: `Base URL contains an env placeholder or is empty. Enter the resolved URL instead.`,
            zh: `Base URL 为空或包含环境变量占位符，请输入实际地址。`,
          }),
        );
      }
    }
    return;
  }
  const { wire, baseUrl } = resolution;

  const apiKey = await promptApiKey(host, entry.name ?? providerId);
  if (apiKey === undefined) return;

  const existingConfig = await host.harness.getConfig();
  const previousDefaultModel = existingConfig.defaultModel;
  if (existingConfig.providers[providerId] !== undefined) {
    await host.harness.removeProvider(providerId);
  }

  const config = await host.harness.getConfig();
  applyCatalogProvider(config, {
    providerId,
    wire,
    baseUrl,
    apiKey,
    models,
    selectedModelId: '',
    thinking: false,
  });

  await host.harness.setConfig({
    providers: config.providers,
    models: config.models,
    ...(previousDefaultModel !== undefined && config.models?.[previousDefaultModel] !== undefined
      ? { defaultModel: previousDefaultModel }
      : {}),
  });

  await host.authFlow.refreshConfigAfterLogin();
  host.track('connect', { provider: providerId, method: 'catalog' });
  host.showStatus(
    t({
      en: `Provider added: ${entry.name ?? providerId}`,
      zh: `已添加供应商：${entry.name ?? providerId}`,
    }),
  );
  if (resolution.guessed) {
    host.showStatus(
      t({
        en: `Protocol guessed as "openai" for ${providerId} — edit "type" in config.toml if requests fail.`,
        zh: `模型目录中没有写明 ${providerId} 的协议，暂按「openai」处理。如果请求失败，修改 config.toml 中的「type」。`,
      }),
    );
  }

  const stateConfig = await host.harness.getConfig();
  const stateModels = stateConfig.models ?? {};
  mountProviderDefaultModelSelector(
    host,
    stateModels,
    stateConfig.providers,
    Object.entries(stateModels).find(([, model]) => model.provider === providerId)?.[0],
    providerId,
  );
}

export async function setDefaultModel(
  host: SlashCommandHost,
  alias: string,
  effort: ThinkingEffort,
): Promise<void> {
  const model = host.state.appState.availableModels[alias];
  const thinking = thinkingEffortToConfig(
    effort,
    model === undefined ? undefined : effectiveModelForHost(host, model),
  );
  if (host.session === undefined) {
    await host.waitForSessionAssembly();
  }
  await host.harness.setConfig({
    defaultModel: alias,
    thinking,
  });
  const refreshed = await host.authFlow.refreshConfigAfterLogin(effort);
  const gateOwnsSwitch = refreshed === 'gated';
  let engineTrackedSwitch = refreshed === 'gated' ? true : refreshed;
  if (!gateOwnsSwitch && thinking.effort !== effort && effort !== 'off' && effort !== 'on') {
    engineTrackedSwitch =
      (await host.authFlow.activateModelAfterLogin(alias, effort)) || engineTrackedSwitch;
  }
  if (!engineTrackedSwitch) {
    host.track('model_switch', { model: alias });
  }
  const shownEffort = thinkingEffortText(effort);
  host.showStatus(
    t({
      en: `Default model set to ${alias} with thinking ${shownEffort}.`,
      zh: `默认模型已设为 ${alias}（思考：${shownEffort}）。`,
    }),
  );
}

async function handleCustomRegistryAddViaDialog(host: SlashCommandHost): Promise<boolean> {
  const value = await promptCustomRegistryImport(host);
  if (value === undefined) return false;

  let result: ImportCustomRegistryResult;
  try {
    result = await host.harness.importCustomRegistry({
      url: value.url,
      apiKey: value.apiKey,
      setDefaultWhenUnset: false,
    });
  } catch (error) {
    if (error instanceof RegistryImportError && error.phase === 'empty') {
      host.showStatus(t({ en: 'Registry contained no providers.', zh: 'api.json 源中没有供应商。' }));
      return false;
    }
    const phase =
      error instanceof RegistryImportError && error.phase === 'fetch' ? 'import' : 'apply';
    host.showError(
      t({
        en: `Failed to ${phase} registry: ${formatErrorMessage(error)}`,
        zh: `${phase === 'import' ? '导入' : '应用'} api.json 源失败：${formatErrorMessage(error)}`,
      }),
    );
    if (
      value.apiKey === undefined &&
      error instanceof RegistryImportError &&
      (error.status === 401 || error.status === 403)
    ) {
      host.showStatus(
        t({
          en: 'This registry requires authentication — paste its Bearer token.',
          zh: '这个 api.json 源需要认证，请粘贴它的 Bearer token。',
        }),
        'warning',
      );
    }
    return false;
  }
  try {
    await host.authFlow.refreshConfigAfterLogin();
  } catch (error) {
    host.showError(
      t({
        en: `Failed to apply registry: ${formatErrorMessage(error)}`,
        zh: `应用 api.json 源失败：${formatErrorMessage(error)}`,
      }),
    );
    return false;
  }
  const addedProviderIds = result.providers.map((provider) => provider.id);
  const count = addedProviderIds.length;
  host.showStatus(
    count === 1
      ? t({ en: 'Imported 1 provider from registry.', zh: '已从 api.json 源导入 1 个供应商。' })
      : t({
          en: `Imported ${String(count)} providers from registry.`,
          zh: `已从 api.json 源导入 ${String(count)} 个供应商。`,
        }),
    'success',
  );
  for (const [id, envName] of Object.entries(result.credentialEnv)) {
    host.showStatus(
      t({
        en: `provider "${id}" declares credential env var "${envName}" — set api_key_env in config.toml to use it`,
        zh: `供应商「${id}」声明了凭据环境变量「${envName}」，在 config.toml 中设置 api_key_env 即可使用`,
      }),
    );
  }

  const stateConfig = await host.harness.getConfig();
  const stateModels = stateConfig.models ?? {};
  const firstNewAlias = Object.entries(stateModels).find(([, model]) =>
    addedProviderIds.includes(model.provider),
  )?.[0];
  const firstNewProvider = firstNewAlias
    ? stateModels[firstNewAlias]?.provider
    : addedProviderIds[0];
  mountProviderDefaultModelSelector(host, stateModels, stateConfig.providers, firstNewAlias, firstNewProvider);
  return true;
}

function mountProviderDefaultModelSelector(
  host: SlashCommandHost,
  models: Record<string, ModelAlias>,
  providers: TabbedModelSelectorOptions['providers'],
  selectedValue: string | undefined,
  initialTabId: string | undefined,
): void {
  const applyDefaultModel = ({ alias, thinking }: ModelSelection): void => {
    void setDefaultModel(host, alias, thinking).catch((error: unknown) => {
      host.showError(
        t({
          en: `Set default model failed: ${formatErrorMessage(error)}`,
          zh: `设置默认模型失败：${formatErrorMessage(error)}`,
        }),
      );
    });
  };
  if (host.state.ui instanceof TuiDomScreen) {
    const dialog = openModelPickerDialog(host.state.ui, host.state, {
      models,
      providers,
      currentValue: host.state.appState.model,
      selectedValue,
      currentThinkingEffort: host.state.appState.thinkingEffort,
      initialTabId,
    });
    dialog.addEventListener('modelselect', ({ detail }) => {
      applyDefaultModel(detail);
    });
    return;
  }
  const selector = new TabbedModelSelectorComponent({
    models,
    providers,
    currentValue: host.state.appState.model,
    selectedValue,
    currentThinkingEffort: host.state.appState.thinkingEffort,
    initialTabId,
    layout:
      host.state.dockContainer === undefined
        ? undefined
        : { maxBodyRows: DOCK_MODEL_SELECTOR_ROWS },
    onSelect: (selection) => {
      host.restoreEditor();
      applyDefaultModel(selection);
    },
    onCancel: () => {
      host.restoreEditor();
    },
  });
  host.mountEditorReplacement(selector);
}

function promptCustomRegistryImport(
  host: SlashCommandHost,
): Promise<CustomRegistryImportValue | undefined> {
  return new Promise((resolve) => {
    const dialog = new CustomRegistryImportDialogComponent(
      (result: CustomRegistryImportResult) => {
        host.restoreEditor();
        resolve(result.kind === 'ok' ? result.value : undefined);
      },
    );
    host.mountEditorReplacement(dialog);
  });
}
