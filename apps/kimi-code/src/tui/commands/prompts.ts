import {
  resolveCatalogImport,
  type Catalog,
  type ModelAlias,
  type ThinkingEffort,
} from '@moonshot-ai/kimi-code-sdk/lite';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { TuiDomScreen } from '@moonshot-ai/pi-tui';
import { Span } from '@moonshot-ai/pi-tui/dom';
import {
  capabilitiesForModel,
  type OpenPlatformDefinition,
} from '@moonshot-ai/agent-core-v2/features/providerCatalog/config/open-platform';
import type { ManagedKimiCodeModelInfo } from '@moonshot-ai/agent-core-v2/features/providerCatalog/config/managedModels';

import { ApiKeyInputDialogComponent, type ApiKeyInputResult } from '../components/dialogs/api-key-input-dialog';
import {
  ChoicePickerComponent,
  PreviewChoicePickerComponent,
  type ChoiceOption,
} from '../components/dialogs/choice-picker';
import { blankRow, indented, ONE_ROW, singleLine } from '../components/dialogs/dialog-elements';
import { FeedbackInputDialogComponent, type FeedbackInputDialogResult } from '../components/dialogs/feedback-input-dialog';
import { HintRow } from '../components/dialogs/key-hints';
import { ModelPickerDialog } from '../components/dialogs/model-picker-dialog';
import { ModelSelectorComponent } from '../components/dialogs/model-selector';
import { PlatformSelectorComponent } from '../components/dialogs/platform-selector';
import { DOCK_MODEL_SELECTOR_ROWS, DOCK_PREVIEW_ROWS } from '../constant/rendering';
import { t } from '#/tui/i18n';
import { toTerminalHyperlink } from '#/utils/terminal-hyperlink';
import type { SlashCommandHost } from './dispatch';

export function promptPlatformSelection(host: SlashCommandHost): Promise<string | undefined> {
  return new Promise((resolve) => {
    const selector = new PlatformSelectorComponent({
      onSelect: (platformId) => {
        host.restoreEditor();
        resolve(platformId);
      },
      onCancel: () => {
        host.restoreEditor();
        resolve(undefined);
      },
    });
    host.mountEditorReplacement(selector, undefined, () => {
      resolve(undefined);
    });
  });
}

export function promptLogoutProviderSelection(
  host: SlashCommandHost,
  options: readonly ChoiceOption[],
  currentValue: string | undefined,
): Promise<string | undefined> {
  return new Promise((resolve) => {
    const picker = new ChoicePickerComponent({
      title: t({ en: 'Select a provider to log out', zh: '选择要退出登录的供应商' }),
      options,
      currentValue,
      onSelect: (value) => {
        host.restoreEditor();
        resolve(value);
      },
      onCancel: () => {
        host.restoreEditor();
        resolve(undefined);
      },
    });
    host.mountEditorReplacement(picker);
  });
}

export interface FeedbackPromptResult {
  readonly value: string;
  readonly contact?: string;
}

export function promptFeedbackInput(host: SlashCommandHost): Promise<FeedbackPromptResult | undefined> {
  return new Promise((resolve) => {
    const dialog = new FeedbackInputDialogComponent(host.state.ui, (result: FeedbackInputDialogResult) => {
      host.restoreEditor();
      resolve(
        result.kind === 'ok'
          ? {
              value: result.value,
              ...(result.contact === undefined ? {} : { contact: result.contact }),
            }
          : undefined,
      );
    });
    host.mountEditorReplacement(dialog);
  });
}

export type FeedbackAttachmentLevel = 'logs' | 'logs+codebase';

const feedbackAttachmentOptions = (): readonly ChoiceOption[] => [
  {
    value: 'logs',
    label: t({ en: 'Current session logs', zh: '当前会话日志' }),
    description: t({
      en: 'Upload the files listed below with your feedback',
      zh: '随反馈上传下方列出的文件',
    }),
  },
  {
    value: 'logs+codebase',
    label: t({ en: 'Session logs + project code', zh: '会话日志和项目代码' }),
    description: t({
      en: 'Also upload source files from this workspace to help reproduce the issue. Secrets, dependencies, and build outputs are excluded.',
      zh: '同时上传工作空间中的源代码，帮助复现问题。不包含密钥、依赖和构建产物。',
    }),
    descriptionTone: 'warning',
  },
];

export interface FeedbackSessionPreview {
  readonly sessionId: string;
  readonly sessionDir: string;
  readonly files: readonly string[];
}

export function promptFeedbackAttachment(
  host: SlashCommandHost,
  excludeCodebase = false,
  session?: FeedbackSessionPreview,
): Promise<FeedbackAttachmentLevel | undefined> {
  const options = excludeCodebase
    ? feedbackAttachmentOptions().filter((option) => option.value !== 'logs+codebase')
    : feedbackAttachmentOptions();
  let scroll = 0;
  const maxScroll = session === undefined ? 0 : Math.max(0, session.files.length - 5);
  return new Promise((resolve) => {
    const picker = new PreviewChoicePickerComponent({
      title: t({ en: 'Choose what to include with your feedback', zh: '选择随反馈提交的内容' }),
      notice: t({
        en: 'Your note, session ID, request ID, model, CLI version, OS, and shell are always included. Choose whether to add diagnostics below.',
        zh: '你填写的内容、会话 ID、请求 ID、模型、CLI 版本、操作系统和 Shell 信息都会附上。在下面选择是否附加诊断信息。',
      }),
      options,
      layout:
        host.state.dockContainer === undefined ? undefined : { maxBodyRows: DOCK_PREVIEW_ROWS },
      previewLabel:
        session === undefined
          ? t({ en: ' Session files', zh: ' 会话文件' })
          : t({
              en: ` Current session · ${session.sessionId}`,
              zh: ` 当前会话 · ${session.sessionId}`,
            }),
      onPreviewScroll:
        session === undefined
          ? undefined
          : (direction) => {
              scroll = Math.max(0, Math.min(maxScroll, scroll + direction * 5));
            },
      preview: {
        render: () => {
          if (session === undefined) {
            return [
              t({
                en: '  Session file list unavailable. session.zip is still uploaded on submit.',
                zh: '  无法列出会话文件，提交时仍会上传 session.zip。',
              }),
            ];
          }
          if (session.files.length === 0) {
            return [
              t({ en: '  No session files yet.', zh: '  还没有会话文件。' }),
              '',
              t({
                en: '  session.zip also includes the application log, which may mention other sessions.',
                zh: '  session.zip 还包含应用日志，其中可能提到其他会话。',
              }),
            ];
          }
          const shown = session.files.slice(scroll, scroll + 5);
          const last = scroll + shown.length;
          return [
            t({
              en: `  ${String(session.files.length)} session files · showing ${String(scroll + 1)}–${String(last)}`,
              zh: `  共 ${String(session.files.length)} 个会话文件 · 显示第 ${String(scroll + 1)}–${String(last)} 个`,
            }),
            ...shown.map((entry) => {
              const absolute = join(session.sessionDir, entry);
              return `  ${toTerminalHyperlink(absolute, pathToFileURL(absolute).href)}`;
            }),
            ...(last < session.files.length
              ? [
                  t({
                    en: `  ${String(session.files.length - last)} more files · → next page`,
                    zh: `  还有 ${String(session.files.length - last)} 个文件 · → 下一页`,
                  }),
                ]
              : []),
            ...(scroll > 0 ? [t({ en: '  ← previous page', zh: '  ← 上一页' })] : []),
            '',
            t({
              en: '  session.zip also includes the application log, which may mention other sessions.',
              zh: '  session.zip 还包含应用日志，其中可能提到其他会话。',
            }),
          ];
        },
        elements: () => {
          if (session === undefined) {
            return [
              indented(
                2,
                singleLine(
                  t({
                    en: 'Session file list unavailable. session.zip is still uploaded on submit.',
                    zh: '无法列出会话文件，提交时仍会上传 session.zip。',
                  }),
                ),
              ),
            ];
          }
          if (session.files.length === 0) {
            return [
              indented(2, singleLine(t({ en: 'No session files yet.', zh: '还没有会话文件。' }))),
              blankRow(),
              indented(
                2,
                singleLine(
                  t({
                    en: 'session.zip also includes the application log, which may mention other sessions.',
                    zh: 'session.zip 还包含应用日志，其中可能提到其他会话。',
                  }),
                ),
              ),
            ];
          }
          const shown = session.files.slice(scroll, scroll + 5);
          const last = scroll + shown.length;
          const hint = (text: string) => new HintRow(ONE_ROW, { paddingLeft: 2 }, text).element;
          return [
            hint(
              t({
                en: `${String(session.files.length)} session files · showing ${String(scroll + 1)}–${String(last)}`,
                zh: `共 ${String(session.files.length)} 个会话文件 · 显示第 ${String(scroll + 1)}–${String(last)} 个`,
              }),
            ),
            ...shown.map((entry) => {
              const absolute = join(session.sessionDir, entry);
              const link = new Span(absolute);
              link.href = pathToFileURL(absolute).href;
              const row = singleLine('');
              row.append(link);
              return indented(2, row);
            }),
            ...(last < session.files.length
              ? [
                  hint(
                    t({
                      en: `${String(session.files.length - last)} more files · → next page`,
                      zh: `还有 ${String(session.files.length - last)} 个文件 · → 下一页`,
                    }),
                  ),
                ]
              : []),
            ...(scroll > 0 ? [hint(t({ en: '← previous page', zh: '← 上一页' }))] : []),
            blankRow(),
            indented(
              2,
              singleLine(
                t({
                  en: 'session.zip also includes the application log, which may mention other sessions.',
                  zh: 'session.zip 还包含应用日志，其中可能提到其他会话。',
                }),
              ),
            ),
          ];
        },
        invalidate: () => {},
        dispose: () => {},
      },
      onSelect: (value) => {
        host.restoreEditor();
        resolve(value as FeedbackAttachmentLevel);
      },
      onCancel: () => {
        host.restoreEditor();
        resolve(undefined);
      },
    });
    host.mountEditorReplacement(picker);
  });
}

export function promptApiKey(
  host: SlashCommandHost,
  platformName: string,
  subtitleLines: readonly string[] = [
    t({
      en: 'Your key will be saved to ~/.kimi-code/config.toml',
      zh: '密钥会保存到 ~/.kimi-code/config.toml',
    }),
  ],
): Promise<string | undefined> {
  const releaseAuthBlock = host.beginAuthBlock();
  return new Promise<string | undefined>((resolve) => {
    const dialog = new ApiKeyInputDialogComponent(
      platformName,
      subtitleLines,
      (result: ApiKeyInputResult) => {
        host.restoreEditor();
        resolve(result.kind === 'ok' ? result.value : undefined);
      },
    );
    host.mountEditorReplacement(dialog, undefined, () => {
      resolve(undefined);
    });
  }).finally(releaseAuthBlock);
}

export function promptSshPassword(host: SlashCommandHost, environmentId: string): Promise<string | undefined> {
  const releaseAuthBlock = host.beginAuthBlock();
  return new Promise<string | undefined>((resolve) => {
    const dialog = new ApiKeyInputDialogComponent(
      environmentId,
      [
        t({
          en: 'The password is used only in this process and is never saved.',
          zh: '密码只在本次运行中使用，不会保存。',
        }),
      ],
      (result: ApiKeyInputResult) => {
        host.restoreEditor();
        resolve(result.kind === 'ok' ? result.value : undefined);
      },
      {
        title: t({
          en: `Enter SSH password for ${environmentId}`,
          zh: `输入 ${environmentId} 的 SSH 密码`,
        }),
        emptyHint: t({ en: 'SSH password cannot be empty.', zh: 'SSH 密码不能为空。' }),
        trimValue: false,
      },
    );
    host.mountEditorReplacement(dialog, undefined, () => {
      resolve(undefined);
    });
  }).finally(releaseAuthBlock);
}

export function promptBaseUrl(host: SlashCommandHost, platformName: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const dialog = new ApiKeyInputDialogComponent(
      platformName,
      [
        t({
          en: 'The catalog declares no endpoint for this provider — enter its base URL.',
          zh: '模型目录没有提供这个供应商的地址，请输入它的 base URL。',
        }),
      ],
      (result: ApiKeyInputResult) => {
        host.restoreEditor();
        resolve(result.kind === 'ok' ? result.value : undefined);
      },
      {
        title: t({
          en: `Enter base URL for ${platformName}`,
          zh: `输入 ${platformName} 的 base URL`,
        }),
        mask: false,
        emptyHint: t({ en: 'Base URL cannot be empty.', zh: 'base URL 不能为空。' }),
      },
    );
    host.mountEditorReplacement(dialog);
  });
}

export function promptCatalogProviderSelection(host: SlashCommandHost, catalog: Catalog): Promise<string | undefined> {
  return new Promise((resolve) => {
    const options: ChoiceOption[] = Object.entries(catalog)
      .filter(([, entry]) => resolveCatalogImport(entry).kind !== 'invalid')
      .map(([id, entry]) => ({
        value: id,
        label: entry.name ?? id,
        description:
          typeof entry.api === 'string' && entry.api.length > 0 ? entry.api : undefined,
      }))
      .toSorted((a, b) => a.label.localeCompare(b.label));

    if (options.length === 0) {
      host.showError(
        t({
          en: 'Catalog has no providers with supported wire types.',
          zh: '模型目录中没有当前版本支持的供应商。',
        }),
      );
      resolve(undefined);
      return;
    }

    const picker = new ChoicePickerComponent({
      title: t({ en: 'Select a provider', zh: '选择供应商' }),
      options,
      searchable: true,
      onSelect: (value) => {
        host.restoreEditor();
        resolve(value);
      },
      onCancel: () => {
        host.restoreEditor();
        resolve(undefined);
      },
    });
    host.mountEditorReplacement(picker);
  });
}

export async function promptModelSelectionForOpenPlatform(
  host: SlashCommandHost,
  models: ManagedKimiCodeModelInfo[],
  platform: OpenPlatformDefinition,
): Promise<{ model: ManagedKimiCodeModelInfo; thinking: ThinkingEffort } | undefined> {
  const modelDict: Record<string, ModelAlias> = {};
  for (const m of models) {
    modelDict[`${platform.id}/${m.id}`] = {
      provider: platform.id,
      model: m.id,
      maxContextSize: m.contextLength,
      capabilities: capabilitiesForModel(m),
      displayName: m.displayName,
    };
  }
  const selection = await runModelSelector(host, modelDict);
  if (selection === undefined) return undefined;
  const model = models.find((m) => `${platform.id}/${m.id}` === selection.alias);
  return model ? { model, thinking: selection.thinking } : undefined;
}

export function runModelSelector(
  host: SlashCommandHost,
  modelDict: Record<string, ModelAlias>,
): Promise<{ alias: string; thinking: ThinkingEffort } | undefined> {
  const firstAlias = Object.keys(modelDict)[0] ?? '';
  const caps = modelDict[firstAlias]?.capabilities ?? [];
  const initialThinking = caps.includes('always_thinking') || caps.includes('thinking');
  const ui = host.state.ui;
  if (ui instanceof TuiDomScreen) {
    return new Promise((resolve) => {
      new ModelPickerDialog(ui, host.state, {
        models: modelDict,
        providers: host.state.appState.availableProviders,
        currentValue: firstAlias,
        currentThinkingEffort: initialThinking ? 'on' : 'off',
        onSelect: ({ alias, thinking }) => {
          resolve({ alias, thinking });
        },
        onCancel: () => {
          resolve(undefined);
        },
      }).open();
    });
  }
  return new Promise((resolve) => {
    const selector = new ModelSelectorComponent({
      models: modelDict,
      currentValue: firstAlias,
      currentThinkingEffort: initialThinking ? 'on' : 'off',
      searchable: true,
      layout:
        host.state.dockContainer === undefined
          ? undefined
          : { maxBodyRows: DOCK_MODEL_SELECTOR_ROWS },
      onSelect: ({ alias, thinking }) => {
        host.restoreEditor();
        resolve({ alias, thinking });
      },
      onCancel: () => {
        host.restoreEditor();
        resolve(undefined);
      },
    });
    host.mountEditorReplacement(selector);
  });
}
