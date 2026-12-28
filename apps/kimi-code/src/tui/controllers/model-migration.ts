import type {
  ModelAlias,
  RefreshProviderModelsResponse,
  ThinkingEffort,
} from '@moonshot-ai/kimi-code-sdk';

import { ChoicePickerComponent } from '../components/dialogs/choice-picker';
import {
  defaultThinkingEffortFor,
  modelDisplayName,
  segmentsFor,
  thinkingAvailability,
} from '../components/dialogs/model-selector';
import type { SlashCommandHost } from '../commands/dispatch';
import {
  effectiveModelForHost,
  hasConversationHistory,
  lazyModelSelection,
  MODEL_SWITCH_CACHE_WARNING,
  performModelSwitch,
  thinkingEffortText,
} from '../utils/model-switch';
import { sanitizeShellOutput } from '../utils/shell-output';
import { t } from '#/tui/i18n';
import { canShowStartupPrompt } from '#/tui/utils/startup';
import {
  acknowledgeModelMigration,
  readModelMigrationAcknowledgements,
} from '#/utils/model-migration-state';

interface ModelMigration {
  readonly fromAlias: string;
  readonly fromModel: string;
  readonly toAlias: string;
  readonly toModel: string;
  readonly displayName: string;
  readonly effort: ThinkingEffort;
  readonly effortHint?: string;
  readonly migrationMarkdown: string;
  readonly retirementAt?: string | null;
}

type RetiredDefault = NonNullable<RefreshProviderModelsResponse['retired_default']>;

function migrationEffort(host: SlashCommandHost, from: ModelAlias, to: ModelAlias): ThinkingEffort {
  const targetModel = effectiveModelForHost(host, to);
  const liveEffort = host.state.appState.thinkingEffort;
  return thinkingAvailability(effectiveModelForHost(host, from)) !== 'unsupported' &&
    segmentsFor(targetModel).includes(liveEffort)
    ? liveEffort
    : defaultThinkingEffortFor(targetModel);
}

function findModelMigration(
  host: SlashCommandHost,
  acknowledged: Readonly<Record<string, string>>,
): ModelMigration | undefined {
  const { model: fromAlias, availableModels } = host.state.appState;
  const from = availableModels[fromAlias];
  const upgrade = from?.upgrade;
  if (from === undefined || upgrade === undefined || upgrade.model === fromAlias) return;

  const target = Object.entries(availableModels).find(
    ([alias, candidate]) =>
      alias !== fromAlias && candidate.provider === from.provider && alias === upgrade.model,
  );
  if (target === undefined) return;
  const [toAlias, to] = target;
  if (acknowledged[fromAlias] === to.model) return;
  const targetModel = effectiveModelForHost(host, to);
  const effort = migrationEffort(host, from, to);
  const migrationMarkdown = upgrade.migrationMarkdown.trim();
  return {
    fromAlias,
    fromModel: from.model,
    toAlias,
    toModel: to.model,
    displayName: sanitizeShellOutput(modelDisplayName(toAlias, targetModel)),
    effort,
    effortHint:
      thinkingAvailability(targetModel) === 'unsupported'
        ? undefined
        : t({ en: `thinking ${effort}`, zh: `思考：${thinkingEffortText(effort)}` }),
    migrationMarkdown: sanitizeShellOutput(
      migrationMarkdown.length > 0
        ? migrationMarkdown
        : t({
            en: `We recommend switching from ${from.model} to ${to.model}.`,
            zh: `建议从 ${from.model} 切换到 ${to.model}。`,
          }),
    ),
    retirementAt: upgrade.retirementAt,
  };
}

export class ModelMigrationController {
  private pending = false;
  private scheduled = false;
  private retired: RetiredDefault | undefined;
  private acknowledged: Promise<Readonly<Record<string, string>>> = Promise.resolve({});

  constructor(private readonly host: SlashCommandHost & { readonly aborted: boolean }) {}

  request(): void {
    this.pending = true;
    this.acknowledged = readModelMigrationAcknowledgements();
    this.retry();
  }

  async retire(retired: RetiredDefault): Promise<void> {
    this.retired = retired;
    this.request();
    const onRetiredSelection = () =>
      this.host.session === undefined && this.host.state.appState.model === retired.from;
    if (!onRetiredSelection()) return;
    const config = await this.host.harness.getConfig();
    if (!onRetiredSelection()) return;
    const { lazySessionThinking } = this.host.state.appState;
    const selection = lazyModelSelection(config, retired.to);
    this.host.setAppState(
      lazySessionThinking === undefined
        ? selection
        : { ...selection, thinkingEffort: lazySessionThinking },
    );
  }

  retry(): void {
    if (!this.pending || this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      void Promise.all([this.host.waitForSessionAssembly(), this.acknowledged])
        .then(([, acknowledged]) => {
          setImmediate(() => {
            this.scheduled = false;
            if (this.host.aborted || this.host.state.appState.model.length === 0) return;
            const retired = this.retired;
            if (
              retired !== undefined &&
              this.host.state.activeDialog === null &&
              !this.host.state.editorReplacementMounted
            ) {
              this.retired = undefined;
              showRetiredDefaultNotice(this.host, retired);
            }
            if (!canShowStartupPrompt(this.host)) return;
            this.pending = false;
            void maybeShowModelMigrationPrompt(this.host, acknowledged, () => {
              this.request();
            });
          });
        })
        .catch(() => {
          this.scheduled = false;
          this.host.showError(
            t({ en: 'Failed to check model migration.', zh: '检查模型迁移失败。' }),
          );
        });
    });
  }
}

export async function maybeShowModelMigrationPrompt(
  host: SlashCommandHost,
  acknowledged: Readonly<Record<string, string>>,
  onDisplaced?: () => void,
): Promise<void> {
  const migration = findModelMigration(host, acknowledged);
  if (migration === undefined || !canShowStartupPrompt(host)) return;

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = (switchModel: boolean) => {
      if (settled) return;
      settled = true;
      host.restoreEditor();
      void (async () => {
        if (switchModel) {
          if (host.state.appState.availableModels[migration.toAlias] === undefined) {
            resolve();
            return;
          }
          const switched = await performModelSwitch(
            host,
            migration.toAlias,
            migration.effort,
            'model',
          );
          if (!switched) {
            resolve();
            return;
          }
        }
        await acknowledgeModelMigration(migration.fromAlias, migration.toModel);
        resolve();
      })().catch(() => {
        host.showError(
          t({ en: 'Failed to save model migration preference.', zh: '保存模型迁移选择失败。' }),
        );
        resolve();
      });
    };

    const notice = migrationNotice(migration);
    host.mountEditorReplacement(
      new ChoicePickerComponent({
        title: t({ en: 'Model migration available', zh: '可以切换到新模型' }),
        notice: {
          markdown: hasConversationHistory(host)
            ? `${notice}\n\n${t(MODEL_SWITCH_CACHE_WARNING)}`
            : notice,
        },
        options: [
          {
            value: 'switch',
            label: t({
              en: `Switch to ${migration.displayName}`,
              zh: `切换到 ${migration.displayName}`,
            }),
            description: migration.effortHint,
          },
          { value: 'keep', label: t({ en: 'Keep current model', zh: '继续使用当前模型' }) },
        ],
        currentValue: 'keep',
        initialValue: 'switch',
        spaceSelect: false,
        onSelect: (value) => finish(value === 'switch'),
        onCancel: () => {
          if (settled) return;
          settled = true;
          host.restoreEditor();
          resolve();
        },
      }),
      () => {
        if (settled) return;
        settled = true;
        onDisplaced?.();
        resolve();
      },
    );
  });
}

function showRetiredDefaultNotice(host: SlashCommandHost, retired: RetiredDefault): void {
  const fromName = sanitizeShellOutput(retired.from_display_name);
  const toName = sanitizeShellOutput(
    modelDisplayName(retired.to, host.state.appState.availableModels[retired.to]),
  );
  host.showStatus(
    t({
      en: `${fromName} is no longer offered by its provider; the default model is now ${toName}.`,
      zh: `供应商已不再提供 ${fromName}，默认模型已改为 ${toName}。`,
    }),
    'warning',
  );
}

function migrationNotice(migration: ModelMigration): string {
  const retirementAt = migration.retirementAt;
  if (retirementAt === undefined || retirementAt === null) return migration.migrationMarkdown;
  const timestamp = Date.parse(retirementAt);
  if (!Number.isFinite(timestamp)) return migration.migrationMarkdown;
  return t({
    en: `${migration.migrationMarkdown}\n\nRetirement date: ${new Date(timestamp).toLocaleDateString()}`,
    zh: `${migration.migrationMarkdown}\n\n下线日期：${new Date(timestamp).toLocaleDateString('zh-CN')}`,
  });
}
